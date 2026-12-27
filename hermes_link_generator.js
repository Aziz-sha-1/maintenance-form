// Hermes Maintenance Form Link Generator
// Generates HMAC-SHA256 signed task links for the Render maintenance form.
//
// Token format (JWT-like, canonical JSON, base64url):
//   base64url(header) . base64url(payload) . base64url(HMAC-SHA256(secret, header.payload))
//
// Header:  {"alg":"HS256","typ":"JWT"}
// Payload (sorted keys):
//   {
//     "aud": "maintenance-form",
//     "exp": <unix ms>,
//     "formData": { ...initial form data... },
//     "iat": <unix ms>,
//     "iss": "hermes-maintenance-form",
//     "jti": "<uuid-v4 token ID>",
//     "propertyId": "<string property ID>",
//     "taskId": "<string task ID (7-8 digits)>",
//     "techId": "<string technician ID>"
//   }
//
// The SIGNING_SECRET must match the Render env var SIGNING_SECRET.
// Never commit the secret to GitHub. Load from environment.

const crypto = require('node:crypto');

const FORM_BASE_URL = process.env.FORM_BASE_URL || 'https://maintenance-form.onrender.com/';

const ISSUER = 'hermes-maintenance-form';
const AUDIENCE = 'maintenance-form';
const TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes — signed link lifetime

function getSigningSecret() {
  const secret = process.env.HERMES_SIGNING_SECRET || process.env.SIGNING_SECRET;
  if (!secret || secret.trim() === '') {
    throw new Error('HERMES_SIGNING_SECRET (or SIGNING_SECRET) is not configured');
  }
  return secret;
}

function base64urlEncode(buf) {
  return Buffer.from(buf).toString('base64url');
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

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i++) result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return result === 0;
}

function validateTaskId(value) {
  const s = String(value || '');
  if (!/^\d{7,8}$/.test(s)) throw new Error(`Invalid task ID: ${s} (must be 7-8 digits)`);
  return s;
}

function validateString(value, label) {
  const s = String(value || '');
  if (!s || s.trim().length === 0) throw new Error(`Missing required field: ${label}`);
  return s.trim();
}

/**
 * Generate a signed maintenance form token.
 *
 * @param {Object} claims
 * @param {string} claims.taskId - Buildium task ID (7-8 digits)
 * @param {string} claims.techId - Technician ID
 * @param {string} claims.propertyId - Property ID
 * @param {Object} claims.formData - Initial form data for prefill
 * @param {number} [claims.ttlMs] - Token lifetime in ms (default 15 minutes)
 * @returns {string} Signed JWT-like token
 */
function generateSignedToken(claims) {
  const taskId = validateTaskId(claims.taskId);
  const techId = validateString(claims.techId, 'techId');
  const propertyId = validateString(claims.propertyId, 'propertyId');

  const formData = claims.formData || {};
  const iat = nowMs();
  const ttlMs = Number.isFinite(claims.ttlMs) ? claims.ttlMs : 15 * 60 * 1000;
  const exp = iat + ttlMs;
  const jti = crypto.randomUUID();

  const header = canonicalJson({ alg: 'HS256', typ: 'JWT' });
  const payload = canonicalJson({
    aud: AUDIENCE,
    exp,
    formData,
    iat,
    iss: ISSUER,
    jti,
    propertyId,
    taskId,
    techId
  });

  const headerB64 = base64urlEncode(header);
  const payloadB64 = base64urlEncode(payload);
  const signingInput = `${headerB64}.${payloadB64}`;
  const signature = crypto.createHmac('sha256', getSigningSecret()).update(signingInput).digest('base64url');

  return `${headerB64}.${payloadB64}.${signature}`;
}

