'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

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

function getBoardData(ws, engineOnline) {
  const now = new Date();
  const updatedAt = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const pending = parsePending(ws);
  const urgentCount = pending.filter((i) => i.tone === 'bad').length;
  const matters = parseMatters(ws);
  const inbox = parseInbox(ws);

  const wxMirror = fs.existsSync(path.join(os.homedir(), '.wechat-cli', 'mirror'));
  const wxState = readJsonSafe(path.join(ws, 'data', '微信', 'state.json'));
  const wxSync = formatShortTime(wxState?.last_sync_at || wxState?.last_run_at || wxState?.updated_at);
  const wxErr = Number(wxState?.consecutive_failures || 0) > 0;

  const hrState = readJsonSafe(path.join(ws, 'data', '心迹', 'state.json'));
  const hrSync = formatShortTime(hrState?.last_sync_at || hrState?.updated_at);

  return {
    ok: true,
    workspaceName: path.basename(ws) || 'CEO外脑',
    workspacePath: ws,
    updatedAt,
    kpis: [
      {
        label: '待确认项',
        value: String(pending.length),
        sub: urgentCount > 0 ? `${urgentCount} 项优先` : '无紧急阻塞',
        tone: pending.length > 0 ? 'warn' : 'good'
      },
      {
        label: '在盯事项',
        value: String(matters.length),
        sub: matters[0] ? matters[0].title.slice(0, 9) : '可新建事项',
        tone: 'neutral'
      },
      {
        label: '微信通道',
        value: wxMirror ? '在线' : '待接',
        sub: wxSync ? wxSync : wxMirror ? '离线只读就绪' : '阶段 2 接入',
        tone: wxErr ? 'bad' : wxMirror ? 'good' : 'neutral'
      }
    ],
    sections: [
      {
        id: 'pending',
        icon: 'check',
        title: '待办与待确认',
        subtitle: pending.length > 0 ? `${pending.length} 项待拍板 · 全局/待确认.md` : '暂无未拍板事项',
        value: String(pending.length),
        tone: pending.length > 0 ? 'warn' : 'neutral',
        items: pending
      },
      {
        id: 'matters',
        icon: 'briefcase',
        title: '重点事项进展',
        subtitle: matters.length > 0 ? matters.slice(0, 2).map((m) => m.title).join(' · ') : '工作/ 暂无进行中事项',
        value: String(matters.length),
        tone: 'neutral',
        items: matters
      },
      {
        id: 'wechat',
        icon: 'chat',
        title: '微信离线通道',
        subtitle: wxMirror ? (wxSync ? `最近同步 ${wxSync}` : '离线只读已就绪，随时查私聊与群聊') : '尚未配置微信离线副本',
        value: wxMirror ? '就绪' : '未接',
        tone: wxErr ? 'bad' : wxMirror ? 'good' : 'neutral',
        items: [
          {
            title: '查今天未回与重点私聊',
            meta: '一键执行',
            detail: '按轻重缓急梳理今天还没回复的重点私聊和 @我 的群聊',
            prompt: '帮我查一下今天微信里还没回复的重点私聊和 @我 的群消息，按轻重缓急列出来。',
            tone: 'neutral'
          },
          {
            title: '查近期合作方跟进状态',
            meta: '一键执行',
            detail: '核对最近 3 天合作方的口头约定、进度卡点和待拍板项',
            prompt: '帮我查最近 3 天微信里合作方的最新约定、卡点和需要我拍板的事。',
            tone: 'neutral'
          }
        ]
      },
      {
        id: 'inbox',
        icon: 'folder',
        title: '收发室与交付件',
        subtitle: inbox.length > 0 ? `共 ${inbox.length} 项本地文件与交付包` : '随时把合同、会议纪要丢进 收发室/',
        value: String(inbox.length),
        tone: 'neutral',
        items: inbox
      }
    ],
    syncStatuses: [
      {
        name: 'Codex 引擎',
        statusText: engineOnline ? 'App Server 在线' : '正在重连…',
        tone: engineOnline ? 'good' : 'warn'
      },
      {
        name: '外脑工作区',
        statusText: fs.existsSync(path.join(ws, 'AGENTS.md')) ? `${path.basename(ws)} · 规则就绪` : `${path.basename(ws)} · 待初始化`,
        tone: fs.existsSync(path.join(ws, 'AGENTS.md')) ? 'good' : 'warn'
      },
      {
        name: '微信同步',
        statusText: wxErr ? '同步异常' : wxSync ? `最新 ${wxSync}` : wxMirror ? '离线只读就绪' : '未开启',
        tone: wxErr ? 'bad' : wxMirror ? 'good' : 'neutral'
      },
      {
        name: '扩展通道',
        statusText: hrSync ? `心迹 ${hrSync}` : '未开启',
        tone: hrSync ? 'good' : 'neutral'
      }
    ]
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
