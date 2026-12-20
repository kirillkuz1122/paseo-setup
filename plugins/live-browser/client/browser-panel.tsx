import type { PluginTheme } from "@getpaseo/plugin";
import {
  type PluginAgentPanelProps,
  type PluginScreenProps,
  type PluginSurfaceProps,
  type PluginWorkspacePanelProps,
  useRpc,
  useSettings,
  useSubscription,
} from "@getpaseo/plugin/client";
import {
  Icon,
  ScrollView,
  SettingsCard,
  SettingsInput,
  SettingsSection,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Image,
  type LayoutChangeEvent,
  Platform,
  Pressable,
  Text,
  View,
} from "react-native";
import {
  type BrowserFrame,
  type BrowserState,
  BrowserProfileSchema,
  browserClickRpc,
  browserCloseRpc,
  browserHistoryRpc,
  browserKeyRpc,
  browserNavigateRpc,
  browserOpenRpc,
  browserScrollRpc,
  browserSettings,
  browserSwitchProfileRpc,
  browserTakeoverRpc,
  browserTypeRpc,
  streamBrowserFrames,
  streamBrowserState,
  VIEWPORT_HEIGHT,
  VIEWPORT_WIDTH,
} from "../shared/browser";
import {
  attachWebKeyboardCapture,
  attachWebWheelCapture,
  extractPressPoint,
} from "./web";

function statusTone(state: BrowserState | null, theme: PluginTheme): {
  label: string;
  color: string;
} {
  if (!state?.active) {
    return { label: "Закрыт", color: theme.colors.foregroundMuted };
  }
  if (state.takeoverReason && state.takeover) {
    return { label: "Нужен вход / действие", color: theme.colors.statusWarning };
  }
  if (state.takeover) {
    return { label: "Вы управляете", color: theme.colors.statusWarning };
  }
  return { label: "Агент управляет", color: theme.colors.statusSuccess };
}

function SmallButton({
  icon,
  label,
  onPress,
  disabled,
  selected,
  tone = "default",
  theme,
}: {
  icon?: string;
  label?: string;
  onPress: () => void;
  disabled?: boolean;
  selected?: boolean;
  tone?: "default" | "primary" | "warning" | "danger";
  theme: PluginTheme;
}) {
  const bg =
    tone === "primary"
      ? theme.colors.statusSuccess
      : tone === "warning"
        ? theme.colors.statusWarning
        : tone === "danger"
          ? theme.colors.statusDanger
          : theme.colors.surface2;
  const fg = tone === "default" ? theme.colors.foreground : "#ffffff";

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label ?? icon ?? "Action"}
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: label ? 10 : 8,
        paddingVertical: 6,
        borderRadius: 8,
        backgroundColor: bg,
        borderWidth: tone === "default" ? 1 : 0,
        borderColor: theme.colors.border,
        opacity: disabled ? 0.45 : 1,
      }}
    >
      {icon ? <Icon name={icon} size={14} color={fg} /> : null}
      {label ? (
        <Text style={{ color: fg, fontSize: 12, fontWeight: "600" }} numberOfLines={1}>
          {label}
        </Text>
      ) : null}
    </Pressable>
  );
}

