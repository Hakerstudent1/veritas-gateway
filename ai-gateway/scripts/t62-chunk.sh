#!/bin/bash
# t62-chunk.sh <start> <count> — self-contained: boots the gateway, runs a
# benchmark slice, tears down. Designed for sandbox process-reaping.
set -u
cd /home/z/my-project/ai-gateway
pkill -f "tsx src/server.ts" 2>/dev/null
sleep 1
nohup npx tsx src/server.ts > /tmp/veritas-boot.log 2>&1 &
SERVER_PID=$!
# wait for health (max 30s)
for i in $(seq 1 30); do
  if curl -s -m 2 http://127.0.0.1:3000/health | grep -q '"status":"ok"'; then break; fi
  sleep 1
done
if ! curl -s -m 2 http://127.0.0.1:3000/health | grep -q '"status":"ok"'; then
  echo "SERVER FAILED TO BOOT:"; cat /tmp/veritas-boot.log | tail -10
  kill $SERVER_PID 2>/dev/null
  exit 1
fi
echo "server up (pid $SERVER_PID)"
npx tsx scripts/t62-v32-bench.ts "$1" "$2"
RC=$?
kill $SERVER_PID 2>/dev/null
exit $RC
