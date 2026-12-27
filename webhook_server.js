const express = require('express');
const Busboy = require('busboy');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const PORT = Number(process.env.PORT || 3001);
const MAX_FILE_SIZE = Number(process.env.MAX_FILE_SIZE || 50 * 1024 * 1024);
const MAX_FILES = Number(process.env.MAX_FILES || 20);
const MAX_JSON = process.env.MAX_JSON || '25mb';
const ROOT = __dirname;
const TEMP_DIR = path.join(ROOT, 'temp_uploads');
const QUEUE_DIR = path.join(ROOT, 'pdf_queue');
const ALLOWED_ORIGINS = new Set((process.env.ALLOWED_ORIGINS || 'http://localhost:3001,http://127.0.0.1:3001,https://fragrance-purchase-yearling.ngrok-free.dev').split(',').map(s => s.trim()).filter(Boolean));
const API_KEY = process.env.WEBHOOK_API_KEY || '';

// Google API key for Gemini translation (set via Render environment variable)
const GOOGLE_API_KEY = process.env.GOOGLE_API_KEY || '';
function getServerTimeZone() {
  const candidate = process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate }).format();
    return candidate;
  } catch {
    return 'UTC';
  }
}

function safeSegment(value, label, max = 120) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value === '.' || value === '..' || /[\\/\0]/.test(value)) {
    throw new Error(`Invalid ${label}`);
  }
  return value.trim();
}
function safeFileName(value) {
  const name = safeSegment(value, 'file name', 180);
  if (!/^[\w .()\-]+$/.test(name) || name.startsWith('.')) throw new Error('Invalid file name');
  return name;
}
function safeDriveId(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{5,200}$/.test(value)) throw new Error('Invalid Drive file ID');
  return value;
}
function safeFolderPath(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Invalid folder path');
  const trimmed = value.trim();
  if (trimmed.length > 500) throw new Error('Invalid folder path');
  const segs = trimmed.split('/');
  const bad = segs.some(seg => seg === '..' || seg === '.' || seg.includes('\\') || seg.includes('\0'));
  if (bad) throw new Error('Invalid folder path');
  return trimmed;
}
function safeDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}(?:-\d{2})?$/.test(value)) throw new Error('Invalid date');
  return value;
}
function safeTaskId(value) {
  if (typeof value !== 'string' || !/^\d{7,8}$/.test(value)) throw new Error('Invalid task ID');
  return value;
}
function mediaExtension(mimetype, originalFilename) {
  const byMime = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'video/mp4': '.mp4', 'video/quicktime': '.mov', 'application/pdf': '.pdf' };
  if (byMime[mimetype]) return byMime[mimetype];
  const ext = path.extname(originalFilename || '').toLowerCase();
  return /^[.]([a-z0-9]{1,8})$/.test(ext) ? ext : '';
}
function descriptiveMediaName(metadata, originalFilename, mimetype, sequence) {
  const type = String(metadata?.type || '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'media';
  if (!/^[a-z0-9_-]{1,40}$/.test(type)) throw new Error('Invalid media type');
  const seq = Number(sequence);
  if (!Number.isInteger(seq) || seq < 1 || seq > 9999) throw new Error('Invalid media sequence');
  const extension = mediaExtension(mimetype, originalFilename);
  // The required unit-arrival photo is intentionally taskless; it belongs to
  // the trip folder, not an individual task folder.
  if (type === 'unit' && !metadata?.taskId) return `unit-arrival-${String(seq).padStart(2, '0')}${extension}`;
  const taskId = safeTaskId(String(metadata?.taskId || ''));
  return `${taskId}-${type}-${String(seq).padStart(2, '0')}${extension}`;
}
function jsonError(res, status, error) { return res.status(status).json({ success: false, error }); }
function ensureDir(dir) { fs.mkdirSync(dir, { recursive: true }); }
function atomicWrite(file, data) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
}
function queueItemFile(queueFile) {
  const name = safeFileName(queueFile);
  if (!name.endsWith('.json')) throw new Error('Invalid queue file');
  return path.join(QUEUE_DIR, name);
}
function requireApiKey(req, res, next) {
  if (API_KEY && req.get('x-api-key') !== API_KEY) return jsonError(res, 401, 'Unauthorized');
  next();
}