export function LiveBrowserView({
  theme,
  layout,
  agentId,
  workspaceId,
}: {
  theme: PluginTheme;
  layout: { compact: boolean; platform: "ios" | "android" | "web" };
  agentId?: string | null;
  workspaceId?: string | null;
}) {
  const toast = useToast();
  const [state, setState] = useState<BrowserState | null>(null);
  const [frame, setFrame] = useState<BrowserFrame | null>(null);
  const [urlDraft, setUrlDraft] = useState("https://example.com");
  const [typeDraft, setTypeDraft] = useState("");
  const [secretInput, setSecretInput] = useState(false);
  const [takeoverNote, setTakeoverNote] = useState("");
  const [captureKeyboard, setCaptureKeyboard] = useState(false);
  const [switchingProfile, setSwitchingProfile] = useState(false);
  const [viewportBox, setViewportBox] = useState({ width: 0, height: 0 });
  const wheelBufferRef = useRef({ x: 0, y: 0, timer: null as ReturnType<typeof setTimeout> | null });

  const openBrowser = useRpc(browserOpenRpc);
  const navigate = useRpc(browserNavigateRpc);
  const history = useRpc(browserHistoryRpc);
  const clickAt = useRpc(browserClickRpc);
  const typeText = useRpc(browserTypeRpc);
  const pressKey = useRpc(browserKeyRpc);
  const scrollPage = useRpc(browserScrollRpc);
  const setTakeover = useRpc(browserTakeoverRpc);
  const closeBrowser = useRpc(browserCloseRpc);
  const switchProfile = useRpc(browserSwitchProfileRpc);

  const subInput = useMemo(() => ({}), []);
  const onStateEvent = useCallback((next: BrowserState) => {
    setState(next);
    if (next.url) {
      setUrlDraft(next.url);
    }
    if (!next.takeover) {
      setCaptureKeyboard(false);
    }
  }, []);
  const onFrameEvent = useCallback((next: BrowserFrame) => {
    setFrame(next);
  }, []);

  useSubscription(streamBrowserState, subInput, onStateEvent);
  useSubscription(streamBrowserFrames, subInput, onFrameEvent);

  const reportError = useCallback(
    (err: unknown) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
    [toast],
  );

  // Desktop web keyboard & wheel capture when user enables keyboard mode on the viewport.
  useEffect(() => {
    const active = Boolean(state?.active && captureKeyboard);
    const unsubKey = attachWebKeyboardCapture({
      enabled: active,
      onText: (text) => {
        void typeText({ text }).catch(reportError);
      },
      onKey: (key) => {
        void pressKey({ key }).catch(reportError);
      },
    });
    const unsubWheel = attachWebWheelCapture({
      enabled: Boolean(state?.active && state?.takeover),
      onWheel: (dx, dy) => {
        const buf = wheelBufferRef.current;
        buf.x += dx;
        buf.y += dy;
        if (!buf.timer) {
          buf.timer = setTimeout(() => {
            const sendX = buf.x;
            const sendY = buf.y;
            buf.x = 0;
            buf.y = 0;
            buf.timer = null;
            void scrollPage({ deltaX: sendX, deltaY: sendY }).catch(() => {});
          }, 80);
        }
      },
    });
    return () => {
      unsubKey();
      unsubWheel();
      if (wheelBufferRef.current.timer) {
        clearTimeout(wheelBufferRef.current.timer);
        wheelBufferRef.current.timer = null;
      }
    };
  }, [state?.active, state?.takeover, captureKeyboard, typeText, pressKey, scrollPage, reportError]);

  const vpW = state?.viewportWidth ?? VIEWPORT_WIDTH;
  const vpH = state?.viewportHeight ?? VIEWPORT_HEIGHT;

  const imageRect = useMemo(() => {
    if (viewportBox.width <= 0 || viewportBox.height <= 0) {
      return { offsetX: 0, offsetY: 0, width: 0, height: 0, scale: 1 };
    }
    const scale = Math.min(viewportBox.width / vpW, viewportBox.height / vpH);
    const width = vpW * scale;
    const height = vpH * scale;
    return {
      offsetX: (viewportBox.width - width) / 2,
      offsetY: (viewportBox.height - height) / 2,
      width,
      height,
      scale,
    };
  }, [viewportBox.width, viewportBox.height, vpW, vpH]);

  const handleViewportLayout = useCallback((e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    setViewportBox({ width, height });
  }, []);

  const handleViewportPress = useCallback(
    (e: { nativeEvent: unknown }) => {
      if (!state?.active || imageRect.width <= 0 || imageRect.height <= 0) return;
      const point = extractPressPoint(e.nativeEvent);
      if (!point) return;

      const pageX = (point.x - imageRect.offsetX) / imageRect.scale;
      const pageY = (point.y - imageRect.offsetY) / imageRect.scale;
      if (pageX < 0 || pageX > vpW || pageY < 0 || pageY > vpH) return;

      if (Platform.OS === "web") {
        setCaptureKeyboard(true);
      }
      void clickAt({ x: pageX, y: pageY }).catch(reportError);
    },
    [state?.active, imageRect, vpW, vpH, clickAt, reportError],
  );

  const handleSendText = useCallback(
    (submit: boolean) => {
      const value = typeDraft;
      if (!value && !submit) return;
      setTypeDraft("");
      void typeText({ text: value, submit }).catch(reportError);
    },
    [typeDraft, typeText, reportError],
  );

  const tone = statusTone(state, theme);
  const profileButtons = (
    <View style={{ flexDirection: "row", gap: 6 }}>
      {BrowserProfileSchema.options.map((profile) => {
        const selected = state?.active && state.profile === profile;
        return (
          <SmallButton
            key={profile}
            label={profile}
            selected={selected}
            tone={selected ? "primary" : "default"}
            disabled={switchingProfile}
            theme={theme}
            onPress={() => {
              if (selected || switchingProfile) return;
              setSwitchingProfile(true);
              setCaptureKeyboard(false);
              setTypeDraft("");
              setTakeoverNote("");
              void switchProfile({ profile, agentId, workspaceId })
                .catch(reportError)
                .finally(() => setSwitchingProfile(false));
            }}
          />
        );
      })}
    </View>
  );

  if (!state?.active) {
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: theme.colors.surface0,
          justifyContent: "center",
          alignItems: "center",
          padding: 24,
          gap: 14,
        }}
      >
        <Icon name="Globe" size={36} color={theme.colors.foregroundMuted} />
        <Text
          style={{
            color: theme.colors.foreground,
            fontSize: 16,
            fontWeight: "600",
            textAlign: "center",
          }}
        >
          Live Browser сейчас не запущен
        </Text>
        <Text
          style={{
            color: theme.colors.foregroundMuted,
            fontSize: 13,
            textAlign: "center",
            maxWidth: 420,
          }}
        >
          Браузер появится автоматически, когда агент откроет страницу. Вы также можете открыть
          его вручную, чтобы заранее войти в нужные аккаунты.
        </Text>
        {profileButtons}
        <View style={{ flexDirection: "row", gap: 8, width: "100%", maxWidth: 460 }}>
          <TextInput
            value={urlDraft}
            onChangeText={setUrlDraft}
            placeholder="https://..."
            placeholderTextColor={theme.colors.foregroundMuted}
            autoCapitalize="none"
            autoCorrect={false}
            onSubmitEditing={() => {
              void openBrowser({
                url: urlDraft || "https://example.com",
                agentId: agentId ?? null,
                workspaceId: workspaceId ?? null,
              }).catch(reportError);
            }}
            style={{
              flex: 1,
              backgroundColor: theme.colors.surface1,
              color: theme.colors.foreground,
              borderWidth: 1,
              borderColor: theme.colors.border,
              borderRadius: 8,
              paddingHorizontal: 10,
              paddingVertical: 8,
              fontSize: 13,
            }}
          />
          <SmallButton
            icon="Play"
            label="Открыть"
            tone="primary"
            theme={theme}
            onPress={() => {
              void openBrowser({
                url: urlDraft || "https://example.com",
                agentId: agentId ?? null,
                workspaceId: workspaceId ?? null,
              }).catch(reportError);
            }}
          />
        </View>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      {/* Top status & takeover bar */}
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          paddingHorizontal: 12,
          paddingVertical: 8,
          backgroundColor: theme.colors.surface1,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 }}>
          <View
            style={{
              width: 9,
              height: 9,
              borderRadius: 999,
              backgroundColor: tone.color,
            }}
          />
          <Text style={{ color: tone.color, fontSize: 12, fontWeight: "700" }}>{tone.label}</Text>
          {state.title ? (
            <Text
              style={{ color: theme.colors.foregroundMuted, fontSize: 12, flexShrink: 1 }}
              numberOfLines={1}
            >
              · {state.title}
            </Text>
          ) : null}
        </View>

        {profileButtons}

        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          {state.takeover ? (
            <SmallButton
              icon="Bot"
              label="Вернуть агенту"
              tone="primary"
              theme={theme}
              onPress={() => {
                const note = takeoverNote.trim() || undefined;
                setTakeoverNote("");
                setCaptureKeyboard(false);
                void setTakeover({ takeover: false, note }).catch(reportError);
              }}
            />
          ) : (
            <SmallButton
              icon="Hand"
              label="Перехватить"
              tone="warning"
              theme={theme}
              onPress={() => {
                void setTakeover({ takeover: true }).catch(reportError);
              }}
            />
          )}
          {Platform.OS === "web" ? (
            <SmallButton
              icon="Keyboard"
              label={captureKeyboard ? "Клавиатура: ВКЛ" : "Клавиатура"}
              tone={captureKeyboard ? "primary" : "default"}
              theme={theme}
              onPress={() => setCaptureKeyboard((prev) => !prev)}
            />
          ) : null}
          <SmallButton
            icon="X"
            label={layout.compact ? undefined : "Закрыть"}
            tone="danger"
            theme={theme}
            onPress={() => {
              void closeBrowser({}).catch(reportError);
            }}
          />
        </View>
      </View>

      {/* Takeover prompt banner */}
      {state.takeover ? (
        <View
          style={{
            paddingHorizontal: 12,
            paddingVertical: 8,
            backgroundColor: theme.colors.surface2,
            borderBottomWidth: 1,
            borderBottomColor: theme.colors.border,
            flexDirection: layout.compact ? "column" : "row",
            alignItems: layout.compact ? "stretch" : "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ color: theme.colors.statusWarning, fontSize: 12, fontWeight: "700" }}>
              {state.takeoverReason || "Управление у вас"}
            </Text>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
              Нажимайте прямо на страницу. Когда войдёте в аккаунт, нажмите «Вернуть агенту».
            </Text>
          </View>
          <TextInput
            value={takeoverNote}
            onChangeText={setTakeoverNote}
            placeholder="Комментарий агенту (необязательно)"
            placeholderTextColor={theme.colors.foregroundMuted}
            style={{
              minWidth: layout.compact ? undefined : 210,
              backgroundColor: theme.colors.surface1,
              color: theme.colors.foreground,
              borderWidth: 1,
              borderColor: theme.colors.border,
              borderRadius: 6,
              paddingHorizontal: 8,
              paddingVertical: 5,
              fontSize: 12,
            }}
          />
        </View>
      ) : null}

      {/* Navigation bar */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 10,
          paddingVertical: 6,
          backgroundColor: theme.colors.surface1,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
        }}
      >
        <SmallButton
          icon="ArrowLeft"
          disabled={!state.canGoBack}
          theme={theme}
          onPress={() => void history({ action: "back" }).catch(reportError)}
        />
        <SmallButton
          icon="ArrowRight"
          disabled={!state.canGoForward}
          theme={theme}
          onPress={() => void history({ action: "forward" }).catch(reportError)}
        />
        <SmallButton
          icon="RotateCw"
          theme={theme}
          onPress={() => void history({ action: "reload" }).catch(reportError)}
        />
        <TextInput
          value={urlDraft}
          onChangeText={setUrlDraft}
          placeholder="https://..."
          placeholderTextColor={theme.colors.foregroundMuted}
          autoCapitalize="none"
          autoCorrect={false}
          onSubmitEditing={() => {
            if (urlDraft.trim()) {
              void navigate({ url: urlDraft }).catch(reportError);
            }
          }}
          style={{
            flex: 1,
            backgroundColor: theme.colors.surface0,
            color: theme.colors.foreground,
            borderWidth: 1,
            borderColor: theme.colors.border,
            borderRadius: 8,
            paddingHorizontal: 10,
            paddingVertical: 5,
            fontSize: 12,
          }}
        />
        <SmallButton
          icon="CornerDownLeft"
          theme={theme}
          onPress={() => {
            if (urlDraft.trim()) {
              void navigate({ url: urlDraft }).catch(reportError);
            }
          }}
        />
      </View>

      {/* Interactive live browser viewport */}
      <Pressable
        onLayout={handleViewportLayout}
        onPress={handleViewportPress}
        style={{
          flex: 1,
          backgroundColor: "#0c0d10",
          position: "relative",
          overflow: "hidden",
        }}
      >
        {frame?.dataUri && (!frame.sessionId || frame.sessionId === state.sessionId) ? (
          <Image
            source={{ uri: frame.dataUri }}
            resizeMode="contain"
            style={{ width: "100%", height: "100%" }}
          />
        ) : (
          <View style={{ flex: 1, justifyContent: "center", alignItems: "center" }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
              Загрузка экрана браузера...
            </Text>
          </View>
        )}

        {/* Last click marker */}
        {state.lastClick &&
        Date.now() - state.lastClick.at < 2500 &&
        imageRect.width > 0 ? (
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              left: imageRect.offsetX + state.lastClick.x * imageRect.scale - 8,
              top: imageRect.offsetY + state.lastClick.y * imageRect.scale - 8,
              width: 16,
              height: 16,
              borderRadius: 999,
              borderWidth: 2,
              borderColor:
                state.lastClick.by === "user"
                  ? theme.colors.statusWarning
                  : theme.colors.statusSuccess,
              backgroundColor: "rgba(255,255,255,0.22)",
            }}
          />
        ) : null}
      </Pressable>

      {/* Bottom text / password / scroll controls (works everywhere including phones) */}
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 10,
          paddingVertical: 8,
          backgroundColor: theme.colors.surface1,
          borderTopWidth: 1,
          borderTopColor: theme.colors.border,
        }}
      >
        <TextInput
          value={typeDraft}
          onChangeText={setTypeDraft}
          secureTextEntry={secretInput}
          placeholder="Ввести текст или пароль в активное поле..."
          placeholderTextColor={theme.colors.foregroundMuted}
          autoCapitalize="none"
          autoCorrect={false}
          onSubmitEditing={() => handleSendText(true)}
          style={{
            flex: 1,
            minWidth: 180,
            backgroundColor: theme.colors.surface0,
            color: theme.colors.foreground,
            borderWidth: 1,
            borderColor: theme.colors.border,
            borderRadius: 8,
            paddingHorizontal: 10,
            paddingVertical: 6,
            fontSize: 12,
          }}
        />
        <SmallButton
          icon={secretInput ? "EyeOff" : "Eye"}
          theme={theme}
          onPress={() => setSecretInput((prev) => !prev)}
        />
        <SmallButton
          icon="Send"
          label={layout.compact ? undefined : "Ввести"}
          tone="primary"
          theme={theme}
          onPress={() => handleSendText(false)}
        />
        <SmallButton
          label="Enter"
          theme={theme}
          onPress={() => void pressKey({ key: "Enter" }).catch(reportError)}
        />
        <SmallButton
          label="Tab"
          theme={theme}
          onPress={() => void pressKey({ key: "Tab" }).catch(reportError)}
        />
        <SmallButton
          icon="Delete"
          theme={theme}
          onPress={() => void pressKey({ key: "Backspace" }).catch(reportError)}
        />
        <SmallButton
          icon="ChevronUp"
          theme={theme}
          onPress={() => void scrollPage({ deltaX: 0, deltaY: -450 }).catch(reportError)}
        />
        <SmallButton
          icon="ChevronDown"
          theme={theme}
          onPress={() => void scrollPage({ deltaX: 0, deltaY: 450 }).catch(reportError)}
        />
      </View>
    </View>
  );
}