/**
 * Build the full maintenance form URL with a signed token.
 *
 * @param {Object} opts
 * @param {string} opts.taskId
 * @param {string} opts.techId
 * @param {string} opts.propertyId
 * @param {Object} opts.formData - Initial form data (address, unitNumber, propertyName, importantNotes, accessInfo, techName, taskTitles, taskTrades)
 * @param {string} [opts.baseUrl] - Form base URL (default FORM_BASE_URL env or https://maintenance-form.onrender.com/)
 * @param {number} [opts.ttlMs] - Token lifetime in ms
 * @returns {string} Full URL with ?token=<signed_token>
 */
function buildFormUrl(opts) {
  const token = generateSignedToken(opts);
  const baseUrl = (opts.baseUrl || FORM_BASE_URL).replace(/\/$/, '');
  return `${baseUrl}?token=${encodeURIComponent(token)}`;
}

/**
 * Decode and verify a token without side effects (for debugging/logging).
 * Returns { valid: true, payload } or { valid: false, error }.
 */
function verifyToken(token) {
  let secret;
  try {
    secret = getSigningSecret();
  } catch {
    return { valid: false, error: 'Signing secret not configured' }; // fail safely, never HMAC with empty string
  }
  if (!token || typeof token !== 'string') return { valid: false, error: 'Missing token' };

  const parts = token.split('.');
  if (parts.length !== 3) return { valid: false, error: 'Token must have 3 parts' };

  const [headerB64, payloadB64, sigB64] = parts;
  const signingInput = `${headerB64}.${payloadB64}`;
  const expectedSig = crypto.createHmac('sha256', secret).update(signingInput).digest('base64url');

  if (!timingSafeEqual(sigB64, expectedSig)) return { valid: false, error: 'Invalid signature' };

  let header, payload;
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch { return { valid: false, error: 'Token parts are not valid JSON' }; }

  if (header.alg !== 'HS256' || header.typ !== 'JWT') return { valid: false, error: 'Unsupported header' };
  if (payload.iss !== ISSUER) return { valid: false, error: 'Wrong issuer' };
  if (payload.aud !== AUDIENCE) return { valid: false, error: 'Wrong audience' };

  const exp = Number(payload.exp);
  const iat = Number(payload.iat);
  const now = nowMs();
  if (!Number.isFinite(exp) || now > exp) return { valid: false, error: 'Token expired' };
  if (!Number.isFinite(iat) || iat > now) return { valid: false, error: 'Token not yet valid' };
  if (exp - iat > TOKEN_TTL_MS) return { valid: false, error: 'Token lifetime too long' };

  if (!payload.taskId || !/^\d{7,8}$/.test(String(payload.taskId))) return { valid: false, error: 'Invalid task ID' };
  if (!payload.techId || typeof payload.techId !== 'string') return { valid: false, error: 'Invalid technician ID' };
  if (!payload.propertyId || typeof payload.propertyId !== 'string') return { valid: false, error: 'Invalid property ID' };
  if (!payload.jti || typeof payload.jti !== 'string') return { valid: false, error: 'Missing token ID' };
  if (!payload.formData || typeof payload.formData !== 'object') return { valid: false, error: 'Missing form data' };

  return { valid: true, payload };
}

module.exports = { generateSignedToken, buildFormUrl, verifyToken, canonicalJson };

if (require.main === module) {
  // CLI usage: node hermes_link_generator.js <taskId> <techId> <propertyId> [address] [unit] [propertyName]
  const args = process.argv.slice(2);
  if (args.length < 3) {
    console.error('Usage: node hermes_link_generator.js <taskId> <techId> <propertyId> [address] [unit] [propertyName] [techName] [trades] [importantNotes] [accessInfo]');
    process.exit(1);
  }

  const [taskId, techId, propertyId, address, unit, propertyName, techName, trades, importantNotes, accessInfo] = args;

  const url = buildFormUrl({
    taskId, techId, propertyId,
    formData: {
      address: address || '',
      unitNumber: unit || '',
      propertyName: propertyName || '',
      techName: techName || '',
      taskTitles: [],
      taskTrades: trades ? trades.split('|') : [],
      importantNotes: importantNotes || '',
      accessInfo: accessInfo || ''
    }
  });

  console.log(url);
}
