import type { PluginClientContext, PluginFilePanelProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { openExternalUrl, useRpc } from "@getpaseo/plugin/client";
import { SidebarRow, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { filesLinkRpc } from "./shared/rpc";

type Open = (input: { workspaceId?: string; path?: string; mode?: "browse" | "download" | "edit" }) => Promise<void>;

function useOpen(): Open {
  const link = useRpc(filesLinkRpc);
  const toast = useToast();
  return async (input) => {
    try {
      const { url } = await link({ mode: "browse", ...input });
      await openExternalUrl(url);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  };
}

function FilesSidebarItem({ openScreen: _openScreen }: PluginSidebarItemProps) {
  const open = useOpen();
  return <SidebarRow icon="FolderOpen" label="Files: download, upload" onPress={() => void open({})} />;
}

const TEXT_EXTENSIONS = ["txt", "md", "env", "json", "jsonc", "yaml", "yml", "toml", "ini", "conf", "cfg", "log", "sh", "bash", "zsh", "py", "js", "mjs", "cjs", "ts", "tsx", "jsx", "css", "html", "xml", "sql", "key", "pub", "pem", "service", "properties", "gitignore", "lock"];
const TEXT_FILENAMES = [".env", ".env.local", ".env.production", ".env.example", ".gitignore", ".bashrc", ".zshrc", ".npmrc", "Dockerfile", "Caddyfile", "Makefile", "authorized_keys", "known_hosts"];

// Edit in place, save back to the host, or hand the file to the browser for a real download.
function FilePanel({ file, theme }: PluginFilePanelProps) {
  const open = useOpen();
  const toast = useToast();
  const [text, setText] = useState<string | null>(null);
  const [saved, setSaved] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = text !== null && text !== saved;
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  const load = () => {
    setError(null);
    file.readText().then((value) => { setText(value); setSaved(value); }).catch((failure: unknown) => setError(failure instanceof Error ? failure.message : String(failure)));
  };
  useEffect(() => {
    load();
    // An external change reloads the text unless there are unsaved edits.
    return file.watch((event) => { if (event.type === "changed" && !dirtyRef.current) load(); });
  }, [file.path]);

  const save = async (force = false) => {
    if (text === null) return;
    setBusy(true);
    try {
      await file.writeText(text, force ? { force: true } : undefined);
      setSaved(text);
      toast.show("Saved");
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure);
      if (failure instanceof Error && failure.name.includes("Conflict")) {
        toast.error("The file changed on the server. Reload or press Save again to overwrite.");
        await file.writeText(text, { force: true }).then(() => { setSaved(text); toast.show("Saved (overwritten)"); }).catch(() => undefined);
      } else toast.error(message);
    } finally { setBusy(false); }
  };

  const Btn = ({ label, onPress, primary, disabled }: { label: string; onPress(): void; primary?: boolean; disabled?: boolean }) => (
    <Pressable onPress={onPress} disabled={disabled} style={{ paddingHorizontal: 14, paddingVertical: 9, borderRadius: 10, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: primary ? theme.colors.accent : theme.colors.surface1, opacity: disabled ? 0.5 : 1 }}>
      <Text style={{ color: primary ? theme.colors.accentForeground : theme.colors.foreground }}>{label}</Text>
    </Pressable>
  );

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, padding: 10, alignItems: "center" }}>
        <Btn label={busy ? "Saving…" : dirty ? "Save •" : "Save"} primary onPress={() => void save()} disabled={busy || !dirty} />
        <Btn label="⬇ Download" onPress={() => void open({ path: file.path, mode: "download" })} />
        <Btn label="Files…" onPress={() => void open({ path: file.path, mode: "browse" })} />
        <Btn label="Reload" onPress={load} disabled={dirty} />
      </View>
      {error ? <Text style={{ color: theme.colors.statusDanger, padding: 12 }}>{error}</Text> : null}
      <TextInput
        multiline
        value={text ?? ""}
        onChangeText={setText}
        editable={text !== null}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        style={{ flex: 1, padding: 12, color: theme.colors.foreground, fontFamily: "monospace", fontSize: 14, textAlignVertical: "top" }}
      />
    </View>
  );
}

export default function contribute(client: PluginClientContext) {
  const cleanups = [
    client.addSidebarFooterItem({ id: "files", title: "Files", Component: FilesSidebarItem }),
    client.addCommandCenterItem({
      id: "open-files",
      title: "Files: download, upload, edit (open file manager)",
      icon: "FolderOpen",
      keywords: ["files", "download", "upload", "edit", "скачать", "загрузить", "файлы", "менеджер"],
      context: "workspace",
      onSelect: async ({ workspace }) => {
        const { url } = await client.rpc(filesLinkRpc, { workspaceId: workspace.id, mode: "browse" });
        await openExternalUrl(url);
      },
    }),
    client.addFilePanel({
      id: "text-editor",
      title: "Edit and download",
      icon: "FilePen",
      files: { extensions: TEXT_EXTENSIONS, filenames: TEXT_FILENAMES },
      Component: FilePanel,
    }),
  ];
  return () => { for (const cleanup of cleanups) cleanup(); };
}