export function LiveBrowserAgentPanel({
  theme,
  layout,
  workspaceId,
  params,
}: PluginAgentPanelProps) {
  return (
    <LiveBrowserView
      theme={theme}
      layout={layout}
      workspaceId={workspaceId}
      agentId={params.agentId}
    />
  );
}

export function LiveBrowserWorkspacePanel({
  theme,
  layout,
  workspaceId,
}: PluginWorkspacePanelProps) {
  return <LiveBrowserView theme={theme} layout={layout} workspaceId={workspaceId} />;
}

export function LiveBrowserScreen({ theme, layout }: PluginScreenProps) {
  return <LiveBrowserView theme={theme} layout={layout} />;
}

export function LiveBrowserSettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(browserSettings);
  const toast = useToast();

  if (settings.status === "loading") {
    return (
      <View style={{ flex: 1, padding: 24, backgroundColor: theme.colors.surface0 }}>
        <Text style={{ color: theme.colors.foregroundMuted }}>Загрузка настроек...</Text>
      </View>
    );
  }
  if (settings.status === "error" || settings.status === "invalid") {
    return (
      <View style={{ flex: 1, padding: 24, backgroundColor: theme.colors.surface0 }}>
        <Text style={{ color: theme.colors.statusDanger }}>{settings.error}</Text>
      </View>
    );
  }

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? 16 : 24, gap: 16 }}
    >
      <SettingsSection title="Live Browser">
        <SettingsCard>
          <SettingsInput
            label="Путь к браузеру"
            hint="Оставьте пустым для автопоиска Chromium в ~/.cache/ms-playwright или системе"
            initialValue={settings.values.executablePath}
            placeholder="/usr/bin/google-chrome"
            onChangeText={(executablePath) => {
              void settings
                .save({ ...settings.values, executablePath }, settings.revision)
                .then((ok) => {
                  if (ok) toast.show("Сохранено", { variant: "success" });
                });
            }}
          />
          <SettingsInput
            label="Папка профиля Main"
            hint="По умолчанию ~/.paseo/live-browser-profile"
            initialValue={settings.values.profileDir}
            placeholder="~/.paseo/live-browser-profile"
            onChangeText={(profileDir) => {
              void settings
                .save({ ...settings.values, profileDir }, settings.revision)
                .then((ok) => {
                  if (ok) toast.show("Сохранено", { variant: "success" });
                });
            }}
          />
        </SettingsCard>
      </SettingsSection>
    </ScrollView>
  );
}
