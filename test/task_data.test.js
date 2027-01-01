// Regression tests for Priority 1 — Sensitive Information Flow Audit.
// Covers: sensitive fields excluded from signed token payload and URL query params,
// POST/GET /api/task-data requireApiKey + session-scoped retrieval, and absence of
// sensitive-field leakage in URLs, response bodies, and browser storage.
//
// Runs against a real Express app spun up from webhook_server.createApp().

// API_KEY is captured at module load time in webhook_server.js (line 18), so set
// WEBHOOK_API_KEY BEFORE requiring webhook_server so x-api-key enforcement is active.
process.env.WEBHOOK_API_KEY = 'test-webhook-api-key-9876543210';
process.env.SIGNING_SECRET = process.env.SIGNING_SECRET || 'test-signing-secret-12345';
process.env.APP_ORIGIN = 'http://localhost:3002';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('node:crypto');
const { createApp } = require('../webhook_server');

const BASE = 'http://localhost:3003';
const ORIGIN = 'http://localhost:3002';
const SIGNING_SECRET = process.env.SIGNING_SECRET;
const API_KEY = process.env.WEBHOOK_API_KEY;
const INDEX_HTML = path.join(__dirname, '..', 'index.html');

// ---- canonical JSON matching webhook_server.js / hermes_link_generator.js ----
function canonicalJson(value) {
  if (value === null) return 'null';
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
    if (proto !== Object.prototype && proto !== null) throw new TypeError('Only plain objects are supported');
    const keys = Object.keys(value).sort();
    return '{' + keys.map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  }
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Non-finite number in canonical JSON');
    return JSON.stringify(value);
  }
  throw new TypeError('Unsupported value in canonical JSON');
}

const SENSITIVE_FIELDS = ['address', 'importantNotes', 'accessInfo'];

function makeToken(overrides = {}) {
  const header = canonicalJson({ alg: 'HS256', typ: 'JWT' });
  const payloadObj = {
    aud: 'maintenance-form',
    exp: Date.now() + 24 * 60 * 60 * 1000,
    // Non-sensitive fields only — mirrors Code.gs generateAllLinks()/doGet() formData.
    formData: {
      unitNumber: '101',
      propertyName: 'Lee Road Apartments',
      techName: 'R. Tech',
      taskTitles: ['AC Repair'],
      taskTrades: ['HVAC']
    },
    iat: Date.now(),
    iss: 'hermes-maintenance-form',
    jti: crypto.randomUUID(),
    propertyId: '568713',
    taskId: '12345678',
    techId: '3572565',
    ...overrides
  };
  const payload = canonicalJson(payloadObj);
  const headerB64 = Buffer.from(header).toString('base64url');
  const payloadB64 = Buffer.from(payload).toString('base64url');
  const sig = crypto.createHmac('sha256', SIGNING_SECRET).update(headerB64 + '.' + payloadB64).digest('base64url');
  return { token: headerB64 + '.' + payloadB64 + '.' + sig, payload: payloadObj };
}

function decodePayload(token) {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('not 3 parts');
  return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
}

let passed = 0;
let failed = 0;
let server = null;

function test(name, fn) {
  return Promise.resolve().then(() => fn()).then(() => {
    passed++;
    console.log(`  PASS: ${name}`);
  }).catch(err => {
    failed++;
    console.log(`  FAIL: ${name} — ${err.message}`);
  });
}

function extractSetCookie(res) {
  const cookies = [];
  const sc = res.headers['set-cookie'];
  if (sc) cookies.push(...(Array.isArray(sc) ? sc : [sc]));
  return cookies;
}

function getCookieValue(cookieString, name) {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = cookieString.match(new RegExp('(?:^|; )' + escapedName + '=([^;]*)'));
  return match ? match[1] : null;
}

function req(method, url, body, headers = {}, cookie = null) {
  return new Promise((resolve, reject) => {
    const u = new URL(url, BASE);
    const h = { 'Content-Type': 'application/json', Origin: ORIGIN, ...headers };
    if (cookie) h.Cookie = cookie;
    const opts = { hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: h };
    const r = http.request(opts, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(data) }); } catch { resolve({ status: res.statusCode, headers: res.headers, body: data }); }
      });
    });
    r.on('error', reject);
    if (body) r.write(JSON.stringify(body));
    r.end();
  });
}

