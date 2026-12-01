const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const { ApkDatabase } = require('./lib/db');
const { inspectApk } = require('./lib/apk-parser');
const { parseMultipart } = require('./lib/multipart');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const MAX_FILE_BYTES = Number(process.env.MAX_FILE_BYTES) || 1024 * 1024 * 1024; // 1 GB
const MAX_INSPECT_BYTES = 40 * 1024 * 1024; // Chỉ đọc Manifest APK trên RAM nếu file <= 40MB

const ROOT_DIR = __dirname;
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT_DIR, 'data');
const STORAGE_DIR = process.env.STORAGE_DIR || path.join(ROOT_DIR, 'storage');
const TMP_DIR = path.join(STORAGE_DIR, '.tmp');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, '');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const PROTECT_DOWNLOAD = process.env.PROTECT_DOWNLOAD === 'true';
const AUTH_COOKIE_NAME = 'apk_vault_session';

const {
  GITHUB_ENABLED,
  uploadApkToGitHub,
  deleteApkFromGitHub,
  getReleaseUploadTarget,
} = require('./lib/github');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function ensureDir(dir) {
  if (fs.existsSync(dir)) return;
  const parent = path.dirname(dir);
  if (parent && parent !== dir) ensureDir(parent);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir);
}

async function ensureDirsAndCleanup(dataDir, storageDir, tmpDir, db) {
  ensureDir(dataDir);
  ensureDir(storageDir);
  ensureDir(tmpDir);
  await db.init();

  try {
    for (const file of fs.readdirSync(tmpDir)) {
      if (file === '.gitkeep') continue;
      fs.unlinkSync(path.join(tmpDir, file));
    }
  } catch {
    // ignore
  }
}

function getLanAddresses(port = PORT) {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push({ interface: name, address: net.address, url: `http://${net.address}:${port}` });
      }
    }
  }
  return ips;
}

function getRequestOrigin(req, publicBaseUrl) {
  if (publicBaseUrl) return publicBaseUrl;
  const protoHeader = req.headers['x-forwarded-proto'];
  const proto = protoHeader ? String(protoHeader).split(',')[0].trim() : 'http';
  const hostHeader = req.headers['x-forwarded-host'] || req.headers.host;
  if (!hostHeader) return '';
  return `${proto}://${String(hostHeader).split(',')[0].trim()}`;
}

function parseCookies(req) {
  const raw = req.headers.cookie || '';
  const map = {};
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) map[k] = decodeURIComponent(v);
  }
  return map;
}

function sha256Buf(str) {
  return crypto.createHash('sha256').update(String(str)).digest();
}

function createSessionToken(secret) {
  const exp = Date.now() + 7 * 24 * 60 * 60 * 1000;
  const payload = Buffer.from(JSON.stringify({ exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

function verifySessionToken(token, secret) {
  if (!token || !token.includes('.')) return false;
  const [payload, sig] = token.split('.');
  const expectedSig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  if (sig.length !== expectedSig.length) return false;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return typeof data.exp === 'number' && data.exp > Date.now();
  } catch {
    return false;
  }
}

function isAuthenticated(req, ctx) {
  if (!ctx.adminPassword) return true;
  const cookies = parseCookies(req);
  return verifySessionToken(cookies[AUTH_COOKIE_NAME], ctx.authSecret);
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('JSON payload quá lớn'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error('JSON không hợp lệ'));
      }
    });
    req.on('error', reject);
  });
}

function parseTags(raw) {
  if (Array.isArray(raw)) {
    return raw.map((t) => String(t).trim()).filter(Boolean);
  }
  if (typeof raw === 'string') {
    return raw
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
  }
  return [];
}

