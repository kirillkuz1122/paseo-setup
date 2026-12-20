Server Monitor tracks live Linux host metrics, site security threats, and sends Paseo push alerts when suspicious activity is detected.

How it works

The server side polls Qubite SQLite security tables (`site_visits`, `audit_log`, `auth_challenges`, `proxy_events`, `ip_blocklist`), active TCP connections via `ss`, and SSH logins via `last` every 10 seconds, alongside CPU, RAM, disk, and process metrics. When a suspicious burst, exploit path probe, scanner user-agent, socket flood, or new SSH login is detected, it dispatches an Expo push notification to the active tokens stored in `~/.paseo/push-tokens.json` (the same delivery channel used by Paseo itself) and broadcasts an in-app alert to open Paseo clients.

Capabilities

- Live CPU, memory, disk, and top process monitoring plus a Paseo usage source.
- Automatic detection of exploit/scanner paths, `/auth` bursts, high-rate IP floods, auth challenge abuse, socket floods, and new SSH logins.
- Mobile push notifications through Paseo's registered Expo push tokens with per-IP cooldowns.
- One-tap IP blocking and unblocking directly in Qubite's `ip_blocklist`, a test push trigger, and one-tap security check agent launch.
- Antigravity `/usage` launcher and `update_steps` timeline checklist renderer.

Limits

Runs under the Paseo daemon user and reads files accessible to that user (`~/.paseo/push-tokens.json`, `~/.paseo/server-id`, Qubite's SQLite runtime database, `ss`, and `wtmp`). System-only journals such as Caddy or `qubite-serve` logs are not accessible without elevated group permissions.
