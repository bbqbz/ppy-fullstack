#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .dev apps/web/public deployments

if [[ ! -d node_modules ]]; then
  npm install
fi

if [[ -f .dev/pids ]]; then
  while read -r pid; do
    kill "$pid" 2>/dev/null || true
  done < .dev/pids
  rm -f .dev/pids
fi
: > .dev/pids

cleanup() {
  if [[ -f .dev/pids ]]; then
    while read -r pid; do
      kill "$pid" 2>/dev/null || true
    done < .dev/pids
  fi
}
trap cleanup EXIT INT TERM

start() {
  local name="$1"
  shift
  "$@" > ".dev/${name}.log" 2>&1 &
  echo $! >> .dev/pids
}

wait_rpc() {
  local url="$1"
  for _ in $(seq 1 50); do
    if curl -sf -X POST -H 'content-type: application/json' \
      --data '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' "$url" >/dev/null; then
      return 0
    fi
    sleep 0.2
  done
  echo "RPC 未就绪: $url" >&2
  exit 1
}

GENESIS=$(($(date +%s) - 172800))
start ppy npx tsx chain/src/index.ts --mode mldsa --port 8545 --chain-id 323820 --block-ms 2000 --genesis-time "$GENESIS"
start bsc npx tsx chain/src/index.ts --mode secp --port 8546 --chain-id 97 --block-ms 2000
wait_rpc http://127.0.0.1:8545
wait_rpc http://127.0.0.1:8546
npx tsx scripts/deploy.ts
start relayer npx tsx relayer/src/index.ts
start web npx vite --config apps/web/vite.config.ts --host 127.0.0.1 --port 5173
echo "PPY 已启动: http://127.0.0.1:5173"
tail -n +1 -F .dev/ppy.log .dev/bsc.log .dev/relayer.log .dev/web.log
