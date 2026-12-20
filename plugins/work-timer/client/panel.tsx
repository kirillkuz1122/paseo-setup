import type { PluginScreenProps, PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useRpc, useWorkspace, useWorkspaces } from "@getpaseo/plugin/client";
import { ScrollView, TextInput, Toggle, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { manualRpc, sessionsRpc, setCardRpc, type Session } from "../shared/contracts";
import { fmt, fmtShort, kindsLabel, liveMs, money, summaryOf, useTimerSnapshot } from "./store";

type Colors = PluginWorkspacePanelProps["theme"]["colors"];

function Stat({ label, value, colors }: { label: string; value: string; colors: Colors }) {
  return (
    <View style={{ flex: 1, padding: 12, borderRadius: 10, backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.border }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{label}</Text>
      <Text style={{ color: colors.foreground, fontSize: 18, fontWeight: "600", marginTop: 4 }}>{value}</Text>
    </View>
  );
}

function Field({ label, colors, children }: { label: string; colors: Colors; children: React.ReactNode }) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{label}</Text>
      {children}
    </View>
  );
}

function useTick(ms: number) {
  const [, set] = useState(0);
  useEffect(() => {
    const t = setInterval(() => set((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
}

export function TimerPanel({ workspaceId, theme }: PluginWorkspacePanelProps) {
  const c = theme.colors;
  const toast = useToast();
  const snap = useTimerSnapshot();
  const sum = summaryOf(snap, workspaceId);
  const ws = useWorkspace(workspaceId);
  const setCard = useRpc(setCardRpc);
  const setManual = useRpc(manualRpc);
  const loadSessions = useRpc(sessionsRpc);
  const [client, setClient] = useState("");
  const [rate, setRate] = useState("");
  const [notes, setNotes] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [sessions, setSessions] = useState<Session[]>([]);
  useTick(15_000);

  useEffect(() => {
    if (loaded || !snap) return;
    if (sum?.card) {
      setClient(sum.card.client);
      setRate(sum.card.rate ? String(sum.card.rate) : "");
      setNotes(sum.card.notes);
    }
    setLoaded(true);
  }, [snap, sum, loaded]);

  const refreshSessions = useCallback(() => {
    void loadSessions({ workspaceId }).then((r) => setSessions(r.sessions)).catch(() => undefined);
  }, [loadSessions, workspaceId]);
  useEffect(() => {
    refreshSessions();
    const t = setInterval(refreshSessions, 60_000);
    return () => clearInterval(t);
  }, [refreshSessions]);

  const save = async () => {
    const r = Number(rate.replace(/\s/g, "").replace(",", ".")) || 0;
    await setCard({ workspaceId, card: { client: client.trim(), rate: r, notes } });
    toast?.show("Карточка клиента сохранена");
  };

  const running = sum?.running ?? false;
  const todayMs = liveMs(snap, sum?.todayMs ?? 0, running);
  const totalMs = liveMs(snap, sum?.totalMs ?? 0, running);
  const rateNum = sum?.card?.rate ?? 0;
  const earned = (totalMs / 3_600_000) * rateNum;
  const inputStyle = {
    color: c.foreground, borderWidth: 1, borderColor: c.border, borderRadius: 8,
    paddingHorizontal: 10, paddingVertical: 8, backgroundColor: c.surface0,
  };

  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 16 }}>
      <View style={{ gap: 4 }}>
        <Text style={{ color: c.foreground, fontSize: 18, fontWeight: "700" }}>
          {sum?.card?.client || ws?.title || ws?.name || "Пространство"}
        </Text>
        <Text style={{ color: running ? c.statusSuccess : c.foregroundMuted }}>
          {running ? `● Идёт: ${kindsLabel(sum?.sources ?? [])}` : "○ Таймер стоит"}
        </Text>
      </View>

      <View style={{ flexDirection: "row", gap: 10 }}>
        <Stat label="Сегодня" value={fmt(todayMs)} colors={c} />
        <Stat label="Всего" value={fmt(totalMs)} colors={c} />
        <Stat label={rateNum ? `По ставке ${money(rateNum)}/ч` : "Ставка не задана"} value={rateNum ? money(earned) : "—"} colors={c} />
      </View>

      <Toggle
        title="Ручной таймер (созвон, чтение, работа вне Paseo)"
        icon="Timer"
        value={sum?.manual ?? false}
        onValueChange={({ value }) => setManual({ workspaceId, on: value }).then(() => undefined)}
      />

      <View style={{ gap: 12, padding: 14, borderRadius: 12, borderWidth: 1, borderColor: c.border }}>
        <Text style={{ color: c.foreground, fontWeight: "600" }}>Карточка клиента</Text>
        <Field label="Клиент" colors={c}>
          <TextInput value={client} onChangeText={setClient} placeholder="Например: Guitardo, Александр Казаков" style={inputStyle} />
        </Field>
        <Field label="Ставка, ₽ в час" colors={c}>
          <TextInput value={rate} onChangeText={setRate} placeholder="4000" keyboardType="numeric" style={inputStyle} />
        </Field>
        <Field label="Заметки" colors={c}>
          <TextInput value={notes} onChangeText={setNotes} multiline placeholder="Что обсудили, договорённости, контакты, суммы…" style={[inputStyle, { minHeight: 120, textAlignVertical: "top" }]} />
        </Field>
        <Pressable onPress={() => void save()} style={{ alignSelf: "flex-start", backgroundColor: c.accent, paddingHorizontal: 16, paddingVertical: 9, borderRadius: 8 }}>
          <Text style={{ color: c.accentForeground, fontWeight: "600" }}>Сохранить</Text>
        </Pressable>
      </View>

      <View style={{ gap: 8 }}>
        <Text style={{ color: c.foreground, fontWeight: "600" }}>Последние сессии</Text>
        {sessions.length === 0 ? (
          <Text style={{ color: c.foregroundMuted }}>Пока пусто — время появится, как только начнёшь работать в этом пространстве.</Text>
        ) : (
          sessions.slice(0, 30).map((s) => {
            const a = new Date(s.start);
            const b = new Date(s.end);
            const day = a.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" });
            const t = (d: Date) => d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
            return (
              <View key={`${s.start}`} style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
                <Text style={{ color: c.foreground }}>{`${day}  ${t(a)}–${t(b)}`}</Text>
                <Text style={{ color: c.foregroundMuted, flexShrink: 1, textAlign: "right" }}>{`${fmtShort(s.end - s.start)} · ${kindsLabel(s.kinds)}`}</Text>
              </View>
            );
          })
        )}
      </View>
    </ScrollView>
  );
}

function ClientRow({ workspaceId, colors }: { workspaceId: string; colors: Colors }) {
  const snap = useTimerSnapshot();
  const sum = summaryOf(snap, workspaceId);
  const ws = useWorkspace(workspaceId);
  if (!sum) return null;
  const today = liveMs(snap, sum.todayMs, sum.running);
  const total = liveMs(snap, sum.totalMs, sum.running);
  const rate = sum.card?.rate ?? 0;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border }}>
      <Text style={{ color: sum.running ? colors.statusSuccess : colors.foregroundMuted }}>{sum.running ? "●" : "○"}</Text>
      <View style={{ flex: 1 }}>
        <Text style={{ color: colors.foreground, fontWeight: "600" }}>{sum.card?.client || ws?.title || ws?.name || workspaceId}</Text>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{ws?.projectDisplayName ?? ""}</Text>
      </View>
      <Text style={{ color: colors.foreground, width: 90, textAlign: "right" }}>{fmtShort(today)}</Text>
      <Text style={{ color: colors.foreground, width: 90, textAlign: "right" }}>{fmtShort(total)}</Text>
      <Text style={{ color: colors.foreground, width: 110, textAlign: "right" }}>{rate ? money((total / 3_600_000) * rate) : "—"}</Text>
    </View>
  );
}

