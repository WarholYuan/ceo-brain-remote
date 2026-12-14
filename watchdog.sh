#!/usr/bin/env bash
# 0 Token 自愈哨兵：检查 ceo-brain-remote 与反向隧道健康状态，异常自动拉起
# 可由 launchd 每 5 分钟触发一次（纯本地 0 Token）

set -euo pipefail

REMOTE_DIR="${REMOTE_DIR:-$HOME/ceo-brain-remote}"
ENV_FILE="$REMOTE_DIR/.env"
PORT="3000"
TOKEN=""

if [[ -f "$ENV_FILE" ]]; then
  PORT="$(grep '^PORT=' "$ENV_FILE" | head -n 1 | cut -d= -f2- || echo 3000)"
  TOKEN="$(grep '^REMOTE_TOKEN=' "$ENV_FILE" | head -n 1 | cut -d= -f2- || true)"
fi

if ! curl -fsS -m 4 "http://127.0.0.1:${PORT}/api/ping?token=${TOKEN}" >/dev/null 2>&1; then
  PLIST="$HOME/Library/LaunchAgents/com.ceobrain.remote.plist"
  if [[ -f "$PLIST" ]]; then
    launchctl kickstart -k "gui/$(id -u)/com.ceobrain.remote" 2>/dev/null || \
      launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null || true
    echo "[$(date '+%F %T')] restarted com.ceobrain.remote"
  fi
fi
