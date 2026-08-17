#!/bin/zsh
set -e
cd "${0:A:h}"

NODE_BIN="$(command -v node || true)"

if [[ -z "$NODE_BIN" ]]; then
  echo "Не найден Node.js. Установите Node.js 20+ с https://nodejs.org/"
  exit 1
fi

if [[ "$1" == "--help" ]]; then
  "$NODE_BIN" export-express.mjs --help
  exit 0
fi

if [[ ! -d node_modules/playwright ]]; then
  echo "Первый запуск: устанавливаю компонент управления браузером…"
  if command -v npm >/dev/null; then
    npm install
  else
    echo "Не найден npm. Переустановите Node.js с https://nodejs.org/"
    exit 1
  fi
fi

"$NODE_BIN" export-express.mjs "$@"
