#!/bin/zsh
set -e
cd "${0:A:h}"

CODEX_NODE="/Users/podmarev/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node"
CODEX_MODULES="/Users/podmarev/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright"
CODEX_PNPM="/Users/podmarev/.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/fallback/pnpm"
NODE_BIN="$(command -v node || true)"
[[ -z "$NODE_BIN" && -x "$CODEX_NODE" ]] && NODE_BIN="$CODEX_NODE"

if [[ -z "$NODE_BIN" ]]; then
  echo "Не найден Node.js. Установите Node.js 20+ с https://nodejs.org/"
  exit 1
fi

if [[ ! -d node_modules/playwright && ! -d "$CODEX_MODULES" ]]; then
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

"$NODE_BIN" export-express.mjs "$@"
