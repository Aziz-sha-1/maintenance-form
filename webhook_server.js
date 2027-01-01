const express = require('express');
const Busboy = require('busboy');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const drive = require('./drive');
const { DriveError, DRIVE_ERROR_CLASSIFICATION } = drive;

const PORT = Number(process.env.PORT || 3001);
const MAX_FILE_SIZE = Number(process.env.MAX_FILE_SIZE || 50 * 1024 * 1024);
const MAX_FILES = Number(process.env.MAX_FILES || 20);
const MAX_JSON = process.env.MAX_JSON || '25mb';
const ROOT = __dirname;
const TEMP_DIR = path.join(ROOT, 'temp_uploads');
const QUEUE_DIR = path.join(ROOT, 'pdf_queue');
const ALLOWED_ORIGINS = new Set((process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean));
const API_KEY = process.env.WEBHOOK_API_KEY || '';
const APP_ORIGIN = process.env.APP_ORIGIN || '';

// ---- Startup validation for required environment variables (only when running as main, not during tests) ----
if (require.main === module) {
  const REQUIRED_ENV_VARS = [
    'SIGNING_SECRET',
    'WEBHOOK_API_KEY',
    'APP_ORIGIN',
    'GOOGLE_API_KEY',
    'GOOGLE_TOKEN_JSON',
    'GOOGLE_CLIENT_SECRET_JSON'
  ];
  for (const key of REQUIRED_ENV_VARS) {
    if (!process.env[key]) {
      throw new Error(`Missing required environment variable: ${key}`);
    }
  }
}

function getSigningSecret() {
  const secret = process.env.SIGNING_SECRET;
  if (!secret || secret.trim() === '') {
    throw new Error('SIGNING_SECRET is not configured');
  }
  return secret;
}

// ---- Session configuration ----
const SESSION_COOKIE_NAME = 'mf_session';
const REFRESH_COOKIE_NAME = 'mf_refresh';
const CSRF_COOKIE_NAME = 'mf_csrf';
const ACCESS_TOKEN_TTL_SEC = 24 * 60 * 60;           // 24 hours — minimum token lifetime
const REFRESH_TOKEN_TTL_SEC = 30 * 24 * 60 * 60;     // 30 days — long-lived refresh token
const ACCESS_TOKEN_TTL_MS = ACCESS_TOKEN_TTL_SEC * 1000;
const REFRESH_TOKEN_TTL_MS = REFRESH_TOKEN_TTL_SEC * 1000;
const TOKEN_TTL_SEC = 24 * 60 * 60;                   // 24 hours — signed link lifetime
const ISSUER = 'hermes-maintenance-form';
const AUDIENCE = 'maintenance-form';

// In-memory replay cache for jti (token IDs) to prevent replay attacks
// Map<jti, expiresAt> — entries auto-expire after TOKEN_TTL_SEC (seconds)
// ---- Replay cache with file persistence (best-effort, survives restarts within same deployment) ----
const REPLAY_CACHE_FILE = path.join(__dirname, 'replay_cache.json');
const replayCache = new Map();

// Sessions and CSRF tokens — stateless architecture (no in-memory session Map).
// Exported as empty Maps for test compatibility (restart simulation).
const sessions = new Map();
const csrfTokens = new Map();

function isMsTimestamp(ts) {
  return ts > 1e12;
}

function computeCacheChecksum(data) {
  const str = JSON.stringify(data);
  return crypto.createHash('sha256').update(str).digest('hex');
}

function loadReplayCache() {
  try {
    if (fs.existsSync(REPLAY_CACHE_FILE)) {
      const content = fs.readFileSync(REPLAY_CACHE_FILE, 'utf8');
      const parsed = JSON.parse(content);
      // Support both old format (direct object) and new format (with checksum)
      let data = parsed;
      let checksum = null;
      if (parsed && typeof parsed === 'object' && 'data' in parsed && 'checksum' in parsed) {
        data = parsed.data;
        checksum = parsed.checksum;
        const expectedChecksum = computeCacheChecksum(data);
        if (checksum !== expectedChecksum) {
          // Corrupted cache — do NOT silently replace with empty. Log error and preserve file for investigation.
          console.error('Replay cache checksum mismatch — cache may be corrupted or tampered. Preserving file for investigation. Replay protection will start fresh in-memory only.');
          // Do not load corrupted data — but do not delete the file
          return;
        }
      }
      const nowSecVal = nowSec();
      const nowMsVal = nowMs();
      for (const [jti, exp] of Object.entries(data)) {
        const expNum = Number(exp);
        const now = isMsTimestamp(expNum) ? nowMsVal : nowSecVal;
        if (expNum > now) replayCache.set(jti, expNum);
      }
    }
  } catch (e) {
    console.warn('Failed to load replay cache:', e.message);
  }
}

function saveReplayCache() {
  const data = {};
  const nowSecVal = nowSec();
  const nowMsVal = nowMs();
  for (const [jti, exp] of replayCache.entries()) {
    const now = isMsTimestamp(exp) ? nowMsVal : nowSecVal;
    if (exp > now) data[jti] = exp;
  }
  const checksum = computeCacheChecksum(data);
  const wrapper = { data, checksum, savedAt: new Date().toISOString() };
  const content = JSON.stringify(wrapper);

  // Atomic write: temp file + flush + rename (Windows-safe)
  const tmpFile = REPLAY_CACHE_FILE + '.tmp.' + process.pid + '.' + Date.now() + '.' + Math.random().toString(36).slice(2);
  try {
    fs.writeFileSync(tmpFile, content, 'utf8');
    try {
      const fd = fs.openSync(tmpFile, 'r');
      fs.fsyncSync(fd);
      fs.closeSync(fd);
    } catch (fsyncErr) {
      // fsync not available (e.g., Windows) — rely on OS write caching
    }
    // Windows: delete destination first if exists, then rename
    try {
      if (fs.existsSync(REPLAY_CACHE_FILE)) {
        fs.unlinkSync(REPLAY_CACHE_FILE);
      }
    } catch (e) {
      // Ignore unlink errors
    }
    fs.renameSync(tmpFile, REPLAY_CACHE_FILE);
  } catch (e) {
    try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch {}
    throw new Error('Replay cache persistence failed: ' + e.message);
  }
}

// Load on startup
loadReplayCache();

// In-memory rate limiter: ip -> { count, resetAt }
const rateLimitMap = new Map();

// Refresh token rotation tracking: jti -> { version, latestRefreshTokenJti }
// Best-effort in-memory store (lost on restart, but provides rotation within session)
const refreshTokenVersions = new Map();
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX = 60;

// Task-scoped sensitive data store: taskId -> { address, importantNotes, accessInfo, ... }
// Populated server-side (Code.gs posts task data via x-api-key; never in token or URL).
// Technician retrieves via authenticated GET /api/task-data after session exchange.
const taskDataStore = new Map();
const TASK_DATA_FILE = path.join(__dirname, 'task_data_store.json');
function computeTaskDataChecksum(data) {
  const str = JSON.stringify(data);
  return crypto.createHash('sha256').update(str).digest('hex');
}
function saveTaskDataStore() {
  const obj = Object.fromEntries(taskDataStore.entries());
  const checksum = computeTaskDataChecksum(obj);
  const wrapper = { data: obj, checksum, savedAt: new Date().toISOString() };
  const content = JSON.stringify(wrapper, null, 2);
  atomicWrite(TASK_DATA_FILE, content);
}
function loadTaskDataStore() {
  try {
    if (fs.existsSync(TASK_DATA_FILE)) {
      const content = fs.readFileSync(TASK_DATA_FILE, 'utf8');
      const parsed = JSON.parse(content);
      let data = parsed;
      if (parsed && typeof parsed === 'object' && 'data' in parsed && 'checksum' in parsed) {
        data = parsed.data;
        const checksum = parsed.checksum;
        const expectedChecksum = computeTaskDataChecksum(data);
        if (checksum !== expectedChecksum) {
          // Corrupted store — do NOT silently replace with empty. Log error and preserve file for investigation.
          console.error('Task data store checksum mismatch — store may be corrupted or tampered. Preserving file for investigation. Task data will start fresh in-memory only.');
          // Do not load corrupted data — but do not delete the file
          return;
        }
      }
      for (const [k, v] of Object.entries(data)) {
        taskDataStore.set(k, v);
      }
    }
  } catch (e) {
    console.error('Failed to load task data store:', e);
  }
}
loadTaskDataStore();