export function AllClientsScreen({ theme }: PluginScreenProps) {
  const c = theme.colors;
  const snap = useTimerSnapshot();
  useWorkspaces();
  useTick(15_000);
  const list = [...(snap?.workspaces ?? [])].sort((a, b) => b.totalMs - a.totalMs);
  const todayAll = list.reduce((s, w) => s + liveMs(snap, w.todayMs, w.running), 0);
  return (
    <ScrollView contentContainerStyle={{ padding: 20, gap: 12 }}>
      <Text style={{ color: c.foreground, fontSize: 20, fontWeight: "700" }}>Учёт времени</Text>
      <Text style={{ color: c.foregroundMuted }}>{`Сегодня всего: ${fmt(todayAll)}`}</Text>
      <View style={{ flexDirection: "row", gap: 10, paddingVertical: 6 }}>
        <Text style={{ color: c.foregroundMuted, flex: 1, marginLeft: 22 }}>Клиент / пространство</Text>
        <Text style={{ color: c.foregroundMuted, width: 90, textAlign: "right" }}>Сегодня</Text>
        <Text style={{ color: c.foregroundMuted, width: 90, textAlign: "right" }}>Всего</Text>
        <Text style={{ color: c.foregroundMuted, width: 110, textAlign: "right" }}>По ставке</Text>
      </View>
      {list.length === 0 ? (
        <Text style={{ color: c.foregroundMuted }}>Пока нет записей.</Text>
      ) : (
        list.map((w) => <ClientRow key={w.workspaceId} workspaceId={w.workspaceId} colors={c} />)
      )}
    </ScrollView>
  );
}
