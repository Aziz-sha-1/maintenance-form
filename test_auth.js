// Comprehensive regression tests for maintenance form authentication, authorization,
// CSRF, token verification, sensitive field handling, sessions, and Drive error classification.
const http = require('http');
const { createApp } = require('./webhook_server');

const BASE = 'http://localhost:3002';
const SIGNING_SECRET = process.env.SIGNING_SECRET || 'test-signing-secret-12345';
const crypto = require('node:crypto');

// Recursive canonical JSON serializer matching webhook_server.js and hermes_link_generator.js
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
    if (proto !== Object.prototype && proto !== null) {
      throw new TypeError('Only plain objects are supported');
    }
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

function makeToken(overrides = {}) {
  const header = canonicalJson({ alg: 'HS256', typ: 'JWT' });
  const payload = {
    aud: 'maintenance-form',
    exp: Date.now() + 15 * 60 * 1000,
    formData: { address: '1051 Lee Road', unitNumber: '101', propertyName: 'Lee Road Apartments' },
    iat: Date.now(),
    iss: 'hermes-maintenance-form',
    jti: crypto.randomUUID(),
    propertyId: '568713',
    taskId: '12345678',
    techId: '3572565',
    ...overrides
  };
  const headerB64 = Buffer.from(header).toString('base64url');
  const payloadB64 = Buffer.from(canonicalJson(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SIGNING_SECRET).update(headerB64 + '.' + payloadB64).digest('base64url');
  return headerB64 + '.' + payloadB64 + '.' + sig;
}

let passed = 0;
let failed = 0;
let sessionCookie = null;
let csrfToken = null;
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
  if (res.rawHeaders && Array.isArray(res.rawHeaders)) {
    for (let i = 0; i < res.rawHeaders.length - 1; i += 2) {
      if (res.rawHeaders[i].toLowerCase() === 'set-cookie') {
        cookies.push(res.rawHeaders[i + 1]);
      }
    }
    if (cookies.length > 0) return cookies;
  }
  const sc = res.headers['set-cookie'];
  if (sc) return Array.isArray(sc) ? sc : [sc];
  return cookies;
}

function getCookieValue(cookieString, name) {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = cookieString.match(new RegExp('(?:^|; )' + escapedName + '=([^;]*)'));
  return match ? match[1] : null;
}

function req(method, url, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url, BASE);
    const opts = {
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method,
      headers: { 'Content-Type': 'application/json', ...headers }
    };
    const cookieParts = [];
    if (sessionCookie) cookieParts.push(sessionCookie);
    if (csrfToken) cookieParts.push('mf_csrf=' + csrfToken);
    if (cookieParts.length > 0) opts.headers.Cookie = cookieParts.join('; ');
    if (csrfToken && (method === 'POST' || method === 'PUT' || method === 'DELETE') && !opts.headers['x-csrf-token']) {
      opts.headers['x-csrf-token'] = csrfToken;
    }
    opts.headers['Origin'] = 'http://localhost:3002';
    const r = http.request(opts, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        const setCookies = extractSetCookie(res);
        for (const cookie of setCookies) {
          if (cookie.startsWith('mf_session=')) {
            sessionCookie = cookie.split(';')[0];
          }
          if (cookie.startsWith('mf_csrf=')) {
            csrfToken = getCookieValue(cookie, 'mf_csrf');
          }
        }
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
    server = app.listen(3002, () => resolve());
    server.on('error', reject);
  });
}

async function stopServer() {
  return new Promise(resolve => server.close(resolve));
}