// ---- Utility functions ----
function base64urlEncode(buf) {
  return Buffer.from(buf).toString('base64url');
}

function base64urlDecode(str) {
  return Buffer.from(str, 'base64url');
}

function canonicalJson(value) {
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item === undefined || typeof item === 'function' || typeof item === 'symbol' || typeof item === 'bigint') {
        throw new TypeError('Unsupported value in canonical JSON');
      }
    }
    return '[' + value.map(canonicalJson).join(',') + ']';
  }
  if (typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      throw new TypeError('Only plain objects are supported');
    }
    const keys = Object.keys(value).sort();
    return '{' + keys.map(key =>
      JSON.stringify(key) + ':' + canonicalJson(value[key])
    ).join(',') + '}';
  }
  if (typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError('Non-finite number in canonical JSON');
    }
    return JSON.stringify(value);
  }
  throw new TypeError('Unsupported value in canonical JSON');
}

function nowMs() { return Date.now(); }
function nowSec() { return Math.floor(Date.now() / 1000); }

function safeSegment(value, label, max = 120) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value === '.' || value === '..' || /[\\\\/\\0]/.test(value)) {
    throw new Error(`Invalid ${label}`);
  }
  return value.trim();
}

function safeFileName(value) {
  const name = safeSegment(value, 'file name', 180);
  if (!/^[\w .()-]+$/.test(name) || name.startsWith('.')) throw new Error('Invalid file name');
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
  if (typeof value !== 'string' || !/^\d{7,8}$/.test(value)) {
    throw new Error('Invalid task ID: must be 7-8 digits');
  }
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
  if (type === 'unit' && !metadata?.taskId) return `unit-arrival-${String(seq).padStart(2, '0')}${extension}`;
  const taskId = safeTaskId(String(metadata?.taskId || ''));
  return `${taskId}-${type}-${String(seq).padStart(2, '0')}${extension}`;
}

function jsonError(res, status, error) { 
  // Sanitize 500 errors to prevent information disclosure
  const safeError = status >= 500 ? 'Internal server error' : error;
  return res.status(status).json({ success: false, error: safeError }); 
}

// Global error handler middleware for uncaught errors
function errorHandler(err, req, res, next) {
  console.error('Unhandled error:', err);
  // Don't leak stack traces or internal details
  const status = err.status || 500;
  const message = status >= 500 ? 'Internal server error' : (err.message || 'Error');
  res.status(status).json({ success: false, error: message });
}

// ---- Drive error classification for endpoints ----
function classifyDriveError(err) {
  if (err instanceof DriveError) {
    return {
      status: err.statusCode || 502,
      classification: err.classification,
      message: err.message,
    };
  }
  return {
    status: 502,
    classification: DRIVE_ERROR_CLASSIFICATION.DRIVE_API_FAILURE,
    message: sanitizeDriveMessage(String(err.message || err)),
  };
}

function sanitizeDriveMessage(msg) {
  return String(msg).replace(/[A-Za-z0-9\\-_]{20,}/g, '[REDACTED]');
}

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

function parseCookies(req) {
  const cookieHeader = req.get('cookie') || '';
  const cookies = {};
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (name) cookies[name] = value;
  }
  return cookies;
}

function setCookie(res, name, value, opts = {}) {
  const parts = [`${name}=${value}`, `path=${opts.path || '/'}`];
  if (opts.maxAge !== undefined) parts.push(`Max-Age=${opts.maxAge}`);
  if (opts.httpOnly) parts.push('HttpOnly');
  if (opts.secure) parts.push('Secure');
  if (opts.sameSite) parts.push(`SameSite=${opts.sameSite}`);
  const cookie = parts.join('; ');
  const existing = res.getHeader('Set-Cookie');
  if (existing === undefined) {
    res.setHeader('Set-Cookie', cookie);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, cookie]);
  } else {
    res.setHeader('Set-Cookie', [existing, cookie]);
  }
}

function clearCookie(res, name, opts = {}) {
  setCookie(res, name, '', { ...opts, maxAge: 0 });
}

// ===== Signed token verification (HMAC-SHA256, JWT-like) ====
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function buildSignedTokenPayload(claims) {
  const taskId = claims.taskId || (claims.taskIds && claims.taskIds[0]);
  const taskIds = claims.taskIds || [taskId];
  const payload = {
    aud: AUDIENCE,
    exp: claims.exp || (nowSec() + TOKEN_TTL_SEC),
    formData: claims.formData || {},
    iat: claims.iat || nowSec(),
    iss: ISSUER,
    jti: claims.jti || crypto.randomUUID(),
    propertyId: claims.propertyId,
    taskId,
    taskIds,
    techId: claims.techId
  };
  return canonicalJson(payload);
}

function signToken(headerB64, payloadB64) {
  const signingInput = `${headerB64}.${payloadB64}`;
  return crypto.createHmac('sha256', getSigningSecret()).update(signingInput).digest('base64url');
}

function generateSignedToken(claims) {
  const header = canonicalJson({ alg: 'HS256', typ: 'JWT' });
  const payload = buildSignedTokenPayload(claims);
  const headerB64 = base64urlEncode(header);
  const payloadB64 = base64urlEncode(payload);
  const signature = signToken(headerB64, payloadB64);
  return `${headerB64}.${payloadB64}.${signature}`;
}

function checkReplayCache(jti) {
  const nowSecVal = nowSec();
  const nowMsVal = nowMs();
  const entry = replayCache.get(jti);
  if (entry) {
    const now = isMsTimestamp(entry) ? nowMsVal : nowSecVal;
    if (now < entry) {
      return true; // Replay detected
    }
    replayCache.delete(jti); // Expired entry, clean up
  }
  return false;
}

function addToReplayCache(jti, exp) {
  replayCache.set(jti, exp);
  // Cleanup old entries periodically
  if (replayCache.size > 10000) {
    const nowSecVal = nowSec();
    const nowMsVal = nowMs();
    for (const [key, expiry] of replayCache.entries()) {
      const now = isMsTimestamp(expiry) ? nowMsVal : nowSecVal;
      if (now > expiry) replayCache.delete(key);
    }
  }
  // Persist to file — propagate failures so caller knows replay protection is at risk
  saveReplayCache();
}

