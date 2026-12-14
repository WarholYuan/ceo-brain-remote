'use strict';

const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function extractUserText(item) {
  if (!item) return '';
  if (typeof item.text === 'string') return item.text;
  if (Array.isArray(item.content)) {
    return item.content
      .map((part) => (typeof part === 'string' ? part : part?.text || ''))
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

function extractReasoningText(item) {
  if (!item) return '';
  if (Array.isArray(item.summary) && item.summary.length) {
    return item.summary.map((s) => (typeof s === 'string' ? s : s?.text || '')).filter(Boolean).join('\n');
  }
  if (Array.isArray(item.content) && item.content.length) {
    return item.content.map((s) => (typeof s === 'string' ? s : s?.text || '')).filter(Boolean).join('\n');
  }
  return typeof item.text === 'string' ? item.text : '';
}

function formatActivity(item) {
  const status = item.status === 'failed' ? 'error' : item.status === 'completed' ? 'done' : 'running';
  if (item.type === 'commandExecution') {
    return { kind: 'cmd', title: '执行命令', detail: String(item.command || '').trim().slice(0, 100), status };
  }
  if (item.type === 'fileChange') {
    return { kind: 'file', title: '修改文件', detail: String(item.path || item.filePath || '').slice(-80), status };
  }
  if (item.type === 'mcpToolCall') {
    return { kind: 'tool', title: `调用工具 ${item.tool || item.name || ''}`.trim(), detail: '', status };
  }
  return { kind: 'step', title: item.type || '执行步骤', detail: '', status };
}

class CodexEngine extends EventEmitter {
  constructor(options = {}) {
    super();
    this.defaultWorkspace = options.defaultWorkspace || this._detectWorkspace();
    this.codexBin = process.env.CODEX_BIN || 'codex';
    this.proc = null;
    this.readyPromise = null;
    this.restarting = false;
    this.buf = '';
    this.nextId = 1;
    this.pending = new Map();
    this.bootId = crypto.randomBytes(5).toString('hex');

    // Warmed in-memory caches for instant (<5ms) responses
    this.models = [];
    this.currentModel = '';
    this.currentPermission = 'on-request';
    this.currentCwd = this.defaultWorkspace;
    this.threads = [];
    this.threadsLoadedAt = 0;
    this.threadMessagesCache = new Map(); // threadId -> { thread, messages, cachedAt }
    this.liveState = new Map(); // threadId -> { busy, text, thinking, activities, updatedAt }
    this.pendingApprovals = new Map(); // String(requestId) -> { requestId, threadId, method, title, detail, params, createdAt }
    this.archivedIds = new Set();
  }

  _detectWorkspace() {
    const fromEnv = (process.env.CEO_WORKSPACE || '').trim();
    if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
    const home = os.homedir();
    for (const d of [path.join(home, 'CEO外脑'), path.join(home, 'ceo-brain')]) {
      if (fs.existsSync(d)) return d;
    }
    return home;
  }

  async warmup() {
    try {
      await this.ensureReady();
      await this.refreshThreads(true);
      if (this.threads[0]?.id) {
        // Pre-warm the latest thread in background so first screen is instant
        this.getThreadMessages(this.threads[0].id, false).catch(() => {});
      }
    } catch (err) {
      console.error('[codex-engine] warmup warning:', err.message);
    }
  }

  async ensureReady() {
    if (this.proc && !this.proc.killed && this.readyPromise) {
      return this.readyPromise;
    }
    this.readyPromise = this._spawnAndHandshake();
    try {
      return await this.readyPromise;
    } catch (err) {
      this.readyPromise = null;
      throw err;
    }
  }

  async _spawnAndHandshake() {
    this.proc = spawn(this.codexBin, ['app-server'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env }
    });
    this.buf = '';

    this.proc.stdout.on('data', (chunk) => {
      this.buf += chunk.toString('utf8');
      let idx;
      while ((idx = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, idx).trim();
        this.buf = this.buf.slice(idx + 1);
        if (line) this._onLine(line);
      }
    });

    this.proc.stderr.on('data', () => {});

    this.proc.on('exit', (code) => {
      for (const { reject } of this.pending.values()) {
        reject(new Error(`codex app-server exited (${code})`));
      }
      this.pending.clear();
      this.proc = null;
      this.readyPromise = null;
      this.emit('event', { type: 'engine.status', online: false });
      if (!this.restarting) {
        this.restarting = true;
        setTimeout(() => {
          this.restarting = false;
          this.warmup();
        }, 600);
      }
    });

    await this.rpc('initialize', {
      clientInfo: { name: 'ceo-brain-remote', version: '1.0.0' },
      capabilities: {}
    }, 15000);
    this._notify('initialized', {});

    try {
      const mRes = await this.rpc('model/list', {}, 10000);
      const list = Array.isArray(mRes?.data) ? mRes.data : [];
      this.models = list
        .filter((m) => !m.hidden)
        .map((m) => ({
          id: m.model || m.id,
          name: m.displayName || m.model || m.id,
          description: m.description || ''
        }));
      if (!this.currentModel && this.models.length) {
        this.currentModel = this.models[0].id;
      }
    } catch {}

    this.emit('event', { type: 'engine.status', online: true });
    return true;
  }

  _notify(method, params) {
    if (!this.proc || !this.proc.stdin.writable) return;
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  rpc(method, params = {}, timeoutMs = 25000) {
    return new Promise((resolve, reject) => {
      if (!this.proc || !this.proc.stdin.writable) {
        return reject(new Error('codex app-server not connected'));
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`RPC timeout: ${method}`));
        }
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); }
      });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  _getLive(threadId) {
    if (!this.liveState.has(threadId)) {
      this.liveState.set(threadId, {
        busy: false,
        text: '',
        thinking: '',
        activities: [],
        updatedAt: Date.now()
      });
    }
    return this.liveState.get(threadId);
  }

  _onLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }

    if (msg.id !== undefined && !msg.method && this.pending.has(msg.id)) {
      const { resolve, reject } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else resolve(msg.result);
      return;
    }

    const method = msg.method || '';
    const params = msg.params || {};

    // Handle server-initiated approval requests (bidirectional JSON-RPC)
    if (msg.id !== undefined && method && /Approval/i.test(method)) {
      const key = String(msg.id);
      const tid = params.threadId || params.thread?.id || '';
      let title = '需要你确认操作';
      let detail = '';
      if (method === 'item/commandExecution/requestApproval') {
        title = '请求执行终端命令';
        detail = String(params.command || params.reason || '').trim();
      } else if (method === 'item/fileChange/requestApproval') {
        title = '请求修改本地文件';
        detail = String(params.path || params.filePath || params.reason || '修改工作区文件').trim();
      } else if (method === 'item/permissions/requestApproval') {
        title = '请求额外系统权限';
        detail = String(params.reason || JSON.stringify(params.permissions || {})).trim();
      } else {
        detail = String(params.reason || params.command || method).trim();
      }
      const approval = {
        requestId: msg.id,
        key,
        threadId: tid,
        method,
        title,
        detail: detail.slice(0, 300),
        params,
        createdAt: Date.now()
      };
      this.pendingApprovals.set(key, approval);
      this.emit('event', {
        type: 'approval.requested',
        threadId: tid,
        approval: { requestId: approval.requestId, key, threadId: tid, title, detail: approval.detail, method }
      });
      return;
    }

    const tid = params.threadId || params.thread?.id || '';
    if (!tid) return;

    const live = this._getLive(tid);
    if (method === 'turn/started') {
      live.busy = true;
      live.text = '';
      live.thinking = '';
      live.activities = [];
      live.updatedAt = Date.now();
      this.emit('event', { type: 'turn.started', threadId: tid });
    } else if (method === 'item/agentMessage/delta') {
      live.busy = true;
      const delta = String(params.delta || '');
      live.text += delta;
      live.updatedAt = Date.now();
      this.emit('event', { type: 'delta.text', threadId: tid, delta });
    } else if (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') {
      live.busy = true;
      const delta = String(params.delta || '');
      live.thinking += delta;
      live.updatedAt = Date.now();
      this.emit('event', { type: 'delta.thinking', threadId: tid, delta });
    } else if (method === 'item/started' && params.item) {
      const it = params.item;
      if (it.type && !['userMessage', 'agentMessage', 'reasoning'].includes(it.type)) {
        const act = formatActivity(it);
        live.activities.push(act);
        live.updatedAt = Date.now();
        this.emit('event', { type: 'delta.activity', threadId: tid, activity: act });
      }
    } else if (method === 'turn/completed') {
      live.busy = false;
      live.text = '';
      live.thinking = '';
      live.activities = [];
      live.updatedAt = Date.now();
      this.threadMessagesCache.delete(tid);
      this.threadsLoadedAt = 0;
      this.emit('event', { type: 'turn.completed', threadId: tid });
      this.refreshThreads(true).catch(() => {});
    } else if (method === 'thread/status/changed') {
      const st = String(params.status?.type || params.status || '');
      live.busy = st === 'active' || st === 'running' || st === 'inProgress';
      this.emit('event', { type: 'thread.status', threadId: tid, busy: live.busy });
    }
  }

  async refreshThreads(force = false) {
    await this.ensureReady();
    if (!force && this.threads.length && Date.now() - this.threadsLoadedAt < 8000) {
      return this.threads;
    }
    const res = await this.rpc('thread/list', { limit: 50 });
    const rows = Array.isArray(res?.data) ? res.data : [];
    this.threads = rows
      .filter((t) => !this.archivedIds.has(t.id))
      .map((t) => {
        const cwd = t.cwd || this.defaultWorkspace;
        const raw = (t.name || t.preview || '新对话').replace(/\s+/g, ' ').trim();
        return {
          id: t.id,
          title: raw.slice(0, 44),
          preview: raw.slice(0, 88),
          cwd,
          projectName: path.basename(cwd) || 'CEO外脑',
          model: t.model || this.currentModel,
          updatedAt: t.updatedAt || t.createdAt || Date.now(),
          busy: Boolean(this.liveState.get(t.id)?.busy)
        };
      });
    this.threadsLoadedAt = Date.now();
    return this.threads;
  }

  async getThreadMessages(threadId, force = false) {
    await this.ensureReady();
    const cached = this.threadMessagesCache.get(threadId);
    const live = this.liveState.get(threadId);
    let base;
    if (!force && cached && Date.now() - cached.cachedAt < 15000 && !live?.busy) {
      base = cached;
    } else {
      const res = await this.rpc('thread/read', { threadId, includeTurns: true });
      const thread = res?.thread || res || {};
      const turns = Array.isArray(thread.turns) ? thread.turns : [];
      const messages = [];
      let idx = 0;

      for (const turn of turns) {
        const items = Array.isArray(turn.items) ? turn.items : [];
        let think = [];
        let acts = [];
        let texts = [];

        const flush = () => {
          if (!texts.length && !think.length && !acts.length) return;
          messages.push({
            id: `${turn.id || 't'}-a-${idx++}`,
            role: 'assistant',
            text: texts.join('\n\n').trim(),
            thinking: think.join('\n').trim(),
            activities: acts.slice(),
            ts: turn.completedAt || turn.startedAt || Date.now()
          });
          think = [];
          acts = [];
          texts = [];
        };

        for (const item of items) {
          if (item.type === 'userMessage') {
            flush();
            messages.push({
              id: item.id || `${turn.id || 't'}-u-${idx++}`,
              role: 'user',
              text: extractUserText(item),
              ts: item.startedAtMs || turn.startedAt || Date.now()
            });
          } else if (item.type === 'reasoning') {
            const r = extractReasoningText(item);
            if (r) think.push(r);
          } else if (item.type === 'agentMessage') {
            if (item.text) texts.push(item.text);
          } else {
            acts.push(formatActivity(item));
          }
        }
        flush();
      }

      base = { thread, messages, cachedAt: Date.now() };
      this.threadMessagesCache.set(threadId, base);
    }

    const outMsgs = base.messages.slice();
    if (live && live.busy) {
      outMsgs.push({
        id: `live-${threadId}`,
        role: 'assistant',
        text: live.text,
        thinking: live.thinking,
        activities: live.activities.slice(),
        streaming: true,
        ts: live.updatedAt
      });
    }

    const rawTitle = (base.thread.name || base.thread.preview || '新对话').replace(/\s+/g, ' ').trim();
    return {
      threadId,
      title: rawTitle.slice(0, 44),
      cwd: base.thread.cwd || this.defaultWorkspace,
      projectName: path.basename(base.thread.cwd || this.defaultWorkspace) || 'CEO外脑',
      busy: Boolean(live?.busy),
      messages: outMsgs
    };
  }

  listPendingApprovals(threadId = '') {
    const out = [];
    for (const a of this.pendingApprovals.values()) {
      if (threadId && a.threadId && a.threadId !== threadId) continue;
      out.push({
        requestId: a.requestId,
        key: a.key,
        threadId: a.threadId,
        title: a.title,
        detail: a.detail,
        method: a.method
      });
    }
    return out;
  }

  respondApproval(requestId, decision) {
    const key = String(requestId);
    const entry = this.pendingApprovals.get(key);
    if (!entry) throw new Error('该审批请求已过期或已处理');
    if (!this.proc || !this.proc.stdin.writable) throw new Error('外脑引擎未连接');
    const normalized = decision === 'accept' || decision === 'approve' ? 'accept' : 'decline';
    const result = entry.method === 'item/permissions/requestApproval'
      ? { decision: normalized, permissions: normalized === 'accept' ? (entry.params?.permissions || {}) : {} }
      : { decision: normalized };
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: entry.requestId, result }) + '\n');
    this.pendingApprovals.delete(key);
    this.emit('event', { type: 'approval.resolved', threadId: entry.threadId, requestId: entry.requestId, key, decision: normalized });
    return { ok: true, decision: normalized };
  }

  async sendMessage({ threadId, text, attachments, cwd, model, permission }) {
    await this.ensureReady();
    const atts = Array.isArray(attachments) ? attachments : [];
    const cleanText = String(text || '').trim();
    if (!cleanText && !atts.length) throw new Error('消息不能为空');

    let tid = String(threadId || '').trim();
    const targetCwd = cwd || this.currentCwd || this.defaultWorkspace;
    const useModel = model || this.currentModel || undefined;
    const usePerm = permission || this.currentPermission || 'on-request';

    if (!tid) {
      const started = await this.rpc('thread/start', {
        cwd: targetCwd,
        model: useModel,
        approvalPolicy: usePerm
      });
      tid = started?.thread?.id || started?.threadId || started?.id || '';
      if (!tid) throw new Error('创建会话失败');
      this.threadsLoadedAt = 0;
    } else {
      try { await this.rpc('thread/resume', { threadId: tid }, 8000); } catch {}
    }

    const live = this._getLive(tid);
    live.busy = true;
    live.text = '';
    live.thinking = '';
    live.activities = [];
    live.updatedAt = Date.now();
    this.threadMessagesCache.delete(tid);

    const fileNotes = atts
      .filter((a) => !a.isImage && a.absPath)
      .map((a) => `[附件已保存到收发室：${a.relPath || a.name}（路径：${a.absPath}）]`);
    const finalText = [cleanText, ...fileNotes].filter(Boolean).join('\n') || '请查看我刚发送的图片或文件';

    const inputItems = [{ type: 'text', text: finalText }];
    for (const a of atts) {
      if (a.isImage && a.absPath && fs.existsSync(a.absPath)) {
        inputItems.push({ type: 'localImage', path: a.absPath });
      }
    }

    await this.rpc('turn/start', {
      threadId: tid,
      input: inputItems
    });

    return { threadId: tid };
  }

  async stopTurn(threadId) {
    if (!threadId) return;
    await this.ensureReady();
    try { await this.rpc('turn/interrupt', { threadId }, 8000); } catch {}
    const live = this._getLive(threadId);
    live.busy = false;
    this.emit('event', { type: 'turn.completed', threadId });
  }

  async renameThread(threadId, name) {
    await this.ensureReady();
    await this.rpc('thread/name/set', { threadId, name });
    this.threadsLoadedAt = 0;
    this.threadMessagesCache.delete(threadId);
    await this.refreshThreads(true);
  }

  archiveThread(threadId) {
    this.archivedIds.add(threadId);
    this.threads = this.threads.filter((t) => t.id !== threadId);
  }
}

module.exports = { CodexEngine };
