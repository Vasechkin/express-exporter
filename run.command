#!/bin/zsh
set -e
cd "${0:A:h}"

NODE_BIN="$(command -v node || true)"
CODEX_RUNTIME_DIR="${CODEX_PRIMARY_RUNTIME_DIR:-${HOME}/.cache/codex-runtimes/codex-primary-runtime/dependencies}"
CODEX_NODE="${CODEX_RUNTIME_DIR}/node/bin/node"
CODEX_PLAYWRIGHT="${CODEX_RUNTIME_DIR}/node/node_modules/playwright"
CODEX_PNPM="${CODEX_RUNTIME_DIR}/bin/fallback/pnpm"
[[ -z "$NODE_BIN" && -x "$CODEX_NODE" ]] && NODE_BIN="$CODEX_NODE"

if [[ -z "$NODE_BIN" ]]; then
  echo "Не найден Node.js. Установите Node.js 20+ с https://nodejs.org/"
  exit 1
fi

if [[ "$1" == "--help" ]]; then
  "$NODE_BIN" export-express.mjs --help
  exit 0
fi

if [[ ! -d node_modules/playwright && ! -d "$CODEX_PLAYWRIGHT" ]]; then
  echo "Первый запуск: устанавливаю компонент управления браузером…"
  if command -v npm >/dev/null; then
    npm install
  elif [[ -x "$CODEX_PNPM" ]]; then
    "$CODEX_PNPM" install
  else
    echo "Не найден npm. Переустановите Node.js с https://nodejs.org/"
    exit 1
  fi
fi

[[ -d "$CODEX_PLAYWRIGHT" ]] && export EXPRESS_EXPORTER_PLAYWRIGHT="$CODEX_PLAYWRIGHT"
"$NODE_BIN" export-express.mjs "$@"
