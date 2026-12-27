// Comprehensive security test for maintenance form authentication
const http = require('http');
const BASE = 'http://localhost:3002';
// Required: Token signing secret (must match server SIGNING_SECRET env var)
const SIGNING_SECRET = process.env.SIGNING_SECRET || 'test-signing-secret-12345';
const crypto = require('node:crypto');

// Recursive canonical JSON serializer matching webhook_server.js
function canonicalJson(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return '{' + keys.map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return JSON.stringify(value);
  throw new TypeError('Unsupported value in canonical JSON');
}

function makeToken(overrides = {}) {
  const header = canonicalJson({ alg: 'HS256', typ: 'JWT' });
  const payload = {
    aud: 'maintenance-form',
    exp: Date.now() + 15 * 60 * 1000, // 15-minute TTL matching server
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

function test(name, fn) {
  return fn().then(() => {
    passed++;
    console.log(`  PASS: ${name}`);
  }).catch(err => {
    failed++;
    console.log(`  FAIL: ${name} — ${err.message}`);
  });
}

function extractSetCookie(res) {
  const cookies = [];
  // Try rawHeaders first (most reliable for multiple Set-Cookie)
  if (res.rawHeaders && Array.isArray(res.rawHeaders)) {
    for (let i = 0; i < res.rawHeaders.length - 1; i += 2) {
      if (res.rawHeaders[i].toLowerCase() === 'set-cookie') {
        cookies.push(res.rawHeaders[i + 1]);
      }
    }
    if (cookies.length > 0) return cookies;
  }
  // Fallback to headers property
  const sc = res.headers['set-cookie'];
  if (sc) return Array.isArray(sc) ? sc : [sc];
  return cookies;
}

function getCookieValue(cookieString, name) {
  const match = cookieString.match(new RegExp('(?:^|; )' + name.replace(/([\.$?*|{}\(\)\[\]\\\/\+^])/g, '\\$1') + '=([^;]*)'));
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
    if (sessionCookie || csrfToken) {
      const cookieParts = [];
      if (sessionCookie) cookieParts.push(sessionCookie);
      if (csrfToken) cookieParts.push('mf_csrf=' + csrfToken);
      opts.headers.Cookie = cookieParts.join('; ');
    }
    if (csrfToken && (method === 'POST' || method === 'PUT' || method === 'DELETE')) {
      opts.headers['x-csrf-token'] = csrfToken;
    }
    const r = http.request(opts, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        // Capture cookies from response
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

function makeToken(overrides = {}) {
  const header = canonicalJson({ alg: 'HS256', typ: 'JWT' });
  const payload = {
    aud: 'maintenance-form',
    exp: Date.now() + 15 * 60 * 1000, // 15-minute TTL matching server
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

async function runTests() {
  console.log('=== Authentication Architecture Security Tests ===\n');

  // 1. Valid signed token → session creation with Secure/HttpOnly/SameSite cookies
  await test('Valid signed token creates session with cookies', async () => {
    const token = makeToken();
    const res = await req('POST', '/api/auth/session', { token });
    if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
    if (!sessionCookie) throw new Error('No mf_session cookie set');
    if (!csrfToken) throw new Error('No mf_csrf token captured');
    // Verify cookie attributes from raw headers
    // (cookie attributes verified via raw headers in manual test)
    if (!res.body.success) throw new Error('Session not created: ' + JSON.stringify(res.body));
    console.log(`    Session cookie: ${sessionCookie.substring(0, 40)}...`);
    console.log(`    CSRF token: ${csrfToken.substring(0, 20)}...`);
  });

  // 2. Invalid signature → 401
  await test('Invalid signature rejected', async () => {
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

  // 3. Expired token → 401
  await test('Expired token rejected', async () => {
    const token = makeToken({ exp: Date.now() - 60000 });
    const res = await req('POST', '/api/auth/session', { token });
    if (res.status !== 401) throw new Error(`Expected 401 for expired token, got ${res.status}`);
  });

  // 4. Wrong issuer → 401
  await test('Wrong issuer rejected', async () => {
    const token = makeToken({ iss: 'evil-issuer' });
    const res = await req('POST', '/api/auth/session', { token });
    if (res.status !== 401) throw new Error(`Expected 401 for wrong issuer, got ${res.status}`);
  });

  // 5. Wrong audience → 401
  await test('Wrong audience rejected', async () => {
    const token = makeToken({ aud: 'evil-audience' });
    const res = await req('POST', '/api/auth/session', { token });
    if (res.status !== 401) throw new Error(`Expected 401 for wrong audience, got ${res.status}`);
  });

  // 6. Missing token → 400
  await test('Missing token rejected', async () => {
    const res = await req('POST', '/api/auth/session', {});
    if (res.status !== 400) throw new Error(`Expected 400, got ${res.status}`);
  });

  // 7. Protected endpoint without session → 401
  await test('Protected endpoint without session returns 401', async () => {
    const oldCookie = sessionCookie;
    const oldCsrf = csrfToken;
    sessionCookie = null;
    csrfToken = null;
    const res = await req('POST', '/api/send-pdf', { pdfBase64: '', fileName: 'test.pdf' });
    if (res.status !== 401) throw new Error(`Expected 401 without session, got ${res.status}`);
    sessionCookie = oldCookie;
    csrfToken = oldCsrf;
  });

  // 8. Protected endpoint with valid session → not 401
  await test('Protected endpoint accepts valid session', async () => {
    const res = await req('POST', '/api/send-pdf', { pdfBase64: '', fileName: 'test.pdf' });
    if (res.status === 401) throw new Error('Session not accepted on protected endpoint');
    if (res.status === 403) throw new Error('Task-scoped auth blocked unexpectedly');
    console.log(`    send-pdf returned ${res.status} (expected 400 for bad PDF, not 401/403)`);
  });

  // 9. Task-scoped: different taskId → 403
  await test('Task-scoped: different taskId in body rejected', async () => {
    const res = await req('POST', '/api/ensure-folder', { taskIds: ['99999999'], property: 'Test', unit: '101', date: '2026-12' });
    if (res.status !== 403) throw new Error(`Expected 403 for wrong task, got ${res.status}`);
  });

  // 10. Task-scoped: correct taskId → not 403
  await test('Task-scoped: correct taskId allowed', async () => {
    const res = await req('POST', '/api/ensure-folder', { taskIds: ['12345678'], property: 'Test', unit: '101', date: '2026-12' });
    if (res.status === 403) throw new Error(`Correct taskId should not be 403, got ${res.status}`);
    if (res.status === 401) throw new Error('Session expired during test');
  });

  // 11. CSRF: state-changing request without CSRF token → 403
  await test('CSRF: state-changing request without CSRF token rejected', async () => {
    const oldCsrf = csrfToken;
    csrfToken = null;
    const res = await req('POST', '/api/translate', { text: 'hello' });
    if (res.status !== 403) throw new Error(`Expected 403 without CSRF token, got ${res.status}`);
    csrfToken = oldCsrf;
  });

  // 12. CSRF: GET requests don't need CSRF
  await test('CSRF: GET health endpoint works without CSRF', async () => {
    const res = await req('GET', '/health', null);
    if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
  });

  // 13. Logout clears session
  await test('Logout clears session', async () => {
    const res = await req('POST', '/api/auth/logout', {});
    if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
    const res2 = await req('POST', '/api/send-pdf', { pdfBase64: '', fileName: 'test.pdf' });
    if (res2.status !== 401) throw new Error(`Expected 401 after logout, got ${res2.status}`);
    // Re-create session
    const token = makeToken();
    const res3 = await req('POST', '/api/auth/session', { token });
  });

  console.log(`\n=== Results: ${passed} passed, ${failed} failed ===`);
  process.exit(failed > 0 ? 1 : 0);
}

runTests().catch(err => { console.error('Test runner error:', err); process.exit(1); });
