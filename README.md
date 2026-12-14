# CEO Brain Remote (`ceo-brain-remote`)

极速、零外部依赖、Apple Crisp Monochrome 风格的 **Codex `app-server` 手机/桌面远程 Web PWA**，专为「CEO 外脑」本地工作区打造。

## 核心特性

- **极速启动与极低传输**：纯 Node.js 原生模块（0 `node_modules`、0 构建），前端单页预压缩后仅 **~7 KB gzip**，启动即后台预热 `codex app-server` 与最新会话，首屏毫秒级打开。
- **SSE 实时流式推送**：通过 `/api/events` 直推 Codex 思考过程、工具执行与回答增量，取代轮询风暴，断线自动重连；子进程异常自动 600ms 守护重启。
- **Apple 原生老板端界面**：
  - 极简浅/深色切换、思考过程折叠、大圆角底部输入框、快捷指令菜单；
  - 内置 **CEO 看板页**（3 KPI 卡 + 待确认/重点事项/微信通道/收发室分组白卡 + 一键「问外脑」+ 同步状态巡检）；
  - 内置 **工作区文件浏览器**，手机随时查阅 Markdown 文档。
- **纯 SSH 极简部署**：复制 4 个文件到目标 Mac，`node server.js` 即可运行，配合反向 SSH 隧道 + Caddy/Nginx 即可 4G/5G 外网 HTTPS + iOS PWA 使用。

## 快速启动

```bash
CEO_WORKSPACE=~/CEO外脑 PORT=3000 node server.js
```

可选环境变量：
- `CEO_WORKSPACE`：外脑工作区目录（默认自动检测 `~/CEO外脑`）
- `PORT` / `HOST`：监听端口与地址（默认 `0.0.0.0:3000`）
- `REMOTE_TOKEN`：可选访问口令（留空为免密局域网/内网模式；暴露公网时强烈建议配置）
- `CODEX_BIN`：Codex 可执行文件路径（默认 `codex`）
