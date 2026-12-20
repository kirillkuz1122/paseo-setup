import { useSubscription, type PluginScreenProps } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, AppState, Image, Pressable, Text, View } from "react-native";
import { cameraSub } from "../shared/contracts";

type Theme = PluginScreenProps["theme"];
const EMPTY = {};

function Preview({ theme, stop }: { theme: Theme; stop(message?: string): void }) {
  const [jpeg, setJpeg] = useState("");
  const lastFrame = useRef(0);
  const c = theme.colors;
  const sub = useSubscription(cameraSub, EMPTY, (event) => {
    if (event.type === "error") {
      stop(event.message);
      return;
    }
    lastFrame.current = Date.now();
    setJpeg(event.jpeg);
  });

  useEffect(() => {
    if (sub.status === "closed" || sub.status === "error") stop("Нет связи с камерой. Подключись ещё раз.");
  }, [sub.status, stop]);
  useEffect(() => {
    const started = Date.now();
    const timer = setInterval(() => {
      const age = Date.now() - (lastFrame.current || started);
      if (age > (lastFrame.current ? 6000 : 18000)) stop("Нет свежих кадров. Проверь подключение.");
    }, 1000);
    const listener = AppState?.addEventListener?.("change", state => {
      if (state === "background") stop();
    });
    return () => {
      clearInterval(timer);
      listener?.remove();
    };
  }, [stop]);
  return (
    <View style={{ aspectRatio: 16 / 9, width: "100%", backgroundColor: c.surface2, borderRadius: 10, overflow: "hidden", justifyContent: "center", alignItems: "center", gap: 8 }}>
      {jpeg ? (
        <>
          <Image accessibilityLabel="Камера ПК" source={{ uri: "data:image/jpeg;base64," + jpeg }}
            style={{ width: "100%", height: "100%" }} resizeMode="contain" />
          <View style={{ position: "absolute", left: 10, top: 10, borderRadius: 6, backgroundColor: "rgba(0,0,0,0.68)", paddingHorizontal: 9, paddingVertical: 5, flexDirection: "row", alignItems: "center", gap: 6 }}>
            <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: "#52e9aa" }} />
            <Text style={{ color: "#fff", fontSize: 12, fontWeight: "600" }}>В эфире</Text>
          </View>
        </>
      ) : (
        <><ActivityIndicator color={c.accent} /><Text style={{ color: c.foregroundMuted }}>Подключаю камеру…</Text></>
      )}
    </View>
  );
}

export function CameraPanel({ theme, offline }: { theme: Theme; offline: boolean }) {
  const [active, setActive] = useState(false);
  const [error, setError] = useState("");
  const stop = useCallback((message = "") => {
    setActive(false);
    setError(message);
  }, []);
  const c = theme.colors;
  useEffect(() => {
    if (offline) stop();
  }, [offline, stop]);
  const label = active ? "Остановить" : error ? "Повторить" : "Включить";
  return (
    <View style={{ gap: 12, padding: 14, borderWidth: 1, borderColor: c.border, borderRadius: 12, backgroundColor: c.surface1 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <View style={{ flex: 1, gap: 3 }}>
          <Text style={{ color: c.foreground, fontSize: 16, fontWeight: "600" }}>Камера ПК</Text>
          <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>{offline ? "ПК офлайн" : active ? "Без звука" : "Просмотр выключен"}</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={label + " просмотр камеры ПК"}
          disabled={offline} onPress={() => { if (active) stop(); else { setError(""); setActive(true); } }}
          style={{ backgroundColor: active ? c.surface2 : c.accent, borderRadius: 9, paddingHorizontal: 16, minHeight: 44, justifyContent: "center", opacity: offline ? 0.5 : 1 }}>
          <Text style={{ color: active ? c.foreground : c.accentForeground, fontSize: 14, fontWeight: "600" }}>{label}</Text>
        </Pressable>
      </View>
      {error && !offline ? <Text accessibilityRole="alert" style={{ color: c.foreground }}>{error}</Text> : null}
      {active && !offline ? <Preview theme={theme} stop={stop} /> : null}
    </View>
  );
}
