# AGENT_SETUP.md — инструкция для ИИ-агента

Если пользователь дал тебе ссылку на этот репозиторий и попросил «настроить Paseo так же», действуй строго по шагам ниже.

## 0. Правила безопасности (обязательно)
- **Не перезаписывай** существующий `~/.paseo/config.json` целиком — в нём хранится `daemon.auth` и ключи пользователя. Вноси изменения точечно (или сначала сделай бэкап `config.json.bak`).
- **Не коммить и не выводи в чат** токены, пароли, `daemon-keypair.json`, `local-credential`, `files-token`, `sidecar.key`, `master.key`.
- **Перед** правками `/etc/logrotate.d/agents` (`sudo`), открытием портов наружу или включением удалённого доступа (`paseo-files` на `0.0.0.0`) — **остановись и спроси пользователя**.
- Сначала проверь, что уже установлено на машине: некоторые плагины зависят от `ds-free`, `dsh`, `hermes`, `ssh mypc` или установленных CLI (`claude`, `codex`, `agy`, `opencode`, `pi`).

## 1. Проверка окружения
Выполни:
```bash
node --version          # требуется Node 22+ (для dsh отдельно Node 24+, если используется)
python3 --version       # Python 3.11+
command -v git npm paseo || true
ls -la ~/.paseo/ 2>/dev/null || true
```
Если `paseo` не установлен — установи CLI (`npm i -g @getpaseo/cli`) и при необходимости сделай симлинк в `~/.local/bin/paseo`.

## 2. Спроси пользователя одним блоком (только нужное)
Уточни:
1. Нужны ли плагины, завязанные на `ds-free` (`ds-free-tools`, `ds-free-context`, `smart-dictation`, `session-transfer`, `friday-audit`, STT-диктовка)? Если `ds-free` нет — ставь их только после установки `ds-free`.
2. Нужен ли `my-pc` (требует настроенного SSH-алиаса `mypc` к домашнему ПК)?
3. Нужны ли опциональные отключённые плагины (`paseo-files`, `work-timer`, `better-paseo`, `skills`, `switch-provider`, `git-tree`)?
4. Включать ли `systemd --user` автозапуск (`paseo-daemon.service`), автовыгрузку неактивных чатов (`paseo-idle-unload.timer`) и лимит памяти `agents.slice`?

## 3. Пробный прогон и установка файлов
```bash
cd ~/projects/paseo-setup
./scripts/install.sh --dry-run
./scripts/install.sh            # добавь --with-optional если пользователь попросил
```
Что сделает скрипт:
- скопирует собственные плагины из `plugins/` в `~/plugins/` (не затирает существующие папки);
- выполнит `npm ci` / `npm install` внутри каждого скопированного плагина с `package.json`;
- положит `paseo-idle-unload.py` и `dsh` (обёртку с `agents.slice`) в `~/.local/bin/`;
- скопирует user-юниты systemd в `~/.config/systemd/user/`;
- установит сторонние плагины из `config/plugin-sources.json` (`genui`, `progress`, `paseo-sidechat`, `annotations`, `zerosub`, `paseo-dsh-direct`, `paseo-doc-viewer @ v0.7.0`);
- применит патч `scripts/patch-paseo-dsh-direct.py` (без него старые чаты с сотнями подагентов Артели не открываются по таймауту 30с);
- подключит локальные плагины в Paseo через `paseo plugin install`.

> **Важно про `node_modules`:** в оригинальной среде часть лёгких плагинов (`ds-free-tools`, `friday-audit-paseo`, `my-pc`, `session-transfer`) использовала симлинк на `node_modules` другого плагина ради экономии диска. Скрипт `install.sh` ставит зависимости нормально через `npm install` / `npm ci`. Если диска мало, можно сначала проверить `package.json` и расшарить совместимые `node_modules`.

