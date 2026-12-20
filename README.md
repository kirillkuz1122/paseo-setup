# Paseo Setup: плагины, конфиг и инструкция для агентов

Полный обезличенный снимок настройки **Paseo** (`0.20.3`, Node `v22.24.0`): все собственные плагины, список сторонних плагинов с точными источниками и версиями, systemd-юниты защиты от зависаний, патч `paseo-dsh-direct`, шаблон `config.json` и готовый плейбук для ИИ-агента.

> **Для ИИ-агента другого человека:** сразу открывай [AGENT_SETUP.md](AGENT_SETUP.md) — там пошаговый чек-лист с проверками и границами безопасности.

## Что внутри

| Путь | Содержимое |
| --- | --- |
| `AGENT_SETUP.md` | Пошаговая инструкция для агента: как развернуть всё «как здесь» без потери данных и секретов |
| `config/config.example.json` | Шаблон `~/.paseo/config.json` (5 терминальных профилей, 13 профилей агентов, плагины, STT-диктовка) |
| `config/plugin-sources.json` | Точный реестр сторонних плагинов (registry / git / npm + версии) и связанных локальных репо |
| `config/profiles-matrix.md` | Матрица выбора моделей и профилей |
| `scripts/install.sh` | Идемпотентный установщик (`--dry-run`, `--with-optional`, `--skip-npm`) |
| `scripts/paseo-idle-unload.py` | Автовыгрузка и архивация `idle`-агентов старше 48 часов |
| `scripts/dsh-wrapper` | Обёртка `~/.local/bin/dsh`, ограничивающая `dsh`/Артель группой `agents.slice` |
| `scripts/patch-paseo-dsh-direct.py` | Патч для `paseo-dsh-direct`: читает последние 8 подагентов при открытии старых чатов |
| `systemd/` | `paseo-daemon.service`, `oom.conf` (`OOMPolicy=continue`), `paseo-idle-unload.{service,timer}`, `agents.slice`, шаблон `logrotate-agents` |
| `plugins/` | 12 собственных плагинов и утилит (без `node_modules` и секретов) |

## Собственные плагины (`plugins/`)

| Папка | Включён по умолчанию | Что делает | Зависимости |
| --- | --- | --- | --- |
| `auto-continue` | да | Кнопка автопродолжения чата при rate/usage limit | нет |
| `live-browser` | да | Интерактивный браузер внутри Paseo + CLI `bin/live-browser` | Chromium/Playwright (при необходимости) |
| `server-monitor` | да | Монитор ресурсов сервера и безопасности (БД сайта через `SITE_SECURITY_DB_PATH`) | опционально SQLite |
| `session-transfer` | да | Перенос чата между Antigravity, Codex, Claude и DeepSeek | `ds-free` (опционально) |
| `smart-dictation` | да | Умная голосовая диктовка и редактор промптов (GigaChat ASR + DeepSeek) | `ds-free` (`127.0.0.1:4000`, `4011`) |
| `ds-free-tools` | да | Инструменты Exa-поиска, генерации картинок и ASR внутри агентов | `ds-free` + `ds-free-context` |
| `ds-free-context` | утилита/MCP | MCP-серверы и CLI (`ds-context-mcp`, `ds-context-cli`, `ds-media-mcp`, `hermes-hub-mcp`) | Python venv `ds-free` |
| `friday-audit-paseo` | да | Панель еженедельного аудита сервера | `friday-audit`, `ds-free`, Hermes |
| `friday-audit` | бэкенд | Скрипт аудита и веб-корзина улучшений (`127.0.0.1:9127`) | Python venv `ds-free`, Hermes |
| `my-pc` | да | Статус, блокировка, скриншоты и камера ПК через SSH-мост `mypc` | SSH-алиас `mypc` |
| `paseo-files` | нет (опционально) | Файловый менеджер рабочих папок (`127.0.0.1:9420` по умолчанию) | токен в `~/.paseo/files-token` |
| `work-timer` | нет (опционально) | Учёт времени по пространствам/клиентам | нет |

## Сторонние плагины (ставятся из первоисточников)

Копии сторонних репозиториев сюда не дублируются — полный список и версии лежат в [config/plugin-sources.json](config/plugin-sources.json):

- **Включены:** `genui` (`anh-chu/genui`), `progress` (`stevecastaneda/progress`), `paseo-sidechat` (`Moyf/paseo-sidechat`), `annotations` (`neunzig-zehn/paseo-annotations`), `zerosub` (`kapybara-org/zerosub`), `paseo-dsh-direct` (npm + наш патч), `paseo-doc-viewer` (`nkwib/paseo-doc-viewer` @ `v0.7.0`).
- **Отключены (для экономии памяти):** `better-paseo`, `skills`, `switch-provider`, `git-tree`.
- **Связанные проекты:** `ds-free` (локальный шлюз DeepSeek/GigaChat) и `artel` (панель `~/projects/artel/panel`).

## Быстрый старт

```bash
git clone <URL_ЭТОГО_РЕПОЗИТОРИЯ> ~/projects/paseo-setup
cd ~/projects/paseo-setup
./scripts/install.sh --dry-run
./scripts/install.sh
```

## Безопасность

Из этого репозитория убраны все секреты, токены, базы `paseo.db`, профили браузера, личные IP, домены, логи и жёстко вшитые домашние пути (`/home/<user>` заменён на `os.homedir()` / `Path.home()` / `$HOME` / `%h`).
