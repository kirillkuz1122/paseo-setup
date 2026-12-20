#!/usr/bin/env bash
set -euo pipefail

# Безопасный установщик набора плагинов и конфигурации Paseo.
# По умолчанию НЕ перезаписывает ~/.paseo/config.json и НЕ ставит отключённые плагины.
#
# Использование:
#   ./scripts/install.sh --dry-run          # только показать команды
#   ./scripts/install.sh                    # скопировать плагины, скрипты, systemd-юниты и поставить активные сторонние плагины
#   ./scripts/install.sh --with-optional    # дополнительно скопировать и установить опциональные плагины
#   ./scripts/install.sh --skip-npm         # скопировать файлы, не запускать npm install и paseo plugin install

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DRY_RUN=0
WITH_OPTIONAL=0
SKIP_NPM=0

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --with-optional) WITH_OPTIONAL=1 ;;
    --skip-npm) SKIP_NPM=1 ;;
    -h|--help)
      sed -n '3,11p' "$0"
      exit 0
      ;;
    *)
      echo "Неизвестный флаг: $arg" >&2
      exit 1
      ;;
  esac
done

run() {
  if [ "$DRY_RUN" -eq 1 ]; then
    printf '[dry-run]'
    printf ' %q' "$@"
    printf '\n'
  else
    "$@"
  fi
}

echo "==> Проверка зависимостей"
for cmd in git node npm python3; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "ОШИБКА: не найден $cmd" >&2
    exit 1
  fi
done
if [ "$SKIP_NPM" -eq 0 ] && ! command -v paseo >/dev/null 2>&1; then
  echo "ОШИБКА: не найден CLI paseo (установите: npm i -g @getpaseo/cli)" >&2
  exit 1
fi

PLUGINS_DIR="$HOME/plugins"
LOCAL_BIN="$HOME/.local/bin"
SYSTEMD_USER="$HOME/.config/systemd/user"

ACTIVE_LOCAL=(
  auto-continue
  ds-free-context
  ds-free-tools
  friday-audit
  friday-audit-paseo
  live-browser
  my-pc
  server-monitor
  session-transfer
  smart-dictation
)
OPTIONAL_LOCAL=(
  paseo-files
  work-timer
)

copy_plugin() {
  local name="$1"
  local src="$REPO_ROOT/plugins/$name"
  local dst="$PLUGINS_DIR/$name"
  [ -d "$src" ] || { echo "Пропуск (нет папки): $src"; return 0; }
  run mkdir -p "$PLUGINS_DIR"
  if [ -d "$dst" ]; then
    echo "Уже существует: $dst (пропускаю копирование, чтобы не затереть локальные правки)"
  else
    run cp -a "$src" "$dst"
  fi
  if [ "$SKIP_NPM" -eq 0 ] && [ -f "$dst/package.json" ] && [ ! -d "$dst/node_modules" ]; then
    if [ -f "$dst/package-lock.json" ]; then
      run npm --prefix "$dst" ci --no-audit --no-fund
    else
      run npm --prefix "$dst" install --no-audit --no-fund
    fi
  fi
}

echo "==> Копирование собственных плагинов в $PLUGINS_DIR"
for name in "${ACTIVE_LOCAL[@]}"; do
  copy_plugin "$name"
done
if [ "$WITH_OPTIONAL" -eq 1 ]; then
  for name in "${OPTIONAL_LOCAL[@]}"; do
    copy_plugin "$name"
  done
fi

echo "==> Установка вспомогательных скриптов в $LOCAL_BIN"
run mkdir -p "$LOCAL_BIN"
for pair in "paseo-idle-unload.py:paseo-idle-unload.py" "dsh-wrapper:dsh"; do
  src="$REPO_ROOT/scripts/${pair%%:*}"
  dst="$LOCAL_BIN/${pair##*:}"
  if [ -e "$dst" ]; then
    echo "Уже существует: $dst (не перезаписываю)"
  else
    run install -m 0755 "$src" "$dst"
  fi
done

echo "==> Копирование systemd user-юнитов в $SYSTEMD_USER"
run mkdir -p "$SYSTEMD_USER/paseo-daemon.service.d"
for unit in paseo-daemon.service paseo-idle-unload.service paseo-idle-unload.timer agents.slice; do
  dst="$SYSTEMD_USER/$unit"
  if [ -e "$dst" ]; then
    echo "Уже существует: $dst (не перезаписываю)"
  else
    run cp "$REPO_ROOT/systemd/$unit" "$dst"
  fi
done
if [ ! -e "$SYSTEMD_USER/paseo-daemon.service.d/oom.conf" ]; then
  run cp "$REPO_ROOT/systemd/paseo-daemon.service.d/oom.conf" "$SYSTEMD_USER/paseo-daemon.service.d/oom.conf"
fi

if [ "$SKIP_NPM" -eq 0 ]; then
  echo "==> Сторонние плагины (реестр / git / npm)"
  run paseo plugin install anh-chu/genui
  run paseo plugin install stevecastaneda/progress
  run paseo plugin install https://github.com/Moyf/paseo-sidechat.git
  run paseo plugin install https://github.com/neunzig-zehn/paseo-annotations.git
  run paseo plugin install kapybara-org/zerosub
  run paseo plugin install paseo-dsh-direct

  if [ ! -d "$PLUGINS_DIR/paseo-doc-viewer" ]; then
    run git clone --branch v0.7.0 --depth 1 https://github.com/nkwib/paseo-doc-viewer.git "$PLUGINS_DIR/paseo-doc-viewer"
    run npm --prefix "$PLUGINS_DIR/paseo-doc-viewer" ci --no-audit --no-fund
  fi
  run paseo plugin install "$PLUGINS_DIR/paseo-doc-viewer"

  echo "==> Патч для paseo-dsh-direct (чтение только 8 последних подагентов)"
  run python3 "$REPO_ROOT/scripts/patch-paseo-dsh-direct.py"

  echo "==> Подключение локальных плагинов в Paseo"
  for name in auto-continue ds-free-tools live-browser my-pc server-monitor session-transfer smart-dictation; do
    run paseo plugin install "$PLUGINS_DIR/$name"
  done
  run paseo plugin install "$PLUGINS_DIR/friday-audit-paseo"

  if [ "$WITH_OPTIONAL" -eq 1 ]; then
    run paseo plugin install "$PLUGINS_DIR/paseo-files"
    run paseo plugin install "$PLUGINS_DIR/work-timer"
  fi

  if [ -d "$HOME/projects/artel/panel" ]; then
    run paseo plugin install "$HOME/projects/artel/panel"
  else
    echo "Заметка: ~/projects/artel/panel не найден — если нужна Артель, клонируйте её отдельно и выполните: paseo plugin install ~/projects/artel/panel"
  fi
fi

echo
echo "Готово! Что осталось сделать вручную (или с помощью агента по AGENT_SETUP.md):"
echo "  1. Перенести нужные профили и features.dictation из config/config.example.json в ~/.paseo/config.json (НЕ затирать существующий auth!)."
echo "  2. Если нужен ds-free: установить ~/services/ds-free (127.0.0.1:4000 и sidecar 127.0.0.1:4011)."
echo "  3. Активировать systemd-таймер (по желанию): systemctl --user daemon-reload && systemctl --user enable --now paseo-daemon.service paseo-idle-unload.timer"
echo "  4. Для logrotate (требует sudo): подставить своего пользователя в systemd/logrotate-agents и скопировать в /etc/logrotate.d/agents."
echo "  5. Проверить: paseo plugin ls"
