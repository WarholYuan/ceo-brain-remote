'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const scriptCache = new Map(); // filePath -> { data, ts }
const SCRIPT_TTL_MS = 15000;

function readTextSafe(filePath, max = 65536) {
  try {
    if (!fs.existsSync(filePath)) return '';
    return fs.readFileSync(filePath, 'utf8').slice(0, max);
  } catch {
    return '';
  }
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function formatShortTime(val) {
  if (!val) return '';
  const m = String(val).match(/(\d{2}-\d{2})[T ](\d{2}:\d{2})/);
  return m ? `${m[1]} ${m[2]}` : String(val).slice(0, 16);
}

function parsePending(ws) {
  const txt = readTextSafe(path.join(ws, '全局', '待确认.md'));
  if (!txt) return [];
  const items = [];
  let section = '';
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('## ') || line.startsWith('### ')) {
      section = line.replace(/^#+\s*/, '').trim();
      continue;
    }
    if (/^[-*]\s+/.test(line) || /^\d+\.\s+/.test(line)) {
      const clean = line.replace(/^[-*\d.]+\s+/, '').replace(/^\[[ xX]\]\s*/, '').replace(/\*\*/g, '').trim();
      if (clean.length < 4 || /^(已解决|已完成|归档)/.test(section)) continue;
      const urgent = /P0|急|逾期|优先|今天/i.test(clean);
      items.push({
        title: clean.slice(0, 52) + (clean.length > 52 ? '…' : ''),
        meta: section || '待确认',
        detail: clean,
        prompt: `帮我处理并推进这条待确认项：${clean}`,
        tone: urgent ? 'bad' : 'warn'
      });
    }
  }
  return items.slice(0, 20);
}

function parseMatters(ws) {
  const dir = path.join(ws, '工作');
  if (!fs.existsSync(dir)) return [];
  const items = [];
  try {
    for (const name of fs.readdirSync(dir)) {
      if (name.startsWith('.') || name === '归档') continue;
      const full = path.join(dir, name);
      if (!fs.statSync(full).isDirectory()) continue;
      const readmePath = path.join(full, 'README.md');
      const readme = readTextSafe(readmePath, 8192);
      const first = readme.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#') && !l.startsWith('---')) || '点击让外脑汇总当前状态与下一步';
      const st = fs.statSync(fs.existsSync(readmePath) ? readmePath : full);
      const mm = String(st.mtime.getMonth() + 1).padStart(2, '0');
      const dd = String(st.mtime.getDate()).padStart(2, '0');
      const hh = String(st.mtime.getHours()).padStart(2, '0');
      const mi = String(st.mtime.getMinutes()).padStart(2, '0');
      items.push({
        title: name,
        meta: `更新于 ${mm}-${dd} ${hh}:${mi}`,
        detail: first.replace(/\*\*/g, ''),
        prompt: `汇报一下「${name}」这项工作的最新进展、当前卡点和建议下一步。`,
        tone: 'neutral'
      });
    }
  } catch {}
  return items;
}

function parseInbox(ws) {
  const items = [];
  for (const sub of ['收发室', '交付']) {
    const dir = path.join(ws, sub);
    if (!fs.existsSync(dir)) continue;
    try {
      for (const name of fs.readdirSync(dir)) {
        if (name.startsWith('.')) continue;
        const full = path.join(dir, name);
        const st = fs.statSync(full);
        const mm = String(st.mtime.getMonth() + 1).padStart(2, '0');
        const dd = String(st.mtime.getDate()).padStart(2, '0');
        items.push({
          title: name,
          meta: `${sub} · ${mm}-${dd}`,
          detail: `${sub}/${name}`,
          prompt: `帮我看一下 ${sub}/${name} 的内容，给我一个简明摘要和建议。`,
          tone: 'neutral'
        });
      }
    } catch {}
  }
  return items.slice(0, 16);
}

/**
 * 内置默认看板注册项（可被工作区 scripts/boards/<id>.json|.js|.py|.sh 同名覆盖，
 * 或在同名文件里写 { "id": "inbox", "disabled": true } 隐藏）
 */