function verifySignedToken(token, options = {}) {
  const { skipReplayCache = false, allowReuse = false } = options;
  if (!token || typeof token !== 'string') return null;
  let secret;
  try { secret = getSigningSecret(); } catch { return null; }
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  const signingInput = `${headerB64}.${payloadB64}`;
  const expectedSig = crypto.createHmac('sha256', secret).update(signingInput).digest('base64url');
  if (!timingSafeEqual(sigB64, expectedSig)) return null;

  let header, payload;
  try {
    header = JSON.parse(base64urlDecode(headerB64).toString('utf8'));
    payload = JSON.parse(base64urlDecode(payloadB64).toString('utf8'));
  } catch { return null; }

  if (header.alg !== 'HS256' || header.typ !== 'JWT') return null;
  if (payload.iss !== ISSUER) return null;
  if (payload.aud !== AUDIENCE) return null;

  const exp = Number(payload.exp);
  const iat = Number(payload.iat);
  const nowSecVal = nowSec();
  const nowMsVal = nowMs();

  // Detect timestamp format: milliseconds (> 1e12) vs seconds (< 1e12)
  // JWT standard uses seconds; tokens created before this fix used milliseconds
  const isMsFormat = exp > 1e12 || iat > 1e12;
  const now = isMsFormat ? nowMsVal : nowSecVal;
  const tokenTtlMs = isMsFormat ? TOKEN_TTL_SEC * 1000 : TOKEN_TTL_SEC;

  if (!Number.isFinite(exp) || now > exp) return { error: 'TOKEN_EXPIRED', payload };
  if (!Number.isFinite(iat) || iat > now + (isMsFormat ? 60000 : 60)) return { error: 'TOKEN_FUTURE', payload };
  if (exp - iat > tokenTtlMs) return { error: 'TOKEN_TTL_EXCEEDED', payload };

  // Replay protection — only for non-session callers (refresh-token rotation families)
  // Session exchange and browser reloads with same token are legitimate; skipReplayCache=true for those paths
  if (!skipReplayCache && !allowReuse && payload.jti && checkReplayCache(payload.jti)) {
    return { error: 'TOKEN_REPLAYED', payload };
  }

  // Required claims
  if (!payload.taskId || !/^\d{7,8}$/.test(String(payload.taskId))) return null;
  // Backward compatibility: if taskIds missing but taskId present, create array
  if (!payload.taskIds || !Array.isArray(payload.taskIds) || payload.taskIds.length === 0) {
    if (payload.taskId) {
      payload.taskIds = [payload.taskId];
    } else {
      return null;
    }
  }
  for (const tid of payload.taskIds) {
    if (!/^\d{7,8}$/.test(String(tid))) return null;
  }
  if (!payload.techId || typeof payload.techId !== 'string') return null;
  if (!payload.propertyId || typeof payload.propertyId !== 'string') return null;
  if (!payload.jti || typeof payload.jti !== 'string') return null;
  if (!payload.formData || typeof payload.formData !== 'object') return null;

  // Add to replay cache (unless skipped) — if persistence fails, reject token to avoid accepting without replay protection
  if (!skipReplayCache && !allowReuse && payload.jti) {
    try {
      addToReplayCache(payload.jti, exp);
    } catch (e) {
      console.error('Replay cache persistence failed, rejecting token:', e.message);
      return { error: 'SERVICE_UNAVAILABLE', payload, details: 'Replay protection unavailable' };
    }
  }

  return payload;
}

// ---- Stateless JWT tokens (access + refresh) ----
function generateAccessToken(sessionClaims) {
  const header = canonicalJson({ alg: 'HS256', typ: 'JWT' });
  const payload = canonicalJson({
    aud: AUDIENCE,
    exp: nowSec() + ACCESS_TOKEN_TTL_SEC,
    iat: nowSec(),
    iss: ISSUER,
    jti: crypto.randomUUID(),
    scope: 'access',
    taskId: sessionClaims.taskId,
    taskIds: sessionClaims.taskIds,
    techId: sessionClaims.techId,
    propertyId: sessionClaims.propertyId,
    formData: sessionClaims.formData || {}
  });
  const headerB64 = base64urlEncode(header);
  const payloadB64 = base64urlEncode(payload);
  const signature = signToken(headerB64, payloadB64);
  return `${headerB64}.${payloadB64}.${signature}`;
}

function generateRefreshToken(sessionClaims) {
  const header = canonicalJson({ alg: 'HS256', typ: 'JWT' });
  const familyId = crypto.randomUUID();
  const version = 1;
  const payload = canonicalJson({
    aud: AUDIENCE,
    exp: nowSec() + REFRESH_TOKEN_TTL_SEC,
    iat: nowSec(),
    iss: ISSUER,
    jti: crypto.randomUUID(),
    fid: familyId, // Family ID for rotation tracking
    ver: version,  // Version for rotation
    scope: 'refresh',
    taskId: sessionClaims.taskId,
    taskIds: sessionClaims.taskIds,
    techId: sessionClaims.techId,
    propertyId: sessionClaims.propertyId,
    formData: sessionClaims.formData || {}
  });
  const headerB64 = base64urlEncode(header);
  const payloadB64 = base64urlEncode(payload);
  const signature = signToken(headerB64, payloadB64);
  return `${headerB64}.${payloadB64}.${signature}`;
}

function verifyAccessToken(token) {
  if (!token || typeof token !== 'string') return null;
  let secret;
  try { secret = getSigningSecret(); } catch { return null; }
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  const signingInput = `${headerB64}.${payloadB64}`;
  const expectedSig = crypto.createHmac('sha256', secret).update(signingInput).digest('base64url');
  if (!timingSafeEqual(sigB64, expectedSig)) return null;

  let header, payload;
  try {
    header = JSON.parse(base64urlDecode(headerB64).toString('utf8'));
    payload = JSON.parse(base64urlDecode(payloadB64).toString('utf8'));
  } catch { return null; }

  if (header.alg !== 'HS256' || header.typ !== 'JWT') return null;
  if (payload.iss !== ISSUER) return null;
  if (payload.aud !== AUDIENCE) return null;
  if (payload.scope !== 'access') return null;

  const exp = Number(payload.exp);
  const nowSecVal = nowSec();
  const nowMsVal = nowMs();
  const isMsFormat = exp > 1e12;
  const now = isMsFormat ? nowMsVal : nowSecVal;

  if (!Number.isFinite(exp) || now > exp) return { error: 'TOKEN_EXPIRED', payload };

  return payload;
}

function verifyRefreshToken(token) {
  if (!token || typeof token !== 'string') return null;
  let secret;
  try { secret = getSigningSecret(); } catch { return null; }
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  const signingInput = `${headerB64}.${payloadB64}`;
  const expectedSig = crypto.createHmac('sha256', secret).update(signingInput).digest('base64url');
  if (!timingSafeEqual(sigB64, expectedSig)) return null;

  let header, payload;
  try {
    header = JSON.parse(base64urlDecode(headerB64).toString('utf8'));
    payload = JSON.parse(base64urlDecode(payloadB64).toString('utf8'));
  } catch { return null; }

  if (header.alg !== 'HS256' || header.typ !== 'JWT') return null;
  if (payload.iss !== ISSUER) return null;
  if (payload.aud !== AUDIENCE) return null;
  if (payload.scope !== 'refresh') return null;

  const exp = Number(payload.exp);
  const nowSecVal = nowSec();
  const nowMsVal = nowMs();
  const isMsFormat = exp > 1e12;
  const now = isMsFormat ? nowMsVal : nowSecVal;

  if (!Number.isFinite(exp) || now > exp) return { error: 'TOKEN_EXPIRED', payload };

  // Refresh token rotation: track family ID and version
  // CRITICAL LIMITATION: refreshTokenVersions is an in-memory Map.
  // Rotation history DISAPPEARS ON PROCESS RESTART.
  // Old refresh tokens are NOT durably revoked across Render restarts.
  // This provides rotation protection ONLY within a single process lifetime.
  const fid = payload.fid;
  const ver = payload.ver;
  if (fid && typeof ver === 'number') {
    // Validate family/version claims format
    if (!/^[0-9a-f-]{36}$/i.test(fid) || ver < 1 || !Number.isInteger(ver)) {
      return { error: 'INVALID_REFRESH_CLAIMS', payload };
    }
    // In-process mutex for concurrent refresh attempts on same family (sync version)
    if (!global.__refreshTokenInProgress) global.__refreshTokenInProgress = new Set();
    if (global.__refreshTokenInProgress.has(fid)) {
      // Another refresh for this family is in progress - reject to prevent race
      return { error: 'TOKEN_REPLAYED', payload };
    }
    global.__refreshTokenInProgress.add(fid);
    try {
      const family = refreshTokenVersions.get(fid);
      if (family) {
        // Reject if this version has already been used (replay) or is older than latest
        if (ver <= family.version) {
          return { error: 'TOKEN_REPLAYED', payload };
        }
      }
      // Update to new latest version
      refreshTokenVersions.set(fid, { version: ver, jti: payload.jti });
    } finally {
      global.__refreshTokenInProgress.delete(fid);
    }
  } else {
    // Missing or malformed fid/ver — reject as safety measure
    return { error: 'INVALID_REFRESH_CLAIMS', payload };
  }

  return payload;
}

