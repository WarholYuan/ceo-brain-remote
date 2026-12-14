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
const htmlBr = zlib.brotliCompressSync(htmlRaw, {
  params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 }
});
const htmlEtag = `"${crypto.createHash('sha1').update(htmlRaw).digest('hex').slice(0, 12)}"`;

const iconSvg = fs.readFileSync(path.join(__dirname, 'public', 'icon.svg'));
const iconEtag = `"${crypto.createHash('sha1').update(iconSvg).digest('hex').slice(0, 12)}"`;
const manifestJson = Buffer.from(JSON.stringify({
  name: 'CEO外脑',
  short_name: 'CEO外脑',
  start_url: '/',
  display: 'standalone',
  background_color: '#ffffff',
  theme_color: '#ffffff',
  icons: [{ src: '/icon.svg', sizes: '192x192', type: 'image/svg+xml', purpose: 'any maskable' }]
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

function readJson(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > maxBytes) {
        reject(new Error('文件过大，单次请控制在 20MB 以内'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const p = urlObj.pathname;

    if (req.method === 'GET' && (p === '/icon.svg' || p === '/favicon.ico')) {
      if (req.headers['if-none-match'] === iconEtag) {
        res.writeHead(304, { ETag: iconEtag });
        return res.end();
      }
      res.writeHead(200, {
        'Content-Type': 'image/svg+xml',
        'Cache-Control': 'public, max-age=3600, must-revalidate',
        ETag: iconEtag,
        'Content-Length': iconSvg.length
      });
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
      const ae = String(req.headers['accept-encoding'] || '');
      const acceptBr = ae.includes('br');
      const acceptGzip = ae.includes('gzip');
      const payload = acceptBr ? htmlBr : acceptGzip ? htmlGz : htmlRaw;
      const encHeaders = acceptBr
        ? { 'Content-Encoding': 'br', 'Content-Length': htmlBr.length }
        : acceptGzip
          ? { 'Content-Encoding': 'gzip', 'Content-Length': htmlGz.length }
          : { 'Content-Length': htmlRaw.length };
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
        Vary: 'Accept-Encoding',
        ETag: htmlEtag,
        ...encHeaders
      });
      return res.end(payload);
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
        activeThread,
        pendingApprovals: engine.listPendingApprovals(activeThread?.threadId || '')
      });
    }

    if (req.method === 'GET' && p === '/api/threads') {
      const threads = await engine.refreshThreads(urlObj.searchParams.get('fresh') === '1');
      return sendJson(res, 200, { ok: true, threads });
    }

    if (req.method === 'GET' && p.startsWith('/api/thread/')) {
      const tid = decodeURIComponent(p.slice('/api/thread/'.length));
      const data = await engine.getThreadMessages(tid, urlObj.searchParams.get('fresh') === '1');
      return sendJson(res, 200, { ok: true, ...data, pendingApprovals: engine.listPendingApprovals(tid) });
    }

    if (req.method === 'POST' && p === '/api/upload') {
      const body = await readJson(req, 28 * 1024 * 1024);
      const rawName = path.basename(String(body.name || 'file')).replace(/[^\w.\-\u4e00-\u9fa5]/g, '_') || 'upload.bin';
      const dataUrl = String(body.dataBase64 || '');
      const base64 = dataUrl.includes(',') ? dataUrl.split(',').pop() : dataUrl;
      if (!base64) return sendJson(res, 400, { ok: false, error: '文件内容为空' });
      const buf = Buffer.from(base64, 'base64');
      if (buf.length > 20 * 1024 * 1024) return sendJson(res, 400, { ok: false, error: '单个文件不能超过 20MB' });
      const inboxDir = path.join(engine.defaultWorkspace, '收发室');
      fs.mkdirSync(inboxDir, { recursive: true });
      const now = new Date();
      const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
      const savedName = `${stamp}_${rawName}`;
      const absPath = path.join(inboxDir, savedName);
      fs.writeFileSync(absPath, buf);
      const isImage = /\.(png|jpe?g|webp|gif|heic)$/i.test(rawName) || String(body.mime || '').startsWith('image/');
      return sendJson(res, 200, {
        ok: true,
        name: rawName,
        savedName,
        relPath: `收发室/${savedName}`,
        absPath,
        size: buf.length,
        isImage
      });
    }

    if (req.method === 'POST' && p === '/api/approval') {
      const body = await readJson(req);
      const out = engine.respondApproval(body.requestId, body.decision);
      return sendJson(res, 200, out);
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
  console.log(`ceo-brain-remote listening on http://${HOST}:${PORT} (workspace: ${engine.defaultWorkspace}, html: ${(htmlBr.length / 1024).toFixed(1)}KB br / ${(htmlGz.length / 1024).toFixed(1)}KB gz)`);
  // Warm up Codex app-server in background immediately on boot
  engine.warmup();
});