// ===== WhatsApp queue processor =====
let whatsappSock = null;
let whatsappInitError = null;
const WHATSAPP_POLL_INTERVAL = 5000;

async function initWhatsApp() {
  try {
    const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, makeCacheableSignalKeyStore } = require('@whiskeysockets/baileys');
    const pino = require('pino');
    const sessionDir = process.env.WHATSAPP_SESSION_DIR || path.join(process.env.USERPROFILE || '', '.openclaw', 'credentials', 'whatsapp', 'default');
    fs.mkdirSync(sessionDir, { recursive: true });
    const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
    whatsappSock = makeWASocket({
      auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' })) },
      logger: pino({ level: 'silent' }),
      printQRInTerminal: false,
      browser: ['Hermes Sender', 'Chrome', '1.0'],
    });
    whatsappSock.ev.on('creds.update', saveCreds);
    whatsappSock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
      if (qr) {
        console.log('WHATSAPP_QR_CODE:', qr);
        whatsappInitError = 'WhatsApp waiting for QR code scan — open WhatsApp and scan the code';
      }
      if (connection === 'open') {
        console.log('WhatsApp connected');
        whatsappInitError = null;
      }
      if (connection === 'close' && lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut) {
        setTimeout(() => initWhatsApp().catch(console.error), 5000);
      }
    });
  } catch (e) {
    whatsappInitError = e.message;
    console.error('WhatsApp init failed:', e.message);
  }
}

async function processWhatsappQueue() {
  if (!whatsappSock) return;
  ensureDir(QUEUE_DIR);
  for (const f of fs.readdirSync(QUEUE_DIR).filter(x => x.endsWith('.json'))) {
    let item;
    try { item = JSON.parse(fs.readFileSync(path.join(QUEUE_DIR, f), 'utf8')); } catch { continue; }
    if (!['pending', 'failed'].includes(item.status || 'pending')) continue;
    const filePath = path.join(QUEUE_DIR, f);
    item.status = 'sending';
    item.attempts = (item.attempts || 0) + 1;
    atomicWrite(filePath, JSON.stringify(item));
    try {
      if (item.type === 'status_update' || (item.message && !item.filePath)) {
        await whatsappSock.sendMessage(item.chatId, { text: item.message || '' });
      } else if (item.type === 'pdf_report' || item.filePath) {
        if (!fs.existsSync(item.filePath)) throw new Error(`missing PDF: ${item.filePath}`);
        const pdfBuffer = fs.readFileSync(item.filePath);
        await whatsappSock.sendMessage(item.chatId, {
          document: pdfBuffer,
          fileName: item.fileName || path.basename(item.filePath),
          mimetype: 'application/pdf',
          caption: item.caption || item.message || undefined
        });
      } else {
        throw new Error(`unsupported queue item type: ${item.type || '<missing>'}`);
      }
      fs.unlinkSync(filePath);
      if (item.type === 'pdf_report' && item.filePath && fs.existsSync(item.filePath)) fs.unlinkSync(item.filePath);
    } catch (error) {
      item.status = 'failed';
      item.error = error.message;
      atomicWrite(filePath, JSON.stringify(item));
      console.error(`Failed to send ${f}: ${error.message}`);
    }
  }
}