function getBuiltinBoards(ws) {
  const pending = parsePending(ws);
  const urgentCount = pending.filter((i) => i.tone === 'bad').length;
  const matters = parseMatters(ws);
  const inbox = parseInbox(ws);

  const wxMirror = fs.existsSync(path.join(os.homedir(), '.wechat-cli', 'mirror'));
  const wxState = readJsonSafe(path.join(ws, 'data', '微信', 'state.json'));
  const wxSync = formatShortTime(wxState?.last_sync_at || wxState?.last_run_at || wxState?.updated_at);
  const wxErr = Number(wxState?.consecutive_failures || 0) > 0;

  return [
    {
      id: 'pending',
      order: 10,
      icon: 'check',
      title: '待决事项',
      subtitle: pending.length > 0 ? `${pending.length} 项待拍板 · 全局/待确认.md` : '暂无待拍板事项',
      value: String(pending.length),
      tone: pending.length > 0 ? 'warn' : 'neutral',
      kpi: {
        label: '待决事项',
        value: String(pending.length),
        sub: urgentCount > 0 ? `${urgentCount} 项优先` : '无紧急阻塞',
        tone: pending.length > 0 ? 'warn' : 'good'
      },
      items: pending
    },
    {
      id: 'matters',
      order: 20,
      icon: 'briefcase',
      title: '核心议题',
      subtitle: matters.length > 0 ? matters.slice(0, 2).map((m) => m.title).join(' · ') : '工作/ 暂无进行中议题',
      value: String(matters.length),
      tone: 'neutral',
      kpi: {
        label: '核心议题',
        value: String(matters.length),
        sub: matters[0] ? matters[0].title.slice(0, 9) : '可新建议题',
        tone: 'neutral'
      },
      items: matters
    },
    {
      id: 'wechat',
      order: 30,
      icon: 'chat',
      title: '私域情报',
      subtitle: wxMirror ? (wxSync ? `同步于 ${wxSync} · 随时洞察私聊与群动态` : '已接入，可随时洞察私聊与群动态') : '暂未接入微信同步',
      value: wxMirror ? '在线' : '待接',
      tone: wxErr ? 'bad' : wxMirror ? 'good' : 'neutral',
      kpi: {
        label: '私域情报',
        value: wxMirror ? '在线' : '待接',
        sub: wxSync ? wxSync : wxMirror ? '随时洞察' : '暂未接入',
        tone: wxErr ? 'bad' : wxMirror ? 'good' : 'neutral'
      },
      sync: {
        name: '私域情报源',
        statusText: wxErr ? '同步需核查' : wxSync ? `最新 ${wxSync}` : wxMirror ? '已就绪' : '未接入',
        tone: wxErr ? 'bad' : wxMirror ? 'good' : 'neutral'
      },
      items: [
        {
          title: '今日要讯与未复私聊',
          meta: '一键速览',
          detail: '按轻重缓急呈报今日未复重点私聊及群内 @提醒',
          prompt: '帮我查一下今天微信里还没回复的重点私聊和 @我 的群消息，按轻重缓急列出来。',
          tone: 'neutral'
        },
        {
          title: '核心伙伴履约与跟进',
          meta: '一键速览',
          detail: '核对近 3 日合作方口头约定、推进卡点与待拍板项',
          prompt: '帮我查最近 3 天微信里合作方的最新约定、卡点和需要我拍板的事。',
          tone: 'neutral'
        }
      ]
    },
    {
      id: 'inbox',
      order: 40,
      icon: 'folder',
      title: '案头文牍',
      subtitle: inbox.length > 0 ? `共 ${inbox.length} 份文稿与交付档` : '随时上传合同、纪要或资料至 收发室/',
      value: String(inbox.length),
      tone: 'neutral',
      items: inbox
    }
  ];
}

function loadRegisteredBoardFile(filePath, ws, fresh) {
  const ext = path.extname(filePath).toLowerCase();
  const baseId = path.basename(filePath, ext);

  if (ext === '.json') {
    const data = readJsonSafe(filePath);
    if (!data || typeof data !== 'object') return null;
    return { id: baseId, ...data, _source: filePath };
  }

  const cached = scriptCache.get(filePath);
  if (!fresh && cached && Date.now() - cached.ts < SCRIPT_TTL_MS) {
    return cached.data;
  }

  let result = null;
  try {
    if (ext === '.js' || ext === '.cjs') {
      delete require.cache[require.resolve(filePath)];
      const mod = require(filePath);
      const raw = typeof mod === 'function' ? mod({ workspace: ws }) : mod;
      if (raw && typeof raw === 'object' && typeof raw.then !== 'function') {
        result = { id: baseId, ...raw, _source: filePath };
      }
    } else if (ext === '.py' || ext === '.sh') {
      const bin = ext === '.py' ? 'python3' : 'bash';
      const stdout = execFileSync(bin, [filePath], {
        cwd: ws,
        env: { ...process.env, CEO_WORKSPACE: ws },
        timeout: 5000,
        maxBuffer: 512 * 1024,
        encoding: 'utf8'
      });
      const parsed = JSON.parse(stdout.trim());
      if (parsed && typeof parsed === 'object') {
        result = { id: baseId, ...parsed, _source: filePath };
      }
    }
  } catch (err) {
    result = {
      id: baseId,
      order: 99,
      icon: 'folder',
      title: baseId,
      subtitle: `看板脚本加载失败：${err.message.slice(0, 60)}`,
      value: '异常',
      tone: 'bad',
      items: [],
      _source: filePath
    };
  }

  scriptCache.set(filePath, { data: result, ts: Date.now() });
  return result;
}