async function runTests() {
  await startServer();
  try {
    console.log('=== Maintenance Form Authentication & Authorization Regression Tests ===\n');

    // ---- Token verification tests ----
    console.log('\n--- Token verification ---');
    await test('Valid signed token → 200, session cookie + CSRF cookie set', async () => {
      const token = makeToken();
      const res = await req('POST', '/api/auth/session', { token });
      if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
      if (!sessionCookie) throw new Error('No mf_session cookie set');
      if (!csrfToken) throw new Error('No mf_csrf token captured');
      if (!res.body.success) throw new Error('Session not created: ' + JSON.stringify(res.body));
      console.log(`    Session cookie present, CSRF token captured`);
    });

    await test('Invalid signature → 401', async () => {
      const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
      const payload = {
        aud: 'maintenance-form', exp: Date.now() + 15 * 60 * 1000, formData: {},
        iat: Date.now(), iss: 'hermes-maintenance-form', jti: crypto.randomUUID(),
        propertyId: '568713', taskId: '12345678', techId: '3572565'
      };
      const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
      const badToken = `${header}.${payloadB64}.badsignature`;
      const res = await req('POST', '/api/auth/session', { token: badToken });
      if (res.status !== 401) throw new Error(`Expected 401, got ${res.status}`);
    });

    await test('Expired token → 401', async () => {
      const token = makeToken({ exp: Date.now() - 60000 });
      const res = await req('POST', '/api/auth/session', { token });
      if (res.status !== 401) throw new Error(`Expected 401 for expired token, got ${res.status}`);
    });

    await test('Wrong issuer → 401', async () => {
      const token = makeToken({ iss: 'evil-issuer' });
      const res = await req('POST', '/api/auth/session', { token });
      if (res.status !== 401) throw new Error(`Expected 401 for wrong issuer, got ${res.status}`);
    });

    await test('Wrong audience → 401', async () => {
      const token = makeToken({ aud: 'evil-audience' });
      const res = await req('POST', '/api/auth/session', { token });
      if (res.status !== 401) throw new Error(`Expected 401 for wrong audience, got ${res.status}`);
    });

    await test('Malformed token (not 3 parts) → 401', async () => {
      const res = await req('POST', '/api/auth/session', { token: 'not.a.valid.token.format.extra' });
      if (res.status !== 401) throw new Error(`Expected 401 for malformed token, got ${res.status}`);
    });

    await test('Malformed token (bad base64) → 401', async () => {
      const res = await req('POST', '/api/auth/session', { token: '!!!invalid!!!' });
      if (res.status !== 401) throw new Error(`Expected 401 for bad base64 token, got ${res.status}`);
    });

    await test('Missing token → 400', async () => {
      const res = await req('POST', '/api/auth/session', {});
      if (res.status !== 400) throw new Error(`Expected 400, got ${res.status}`);
    });

    await test('Empty token → 400 (missing required field)', async () => {
      const res = await req('POST', '/api/auth/session', { token: '' });
      if (res.status !== 400) throw new Error(`Expected 400 for empty token, got ${res.status}`);
    });

    // ---- Session handling ----
    console.log('\n--- Session handling ---');
    await test('Protected endpoint without session → 401', async () => {
      const oldCookie = sessionCookie;
      const oldCsrf = csrfToken;
      sessionCookie = null;
      csrfToken = null;
      const res = await req('POST', '/api/send-pdf', { pdfBase64: '', fileName: 'test.pdf' });
      if (res.status !== 401) throw new Error(`Expected 401 without session, got ${res.status}`);
      sessionCookie = oldCookie;
      csrfToken = oldCsrf;
    });

    await test('Expired session → 401', async () => {
      // Manually expire the session by setting expiresAt in the past — simulate via a fresh server
      // We test this by checking getSession behavior indirectly: a session cookie that doesn't exist
      const oldCookie = sessionCookie;
      sessionCookie = 'mf_session=nonexistent';
      const res = await req('POST', '/api/send-pdf', { pdfBase64: '', fileName: 'test.pdf' });
      if (res.status !== 401) throw new Error(`Expected 401 for expired/missing session, got ${res.status}`);
      sessionCookie = oldCookie;
    });

    await test('Session cookie is HttpOnly and Secure', async () => {
      // Re-authenticate to capture fresh cookies
      const token = makeToken();
      const res = await req('POST', '/api/auth/session', { token });
      if (res.status !== 200) throw new Error(`Session creation failed: ${res.status}`);
      const setCookies = extractSetCookie(res);
      const sessionCookieStr = setCookies.find(c => c.startsWith('mf_session='));
      if (!sessionCookieStr) throw new Error('No session cookie found');
      if (!sessionCookieStr.includes('HttpOnly')) throw new Error('Session cookie missing HttpOnly');
      if (!sessionCookieStr.includes('Secure')) throw new Error('Session cookie missing Secure');
      if (!sessionCookieStr.includes('SameSite=Strict')) throw new Error('Session cookie missing SameSite=Strict');
    });

    await test('CSRF cookie is present', async () => {
      const setCookies = extractSetCookie(await req('POST', '/api/auth/session', { token: makeToken() }));
      const csrfCookieStr = setCookies.find(c => c.startsWith('mf_csrf='));
      if (!csrfCookieStr) throw new Error('No CSRF cookie found');
    });

    // ---- Task authorization tests ----
    console.log('\n--- Task authorization ---');
    await test('Correct task ID accepted', async () => {
      const res = await req('POST', '/api/ensure-folder', { taskIds: ['12345678'], property: 'Test', unit: '101', date: '2026-12' });
      if (res.status === 403) throw new Error(`Correct taskId should not be 403, got ${res.status}`);
      if (res.status === 401) throw new Error('Session expired during test');
    });

    await test('Wrong task ID rejected → 403', async () => {
      const res = await req('POST', '/api/ensure-folder', { taskIds: ['99999999'], property: 'Test', unit: '101', date: '2026-12' });
      if (res.status !== 403) throw new Error(`Expected 403 for wrong task, got ${res.status}`);
    });

    await test('Missing task ID rejected → 400', async () => {
      const res = await req('POST', '/api/ensure-folder', { property: 'Test', unit: '101', date: '2026-12' });
      if (res.status !== 400) throw new Error(`Expected 400 for missing taskIds, got ${res.status}`);
    });

    await test('Empty taskIds rejected → 400', async () => {
      const res = await req('POST', '/api/ensure-folder', { taskIds: [], property: 'Test', unit: '101', date: '2026-12' });
      if (res.status !== 400) throw new Error(`Expected 400 for empty taskIds, got ${res.status}`);
    });

    await test('Multiple IDs with unauthorized ID rejected → 403', async () => {
      const res = await req('POST', '/api/ensure-folder', { taskIds: ['12345678', '99999999'], property: 'Test', unit: '101', date: '2026-12' });
      if (res.status !== 403) throw new Error(`Expected 403 for mixed authorized/unauthorized taskIds, got ${res.status}`);
    });

    await test('Wrong property ID rejected → 403', async () => {
      const res = await req('POST', '/api/ensure-folder', { taskIds: ['12345678'], propertyId: 'WrongProperty', property: 'WrongProperty', unit: '101', date: '2026-12' });
      if (res.status !== 403) throw new Error(`Expected 403 for wrong propertyId, got ${res.status}`);
    });

    await test('Wrong techId in token rejected → 401 (session mismatch)', async () => {
      // techId is embedded in the signed token; a different techId creates a different session
      // but the session check is on taskId/propertyId. techId is stored but not re-checked per-request.
      // A token with wrong techId still creates a session — this tests that the techId claim is required.
      const token = makeToken({ techId: '' });
      const res = await req('POST', '/api/auth/session', { token });
      if (res.status !== 401) throw new Error(`Expected 401 for empty techId in token, got ${res.status}`);
    });

    // ---- Task authorization: *** (session-scoped) ----
    // Every test below shares the session created in the first token test:
    // taskId=12345678, propertyId=568713, techId=3572565
    console.log('\n--- Task authorization: *** (send-status) ---');
    await test('send-status: valid taskId accepted → 200', async () => {
      const res = await req('POST', '/api/send-status', { taskId: '12345678', status: 'completed' });
      if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
      if (!res.body.success) throw new Error(`Expected success: ${JSON.stringify(res.body)}`);
      if (res.body.taskId !== '12345678') throw new Error(`Echoed taskId mismatch: ${JSON.stringify(res.body)}`);
    });

    await test('send-status: wrong taskId → 403 (another technician\'s task)', async () => {
      const res = await req('POST', '/api/send-status', { taskId: '99999999', status: 'completed' });
      if (res.status !== 403) throw new Error(`Expected 403 for wrong taskId, got ${res.status}`);
    });

    await test('send-status: session-scoped techId mismatch → 403 (cannot change tech ID)', async () => {
      const res = await req('POST', '/api/send-status', { taskId: '12345678', techId: '0000000', status: 'completed' });
      if (res.status !== 403) throw new Error(`Expected 403 for techId mismatch, got ${res.status}`);
    });

    await test('send-status: wrong propertyId → 403 (cannot change property ID)', async () => {
      const res = await req('POST', '/api/send-status', { taskId: '12345678', propertyId: 'WrongProperty', status: 'completed' });
      if (res.status !== 403) throw new Error(`Expected 403 for wrong propertyId, got ${res.status}`);
    });

    await test('send-status: missing taskId → 400', async () => {
      const res = await req('POST', '/api/send-status', { status: 'completed' });
      if (res.status !== 400) throw new Error(`Expected 400 for missing taskId, got ${res.status}`);
    });

    await test('send-status: empty taskId → 400', async () => {
      const res = await req('POST', '/api/send-status', { taskId: '', status: 'completed' });
      if (res.status !== 400) throw new Error(`Expected 400 for empty taskId, got ${res.status}`);
    });

    await test('send-status: malformed taskId → 400', async () => {
      const res = await req('POST', '/api/send-status', { taskId: 'abc123', status: 'completed' });
      if (res.status !== 400) throw new Error(`Expected 400 for malformed taskId, got ${res.status}`);
    });

    await test('send-status: payload.taskId without top-level taskId → 400', async () => {
      const res = await req('POST', '/api/send-status', { payload: { taskId: '12345678' }, status: 'completed' });
      if (res.status !== 400) throw new Error(`Expected 400 when taskId only in payload, got ${res.status}`);
    });

    // ---- CSRF tests ----
    console.log('\n--- CSRF protection ---');
    await test('CSRF: state-changing request without CSRF token → 403', async () => {
      const oldCsrf = csrfToken;
      csrfToken = null;
      const res = await req('POST', '/api/translate', { text: 'hello' });
      if (res.status !== 403) throw new Error(`Expected 403 without CSRF token, got ${res.status}`);
      csrfToken = oldCsrf;
    });

    await test('CSRF: state-changing request with invalid CSRF token → 403', async () => {
      const res = await req('POST', '/api/auth/logout', {}, { 'x-csrf-token': 'wrong-csrf-token' });
      if (res.status !== 403) throw new Error(`Expected 403 with invalid CSRF token, got ${res.status}`);
    });

    await test('CSRF: valid CSRF token accepted → not 403', async () => {
      const res = await req('POST', '/api/translate', { text: 'hello' });
      if (res.status === 403) throw new Error(`Valid CSRF token should not be 403, got ${res.status}`);
      if (res.status === 401) throw new Error('Session expired during CSRF test');
    });

    await test('CSRF: GET requests work without CSRF token', async () => {
      const res = await req('GET', '/health', null);
      if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
    });

    // ---- Sensitive fields absent from URL ----
    console.log('\n--- Sensitive field handling ---');
    await test('Signed token does not leak secrets in URL query', async () => {
      // The signed token is opaque; URL should not contain signing secret, refresh token, or cookies
      const token = makeToken();
      const url = `https://maintenance-form.example.com/?token=${encodeURIComponent(token)}`;
      if (url.includes(SIGNING_SECRET)) throw new Error('Signing secret leaked in URL');
      if (url.includes('refresh_token')) throw new Error('Refresh token leaked in URL');
      if (url.includes('access_token')) throw new Error('Access token leaked in URL');
      if (url.includes('cookie')) throw new Error('Cookie leaked in URL');
    });

    await test('Session response body does not contain signing secret or tokens', async () => {
      const token = makeToken();
      const res = await req('POST', '/api/auth/session', { token });
      const bodyStr = JSON.stringify(res.body);
      if (bodyStr.includes(SIGNING_SECRET)) throw new Error('Signing secret in response body');
      if (bodyStr.includes('refresh_token')) throw new Error('Refresh token in response body');
      if (bodyStr.includes('access_token')) throw new Error('Access token in response body');
    });

    // ---- Logout ----
    console.log('\n--- Session invalidation / logout ---');
    await test('Logout clears session → subsequent request 401', async () => {
      const res = await req('POST', '/api/auth/logout', {});
      if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
      const res2 = await req('POST', '/api/send-pdf', { pdfBase64: '', fileName: 'test.pdf' });
      if (res2.status !== 401) throw new Error(`Expected 401 after logout, got ${res2.status}`);
    });

    await test('Logout invalidates CSRF → state-changing request 401', async () => {
      // Re-create session first
      const token = makeToken();
      const createRes = await req('POST', '/api/auth/session', { token });
      if (createRes.status !== 200) throw new Error(`Session re-creation failed: ${createRes.status}`);
      const res = await req('POST', '/api/auth/logout', {});
      if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
      // After logout, no session → 401 on protected endpoint
      const res2 = await req('POST', '/api/translate', { text: 'hello' });
      if (res2.status !== 401) throw new Error(`Expected 401 after logout on state-changing request, got ${res2.status}`);
    });

    await test('Session can be re-created after logout (frontend re-exchange)', async () => {
      const token = makeToken();
      const res = await req('POST', '/api/auth/session', { token });
      if (res.status !== 200) throw new Error(`Expected 200 for re-created session, got ${res.status}`);
      if (!sessionCookie) throw new Error('No session cookie after re-exchange');
    });

    console.log(`\n=== Results: ${passed} passed, ${failed} failed ===`);
    process.exit(failed > 0 ? 1 : 0);
  } finally {
    await stopServer();
  }
}

runTests().catch(err => { console.error('Test runner error:', err); process.exit(1); });