// ---- Session management (stateless — no in-memory Map) ----
function createSessionCookies(res, claims, isRefresh = false) {
  const maxAgeAccess = ACCESS_TOKEN_TTL_SEC;
  const maxAgeRefresh = REFRESH_TOKEN_TTL_SEC;
  const accessToken = generateAccessToken(claims);
  const refreshToken = generateRefreshToken(claims);
  const csrfToken = crypto.randomBytes(16).toString('hex');

  // Access token in HttpOnly cookie (short-lived)
  setCookie(res, SESSION_COOKIE_NAME, accessToken, {
    path: '/', maxAge: maxAgeAccess, httpOnly: true, secure: true, sameSite: 'strict'
  });
  // Refresh token in HttpOnly cookie (long-lived)
  setCookie(res, REFRESH_COOKIE_NAME, refreshToken, {
    path: '/', maxAge: maxAgeRefresh, httpOnly: true, secure: true, sameSite: 'strict'
  });
  // CSRF token in non-HttpOnly cookie (readable by JS for headers)
  setCookie(res, CSRF_COOKIE_NAME, csrfToken, {
    path: '/', maxAge: maxAgeRefresh, httpOnly: false, secure: true, sameSite: 'lax'
  });

  return { accessToken, refreshToken, csrfToken, expiresAt: nowSec() + ACCESS_TOKEN_TTL_SEC };
}

function clearSessionCookies(res) {
  clearCookie(res, SESSION_COOKIE_NAME, { path: '/', secure: true, sameSite: 'strict' });
  clearCookie(res, REFRESH_COOKIE_NAME, { path: '/', secure: true, sameSite: 'strict' });
  clearCookie(res, CSRF_COOKIE_NAME, { path: '/', secure: true, sameSite: 'lax' });
}

// ---- Rate limiting ----
function rateLimit(req, res, next) {
  const ip = req.ip || req.connection?.remoteAddress || 'unknown';
  const now = nowMs();
  const entry = rateLimitMap.get(ip);
  if (!entry || now > entry.resetAt) {
    rateLimitMap.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return next();
  }
  if (entry.count >= RATE_MAX) {
    return jsonError(res, 429, 'Too many requests');
  }
  entry.count++;
  next();
}

// ---- Session middleware ----
function requireSession(req, res, next) {
  const cookies = parseCookies(req);
  const accessToken = cookies[SESSION_COOKIE_NAME];
  const refreshToken = cookies[REFRESH_COOKIE_NAME];

  let session = null;

  // Try access token first
  if (accessToken) {
    const verified = verifyAccessToken(accessToken);
    if (verified && !verified.error) {
      session = {
        taskId: verified.taskId,
        taskIds: verified.taskIds,
        techId: verified.techId,
        propertyId: verified.propertyId,
        formData: verified.formData || {}
      };
      req.csrfToken = cookies[CSRF_COOKIE_NAME];
    } else if (verified?.error === 'TOKEN_EXPIRED') {
      // Access token expired, try refresh token
      if (refreshToken) {
        const refreshed = verifyRefreshToken(refreshToken);
        if (refreshed && !refreshed.error) {
          // Generate new access token AND rotate refresh token
          const claims = {
            taskId: refreshed.taskId,
            taskIds: refreshed.taskIds,
            techId: refreshed.techId,
            propertyId: refreshed.propertyId,
            formData: refreshed.formData || {}
          };
          const newAccessToken = generateAccessToken(claims);
          const newRefreshToken = generateRefreshToken(claims);
          const maxAgeAccess = Math.floor(ACCESS_TOKEN_TTL_MS / 1000);
          const maxAgeRefresh = Math.floor(REFRESH_TOKEN_TTL_MS / 1000);
          setCookie(res, SESSION_COOKIE_NAME, newAccessToken, {
            path: '/', maxAge: maxAgeAccess, httpOnly: true, secure: true, sameSite: 'strict'
          });
          setCookie(res, REFRESH_COOKIE_NAME, newRefreshToken, {
            path: '/', maxAge: maxAgeRefresh, httpOnly: true, secure: true, sameSite: 'strict'
          });
          session = claims;
          req.csrfToken = cookies[CSRF_COOKIE_NAME];
        } else if (refreshed?.error === 'TOKEN_EXPIRED') {
          return jsonError(res, 401, 'Session expired. Please re-authenticate.');
        } else if (refreshed?.error === 'TOKEN_REPLAYED') {
          clearSessionCookies(res);
          return jsonError(res, 401, 'Token replay detected. Please re-authenticate.');
        }
      } else {
        return jsonError(res, 401, 'Access token expired. Please re-authenticate.');
      }
    }
  }

  // Fallback: accept signed token directly in request body for stateless clients
  if (!session) {
    const bodyToken = req.body && req.body.token;
    if (bodyToken) {
      const verified = verifySignedToken(bodyToken, { allowReuse: true });
      if (verified && !verified.error) {
        const payload = verified;
        const claims = {
          taskId: payload.taskId,
          taskIds: payload.taskIds,
          techId: payload.techId,
          propertyId: payload.propertyId,
          formData: payload.formData || {}
        };
        createSessionCookies(res, claims);
        session = claims;
        req.csrfToken = crypto.randomBytes(16).toString('hex');
      } else if (verified?.error === 'TOKEN_EXPIRED') {
        return jsonError(res, 401, 'Link expired');
      } else if (verified?.error === 'TOKEN_REPLAYED') {
        return jsonError(res, 401, 'Token replay detected');
      }
    }
  }

  if (!session) return jsonError(res, 401, 'Invalid or expired session');
  req.session = session;
  next();
}

