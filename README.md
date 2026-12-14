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

## 一键安装（macOS，推荐）

```bash
curl -fsSL https://raw.githubusercontent.com/WarholYuan/ceo-brain-remote/main/install.sh | bash
```

自动完成：检查 Node/Codex → 初始化 `~/CEO外脑/` 最小底座 → 自动生成 32 位随机访问口令 `.env` → 配置 `launchd` 开机自启并健康体检。

## 手动快速启动

```bash
CEO_WORKSPACE=~/CEO外脑 PORT=3000 node server.js
```

可选环境变量：
- `CEO_WORKSPACE`：外脑工作区目录（默认自动检测 `~/CEO外脑`）
- `PORT` / `HOST`：监听端口与地址（默认 `0.0.0.0:3000`）
- `REMOTE_TOKEN`：可选访问口令（留空为免密局域网/内网模式；暴露公网时强烈建议配置）
- `CODEX_BIN`：Codex 可执行文件路径（默认 `codex`）

## 注册制看板（零改源码，热更新）

看板自动扫描工作区下的 `scripts/boards/` 与 `boards/` 目录，放入以下任意格式文件即自动注册上线（无需重启服务，点击看板「刷新」立即生效）：

1. **静态/定时生成的 `.json`（推荐，0ms 读取）**
2. **动态脚本 `.js` / `.cjs` / `.py` / `.sh`（stdout 输出 JSON，内置 5s 超时与 15s 缓存）**

示例 `scripts/boards/sales-daily.json`：

```json
{
  "id": "sales-daily",
  "order": 5,
  "icon": "briefcase",
  "title": "经营日报",
  "subtitle": "昨日订单与客单",
  "value": "221单",
  "tone": "good",
  "kpi": { "label": "昨日订单", "value": "221", "sub": "客单 ¥47.7", "tone": "good" },
  "sync": { "name": "经营同步", "statusText": "今日 09:00", "tone": "good" },
  "items": [
    {
      "title": "主推品出单 180 单",
      "meta": "ROI 3.2",
      "detail": "点击右侧按钮可直接让外脑深挖分析",
      "prompt": "帮我分析昨日主推品的出单和投流数据"
    }
  ]
}
```

- 同名 `id` 可直接覆盖内置看板（`pending` / `matters` / `wechat` / `inbox`）；
- 写入 `"disabled": true` 可隐藏对应内置看板。

## 内置 7 个独立 CEO Skill（`install.sh` 自动部署）

运行 `install.sh` 时会自动同步到 `<CEO_WORKSPACE>/.agents/skills/` 与 `~/.codex/skills/`：

| Skill | 职责 | 配套脚本 / 联动 |
| --- | --- | --- |
| `ceo-brain-guide` | 老板从 0 到 1 六阶段搭建引导、四步隐性判断采集法与零打字拍板 | `references/stages-guide.md`, `templates.md` |
| `ceo-write-chat` | 微信与口语去 AI 味代写（先查历史熟度、短气泡、禁客服/顾问腔） | `scripts/check_chat_tone.py` |
| `ceo-write-plain` | 书面文档、方案与纪要去 AI Slop（禁抽象黑话与翻案腔、核对事实与四态） | `scripts/check_slop.py` |
| `ceo-wx-promises` | 个人承诺防漏与委派追责（三档销账红线） | `scripts/scan_promises.py` ↔ 看板 `01-promises` |
| `ceo-wx-leads` | 问价未成交与死数据捞单（四池分层 + 单客严格隔离） | `scripts/scan_leads.py` ↔ 看板 `02-leads-recovery` |
| `ceo-wx-dossier` | 会前单人底牌卡与商务背调（全量不抽样 + 四层侧写 + 4 栏底牌） | `scripts/scan_vip.py` ↔ 看板 `03-vip-dossier` |
| `ceo-wx-radar` | 免打扰大群风险盯盘与付费需求雷达（命中拉前后 20 条上下文） | `scripts/scan_radar.py` ↔ 看板 `04-group-radar` |
