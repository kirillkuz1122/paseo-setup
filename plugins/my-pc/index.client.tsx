import { CameraPanel } from "./client/camera";
import type { PluginClientContext, PluginScreenProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import { ScrollView, SidebarRow, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, Image, Pressable, Text, View } from "react-native";
import { lockRpc, shotRpc, statusSub, unlockRpc, type PcStatus } from "./shared/contracts";

// --- общий стор статуса (одна подписка, читают все компоненты) ---
let current: PcStatus | null = null;
const subs = new Set<() => void>();
const publish = (s: PcStatus) => {
  current = s;
  for (const f of subs) f();
};
const useStatus = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => current,
  );

const EMPTY = {};

function label(s: PcStatus | null): string {
  if (!s) return "ПК: проверяю…";
  if (!s.online) return "ПК: офлайн";
  if (s.locked) return "ПК: 🔒 заблокирован";
  return "ПК: онлайн";
}

function useUnlock() {
  const unlock = useRpc(unlockRpc);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(async () => {
    setBusy(true);
    try {
      const r = await unlock({});
      toast?.show(r.message);
    } catch (e) {
      toast?.show(`Ошибка: ${String(e)}`);
    } finally {
      setBusy(false);
    }
  }, [unlock, toast]);
  return { run, busy };
}

function FooterItem({ openScreen, currentScreen, theme }: PluginSidebarItemProps) {
  useSubscription(statusSub, EMPTY, publish);
  const s = useStatus();
  const { run, busy } = useUnlock();
  const c = theme.colors;
  return (
    <SidebarRow
      icon={s?.locked ? "Lock" : "Monitor"}
      label={label(s)}
      active={currentScreen !== null}
      onPress={() => openScreen({ screenId: "my-pc" })}
      trailing={
        s?.online && s.locked ? (
          <Pressable
            onPress={run}
            disabled={busy}
            accessibilityLabel="Разблокировать ПК"
            style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: c.surface2 }}
          >
            <Text style={{ color: c.foreground, fontSize: 12 }}>{busy ? "…" : "Открыть"}</Text>
          </Pressable>
        ) : null
      }
    />
  );
}

function BigButton({ title, onPress, busy, tone, theme }: { title: string; onPress(): void; busy: boolean; tone: "primary" | "normal"; theme: PluginScreenProps["theme"] }) {
  const c = theme.colors;
  const bg = tone === "primary" ? c.accent : c.surface1;
  const fg = tone === "primary" ? c.accentForeground : c.foreground;
  return (
    <Pressable
      onPress={onPress}
      disabled={busy}
      style={{ flex: 1, minHeight: 56, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: bg, borderWidth: 1, borderColor: c.border, opacity: busy ? 0.6 : 1 }}
    >
      {busy ? <ActivityIndicator /> : <Text style={{ color: fg, fontSize: 16, fontWeight: "600" }}>{title}</Text>}
    </Pressable>
  );
}

function MyPcScreen({ theme }: PluginScreenProps) {
  useSubscription(statusSub, EMPTY, publish);
  const s = useStatus();
  const c = theme.colors;
  const toast = useToast();
  const { run: doUnlock, busy: unlocking } = useUnlock();
  const lock = useRpc(lockRpc);
  const shot = useRpc(shotRpc);
  const [locking, setLocking] = useState(false);
  const [img, setImg] = useState<string | null>(null);
  const [shooting, setShooting] = useState(false);

  const doLock = async () => {
    setLocking(true);
    try {
      toast?.show((await lock({})).message);
    } finally {
      setLocking(false);
    }
  };
  const doShot = useCallback(async () => {
    setShooting(true);
    try {
      const r = await shot({});
      if (r.ok) setImg(r.jpegBase64);
      else toast?.show(r.message);
    } finally {
      setShooting(false);
    }
  }, [shot, toast]);
  useEffect(() => {
    if (s?.online) void doShot();
    // только при открытии экрана
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s?.online]);

  const hb = s?.heartbeatAge;
  const claude = hb == null ? "нет данных" : hb < 120 ? `работал ${hb} с назад` : `не активен (${Math.round(hb / 60)} мин)`;

  return (
    <ScrollView contentContainerStyle={{ padding: 20, gap: 16 }}>
      <View style={{ padding: 16, borderRadius: 12, backgroundColor: c.surface1, borderWidth: 1, borderColor: c.border, gap: 6 }}>
        <Text style={{ color: c.foreground, fontSize: 22, fontWeight: "700" }}>{label(s)}</Text>
        <Text style={{ color: c.foregroundMuted }}>Claude на ПК: {claude}</Text>
        {s?.error ? <Text style={{ color: c.foregroundMuted }}>Мост: {s.error}</Text> : null}
      </View>

      <View style={{ flexDirection: "row", gap: 12 }}>
        <BigButton title="🔓 Разблокировать" onPress={doUnlock} busy={unlocking} tone={s?.locked ? "primary" : "normal"} theme={theme} />
        <BigButton title="🔒 Заблокировать (work)" onPress={doLock} busy={locking} tone="normal" theme={theme} />
      </View>

      <CameraPanel theme={theme} offline={s?.online === false} />

      <View style={{ gap: 8 }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
          <Text style={{ color: c.foregroundMuted }}>Экран ПК</Text>
          <Pressable onPress={doShot} disabled={shooting}>
            <Text style={{ color: c.foreground }}>{shooting ? "Снимаю…" : "Обновить"}</Text>
          </Pressable>
        </View>
        {img ? (
          <Image source={{ uri: `data:image/jpeg;base64,${img}` }} style={{ width: "100%", aspectRatio: 16 / 9, borderRadius: 10 }} resizeMode="contain" />
        ) : (
          <Text style={{ color: c.foregroundMuted }}>{s?.online ? "Нет снимка" : "ПК офлайн"}</Text>
        )}
      </View>
    </ScrollView>
  );
}

export default function contribute(client: PluginClientContext) {
  const cleanups = [
    client.addScreen({ id: "my-pc", title: "Мой ПК", Component: MyPcScreen }),
    client.addSidebarFooterItem({ id: "my-pc", title: "Мой ПК", Component: FooterItem }),
  ];
  return () => {
    for (const c of cleanups) c();
  };
}
