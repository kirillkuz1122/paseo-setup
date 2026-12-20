# Live Browser

Interactive server-side browser plugin for Paseo.

When an agent opens a website, Live Browser launches a persistent Chromium session on the daemon host, streams live viewport frames into Paseo's Live Browser panel, and reveals a dynamic header button and composer pill only while a browser session is active.

## Capabilities

- Live viewport streaming inside Paseo (Web, Electron, iOS, and Android).
- Direct click/tap interaction on websites from the Paseo panel.
- Instant takeover ("Перехватить" / "Вернуть агенту") and agent-requested login handoff (`takeover`) so credentials and 2FA stay in the persistent browser profile instead of chat history.
- Works both via Paseo native agent tools (`live_browser_*`) and via `bin/live-browser` over a local bearer-authenticated HTTP bridge.

## Profiles

Use **Main** and **Cloud** in the Live Browser panel to switch profiles. Switching closes the current browser window and opens a blank tab in the chosen profile with manual control. Each profile keeps its own cookies and site data. Browser tools use the selected profile until the plugin is reloaded, when it starts with **Main** again.

- **Main** uses the existing profile directory, by default `~/.paseo/live-browser-profile`. The profile directory setting applies to Main.
- **Cloud** uses `~/.paseo/live-browser-profile-cloud`.

## Requirements and limits

- Paseo `>=0.17.6` on Linux/macOS/Windows daemon hosts.
- Uses system Chrome/Chromium or Playwright's cached Chromium binary in `~/.cache/ms-playwright`.
- Client UI streams JPEG frames via CDP screencast and sends pointer/keyboard events via RPC; it is designed for interactive web tasks and account sign-in rather than 60 FPS video playback.