function sanitizeDownloadFilename(name) {
  const cleaned = String(name || 'app.apk')
    .replace(/[\\/:*?"<>|\r\n]/g, '_')
    .trim();
  const withExt = cleaned.toLowerCase().endsWith('.apk') ? cleaned : `${cleaned}.apk`;
  return withExt;
}

function serveStatic(req, res, pathname) {
  const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const fullPath = path.resolve(PUBLIC_DIR, relPath);
  if (!fullPath.startsWith(path.resolve(PUBLIC_DIR))) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(fullPath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(fullPath).pipe(res);
  });
}

function handleDownload(req, res, item, ctx) {
  if (item.downloadUrl) {
    const rangeHeader = req.headers.range;
    if (!rangeHeader || /^bytes=0-/.test(rangeHeader)) {
      ctx.db.incrementDownload(item.id);
    }
    res.writeHead(302, {
      Location: item.downloadUrl,
      'Cache-Control': 'no-store',
    });
    res.end();
    return;
  }

  const filePath = path.join(ctx.storageDir, item.storedFilename);
  const stat = fs.statSync(filePath);
  const fileSize = stat.size;
  const dlName = sanitizeDownloadFilename(item.originalFilename || `${item.appName}-${item.versionName || 'latest'}.apk`);
  const asciiFallback = dlName.replace(/[^\x20-\x7E]/g, '_');
  const encodedName = encodeURIComponent(dlName);

  const commonHeaders = {
    'Content-Type': 'application/vnd.android.package-archive',
    'Accept-Ranges': 'bytes',
    'Content-Disposition': `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`,
  };

  const rangeHeader = req.headers.range;
  if (rangeHeader) {
    const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
    if (!match) {
      res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` });
      res.end();
      return;
    }
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Math.min(Number(match[2]), fileSize - 1) : fileSize - 1;
    if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= fileSize) {
      res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` });
      res.end();
      return;
    }

    if (start === 0) {
      ctx.db.incrementDownload(item.id);
    }

    res.writeHead(206, {
      ...commonHeaders,
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Content-Length': end - start + 1,
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  ctx.db.incrementDownload(item.id);
  res.writeHead(200, {
    ...commonHeaders,
    'Content-Length': fileSize,
  });
  fs.createReadStream(filePath).pipe(res);
}

async function handleApi(req, res, urlObj, ctx) {
  const pathname = urlObj.pathname;
  const method = req.method || 'GET';
  const { db, storageDir, tmpDir, port } = ctx;
  const authed = isAuthenticated(req, ctx);

  if (method === 'GET' && pathname === '/api/health') {
    sendJson(res, 200, { ok: true, githubEnabled: GITHUB_ENABLED, uptime: Math.round(process.uptime()) });
    return;
  }

  if (method === 'POST' && pathname === '/api/login') {
    if (!ctx.adminPassword) {
      sendJson(res, 200, { ok: true, authenticated: true });
      return;
    }
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendJson(res, 400, { error: err.message });
      return;
    }
    const candidate = String(body.password || '');
    if (!crypto.timingSafeEqual(sha256Buf(candidate), sha256Buf(ctx.adminPassword))) {
      sendJson(res, 401, { error: 'Mật khẩu không chính xác' });
      return;
    }
    const token = createSessionToken(ctx.authSecret);
    const isHttps = getRequestOrigin(req, ctx.publicBaseUrl).startsWith('https://');
    res.setHeader(
      'Set-Cookie',
      `${AUTH_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${7 * 24 * 60 * 60}${isHttps ? '; Secure' : ''}`
    );
    sendJson(res, 200, { ok: true, authenticated: true });
    return;
  }

  if (method === 'POST' && pathname === '/api/logout') {
    res.setHeader('Set-Cookie', `${AUTH_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (method === 'GET' && pathname === '/api/info') {
    sendJson(res, 200, {
      port,
      publicUrl: getRequestOrigin(req, ctx.publicBaseUrl),
      lanUrls: getLanAddresses(port),
      storageDir,
      maxFileBytes: MAX_FILE_BYTES,
      authRequired: Boolean(ctx.adminPassword),
      authenticated: authed,
      githubEnabled: GITHUB_ENABLED,
    });
    return;
  }

  const dlMatch = /^\/api\/apks\/([^/]+)\/download$/.exec(pathname);
  if (method === 'GET' && dlMatch) {
    if (ctx.protectDownload && !authed) {
      sendJson(res, 401, { error: 'Cần đăng nhập để tải APK', authRequired: true });
      return;
    }
    const item = db.getById(dlMatch[1]);
    if (!item) {
      sendJson(res, 404, { error: 'Không tìm thấy file APK' });
      return;
    }
    handleDownload(req, res, item, ctx);
    return;
  }

  if (!authed) {
    sendJson(res, 401, { error: 'Cần đăng nhập quản trị để truy cập', authRequired: true });
    return;
  }

  if (method === 'POST' && pathname === '/api/github-upload-target') {
    if (!GITHUB_ENABLED) {
      sendJson(res, 400, { error: 'Chưa cấu hình biến môi trường GitHub Storage' });
      return;
    }
    try {
      const target = await getReleaseUploadTarget();
      sendJson(res, 200, target);
    } catch (err) {
      sendJson(res, 502, { error: `Không lấy được GitHub Release: ${err.message}` });
    }
    return;
  }

  if (method === 'POST' && pathname === '/api/apks/register') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendJson(res, 400, { error: err.message });
      return;
    }

    if (!body.downloadUrl) {
      sendJson(res, 400, { error: 'Thiếu đường dẫn tải file từ GitHub' });
      return;
    }

    const id = crypto.randomUUID();
    const parsedVersionCode = body.versionCode ? Number(body.versionCode) : null;
    const versionCode = Number.isFinite(parsedVersionCode) ? parsedVersionCode : null;
    const now = new Date().toISOString();

    const record = {
      id,
      appName: (body.appName || '').trim() || (body.originalFilename || 'App').replace(/\.apk$/i, ''),
      packageName: (body.packageName || '').trim(),
      versionName: (body.versionName || '').trim(),
      versionCode,
      minSdk: null,
      targetSdk: null,
      validApk: true,
      category: (body.category || '').trim() || 'Ứng dụng',
      tags: parseTags(body.tags || ''),
      notes: (body.notes || '').trim(),
      originalFilename: body.originalFilename || `${id}.apk`,
      storedFilename: body.storedFilename || `${id}.apk`,
      downloadUrl: body.downloadUrl,
      sizeBytes: Number(body.sizeBytes) || 0,
      sha256: '',
      downloadCount: 0,
      pinned: Boolean(body.pinned),
      uploadedAt: now,
      updatedAt: now,
    };

    db.create(record);
    await db.flush();
    sendJson(res, 201, { item: record, stats: db.getStats() });
    return;
  }

  if (method === 'GET' && pathname === '/api/export') {
    const payload = JSON.stringify({ exportedAt: new Date().toISOString(), items: db.list() }, null, 2);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="apk-vault-backup-${new Date().toISOString().slice(0, 10)}.json"`,
      'Content-Length': Buffer.byteLength(payload),
    });
    res.end(payload);
    return;
  }

  if (method === 'GET' && pathname === '/api/apks') {
    const items = db.list({
      q: urlObj.searchParams.get('q') || '',
      category: urlObj.searchParams.get('category') || 'all',
      tag: urlObj.searchParams.get('tag') || '',
      sort: urlObj.searchParams.get('sort') || 'newest',
      pinnedOnly: urlObj.searchParams.get('pinnedOnly') === 'true',
    });
    sendJson(res, 200, {
      items,
      stats: db.getStats(),
    });
    return;
  }

  if (method === 'POST' && pathname === '/api/apks') {
    let parsed;
    try {
      parsed = await parseMultipart(req, { tmpDir, maxFileBytes: MAX_FILE_BYTES });
    } catch (err) {
      sendJson(res, 400, { error: err.message || 'Lỗi khi nhận file upload' });
      return;
    }

    const uploadedFile = parsed.files[0];
    if (!uploadedFile) {
      sendJson(res, 400, { error: 'Vui lòng chọn một file .apk để tải lên' });
      return;
    }

    const origLower = (uploadedFile.originalFilename || '').toLowerCase();
    if (!origLower.endsWith('.apk')) {
      try {
        fs.unlinkSync(uploadedFile.tempPath);
      } catch {
        // ignore
      }
      sendJson(res, 400, { error: 'Chỉ hỗ trợ tải lên file có định dạng .apk' });
      return;
    }

    const id = crypto.randomUUID();
    const storedFilename = `${id}.apk`;
    const finalPath = path.join(storageDir, storedFilename);

    try {
      fs.renameSync(uploadedFile.tempPath, finalPath);
    } catch (err) {
      try {
        fs.unlinkSync(uploadedFile.tempPath);
      } catch {
        // ignore
      }
      sendJson(res, 500, { error: `Không thể lưu file vào kho: ${err.message}` });
      return;
    }

    // Chỉ đọc Manifest trên RAM nếu file <= 40MB để tránh lỗi tràn RAM (OOM) trên Render Free
    const apkMeta =
      uploadedFile.sizeBytes <= MAX_INSPECT_BYTES
        ? inspectApk(finalPath)
        : {
            appLabel: '',
            packageName: '',
            versionName: '',
            versionCode: null,
            minSdk: null,
            targetSdk: null,
            validZip: true,
            hasManifest: true,
          };

    const fields = parsed.fields;

    let downloadUrl = '';
    if (GITHUB_ENABLED) {
      try {
        downloadUrl = await uploadApkToGitHub(storedFilename, finalPath);
      } catch (err) {
        try {
          if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
        } catch {
          // ignore
        }
        sendJson(res, 502, { error: `Lỗi đẩy file APK lên GitHub Release: ${err.message}` });
        return;
      }

      try {
        if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
      } catch {
        // ignore
      }
    }

    const fallbackName = uploadedFile.originalFilename.replace(/\.apk$/i, '');
    const appName = (fields.appName || '').trim() || apkMeta.appLabel || fallbackName;
    const packageName = (fields.packageName || '').trim() || apkMeta.packageName || '';
    const versionName = (fields.versionName || '').trim() || apkMeta.versionName || '';
    const parsedVersionCode = fields.versionCode ? Number(fields.versionCode) : apkMeta.versionCode;
    const versionCode = Number.isFinite(parsedVersionCode) ? parsedVersionCode : null;

    const now = new Date().toISOString();
    const record = {
      id,
      appName,
      packageName,
      versionName,
      versionCode,
      minSdk: apkMeta.minSdk,
      targetSdk: apkMeta.targetSdk,
      validApk: apkMeta.validZip && apkMeta.hasManifest,
      category: (fields.category || '').trim() || 'Ứng dụng',
      tags: parseTags(fields.tags || ''),
      notes: (fields.notes || '').trim(),
      originalFilename: uploadedFile.originalFilename,
      storedFilename,
      downloadUrl,
      sizeBytes: uploadedFile.sizeBytes,
      sha256: uploadedFile.sha256,
      downloadCount: 0,
      pinned: fields.pinned === 'true',
      uploadedAt: now,
      updatedAt: now,
    };

    db.create(record);
    await db.flush();
    sendJson(res, 201, { item: record, apkMeta, stats: db.getStats() });
    return;
  }

  const itemMatch = /^\/api\/apks\/([^/]+)$/.exec(pathname);
  if (itemMatch) {
    const id = itemMatch[1];
    const existing = db.getById(id);
    if (!existing) {
      sendJson(res, 404, { error: 'Không tìm thấy file APK' });
      return;
    }

    if (method === 'GET') {
      sendJson(res, 200, { item: existing });
      return;
    }

    if (method === 'PATCH') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        sendJson(res, 400, { error: err.message });
        return;
      }

      const patch = {};
      if (typeof body.appName === 'string' && body.appName.trim()) patch.appName = body.appName.trim();
      if (typeof body.packageName === 'string') patch.packageName = body.packageName.trim();
      if (typeof body.versionName === 'string') patch.versionName = body.versionName.trim();
      if (body.versionCode !== undefined) {
        patch.versionCode = body.versionCode === '' || body.versionCode === null ? null : Number(body.versionCode);
      }
      if (typeof body.category === 'string' && body.category.trim()) patch.category = body.category.trim();
      if (body.tags !== undefined) patch.tags = parseTags(body.tags);
      if (typeof body.notes === 'string') patch.notes = body.notes.trim();
      if (typeof body.pinned === 'boolean') patch.pinned = body.pinned;

      const updated = db.update(id, patch);
      await db.flush();
      sendJson(res, 200, { item: updated, stats: db.getStats() });
      return;
    }

    if (method === 'DELETE') {
      const removed = db.remove(id);
      const filePath = path.join(storageDir, removed.storedFilename);
      try {
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      } catch {
        // ignore
      }
      if (GITHUB_ENABLED) {
        await deleteApkFromGitHub(removed.storedFilename);
      }
      await db.flush();
      sendJson(res, 200, { deletedId: id, stats: db.getStats() });
      return;
    }
  }

  sendJson(res, 404, { error: 'API endpoint không tồn tại' });
}