## 4. Настройка `~/.paseo/config.json`
Сравни текущий `~/.paseo/config.json` с `config/config.example.json`:
- Перенеси нужные `daemon.terminalProfiles` и `daemon.agentProfiles` (только для тех CLI/провайдеров, которые реально авторизованы у пользователя).
- Для DeepSeek через `dsh-pi` обязательно оставляй `"thinkingOptionId": "max"` и модель `"ds-free/deepseek-v4.1-flash"`.
- Секцию `daemon.auth` **сохрани существующую** (если конфига ещё нет — дай `paseo` сгенерировать её сам при первом запуске).
- Секцию `features.dictation` включай, только если настроен совместимый OpenAI Whisper endpoint (например, локальный sidecar `ds-free` на `http://127.0.0.1:4011/v1`; `apiKey` пользователь берёт из своего `sidecar.key` или env).
- Подробнее про выбор моделей: `config/profiles-matrix.md`.

## 5. Переменные окружения для опциональных функций
Все жёсткие пути вынесены в env:
- `DS_FREE_DIR` (по умолчанию `~/services/ds-free`)
- `DS_FREE_BASE_URL` (по умолчанию `http://127.0.0.1:4000`)
- `DS_FREE_SIDECAR_URL` (по умолчанию `http://127.0.0.1:4011`)
- `DS_FREE_IMAGES_DIR` (по умолчанию `~/ds-free-images`)
- `SITE_SECURITY_DB_PATH` (для `server-monitor`; если пусто — модуль просто пропускает проверку БД сайта)
- `PASEO_FILES_PUBLIC_URL` (для `paseo-files`; по умолчанию `http://127.0.0.1:9420`, наружу выставлять только через reverse proxy с авторизацией)
- `FRIDAY_AUDIT_URL` / `FRIDAY_AUDIT_BIN` / `HERMES_BIN` (для `friday-audit`)
- `PASEO_BIN` (для `paseo-idle-unload.py`)

## 6. Включение systemd и защита от зависаний
После подтверждения пользователя:
```bash
systemctl --user daemon-reload
systemctl --user enable --now paseo-daemon.service
systemctl --user enable --now paseo-idle-unload.timer
# Проверить agents.slice (используется обёрткой ~/.local/bin/dsh):
systemctl --user cat agents.slice
```
Если пользователь подтвердил ротацию логов через `sudo`:
```bash
sed "s/<USER>/$USER/g" systemd/logrotate-agents | sudo tee /etc/logrotate.d/agents >/dev/null
```

## 7. Пост-установочные шаги для зависимых плагинов
- **Панель Артели (`artel`):** если установлен проект `artel` в `~/projects/artel`, выполни `paseo plugin install ~/projects/artel/panel`.
- **MCP `ds-context` и `hermes-hub`:** добавь в конфиги нужных CLI (`claude`, `codex`, `agy`) stdio-серверы:
  - `~/plugins/ds-free-context/bin/ds-context-mcp`
  - `~/plugins/ds-free-context/bin/hermes-hub-mcp`
- **Патч после каждого обновления `paseo-dsh-direct`:**
  ```bash
  python3 ~/projects/paseo-setup/scripts/patch-paseo-dsh-direct.py
  paseo plugin reload paseo-dsh-direct
  ```
- **Live Browser:** проверь `~/plugins/live-browser/bin/live-browser --help`.
- **Paseo Progress:** проверь, что `paseo-progress --help` доступен (иначе выполни установщик из самого плагина `progress`).

## 8. Финальная проверка
```bash
systemctl --user is-active paseo-daemon.service
paseo plugin ls
paseo plugin logs auto-continue | tail -n 10 || true
paseo-progress show || true
```
Убедись, что:
1. В `paseo plugin ls` все нужные плагины активны и без ошибок.
2. Отключённые плагины не нагружают память.
3. При перезапуске `paseo-daemon.service` плагины поднимаются заново.
4. Ни один секрет не попал в чат или в git.
