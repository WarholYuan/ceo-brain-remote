#!/usr/bin/env bash
# ceo-brain-remote 一键安装与启动脚本（macOS Apple Silicon / Intel）
# 用法：
#   curl -fsSL https://raw.githubusercontent.com/WarholYuan/ceo-brain-remote/main/install.sh | bash
# 可选环境变量：
#   CEO_WORKSPACE=~/CEO外脑  PORT=3000  REMOTE_DIR=~/ceo-brain-remote  NO_LAUNCHD=1

set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/WarholYuan/ceo-brain-remote.git}"
REMOTE_DIR="${REMOTE_DIR:-$HOME/ceo-brain-remote}"
CEO_WORKSPACE="${CEO_WORKSPACE:-$HOME/CEO外脑}"
PORT="${PORT:-3000}"
HOST="${HOST:-127.0.0.1}"

echo "=========================================="
echo "  CEO 外脑远程端 (ceo-brain-remote) 一键安装"
echo "=========================================="

# 1. 基础依赖检查
NODE_BIN="$(command -v node || true)"
if [[ -z "$NODE_BIN" && -x /opt/homebrew/bin/node ]]; then
  NODE_BIN="/opt/homebrew/bin/node"
fi
if [[ -z "$NODE_BIN" ]]; then
  echo "[!] 未检测到 Node.js（需要 >= 18）。请先执行：brew install node" >&2
  exit 1
fi
echo "[OK] Node.js: $NODE_BIN ($($NODE_BIN -v))"

if command -v codex >/dev/null 2>&1; then
  echo "[OK] Codex CLI: $(codex --version 2>&1 || true)"
else
  echo "[!] 提醒：尚未安装 codex CLI，安装完网页端后请运行：npm i -g @openai/codex && codex login"
fi

# 2. 拉取或更新仓库
if [[ -d "$REMOTE_DIR/.git" ]]; then
  echo "[*] 更新已有目录：$REMOTE_DIR"
  git -C "$REMOTE_DIR" pull --ff-only origin main || true
else
  echo "[*] 克隆仓库至：$REMOTE_DIR"
  git clone --depth 1 "$REPO_URL" "$REMOTE_DIR"
fi