function createServer(options = {}) {
  const dataDir = options.dataDir || DATA_DIR;
  const storageDir = options.storageDir || STORAGE_DIR;
  const tmpDir = path.join(storageDir, '.tmp');
  const port = options.port || PORT;
  const adminPassword = options.adminPassword !== undefined ? options.adminPassword : ADMIN_PASSWORD;
  const publicBaseUrl = options.publicBaseUrl !== undefined ? options.publicBaseUrl : PUBLIC_BASE_URL;
  const protectDownload = options.protectDownload !== undefined ? options.protectDownload : PROTECT_DOWNLOAD;
  const authSecret = process.env.AUTH_SECRET || sha256Buf(`${adminPassword}:apk-vault-secret`).toString('hex');
  const db = new ApkDatabase(dataDir);
  const ctx = {
    db,
    dataDir,
    storageDir,
    tmpDir,
    port,
    adminPassword,
    publicBaseUrl,
    protectDownload,
    authSecret,
  };

  const ready = ensureDirsAndCleanup(dataDir, storageDir, tmpDir, db);
  const server = http.createServer(async (req, res) => {
    try {
      await ready;
    } catch (err) {
      console.error('Initialization error:', err);
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Lỗi khởi tạo cơ sở dữ liệu' });
      }
      return;
    }

    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (urlObj.pathname.startsWith('/api/')) {
      handleApi(req, res, urlObj, ctx).catch((err) => {
        console.error('API error:', err);
        if (!res.headersSent) {
          sendJson(res, 500, { error: 'Lỗi máy chủ nội bộ' });
        }
      });
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      res.end('Method Not Allowed');
      return;
    }

    serveStatic(req, res, urlObj.pathname);
  });

  server.ready = ready;
  return server;
}

if (require.main === module) {
  (async () => {
    const server = createServer();
    await server.ready;
    server.listen(PORT, HOST, () => {
      console.log('');
      console.log('==============================================');
      console.log('  APK Vault - Kho luu tru file APK noi bo');
      console.log('==============================================');
      console.log(`  Local:   http://localhost:${PORT}`);
      for (const lan of getLanAddresses()) {
        console.log(`  LAN:     ${lan.url}  (${lan.interface})`);
      }
      console.log(`  Storage: ${GITHUB_ENABLED ? 'GitHub Releases + Contents Sync' : STORAGE_DIR}`);
      console.log('==============================================');
      console.log('  Nhan Ctrl+C de dung may chu.');
      console.log('');
    });
  })().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}

module.exports = { createServer, STORAGE_DIR, DATA_DIR };
