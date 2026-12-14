'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { URL } = require('node:url');
const { CodexEngine } = require('./codex-engine');
const { getBoardData, listWorkspaceFiles, readWorkspaceFile } = require('./board');

process.on('uncaughtException', (err) => console.error('[uncaughtException]', err.message));
process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err));

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const REMOTE_TOKEN = (process.env.REMOTE_TOKEN || '').trim();

// Preload & pre-compress static assets in memory for <2ms delivery
const htmlRaw = fs.readFileSync(path.join(__dirname, 'public', 'index.html'));
const htmlGz = zlib.gzipSync(htmlRaw, { level: 9 });
const htmlEtag = `"${crypto.createHash('sha1').update(htmlRaw).digest('hex').slice(0, 12)}"`;

const iconSvg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192"><rect width="192" height="192" rx="44" fill="#1d1d1f"/><circle cx="96" cy="96" r="46" fill="none" stroke="#f5f5f7" stroke-width="14"/><circle cx="96" cy="96" r="14" fill="#34c759"/></svg>`);
const manifestJson = Buffer.from(JSON.stringify({
  name: 'CEO外脑',
  short_name: 'CEO外脑',
  start_url: '/',
  display: 'standalone',
  background_color: '#ffffff',
  theme_color: '#ffffff',
  icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' }]
}));

const engine = new CodexEngine();
const sseClients = new Set();

engine.on('event', (payload) => {
  const frame = `data: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try { res.write(frame); } catch { sseClients.delete(res); }
  }
});

// Heartbeat every 25s to keep mobile 4G/5G SSE alive through proxies
setInterval(() => {
  for (const res of sseClients) {
    try { res.write(': ping\n\n'); } catch { sseClients.delete(res); }
  }
}, 25000).unref();

function checkAuth(req, urlObj) {
  if (!REMOTE_TOKEN) return true;
  const auth = String(req.headers.authorization || '');
  const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const q = urlObj.searchParams.get('token') || '';
  const cookie = String(req.headers.cookie || '');
  const m = cookie.match(/ceo_token=([^;]+)/);
  const cTok = m ? decodeURIComponent(m[1]) : '';
  return bearer === REMOTE_TOKEN || q === REMOTE_TOKEN || cTok === REMOTE_TOKEN;
}

function sendJson(res, code, data) {
  const body = Buffer.from(JSON.stringify(data));
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': body.length
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 1024 * 1024) raw = raw.slice(0, 1024 * 1024); });
    req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const p = urlObj.pathname;

    if (req.method === 'GET' && (p === '/icon.svg' || p === '/favicon.ico')) {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=86400' });
      return res.end(iconSvg);
    }
    if (req.method === 'GET' && p === '/manifest.json') {
      res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
      return res.end(manifestJson);
    }

    if (!checkAuth(req, urlObj)) {
      return sendJson(res, 401, { ok: false, error: 'Unauthorized' });
    }

    if (req.method === 'GET' && p === '/') {
      if (REMOTE_TOKEN && urlObj.searchParams.get('token') === REMOTE_TOKEN) {
        res.setHeader('Set-Cookie', `ceo_token=${encodeURIComponent(REMOTE_TOKEN)}; Path=/; SameSite=Lax; Max-Age=2592000`);
      }
      if (req.headers['if-none-match'] === htmlEtag) {
        res.writeHead(304, { ETag: htmlEtag });
        return res.end();
      }
      const acceptGzip = String(req.headers['accept-encoding'] || '').includes('gzip');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
        ETag: htmlEtag,
        ...(acceptGzip ? { 'Content-Encoding': 'gzip', 'Content-Length': htmlGz.length } : { 'Content-Length': htmlRaw.length })
      });
      return res.end(acceptGzip ? htmlGz : htmlRaw);
    }

    if (req.method === 'GET' && p === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      });
      res.write(`data: ${JSON.stringify({ type: 'engine.status', online: Boolean(engine.proc) })}\n\n`);
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    if (req.method === 'GET' && p === '/api/bootstrap') {
      const threads = await engine.refreshThreads(false);
      let activeThread = null;
      if (threads[0]?.id) {
        try { activeThread = await engine.getThreadMessages(threads[0].id, false); } catch {}
      }
      return sendJson(res, 200, {
        ok: true,
        workspaceName: path.basename(engine.defaultWorkspace) || 'CEO外脑',
        models: engine.models,
        currentModel: engine.currentModel,
        permission: engine.currentPermission,
        threads,
        activeThread
      });
    }

    if (req.method === 'GET' && p === '/api/threads') {
      const threads = await engine.refreshThreads(urlObj.searchParams.get('fresh') === '1');
      return sendJson(res, 200, { ok: true, threads });
    }

    if (req.method === 'GET' && p.startsWith('/api/thread/')) {
      const tid = decodeURIComponent(p.slice('/api/thread/'.length));
      const data = await engine.getThreadMessages(tid, urlObj.searchParams.get('fresh') === '1');
      return sendJson(res, 200, { ok: true, ...data });
    }

    if (req.method === 'POST' && p === '/api/send') {
      const body = await readJson(req);
      const out = await engine.sendMessage(body);
      return sendJson(res, 200, { ok: true, ...out });
    }

    if (req.method === 'POST' && p === '/api/stop') {
      const body = await readJson(req);
      await engine.stopTurn(body.threadId);
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'GET' && p === '/api/board') {
      const fresh = urlObj.searchParams.get('fresh') === '1';
      return sendJson(res, 200, getBoardData(engine.defaultWorkspace, Boolean(engine.proc), fresh));
    }

    if (req.method === 'GET' && p === '/api/files') {
      const rel = urlObj.searchParams.get('path') || '';
      return sendJson(res, 200, { ok: true, ...listWorkspaceFiles(engine.defaultWorkspace, rel) });
    }

    if (req.method === 'GET' && p === '/api/file') {
      const rel = urlObj.searchParams.get('path') || '';
      const f = readWorkspaceFile(engine.defaultWorkspace, rel);
      if (!f) return sendJson(res, 404, { ok: false, error: '文件不存在' });
      return sendJson(res, 200, { ok: true, ...f });
    }

    if (req.method === 'GET' && p === '/api/ping') {
      return sendJson(res, 200, { ok: true, engineOnline: Boolean(engine.proc), bootId: engine.bootId });
    }

    return sendJson(res, 404, { ok: false, error: 'Not found' });
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: err?.message || 'Internal error' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`ceo-brain-remote listening on http://${HOST}:${PORT} (workspace: ${engine.defaultWorkspace}, html: ${(htmlGz.length / 1024).toFixed(1)}KB gz)`);
  // Warm up Codex app-server in background immediately on boot
  engine.warmup();
});