function runPythonScript(scriptPath, args) {
  return new Promise(resolve => {
    const child = spawn(process.env.PYTHON || 'python', [scriptPath, ...args], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', d => { stdout += d.toString(); });
    child.stderr.on('data', d => { stderr += d.toString(); });
    child.on('error', err => resolve({ success: false, error: err.message }));
    child.on('close', code => {
      if (code !== 0) return resolve({ success: false, error: stderr.trim() || `Exit code ${code}` });
      try { resolve(JSON.parse(stdout.trim())); } catch { resolve({ success: false, error: 'Drive helper returned invalid JSON' }); }
    });
  });
}
function ensureDriveFolder(property, unit, date, taskIds) { return runPythonScript(path.join(ROOT, 'upload_to_drive.py'), ['ensure-folder', property, unit, date, taskIds.join(',')]); }
function batchUploadToDrive(files, folderPath) { return runPythonScript(path.join(ROOT, 'upload_to_drive.py'), ['batch-upload', folderPath, JSON.stringify(files)]); }
function uploadFileToDrive(filePath, fileName, folderPath) { return runPythonScript(path.join(ROOT, 'upload_to_drive.py'), ['upload', filePath, fileName, folderPath]); }
function deleteDriveFile(id) { return runPythonScript(path.join(ROOT, 'upload_to_drive.py'), ['delete', id]); }
function downloadDriveMedia(id, output) { return runPythonScript(path.join(ROOT, 'upload_to_drive.py'), ['download-media', id, output]); }
function readSharedState(folderPath) { return runPythonScript(path.join(ROOT, 'upload_to_drive.py'), ['read-state', folderPath]); }
function writeSharedState(folderPath, state, expectedModifiedTime) {
  const stateFile = path.join(TEMP_DIR, `state-${crypto.randomUUID()}.json`);
  fs.writeFileSync(stateFile, JSON.stringify(state), 'utf8');
  try {
    const args = ['write-state', folderPath, stateFile];
    if (expectedModifiedTime) args.push(expectedModifiedTime);
    return runPythonScript(path.join(ROOT, 'upload_to_drive.py'), args).finally(() => {
      try { fs.unlinkSync(stateFile); } catch {}
    });
  } catch (e) {
    try { fs.unlinkSync(stateFile); } catch {}
    throw e;
  }
}
function parseMultipart(req) {
  return new Promise((resolve, reject) => {
    let bb;
    try { bb = Busboy({ headers: req.headers, limits: { fileSize: MAX_FILE_SIZE, files: MAX_FILES, fields: 100, fieldSize: 1024 * 1024 } }); } catch (e) { return reject(e); }
    ensureDir(TEMP_DIR); const fields = {}; const files = []; let failed = false; let pendingFiles = 0; let finished = false;
    const maybeResolve = () => { if (!failed && finished && pendingFiles === 0) resolve({ fields, files }); };
    bb.on('field', (name, value) => { fields[name] = value; });
    bb.on('file', (fieldname, stream, info) => {
      pendingFiles += 1;
      const tempPath = path.join(TEMP_DIR, `${crypto.randomUUID()}.upload`);
      const out = fs.createWriteStream(tempPath, { mode: 0o600 });
      let size = 0; let tooLarge = false;
      stream.on('data', chunk => { size += chunk.length; if (size > MAX_FILE_SIZE) tooLarge = true; });
      stream.pipe(out);
      out.on('close', () => {
        pendingFiles -= 1;
        if (tooLarge) { failed = true; try { fs.unlinkSync(tempPath); } catch {} ; reject(new Error('File too large')); return; }
        files.push({ fieldname, filepath: tempPath, originalFilename: info.filename, mimetype: info.mimeType, size });
        maybeResolve();
      });
      out.on('error', reject);
    });
    bb.on('filesLimit', () => reject(new Error('Too many files')));
    bb.on('error', reject);
    bb.on('finish', () => { finished = true; maybeResolve(); });
    req.pipe(bb);
  });
}
function cleanup(files) { for (const f of files || []) { try { fs.unlinkSync(f.filepath || f); } catch {} } }

function createApp(dependencies = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.static(__dirname));
  app.use((req, res, next) => {
    const origin = req.get('origin');
    if (origin && ALLOWED_ORIGINS.has(origin)) res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin'); res.set('Access-Control-Allow-Methods', 'GET,POST,OPTIONS'); res.set('Access-Control-Allow-Headers', 'Content-Type,X-API-Key');
    if (req.method === 'OPTIONS') return res.sendStatus(origin && ALLOWED_ORIGINS.has(origin) ? 204 : 403);
    next();
  });
  app.use((req, res, next) => req.is('multipart/form-data') ? next() : express.json({ limit: MAX_JSON })(req, res, next));

  app.get('/health', (req, res) => res.json({ status: 'ok', timestamp: new Date().toISOString() }));
  app.get('/server-time', (req, res) => res.json({ serverTime: Date.now(), timeZone: getServerTimeZone() }));
  app.post('/api/ensure-folder', requireApiKey, async (req, res) => {
    try {
      const property = safeSegment(req.body?.property, 'property'); const unit = safeSegment(String(req.body?.unit ?? ''), 'unit'); const date = safeDate(req.body?.date);
      const taskIds = Array.isArray(req.body?.taskIds) ? req.body.taskIds.map(safeTaskId) : [];
      res.json(await ensureDriveFolder(property, unit, date, taskIds));
    } catch (e) { jsonError(res, 400, e.message); }
  });
  app.post('/api/sync-media', requireApiKey, async (req, res) => {
    let parsed;
    try {
      parsed = await parseMultipart(req);
      const folderPath = safeFolderPath(parsed.fields.folderPath);
      const validPrefix = /^[A-Za-z0-9 _\\-]{1,80}\/Unit [A-Za-z0-9 _\-]{1,40}\/\d{4}-\d{2}\/\d{7,8}-Trip\d+$/;
      if (!validPrefix.test(folderPath) || folderPath.includes('..')) throw new Error('Invalid folder path');
      if (!/^([^/]+\/){3,4}[^/]+$/.test(folderPath) || folderPath.includes('..')) throw new Error('Invalid folder path');
      let aggregateMetadata = [];
      if (parsed.fields.metadata) {
        aggregateMetadata = JSON.parse(parsed.fields.metadata);
        if (!Array.isArray(aggregateMetadata)) throw new Error('Invalid metadata');
      }
      const infos = parsed.files.map((file, i) => {
        const metadataKey = `metadata_${file.fieldname}`;
        const fallbackKey = `metadata_${i}`;
        let metadata = {};
        const raw = parsed.fields[metadataKey] ?? parsed.fields[fallbackKey];
        if (raw) metadata = JSON.parse(raw);
        else if (aggregateMetadata[i] && typeof aggregateMetadata[i] === 'object') metadata = aggregateMetadata[i];
        return { filePath: file.filepath, fileName: descriptiveMediaName(metadata, file.originalFilename, file.mimetype, i + 1), metadata };
      });
      if (!infos.length) throw new Error('At least one file is required');
      const result = await (dependencies.batchUploadToDrive || batchUploadToDrive)(infos, folderPath);
      if (!result.success) {
        cleanup(parsed.files);
        return res.status(502).json({ success: false, error: result.error || 'Drive batch upload failed', files: Array.isArray(result.results) ? result.results : [], results: Array.isArray(result.results) ? result.results : [], partial: Boolean(result.results?.some(item => item.success)) });
      }
      cleanup(parsed.files);
      const filesResult = Array.isArray(result.results) ? result.results.map(item => ({ ...item, driveFileId: item.fileId || item.driveFileId || null, driveUrl: item.webViewLink || item.driveUrl || null })) : [];
      const files = filesResult;
      const success = files.length === infos.length && files.every(f => f.success && f.driveFileId && f.driveUrl);
      res.status(success ? 200 : 502).json({ success, files: filesResult, results: filesResult, partial: files.some(f => !f.success) });
    } catch (e) { cleanup(parsed?.files); jsonError(res, e.message.includes('Invalid') || e.message.includes('required') ? 400 : 502, e.message); }
  });
  app.post('/api/delete-media', requireApiKey, async (req, res) => { try { res.json(await deleteDriveFile(safeDriveId(req.body?.driveFileId))); } catch (e) { jsonError(res, 400, e.message); } });
  app.post('/api/media/download', requireApiKey, async (req, res) => {
    let tempPath;
    try {
      const id = safeDriveId(req.body?.driveFileId);
      ensureDir(TEMP_DIR);
      tempPath = path.join(TEMP_DIR, `drive-${crypto.randomUUID()}.media`);
      const result = await downloadDriveMedia(id, tempPath);
      if (!result.success || !fs.existsSync(tempPath)) return jsonError(res, 502, result.error || 'Drive media download failed');
      res.set('Cache-Control', 'private, no-store');
      res.type(safeFileName(req.body?.fileName || 'restored-image.jpg').split('.').pop());
      res.sendFile(tempPath, error => { try { fs.unlinkSync(tempPath); } catch {} if (error && !res.headersSent) jsonError(res, 502, 'Could not serve restored media'); });
    } catch (e) { if (tempPath) try { fs.unlinkSync(tempPath); } catch {} jsonError(res, 400, e.message); }
  });
  app.post('/api/form-state/read', requireApiKey, async (req, res) => {
    try { const folderPath = safeFolderPath(req.body?.folderPath); const valid = /^[A-Za-z0-9 _\\-]{1,80}\/Unit [A-Za-z0-9 _\\-]{1,40}\/\d{4}-\d{2}\/\d{7,8}-Trip\d+$/.test(folderPath); if (!valid) throw new Error('Invalid folder path'); res.json(await readSharedState(folderPath)); } catch (e) { jsonError(res, 400, e.message); }
  });
  app.post('/api/form-state/write', requireApiKey, async (req, res) => {
    try {
      const folderPath = safeFolderPath(req.body?.folderPath); const valid = /^[A-Za-z0-9 _\\-]{1,80}\/Unit [A-Za-z0-9 _\\-]{1,40}\/\d{4}-\d{2}\/\d{7,8}-Trip\d+$/.test(folderPath); if (!valid) throw new Error('Invalid folder path');
      const state = req.body?.state; if (!state || typeof state !== 'object' || !state.savedAt || !state.taskStates || JSON.stringify(state).length > 2 * 1024 * 1024) throw new Error('Invalid shared state');
      const result = await writeSharedState(folderPath, state, req.body?.expectedModifiedTime); if (result.conflict) return res.status(409).json(result); res.status(result.success ? 200 : 502).json(result);
    } catch (e) { jsonError(res, 400, e.message); }
  });
  app.post('/api/send-pdf', requireApiKey, async (req, res) => {
    try {
      const body = req.body || {}; const fileName = safeFileName(body.fileName); if (typeof body.pdfBase64 !== 'string' || body.pdfBase64.length > 25 * 1024 * 1024) throw new Error('Invalid PDF payload');
      if (!/^[A-Za-z0-9+/]+=*$/.test(body.pdfBase64)) throw new Error('Invalid PDF encoding');
      const buffer = Buffer.from(body.pdfBase64, 'base64'); if (buffer.length < 5 || buffer.subarray(0, 5).toString() !== '%PDF-') throw new Error('Invalid PDF data');
      const filePath = path.join(QUEUE_DIR, fileName); ensureDir(QUEUE_DIR);
      const tempPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
      fs.writeFileSync(tempPath, buffer, { mode: 0o600 });
      fs.renameSync(tempPath, filePath); // durable binary staging, never user-controlled directories
      const driveResult = await uploadFileToDrive(filePath, fileName, body.driveFolderPath || '');
      if (!driveResult.success) return res.status(502).json({ success: false, message: 'PDF staged but Drive upload failed', error: driveResult.error });
      if (body.chatId) {
        const id = `pdf_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`; const queueFile = `${id}.json`;
        atomicWrite(path.join(QUEUE_DIR, queueFile), JSON.stringify({ queueFile, fileName, filePath, chatId: body.chatId, message: `Task completion report: ${driveResult.webViewLink}`, status: 'pending', type: 'pdf_report', timestamp: new Date().toISOString() }));
      }
      res.json({ success: true, driveLink: driveResult.webViewLink, driveFileId: driveResult.fileId });
    } catch (e) { jsonError(res, 400, e.message); }
  });
  app.post('/api/send-status', requireApiKey, (req, res) => { try { const b = req.body || {}; if (!b.chatId) throw new Error('Missing chatId'); const message = b.message || b.eventType; if (!message) throw new Error('Missing message or eventType'); const id = `status_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`; const queueFile = `${id}.json`; atomicWrite(path.join(QUEUE_DIR, queueFile), JSON.stringify({ queueFile, chatId: b.chatId, message, status: 'pending', type: 'status_update', timestamp: new Date().toISOString() })); res.json({ success: true, queued: true, queueFile }); } catch (e) { jsonError(res, 400, e.message); } });
  app.post('/api/translate', requireApiKey, async (req, res) => {
    try {
      const { text, targetLang = 'en', sourceLang = 'auto' } = req.body || {};
      if (!text || typeof text !== 'string' || text.trim().length === 0) throw new Error('Missing text');
      if (!process.env.GOOGLE_API_KEY) throw new Error('Google API key not configured on server');
      const langLabel = sourceLang === 'auto' ? 'the source language' : sourceLang;
      const prompt = `Translate the following text from ${langLabel} to ${targetLang}. Output ONLY the translated text, no explanations, no quotes, no markdown:\n\n${text.trim()}`;
      const fetchResp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(process.env.GOOGLE_API_KEY)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
      });
      if (!fetchResp.ok) throw new Error(`Translation API error: ${fetchResp.status}`);
      const data = await fetchResp.json();
      const translated = data.candidates?.[0]?.content?.parts?.[0]?.text || text;
      res.json({ success: true, translatedText: translated.trim() });
    } catch (e) { jsonError(res, 500, e.message); }
  });
  app.get('/queue', requireApiKey, (req, res) => { ensureDir(QUEUE_DIR); const queue = []; for (const f of fs.readdirSync(QUEUE_DIR).filter(x => x.endsWith('.json'))) { try { const item = JSON.parse(fs.readFileSync(path.join(QUEUE_DIR, f), 'utf8')); if (item.status === 'pending' || item.status === 'sending' || item.status === 'failed') queue.push(item); } catch {} } res.json({ queue }); });
  app.post('/queue/sent', requireApiKey, (req, res) => { try { const target = req.body?.queueFile || req.body?.fileName; const file = queueItemFile(target); if (!fs.existsSync(file)) return jsonError(res, 404, 'Queue item not found'); fs.unlinkSync(file); if (req.body.filePath && path.dirname(path.resolve(req.body.filePath)) === path.resolve(QUEUE_DIR)) try { fs.unlinkSync(req.body.filePath); } catch {} res.json({ success: true, queueFile: path.basename(file) }); } catch (e) { jsonError(res, 400, e.message); } });
  return app;
}

const app = createApp();
if (require.main === module) {
  const server = app.listen(PORT, () => {
    console.log(`Webhook server listening on ${PORT}`);
    initWhatsApp().catch(console.error);
    setInterval(processWhatsappQueue, WHATSAPP_POLL_INTERVAL);
  });
}
module.exports = { app, createApp, safeFileName, safeTaskId, safeDate, parseMultipart, atomicWrite, descriptiveMediaName, initWhatsApp, processWhatsappQueue };