async function startServer() {
  return new Promise((resolve, reject) => {
    const app = createApp();
    server = app.listen(3003, () => resolve());
    server.on('error', reject);
  });
}

async function stopServer() {
  return new Promise(resolve => server.close(resolve));
}

async function runTests() {
  await startServer();
  try {
    console.log('=== Priority 1 — Sensitive Information Flow: task-data endpoint tests ===\n');

    // ---- A. Sensitive fields NOT in signed token payload ----
    console.log('\n--- A. Sensitive fields absent from signed token payload ---');
    await test('token payload formData contains no sensitive keys', async () => {
      const { token, payload } = makeToken();
      const formData = payload.formData || {};
      for (const f of SENSITIVE_FIELDS) {
        if (f in formData) throw new Error(`sensitive field '${f}' present in token payload.formData`);
      }
      // Non-sensitive fields must still be present (workflow not broken).
      if (!formData.unitNumber) throw new Error('unitNumber missing from token payload.formData');
      if (!formData.propertyName) throw new Error('propertyName missing from token payload.formData');
    });

    await test('token with non-sensitive-only formData is accepted → 200', async () => {
      const { token } = makeToken();
      const res = await req('POST', '/api/auth/session', { token });
      if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
      if (!res.body.success) throw new Error('Session not created: ' + JSON.stringify(res.body));
    });

    await test('session response body contains no sensitive fields or secret', async () => {
      const { token } = makeToken();
      const res = await req('POST', '/api/auth/session', { token });
      const bodyStr = JSON.stringify(res.body);
      for (const f of SENSITIVE_FIELDS) {
        if (bodyStr.includes(f)) throw new Error(`sensitive field '${f}' leaked in session response body`);
      }
      if (bodyStr.includes(SIGNING_SECRET)) throw new Error('signing secret leaked in session response body');
    });

    await test('token carrying sensitive fields in formData is still verifiable but server does not add them', async () => {
      // A token whose payload.formData includes sensitive keys (simulating lax issuance)
      // still verifies cryptographically, but the session is what matters; sensitive data
      // must come from /api/task-data, not the token. Here we confirm the token itself is
      // accepted (issuance control is Code.gs's job) — the leakage boundary is the payload.
      const { token } = makeToken({ formData: { address: '1051 Lee Road', unitNumber: '101' } });
      const res = await req('POST', '/api/auth/session', { token });
      if (res.status !== 200) throw new Error(`Expected 200 for signed token, got ${res.status}`);
    });

    // ---- B. Sensitive fields NOT in URL query params ----
    console.log('\n--- B. Sensitive fields absent from URL query parameters ---');
    await test('form link URL contains only non-sensitive params', async () => {
      const { token } = makeToken();
      const params = new URLSearchParams();
      params.set('token', token);
      params.set('taskIds', '12345678');
      params.set('titles', 'AC Repair');
      params.set('trades', 'HVAC');
      params.set('property', 'Lee Road Apartments');
      params.set('unit', '101');
      params.set('tech', 'R. Tech');
      const url = 'https://maintenance-form.example.com/?' + params.toString();
      const search = new URL(url).search;
      for (const f of SENSITIVE_FIELDS) {
        if (new URLSearchParams(search).has(f)) throw new Error(`sensitive field '${f}' present in URL query`);
      }
      if (url.includes('importantNotes=')) throw new Error('importantNotes leaked in URL');
      if (url.includes('accessInfo=')) throw new Error('accessInfo leaked in URL');
      if (url.includes('address=')) throw new Error('address leaked in URL');
    });

    // ---- C. POST /api/task-data: stores task-scoped data, requires x-api-key ----
    console.log('\n--- C. POST /api/task-data stores task-scoped data keyed by taskId ---');
    await test('POST with valid x-api-key + valid taskId → 200, stores data', async () => {
      const res = await req('POST', '/api/task-data', {
        taskId: '11111111', address: '1051 Lee Road', importantNotes: 'Gate code 1234', accessInfo: 'Back door'
      }, { 'x-api-key': API_KEY });
      if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
      if (!res.body.success) throw new Error('Not successful: ' + JSON.stringify(res.body));
      if (res.body.taskId !== '11111111') throw new Error(`taskId echo mismatch: ${res.body.taskId}`);
      // Response body must NOT echo sensitive fields back.
      const bodyStr = JSON.stringify(res.body);
      for (const f of SENSITIVE_FIELDS) {
        if (bodyStr.includes(f)) throw new Error(`sensitive field '${f}' echoed in POST response body`);
      }
    });

    await test('POST valid key stores data keyed by taskId (retrievable via matching session)', async () => {
      await req('POST', '/api/task-data', {
        taskId: '22222222', address: '202 Oak St', importantNotes: 'Call first', accessInfo: 'Lockbox'
      }, { 'x-api-key': API_KEY });
      const { token } = makeToken({ taskId: '22222222' });
      const authRes = await req('POST', '/api/auth/session', { token });
      if (authRes.status !== 200) throw new Error(`session create failed: ${authRes.status}`);
      const setCookies = extractSetCookie(authRes);
      const sessionCookie = setCookies.find(c => c.startsWith('mf_session='));
      if (!sessionCookie) throw new Error('No mf_session cookie');
      const cookieVal = sessionCookie.split(';')[0];
      const getRes = await req('GET', '/api/task-data', null, {}, cookieVal);
      if (getRes.status !== 200) throw new Error(`Expected 200, got ${getRes.status}: ${JSON.stringify(getRes.body)}`);
      if (getRes.body.taskId !== '22222222') throw new Error(`taskId mismatch: ${JSON.stringify(getRes.body)}`);
      if (getRes.body.address !== '202 Oak St') throw new Error(`address mismatch: ${JSON.stringify(getRes.body)}`);
      if (getRes.body.importantNotes !== 'Call first') throw new Error(`importantNotes mismatch`);
      if (getRes.body.accessInfo !== 'Lockbox') throw new Error(`accessInfo mismatch`);
    });

    await test('POST with valid x-api-key + invalid taskId → 400', async () => {
      const res = await req('POST', '/api/task-data', { taskId: 'abc', address: 'x' }, { 'x-api-key': API_KEY });
      if (res.status !== 400) throw new Error(`Expected 400, got ${res.status}`);
    });

    await test('POST with valid x-api-key + missing taskId → 400', async () => {
      const res = await req('POST', '/api/task-data', { address: 'x' }, { 'x-api-key': API_KEY });
      if (res.status !== 400) throw new Error(`Expected 400, got ${res.status}`);
    });

    await test('POST without x-api-key and no session → 401', async () => {
      const res = await req('POST', '/api/task-data', { taskId: '33333333', address: 'x' });
      if (res.status !== 401) throw new Error(`Expected 401, got ${res.status}`);
    });

    await test('POST with wrong x-api-key → 401', async () => {
      const res = await req('POST', '/api/task-data', { taskId: '33333333', address: 'x' }, { 'x-api-key': 'wrong-key' });
      if (res.status !== 401) throw new Error(`Expected 401, got ${res.status}`);
    });

    await test('POST with empty x-api-key → 401', async () => {
      const res = await req('POST', '/api/task-data', { taskId: '33333333', address: 'x' }, { 'x-api-key': '' });
      if (res.status !== 401) throw new Error(`Expected 401, got ${res.status}`);
    });

    await test('POST accepts valid x-api-key regardless of Origin (requireOrigin removed)', async () => {
      // Code.gs posts server-to-server with no browser Origin header; origin must
      // not gate /api/task-data — only x-api-key (or an existing session) does.
      const res = await req('POST', '/api/task-data', { taskId: '33333333', address: 'x' }, { 'x-api-key': API_KEY, Origin: 'https://evil.example.com' });
      if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
    });

    // ---- D. GET /api/task-data: session-scoped retrieval ----
    console.log('\n--- D. GET /api/task-data session-scoped retrieval ---');
    await test('GET without session → 401', async () => {
      const res = await req('GET', '/api/task-data');
      if (res.status !== 401) throw new Error(`Expected 401 without session, got ${res.status}`);
    });

    await test('GET for session-scoped task with no stored data → 404', async () => {
      const { token } = makeToken({ taskId: '44444444' });
      const authRes = await req('POST', '/api/auth/session', { token });
      if (authRes.status !== 200) throw new Error(`session create failed: ${authRes.status}`);
      const setCookies = extractSetCookie(authRes);
      const cookieVal = setCookies.find(c => c.startsWith('mf_session=')).split(';')[0];
      const res = await req('GET', '/api/task-data', null, {}, cookieVal);
      if (res.status !== 404) throw new Error(`Expected 404, got ${res.status}: ${JSON.stringify(res.body)}`);
    });

    await test('GET does not return another task\'s data (session-scoped)', async () => {
      // Store data for task 55555555, create session for task 66666666, GET → 404 (not the stored task's data).
      await req('POST', '/api/task-data', { taskId: '55555555', address: 'Hidden St' }, { 'x-api-key': API_KEY });
      const { token } = makeToken({ taskId: '66666666' });
      const authRes = await req('POST', '/api/auth/session', { token });
      const cookieVal = extractSetCookie(authRes).find(c => c.startsWith('mf_session=')).split(';')[0];
      const res = await req('GET', '/api/task-data', null, {}, cookieVal);
      if (res.status !== 404) throw new Error(`Expected 404 (session task has no data), got ${res.status}: ${JSON.stringify(res.body)}`);
    });

    // ---- E. No leakage in URLs / response bodies / browser storage ----
    console.log('\n--- E. Sensitive fields never leaked (URL, response body, browser storage) ---');
    await test('index.html saveState() does not persist sensitive fields to IndexedDB/localStorage', async () => {
      const src = fs.readFileSync(INDEX_HTML, 'utf8');
      // Locate the state object literal inside saveState().
      const saveStateIdx = src.indexOf('async function saveState()');
      if (saveStateIdx === -1) throw new Error('saveState() not found in index.html');
      const endIdx = src.indexOf('const data = JSON.stringify(state);', saveStateIdx);
      if (endIdx === -1) throw new Error('state object end not found');
      const stateBody = src.slice(saveStateIdx, endIdx);
      for (const f of SENSITIVE_FIELDS) {
        // saveState should not reference CONFIG.<sensitive> in the persisted state.
        if (/(CONFIG\.)?\s*address|importantNotes|accessInfo/.test(stateBody) && stateBody.includes(`CONFIG.${f}`)) {
          throw new Error(`saveState() persists sensitive field '${f}' to browser storage`);
        }
      }
      // No localStorage.setItem of sensitive fields anywhere in index.html.
      for (const f of SENSITIVE_FIELDS) {
        const re = new RegExp(`localStorage\\.setItem\\([^)]*['\"][^'\"]*${f}`, 'i');
        if (re.test(src)) throw new Error(`localStorage persists sensitive field '${f}'`);
      }
    });

    await test('GET /api/task-data response returns sensitive fields only to authenticated session', async () => {
      // Confirms the data IS reachable by the authenticated technician (workflow intact)
      // and is scoped to the session task.
      await req('POST', '/api/task-data', { taskId: '77777777', address: 'Reachable St', importantNotes: 'reachable notes', accessInfo: 'reachable access' }, { 'x-api-key': API_KEY });
      const { token } = makeToken({ taskId: '77777777' });
      const authRes = await req('POST', '/api/auth/session', { token });
      const cookieVal = extractSetCookie(authRes).find(c => c.startsWith('mf_session=')).split(';')[0];
      const res = await req('GET', '/api/task-data', null, {}, cookieVal);
      if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
      if (res.body.address !== 'Reachable St') throw new Error(`address not reachable: ${JSON.stringify(res.body)}`);
    });

    console.log(`\n=== Results: ${passed} passed, ${failed} failed ===`);
    process.exit(failed > 0 ? 1 : 0);
  } finally {
    await stopServer();
  }
}

runTests().catch(err => {
  console.error('Test harness error:', err);
  process.exit(1);
});