// ---- Task-scoped authorization ----
function requireTaskAccess(req, res, next) {
  if (!req.session) return jsonError(res, 401, 'No session');

  const body = req.body || {};

  // Collect task IDs from body (array preferred) or single taskId
  let taskIds = [];
  if (Array.isArray(body.taskIds)) {
    taskIds = body.taskIds.map(String);
  } else if (body.taskId) {
    taskIds = [String(body.taskId)];
  } else if (req.session) {
    // If taskIds not explicitly provided in body, fallback to session.taskIds
    taskIds = Array.isArray(req.session.taskIds) && req.session.taskIds.length > 0
      ? req.session.taskIds
      : [String(req.session.taskId)];
    body.taskIds = taskIds;
  }

  // Reject missing or empty taskIds
  if (!taskIds || taskIds.length === 0) {
    return jsonError(res, 400, 'Missing required task IDs');
  }

  // Get authorized task IDs from session (multi-task support)
  const authorizedTaskIds = Array.isArray(req.session.taskIds) && req.session.taskIds.length > 0
    ? req.session.taskIds
    : [String(req.session.taskId)];

  // Validate each task ID: must be well-formed and match an authorized task
  for (const tid of taskIds) {
    if (typeof tid !== 'string' || !/^\d{7,8}$/.test(tid)) {
      return jsonError(res, 400, 'Malformed task ID');
    }
    if (!authorizedTaskIds.includes(tid)) {
      return jsonError(res, 403, 'Task access denied: session is scoped to a different task');
    }
  }

  // Validate property ID against session when provided
  if (body.propertyId !== undefined && String(body.propertyId) !== String(req.session.propertyId)) {
    return jsonError(res, 403, 'Property access denied: session is scoped to a different property');
  }

  // Validate tech ID against session when provided
  if (body.techId !== undefined && String(body.techId) !== String(req.session.techId)) {
    return jsonError(res, 403, 'Tech access denied: session is scoped to a different technician');
  }

  next();
}

// ---- CSRF protection for state-changing requests ----
function requireCsrf(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  if (!req.session) return jsonError(res, 401, 'No session');
  const cookies = parseCookies(req);
  const cookieToken = cookies[CSRF_COOKIE_NAME];
  const headerToken = req.get('x-csrf-token');
  if (!cookieToken || !headerToken) {
    return jsonError(res, 403, 'CSRF token missing');
  }
  const cookieBuf = Buffer.from(cookieToken, 'utf8');
  const headerBuf = Buffer.from(headerToken, 'utf8');
  if (cookieBuf.length !== headerBuf.length || !crypto.timingSafeEqual(cookieBuf, headerBuf)) {
    return jsonError(res, 403, 'CSRF token mismatch');
  }
  
  // CSRF token rotation: generate new token for next request
  const newCsrfToken = crypto.randomBytes(16).toString('hex');
  const maxAgeRefresh = Math.floor(REFRESH_TOKEN_TTL_MS / 1000);
  setCookie(res, CSRF_COOKIE_NAME, newCsrfToken, {
    path: '/', maxAge: maxAgeRefresh, httpOnly: false, secure: true, sameSite: 'lax'
  });
  // Also update req.csrfToken for any downstream use
  req.csrfToken = newCsrfToken;
  
  next();
}

// ---- Origin validation for state-changing requests ----
function requireOrigin(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const origin = req.get('origin');
  if (APP_ORIGIN && origin === APP_ORIGIN) {
    return next();
  }
  const referer = req.get('referer');
  if (APP_ORIGIN && referer && referer.startsWith(APP_ORIGIN)) {
    return next();
  }
  return jsonError(res, 403, 'Origin not allowed');
}

// ---- Legacy signature verification (kept for backward compat) ----
function buildSignedMessage(taskIds, chatId, expiration) {
  const ids = Array.isArray(taskIds) ? taskIds.join(',') : String(taskIds || '');
  return `${ids}|${chatId || ''}|${expiration || ''}`;
}

function verifySignature(sig, expiration, taskIds, chatId) {
  let secret;
  try { secret = getSigningSecret(); } catch { return false; }
  if (!sig || !expiration) return false;
  try { if (nowMs() > parseInt(expiration, 10)) return false; } catch { return false; }
  const expected = crypto.createHmac('sha256', secret).update(buildSignedMessage(taskIds, chatId, expiration)).digest('hex');
  return sig === expected;
}

function verifySignedRequest(req) {
  const sig = req.get('x-signature') || req.body?.sig || req.query?.sig || (req.fields && req.fields.sig);
  const exp = req.get('x-expiration') || req.body?.exp || req.query?.exp || (req.fields && req.fields.exp);
  const taskIds = req.body?.taskIds || req.query?.taskIds || (req.fields && req.fields.taskIds);
  const chatId = req.body?.chatId || req.query?.chatId || (req.fields && req.fields.chatId);
  if (!sig || !exp) return false;
  return verifySignature(sig, exp, taskIds, chatId);
}

function requireApiKey(req, res, next) {
  // Session-based auth takes precedence
  if (req.session) return next();
  // Server-to-server API key
  if (API_KEY && req.get('x-api-key') === API_KEY) return next();
  // Legacy signed request
  if (verifySignedRequest(req)) return next();
  return jsonError(res, 401, 'Unauthorized');
}