# 3. 初始化外脑工作区最小底座（不覆盖已有文件）
mkdir -p "$CEO_WORKSPACE/scripts/boards" "$CEO_WORKSPACE/收发室" "$CEO_WORKSPACE/全局" "$CEO_WORKSPACE/工作"
# 同步内置注册制微信看板插件（不覆盖用户已自定义修改的同名文件）
if [[ -d "$REMOTE_DIR/examples/boards" ]]; then
  for bf in "$REMOTE_DIR"/examples/boards/*.py; do
    [[ -f "$bf" ]] || continue
    bname="$(basename "$bf")"
    if [[ ! -f "$CEO_WORKSPACE/scripts/boards/$bname" ]]; then
      cp "$bf" "$CEO_WORKSPACE/scripts/boards/$bname"
      chmod +x "$CEO_WORKSPACE/scripts/boards/$bname"
    fi
  done
  echo "[OK] 已同步注册制看板插件至 $CEO_WORKSPACE/scripts/boards/"
fi
# 同步去 AI 味 / 去 AI slop + 看板联动 Skill
if [[ -d "$REMOTE_DIR/examples/skills" ]]; then
  mkdir -p "$CEO_WORKSPACE/.agents/skills" "$HOME/.codex/skills"
  for sdir in "$REMOTE_DIR"/examples/skills/*; do
    [[ -d "$sdir" ]] || continue
    sname="$(basename "$sdir")"
    cp -R "$sdir" "$CEO_WORKSPACE/.agents/skills/"
    cp -R "$sdir" "$HOME/.codex/skills/"
  done
  echo "[OK] 已同步内置 Skill（含去 AI 味 / 去 AI slop）至工作区与 ~/.codex/skills/"
fi
if [[ ! -f "$CEO_WORKSPACE/README.md" ]]; then
  cat > "$CEO_WORKSPACE/README.md" <<'EOF'
# CEO 外脑

这是本人的个人 CEO 外脑工作区，用来持续沉淀真实经营资料、重点事项、决策依据与工作标准。

## 主要入口

- **工作约定与红线**：[AGENTS.md](AGENTS.md)
- **自定义看板目录**：`scripts/boards/`（放入 `.json` / `.py` / `.js` 热更新生效）
EOF
  echo "[OK] 已生成起步版 $CEO_WORKSPACE/README.md"
fi

if [[ ! -f "$CEO_WORKSPACE/AGENTS.md" ]]; then
  cat > "$CEO_WORKSPACE/AGENTS.md" <<'EOF'
# CEO 外脑｜基础工作约定

- 围绕真实经营问题交付，未用到的空目录和空模板一律不提前建。
- 严格区分五类信息：**事实、本人决定、他人说法、AI 建议、未知**；缺信息直说，不编造。
- 产出标清四态：`[AI草稿]`、`[本人改定]`、`[已发待回]`、`[已拿结果]`；外部跟进未见真凭据不销账。
- **老板零打字原则**：每次需要本人拍板时，最多给 2–3 个带编号的简短选项（1/2/3），让本人回数字或语音一句话即可推进。
- 对外发消息、付款、审批、删除、改配置前先取得确认；绝不索取或保存明文密码与密钥。
EOF
  echo "[OK] 已生成起步版 $CEO_WORKSPACE/AGENTS.md"
fi

# 4. 生成 .env（首次自动生成强随机访问口令）
ENV_FILE="$REMOTE_DIR/.env"
if [[ ! -f "$ENV_FILE" ]]; then
  TOKEN="$(openssl rand -hex 16)"
  cat > "$ENV_FILE" <<EOF
CEO_WORKSPACE=${CEO_WORKSPACE}
HOST=${HOST}
PORT=${PORT}
REMOTE_TOKEN=${TOKEN}
EOF
  chmod 600 "$ENV_FILE"
  echo "[OK] 已生成访问配置：${ENV_FILE}（已自动生成 32 位随机口令）"
else
  TOKEN="$(grep '^REMOTE_TOKEN=' "$ENV_FILE" | head -n 1 | cut -d= -f2- || true)"
  echo "[OK] 保留已有配置：$ENV_FILE"
fi

# 5. 安装 macOS launchd 开机自启（可设 NO_LAUNCHD=1 跳过）
if [[ "$(uname -s)" == "Darwin" && "${NO_LAUNCHD:-0}" != "1" ]]; then
  PLIST="$HOME/Library/LaunchAgents/com.ceobrain.remote.plist"
  mkdir -p "$HOME/Library/LaunchAgents"
  cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.ceobrain.remote</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/zsh</string>
    <string>-lc</string>
    <string>export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:\$PATH"; set -a; source "${ENV_FILE}"; set +a; exec "${NODE_BIN}" "${REMOTE_DIR}/server.js"</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>/tmp/ceo-brain-remote.log</string>
  <key>StandardErrorPath</key>
  <string>/tmp/ceo-brain-remote.err.log</string>
</dict>
</plist>
EOF
  launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
  sleep 2
  if curl -fsS "http://127.0.0.1:${PORT}/api/ping?token=${TOKEN}" >/dev/null 2>&1; then
    echo "[OK] 后台服务已启动并通过健康检查！"
  else
    echo "[!] 服务正在启动中，请稍后查看 /tmp/ceo-brain-remote.err.log"
  fi
fi

LAN_IP="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || echo '127.0.0.1')"
echo ""
echo "=========================================="
echo "  安装完成！验收与手机访问信息："
echo "  工作区目录：${CEO_WORKSPACE}"
echo "  本机地址：  http://127.0.0.1:${PORT}/?token=${TOKEN}"
echo "  局域网地址：http://${LAN_IP}:${PORT}/?token=${TOKEN}"
echo "  配置文件：  ${ENV_FILE}"
echo "  提示：公网访问请配合客户云服务器 Caddy HTTPS + 反向 SSH 隧道。"
echo "=========================================="