function scanRegisteredBoards(ws, fresh = false) {
  const registry = new Map();
  for (const b of getBuiltinBoards(ws)) {
    registry.set(b.id, { ...b, _builtin: true });
  }

  // Scan scripts/boards/ and boards/ inside workspace (hot-reload on every request)
  const dirs = [path.join(ws, 'scripts', 'boards'), path.join(ws, 'boards')];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    let files = [];
    try { files = fs.readdirSync(dir).sort(); } catch { continue; }
    for (const name of files) {
      if (name.startsWith('.') || name.startsWith('_')) continue;
      const ext = path.extname(name).toLowerCase();
      if (!['.json', '.js', '.cjs', '.py', '.sh'].includes(ext)) continue;
      const full = path.join(dir, name);
      try {
        if (!fs.statSync(full).isFile()) continue;
      } catch { continue; }
      const entry = loadRegisteredBoardFile(full, ws, fresh);
      if (!entry || !entry.id) continue;
      if (entry.disabled === true) {
        registry.delete(entry.id);
        continue;
      }
      const prev = registry.get(entry.id) || {};
      registry.set(entry.id, {
        order: 50,
        icon: 'folder',
        tone: 'neutral',
        items: [],
        ...prev,
        ...entry,
        _builtin: false
      });
    }
  }

  return Array.from(registry.values()).sort((a, b) => (a.order ?? 50) - (b.order ?? 50));
}

function getBoardData(ws, engineOnline, fresh = false) {
  const now = new Date();
  const updatedAt = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const boards = scanRegisteredBoards(ws, fresh);

  // Top 3 KPIs from registered boards
  const kpis = boards
    .filter((b) => b.kpi && typeof b.kpi === 'object')
    .slice(0, 3)
    .map((b) => ({
      id: b.id,
      label: String(b.kpi.label || b.title),
      value: String(b.kpi.value ?? b.value ?? '-'),
      sub: String(b.kpi.sub || b.subtitle || ''),
      tone: b.kpi.tone || b.tone || 'neutral'
    }));

  // Detail sections
  const sections = boards.map((b) => ({
    id: b.id,
    icon: b.icon || 'folder',
    title: String(b.title || b.id),
    subtitle: String(b.subtitle || ''),
    value: String(b.summary?.value ?? b.value ?? (Array.isArray(b.items) ? b.items.length : '')),
    tone: b.summary?.tone || b.tone || 'neutral',
    items: Array.isArray(b.items) ? b.items : []
  }));

  // Sync statuses (core + registered boards)
  const syncStatuses = [
    {
      name: '外脑引擎',
      statusText: engineOnline ? '运行正常' : '重新连接中…',
      tone: engineOnline ? 'good' : 'warn'
    },
    {
      name: '外脑工作区',
      statusText: fs.existsSync(path.join(ws, 'AGENTS.md'))
        ? `${path.basename(ws)} · 已就绪`
        : `${path.basename(ws)} · 等待初始化`,
      tone: fs.existsSync(path.join(ws, 'AGENTS.md')) ? 'good' : 'warn'
    }
  ];
  for (const b of boards) {
    if (b.sync && typeof b.sync === 'object') {
      syncStatuses.push({
        name: String(b.sync.name || b.title),
        statusText: String(b.sync.statusText || ''),
        tone: b.sync.tone || 'neutral'
      });
    }
  }

  return {
    ok: true,
    workspaceName: path.basename(ws) || 'CEO外脑',
    workspacePath: ws,
    registryDirs: ['scripts/boards/', 'boards/'],
    registeredCount: boards.length,
    updatedAt,
    kpis,
    sections,
    syncStatuses
  };
}

function listWorkspaceFiles(ws, relPath = '') {
  const cleanRel = String(relPath || '').replace(/^\/+/, '').replace(/\.\./g, '');
  const target = path.resolve(ws, cleanRel);
  if (!target.startsWith(path.resolve(ws)) || !fs.existsSync(target)) {
    return { relPath: '', entries: [] };
  }
  const entries = [];
  for (const name of fs.readdirSync(target)) {
    if (name.startsWith('.') && name !== '.agents') continue;
    const full = path.join(target, name);
    try {
      const st = fs.statSync(full);
      entries.push({
        name,
        relPath: cleanRel ? `${cleanRel}/${name}` : name,
        isDir: st.isDirectory(),
        size: st.isDirectory() ? 0 : st.size
      });
    } catch {}
  }
  entries.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
  return { relPath: cleanRel, entries: entries.slice(0, 150) };
}

function readWorkspaceFile(ws, relPath) {
  const cleanRel = String(relPath || '').replace(/^\/+/, '').replace(/\.\./g, '');
  const target = path.resolve(ws, cleanRel);
  if (!target.startsWith(path.resolve(ws)) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    return null;
  }
  return {
    relPath: cleanRel,
    name: path.basename(target),
    content: fs.readFileSync(target, 'utf8').slice(0, 180000)
  };
}

module.exports = { getBoardData, listWorkspaceFiles, readWorkspaceFile };