// ---- Google Drive integration ----
async function ensureDriveFolder(property, unit, date, taskIds) {
  return drive.ensureDriveFolder(property, unit, date, taskIds);
}
function batchUploadToDrive(files, folderPath) {
  return drive.batchUploadToDrive(files, folderPath);
}
function uploadFileToDrive(filePath, fileName, folderPath) {
  return drive.uploadFileToDrive(filePath, fileName, folderPath);
}
function deleteDriveFile(id) {
  return drive.deleteDriveFile(id);
}
function downloadDriveMedia(id, output) {
  return drive.downloadDriveMedia(id, output);
}
function readSharedState(folderPath) {
  return drive.readSharedState(folderPath);
}
function writeSharedState(folderPath, state, expectedModifiedTime) {
  return drive.writeSharedState(folderPath, state, expectedModifiedTime);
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
  // Compression middleware to reduce response size (critical for Render free tier limits)
  // Exclude binary responses (images, videos, PDFs) which are already compressed
  const compression = require('compression');
  app.use(compression({
    filter: (req, res) => {
      if (req.path.startsWith('/api/media/download')) return false;
      const contentType = res.getHeader('Content-Type') || '';
      if (contentType.startsWith('image/')) return false;
      if (contentType.startsWith('video/')) return false;
      if (contentType.startsWith('application/pdf')) return false;
      return compression.filter(req, res);
    }
  }));
  // Serve ONLY the public frontend from ./public directory.
  // Do NOT expose the whole project directory: task_data_store.json (gate codes,
  // lockbox info), notes_and_rules.md (secrets), source files, and .bak files
  // must never be reachable over HTTP.
  const PUBLIC_DIR = path.join(__dirname, 'public');
  app.get('/', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));
  // Serve static assets from public/ with short cache for unversioned files
  // HTML and unversioned JS/CSS must revalidate (no long-lived immutable)
  app.use(express.static(PUBLIC_DIR, {
    maxAge: '1h',
    etag: true,
    lastModified: true
  }));
  // Serve frontend modules from js/ directory at /js path
  // Unversioned JavaScript must revalidate — use short cache with ETag/Last-Modified
  app.use('/js', express.static(path.join(__dirname, 'js'), {
    maxAge: '1h',
    etag: true,
    lastModified: true
  }));

  // CORS — only APP_ORIGIN allowed, no hardcoded dev origins
  const allowedOrigins = new Set();
  if (APP_ORIGIN) allowedOrigins.add(APP_ORIGIN);
  app.use((req, res, next) => {
    const origin = req.get('origin');
    if (origin && allowedOrigins.has(origin)) res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
    res.set('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.set('Access-Control-Allow-Headers', 'Content-Type,X-API-Key,X-CSRF-Token');
    res.set('Access-Control-Allow-Credentials', 'true');
    if (req.method === 'OPTIONS') return res.sendStatus(origin && allowedOrigins.has(origin) ? 204 : 403);
    next();
  });

  // Request timeout middleware — prevent hanging requests from exhausting connection pool
  app.use((req, res, next) => {
    req.setTimeout(120000, () => { // 2 min for large uploads
      if (!res.headersSent) res.status(408).json({ error: 'Request timeout' });
      req.destroy();
    });
    next();
  });
  
  // JSON body parser with size limit
  app.use((req, res, next) => req.is('multipart/form-data') ? next() : express.json({ limit: MAX_JSON })(req, res, next));

  // Rate limiting on all API routes
  app.use('/api/', rateLimit);

  // Session cookie parsing
  app.use((req, res, next) => {
    req.cookies = parseCookies(req);
    next();
  });

  // Public endpoints
  app.get('/health', (req, res) => {
    const driveReady = drive.isDriveReady();
    res.status(driveReady ? 200 : 503).json({
      status: driveReady ? 'ok' : 'initializing',
      driveReady,
      timestamp: new Date().toISOString()
    });
  });
  app.get('/server-time', (req, res) => res.json({ serverTime: Date.now(), timeZone: getServerTimeZone() }));

  // Session exchange: frontend posts signed token, gets session cookies (access + refresh)
  app.post('/api/auth/session', async (req, res) => {
    try {
      const { token } = req.body || {};
      if (!token || typeof token !== 'string') {
        return jsonError(res, 400, 'Missing token');
      }
      const verified = verifySignedToken(token, { skipReplayCache: true });
      if (!verified || verified.error) {
        const msg = verified?.error === 'TOKEN_EXPIRED' ? 'Invalid or expired token' :
                    verified?.error === 'TOKEN_REPLAYED' ? 'Token replay detected' :
                    'Invalid or expired token';
        return jsonError(res, 401, msg);
      }
      const payload = verified;
      const claims = {
        taskId: payload.taskId,
        taskIds: payload.taskIds,
        techId: payload.techId,
        propertyId: payload.propertyId,
        formData: payload.formData || {}
      };
      const { accessToken, refreshToken, csrfToken, expiresAt } = createSessionCookies(res, claims);
      res.json({ success: true, expiresAt, taskId: payload.taskId, taskIds: payload.taskIds, techId: payload.techId, formData: payload.formData });
    } catch (e) {
      jsonError(res, 400, e.message);
    }
  });

  // Token refresh endpoint: uses refresh cookie to issue new access token AND rotate refresh token
  app.post('/api/auth/refresh', async (req, res) => {
    try {
      const cookies = parseCookies(req);
      const refreshToken = cookies[REFRESH_COOKIE_NAME];
      if (!refreshToken) {
        return jsonError(res, 401, 'No refresh token');
      }
      const verified = verifyRefreshToken(refreshToken);
      if (!verified || verified.error) {
        if (verified?.error === 'TOKEN_EXPIRED') {
          clearSessionCookies(res);
          return jsonError(res, 401, 'Session expired. Please re-authenticate.');
        }
        if (verified?.error === 'TOKEN_REPLAYED') {
          // Potential token theft detected - invalidate entire session
          clearSessionCookies(res);
          return jsonError(res, 401, 'Token replay detected. Please re-authenticate.');
        }
        return jsonError(res, 401, 'Invalid refresh token');
      }
      const claims = {
        taskId: verified.taskId,
        taskIds: verified.taskIds,
        techId: verified.techId,
        propertyId: verified.propertyId,
        formData: verified.formData || {}
      };
      const accessToken = generateAccessToken(claims);
      const newRefreshToken = generateRefreshToken(claims); // Rotate refresh token
      const maxAgeAccess = Math.floor(ACCESS_TOKEN_TTL_MS / 1000);
      const maxAgeRefresh = Math.floor(REFRESH_TOKEN_TTL_MS / 1000);
      setCookie(res, SESSION_COOKIE_NAME, accessToken, {
        path: '/', maxAge: maxAgeAccess, httpOnly: true, secure: true, sameSite: 'lax'
      });
      setCookie(res, REFRESH_COOKIE_NAME, newRefreshToken, {
        path: '/', maxAge: maxAgeRefresh, httpOnly: true, secure: true, sameSite: 'lax'
      });
      res.json({ success: true, expiresAt: nowSec() + ACCESS_TOKEN_TTL_SEC });
    } catch (e) {
      jsonError(res, 400, e.message);
    }
  });

  // Logout
  app.post('/api/auth/logout', requireOrigin, requireSession, requireCsrf, (req, res) => {
    clearSessionCookies(res);
    res.json({ success: true });
  });

  // Task-scoped sensitive data: Code.gs (server-side) POSTs address/importantNotes/accessInfo
  // keyed by taskId. Authenticated via x-api-key (server-to-server) or existing session.
  app.post('/api/task-data', requireApiKey, async (req, res) => {
    try {
      const { taskId, address, importantNotes, accessInfo } = req.body || {};
      if (!taskId || !/^\d{7,8}$/.test(String(taskId))) {
        return jsonError(res, 400, 'Missing or invalid taskId');
      }
      taskDataStore.set(String(taskId), {
        taskId: String(taskId),
        address: String(address || ''),
        importantNotes: String(importantNotes || ''),
        accessInfo: String(accessInfo || ''),
        updatedAt: nowMs()
      });
      saveTaskDataStore(); // throws on persistence failure
      res.json({ success: true, taskId: String(taskId) });
    } catch (e) {
      // Persistence failure → 503, not 400
      if (e.message && e.message.includes('persistence failed')) {
        return jsonError(res, 503, 'Task data persistence unavailable');
      }
      jsonError(res, 400, e.message);
    }
  });

  // Task-scoped sensitive data: technician retrieves address/importantNotes/accessInfo
  // for their session-scoped task. Never in URL, never in token, never in browser storage.
  app.get('/api/task-data', requireOrigin, requireSession, async (req, res) => {
    try {
      // Support multi-task sessions: return data for all authorized taskIds
      const taskIds = Array.isArray(req.session.taskIds) && req.session.taskIds.length > 0
        ? req.session.taskIds
        : [req.session.taskId];
      const result = {};
      for (const taskId of taskIds) {
        const data = taskDataStore.get(String(taskId));
        if (data) {
          result[taskId] = data;
        }
      }
      if (Object.keys(result).length === 0) {
        return jsonError(res, 404, 'Task data not found');
      }
      // Backward compatibility: single-task session returns flat object
      if (taskIds.length === 1) {
        const singleTaskId = taskIds[0];
        const data = result[singleTaskId];
        if (data) {
          return res.json({ success: true, taskId: singleTaskId, ...data });
        }
      }
      res.json({ success: true, tasks: result });
    } catch (e) {
      jsonError(res, 400, e.message);
    }
  });

  // Protected endpoints — session required
  app.post('/api/ensure-folder', requireOrigin, requireSession, requireCsrf, requireTaskAccess, async (req, res) => {
    try {
      const body = req.body || {};
      const taskIds = Array.isArray(body.taskIds) ? body.taskIds : [];
      if (!taskIds.length) {
        return jsonError(res, 400, 'Missing required task IDs');
      }
      for (const tid of taskIds) {
        if (!/^\d{7,8}$/.test(String(tid))) {
          return jsonError(res, 400, 'Malformed task ID');
        }
        if (String(tid) !== String(req.session.taskId) && !req.session.taskIds.includes(tid)) {
          return jsonError(res, 403, 'Task access denied');
        }
      }
      if (body.propertyId && String(body.propertyId) !== String(req.session.propertyId)) {
        return jsonError(res, 403, 'Property access denied');
      }
      const rawProp = body.property || req.session.formData?.propertyName || 'Lee Road Apartments';
      const rawUnit = body.unit || req.session.formData?.unitNumber || '101';
      const property = safeSegment(String(rawProp), 'property');
      const unit = safeSegment(String(rawUnit), 'unit');
      const date = safeDate(body.date || new Date().toISOString().split('T')[0]);
      const result = await ensureDriveFolder(property, unit, date, taskIds);
      if (!result.success) {
        return res.status(502).json({ success: false, error: result.error, classification: result.classification });
      }
      res.json(result);
    } catch (e) {
      const classified = classifyDriveError(e);
      return res.status(classified.status).json({ success: false, error: classified.message, classification: classified.classification });
    }
  });

  app.post('/api/sync-media', requireOrigin, requireSession, requireCsrf, requireTaskAccess, (req, res, next) => {
    parseMultipart(req).then(parsed => {
      req.parsedMultipart = parsed;
      req.body = req.body || {};
      let tIds = [];
      if (parsed.fields.taskIds) {
        try {
          const parsedVal = JSON.parse(parsed.fields.taskIds);
          if (Array.isArray(parsedVal)) tIds = parsedVal;
          else if (typeof parsedVal === 'string' || typeof parsedVal === 'number') tIds = [parsedVal];
        } catch {
          tIds = [parsed.fields.taskIds];
        }
      }
      if (!tIds.length && parsed.fields.metadata) {
        try {
          const meta = JSON.parse(parsed.fields.metadata);
          if (Array.isArray(meta)) tIds = meta.map(m => m.taskId).filter(Boolean);
          else if (meta && meta.taskId) tIds = [meta.taskId];
        } catch {}
      }
      if (!tIds.length && parsed.files) {
        for (let i = 0; i < parsed.files.length; i++) {
          const raw = parsed.fields[`metadata_${parsed.files[i].fieldname}`] ?? parsed.fields[`metadata_${i}`];
          if (raw) {
            try {
              const m = JSON.parse(raw);
              if (m.taskId) tIds.push(m.taskId);
            } catch {}
          }
        }
      }
      if (!tIds.length && req.session && req.session.taskId) {
        tIds = [req.session.taskId];
      }
      // Validate parsed taskIds against session-authorized taskIds to prevent injection
      const authorizedTaskIds = Array.isArray(req.session.taskIds) && req.session.taskIds.length > 0
        ? req.session.taskIds
        : [req.session.taskId];
      tIds = tIds.map(id => String(id).replace(/\D/g, '')).filter(id => /^\d{7,8}$/.test(id));
      const unauthorized = tIds.filter(tid => !authorizedTaskIds.includes(tid));
      if (unauthorized.length > 0) {
        return jsonError(res, 403, 'Task access denied: ' + unauthorized.join(', '));
      }
      req.body.taskIds = tIds;
      if (!req.body.taskIds.length && req.session && req.session.taskId) {
        req.body.taskIds = [req.session.taskId];
      }
      next();
    }).catch(err => jsonError(res, 400, 'Invalid multipart payload'));
  }, async (req, res) => {
    let parsed = req.parsedMultipart;
    try {
      const folderPath = safeFolderPath(parsed.fields.folderPath);
      const validPrefix = /^[A-Za-z0-9 _-]{1,80}\/Unit [A-Za-z0-9 _-]{1,40}\/\d{4}-\d{2}-\d{2}\/\d{7,8}-Trip\d+$/;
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
        if (raw) {
          try { metadata = JSON.parse(raw); } catch {}
        }
        else if (aggregateMetadata[i] && typeof aggregateMetadata[i] === 'object') metadata = aggregateMetadata[i];
        if (!metadata.taskId && req.session && req.session.taskId) {
          metadata.taskId = req.session.taskId;
        }
        return { filePath: file.filepath, fileName: descriptiveMediaName(metadata, file.originalFilename, file.mimetype, i + 1), metadata };
      });
      if (!infos.length) throw new Error('At least one file is required');
      const result = await (dependencies.batchUploadToDrive || batchUploadToDrive)(infos, folderPath);
      if (!result.success) {
        cleanup(parsed.files);
        const classified = classifyDriveError(new Error(result.error));
        return res.status(502).json({ success: false, error: classified.message, classification: classified.classification, files: Array.isArray(result.results) ? result.results : [], results: Array.isArray(result.results) ? result.results : [], partial: Boolean(result.results?.some(item => item.success)), serverVersion: '2027-01-01-multipart-fix-v3' });
      }
      cleanup(parsed.files);
      const filesResult = Array.isArray(result.results) ? result.results.map(item => ({ ...item, driveFileId: item.fileId || item.driveFileId || null, driveUrl: item.webViewLink || item.driveUrl || null })) : [];
      const files = filesResult;
      const success = files.length === infos.length && files.every(f => f.success && f.driveFileId && f.driveUrl);
      res.status(success ? 200 : 502).json({ success, files: filesResult, results: filesResult, partial: files.some(f => !f.success) });
    } catch (e) { cleanup(parsed?.files); const classified = classifyDriveError(e); return res.status(classified.status).json({ success: false, error: classified.message, classification: classified.classification }); }
  });

  app.post('/api/delete-media', requireOrigin, requireSession, requireCsrf, requireTaskAccess, async (req, res) => {
    try {
      const result = await deleteDriveFile(safeDriveId(req.body?.driveFileId));
      if (!result.success) {
        const classified = classifyDriveError(new Error(result.error));
        return res.status(502).json({ success: false, error: classified.message, classification: classified.classification });
      }
      res.json(result);
    } catch (e) {
      const classified = classifyDriveError(e);
      return res.status(classified.status).json({ success: false, error: classified.message, classification: classified.classification });
    }
  });

  app.post('/api/media/download', requireOrigin, requireSession, requireCsrf, requireTaskAccess, async (req, res) => {
    let tempPath;
    try {
      const id = safeDriveId(req.body?.driveFileId);
      ensureDir(TEMP_DIR);
      tempPath = path.join(TEMP_DIR, `drive-${crypto.randomUUID()}.media`);
      const result = await downloadDriveMedia(id, tempPath);
      if (!result.success || !fs.existsSync(tempPath)) {
        const classified = classifyDriveError(new Error(result.error || 'Drive media download failed'));
        return res.status(classified.status).json({ success: false, error: classified.message, classification: classified.classification });
      }
      res.set('Cache-Control', 'private, no-store');
      res.type(safeFileName(req.body?.fileName || 'restored-image.jpg').split('.').pop());
      res.sendFile(tempPath, error => { try { fs.unlinkSync(tempPath); } catch {} if (error && !res.headersSent) jsonError(res, 502, 'Could not serve restored media'); });
    } catch (e) { if (tempPath) try { fs.unlinkSync(tempPath); } catch {} const classified = classifyDriveError(e); return res.status(classified.status).json({ success: false, error: classified.message, classification: classified.classification }); }
  });

  app.post('/api/form-state/read', requireOrigin, requireSession, requireCsrf, requireTaskAccess, async (req, res) => {
    try {
      const folderPath = safeFolderPath(req.body?.folderPath);
      const valid = /^[A-Za-z0-9 _-]{1,80}\/Unit [A-Za-z0-9 _-]{1,40}\/\d{4}-\d{2}-\d{2}\/\d{7,8}-Trip\d+$/.test(folderPath);
      if (!valid) throw new Error('Invalid folder path');
      const result = await readSharedState(folderPath);
      if (!result.success) {
        if (result.notFound) {
          return res.json({ success: true, found: false, state: null });
        }
        const classified = classifyDriveError(new Error(result.error));
        return res.status(502).json({ success: false, error: classified.message, classification: classified.classification });
      }
      res.json(result);
    } catch (e) {
      const classified = classifyDriveError(e);
      return res.status(classified.status).json({ success: false, error: classified.message, classification: classified.classification });
    }
  });

  app.post('/api/form-state/write', requireOrigin, requireSession, requireCsrf, requireTaskAccess, async (req, res) => {
    try {
      const folderPath = safeFolderPath(req.body?.folderPath);
      const valid = /^[A-Za-z0-9 _-]{1,80}\/Unit [A-Za-z0-9 _-]{1,40}\/\d{4}-\d{2}-\d{2}\/\d{7,8}-Trip\d+$/.test(folderPath);
      if (!valid) throw new Error('Invalid folder path');
      const state = req.body?.state;
      if (!state || typeof state !== 'object' || !state.savedAt || !state.taskStates || JSON.stringify(state).length > 2 * 1024 * 1024) throw new Error('Invalid shared state');
      const result = await writeSharedState(folderPath, state, req.body?.expectedModifiedTime);
      if (result.conflict) return res.status(409).json(result);
      if (!result.success) {
        const classified = classifyDriveError(new Error(result.error));
        return res.status(502).json({ success: false, error: classified.message, classification: classified.classification });
      }
      res.status(200).json(result);
    } catch (e) {
      const classified = classifyDriveError(e);
      return res.status(classified.status).json({ success: false, error: classified.message, classification: classified.classification });
    }
  });

  app.post('/api/send-pdf', requireOrigin, requireSession, requireCsrf, requireTaskAccess, async (req, res) => {
    try {
      const body = req.body || {};
      const fileName = safeFileName(body.fileName);
      if (typeof body.pdfBase64 !== 'string' || body.pdfBase64.length > 25 * 1024 * 1024) throw new Error('Invalid PDF payload');
      if (!/^[A-Za-z0-9+/]+=*$/.test(body.pdfBase64)) throw new Error('Invalid PDF encoding');
      const buffer = Buffer.from(body.pdfBase64, 'base64');
      if (buffer.length < 5 || buffer.subarray(0, 5).toString() !== '%PDF-') throw new Error('Invalid PDF data');
      const taskIds = body.taskIds || [];
      // Validate all requested taskIds are authorized for this session
      const authorizedTaskIds = Array.isArray(req.session.taskIds) && req.session.taskIds.length > 0
        ? req.session.taskIds
        : [req.session.taskId];
      const unauthorized = taskIds.filter(tid => !authorizedTaskIds.includes(String(tid)));
      if (unauthorized.length > 0) {
        return jsonError(res, 403, 'Task access denied: PDF submission for unauthorized task(s): ' + unauthorized.join(', '));
      }
      // Validate driveFolderPath belongs to this session's authorized paths
      const folderPath = safeFolderPath(body.driveFolderPath || '');
      const validPrefix = /^[A-Za-z0-9 _-]{1,80}\/Unit [A-Za-z0-9 _-]{1,40}\/\d{4}-\d{2}-\d{2}\/\d{7,8}-Trip\d+$/;
      if (folderPath && (!validPrefix.test(folderPath) || folderPath.includes('..'))) {
        throw new Error('Invalid folder path');
      }
      const filePath = path.join(QUEUE_DIR, fileName);
      ensureDir(QUEUE_DIR);
      const tempPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
      fs.writeFileSync(tempPath, buffer, { mode: 0o600 });
      fs.renameSync(tempPath, filePath);
      const driveResult = await uploadFileToDrive(filePath, fileName, folderPath);
      if (!driveResult.success) {
        const classified = classifyDriveError(new Error(driveResult.error));
        return res.status(502).json({ success: false, message: 'PDF staged but Drive upload failed', error: classified.message, classification: classified.classification });
      }
      res.json({ success: true, driveLink: driveResult.webViewLink, driveFileId: driveResult.fileId });
    } catch (e) {
      const classified = classifyDriveError(e);
      return res.status(classified.status).json({ success: false, error: classified.message, classification: classified.classification });
    }
  });

  app.post('/api/send-status', requireOrigin, requireSession, requireCsrf, requireTaskAccess, async (req, res) => {
    try {
      const body = req.body || {};
      const taskId = body.taskId || body.payload?.taskId;
      if (taskId && String(taskId) !== String(req.session.taskId) && !req.session.taskIds.includes(String(taskId))) {
        return jsonError(res, 403, 'Task access denied');
      }
      // Forward to configured WhatsApp/webhook URL if available
      const statusWebhookUrl = process.env.STATUS_WEBHOOK_URL;
      if (!statusWebhookUrl) {
        return res.json({ success: false, queued: false, error: 'Status webhook not configured' });
      }
      const payload = {
        chatId: body.chatId || CONFIG.chatId,
        technician: body.technician || req.session.formData?.techName,
        property: body.property || req.session.formData?.propertyName,
        address: body.address || req.session.formData?.address,
        unit: body.unit || req.session.formData?.unitNumber,
        eventType: body.eventType || 'status_update',
        payload: body.payload || {},
        timestamp: new Date().toISOString(),
        message: body.message || `Status update for task ${req.session.taskId}`
      };
      const fetchResp = await fetch(statusWebhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!fetchResp.ok) {
        return res.status(502).json({ success: false, queued: false, error: `Webhook returned HTTP ${fetchResp.status}` });
      }
      res.json({ success: true, queued: true, taskId: req.session.taskId });
    } catch (e) {
      return res.status(502).json({ success: false, queued: false, error: e.message });
    }
  });

  app.post('/api/translate', requireOrigin, requireSession, requireCsrf, async (req, res) => {
    try {
      const { text, targetLang = 'en', sourceLang = 'auto' } = req.body || {};
      if (!text || typeof text !== 'string' || text.trim().length === 0) throw new Error('Missing text');
      if (!process.env.GOOGLE_API_KEY) throw new Error('Google API key not configured on server');
      const langLabel = sourceLang === 'auto' ? 'the source language' : sourceLang;
      const prompt = `Translate the following text from ${langLabel} to ${targetLang}. Output ONLY the translated text, no explanations, no quotes, no markdown:\\n\\n${text.trim()}`;
      const fetchResp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': process.env.GOOGLE_API_KEY
        },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
      });
      if (!fetchResp.ok) throw new Error(`Translation API error: ${fetchResp.status}`);
      const data = await fetchResp.json();
      const translated = data.candidates?.[0]?.content?.parts?.[0]?.text || text;
      res.json({ success: true, translatedText: translated.trim() });
    } catch (e) { jsonError(res, 500, e.message); }
  });

  // Global error handler — must be last middleware
  app.use(errorHandler);

  return app;
}

