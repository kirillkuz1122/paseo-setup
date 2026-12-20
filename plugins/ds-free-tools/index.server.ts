import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createDsFreeTools } from "./server/tools";

export default function contribute(server: PluginServerContext) {
  const tools = createDsFreeTools();

  server.addHook("agent.open.before", async ({ request }) => {
    const instructions = [
      "Local ds-free capabilities are available in this Paseo session via MCP tools:",
      "- `ds_free_web_search`: Exa web search (up to 10 results with URLs and text highlights).",
      "- `ds_free_generate_image`: Image generation via GigaChat (`gigachat-image`), saves a JPEG file to disk and returns its path (~50-75s).",
      "- `ds_free_transcribe_audio`: Speech-to-text transcription for local audio files via GigaChat ASR.",
      "- `ds_free_read_file`: Offload reading large files (>400 lines), logs, or specs to unlimited local DeepSeek; returns exact L<start>-L<end> ranges and snippets (always read cited lines directly before editing).",
      "- `ds_free_scan_files`: Parallel DeepSeek Map-Reduce scan across candidate files (supports paths, glob, grep pre-filter).",
      "- `ds_free_index_project` / `ds_free_ask_project`: Cached incremental File Cards project index + live-verified cross-file Q&A.",
    ].join("\n");

    return {
      ...request,
      tools: [...request.tools, ...tools],
      appendSystemPrompt: [...(request.appendSystemPrompt ?? []), instructions],
    };
  });

  return () => {};
}