function getServerTimeZone() {
  const candidate = process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate }).format();
    return candidate;
  } catch {
    return 'UTC';
  }
}

const app = createApp();
if (require.main === module) {
  (async () => {
    await drive.initDrive();
    const server = app.listen(PORT, () => {
      console.log(`Webhook server listening on ${PORT}`);
    });
    
    // Graceful shutdown
    const shutdown = async (signal) => {
      console.log(`${signal} received, closing server...`);
      server.close(async () => {
        try { drive.saveReplayCache?.(); } catch {}
        try { drive.saveTaskDataStore?.(); } catch {}
        process.exit(0);
      });
      setTimeout(() => process.exit(1), 10000); // Force after 10s
    };
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
  })().catch(e => {
    console.error('Failed to start server:', e);
    process.exit(1);
  });
}

// Export for testing
module.exports = {
  app,
  createApp,
  replayCache,
  sessions,
  csrfTokens,
  rateLimitMap,
  taskDataStore,
  safeFileName,
  safeTaskId,
  safeDate,
  parseMultipart,
  atomicWrite,
  descriptiveMediaName,
  canonicalJson,
  base64urlEncode,
  base64urlDecode,
  generateSignedToken,
  verifySignedToken,
  generateAccessToken,
  generateRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
  getSigningSecret,
  buildSignedTokenPayload,
  signToken,
  checkReplayCache,
  addToReplayCache,
  createSessionCookies,
  clearSessionCookies,
  verifySignedRequest,
  verifySignature
};