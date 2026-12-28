// Authentication Persistence Audit — signed technician link survives a simulated
// Render restart (in-memory sessions Map cleared). No database or Redis introduced.
//
// Runs against createApp() from webhook_server.js. Generates the signed link with
// hermes_link_generator.js (same module/signing secret the server verifies).
//
// Usage (from C:\Users\user\Desktop\MaintenanceForm_GSuite):
//   set SIGNING_SECRET=any-random-secret-32-chars-min
//   set APP_ORIGIN=http://localhost:3019
//   node test/auth_persistence_audit.js
//
// Exit code 0 = all checks passed, non-zero = failure(s).

'use strict';

process.env.SIGNING_SECRET = process.env.SIGNING_SECRET || 'audit-persistence-test-secret-do-not-use-in-production';
process.env.APP_ORIGIN = process.env.APP_ORIGIN || 'http://localhost:3019';

const http = require('http');
const { createApp, sessions, csrfTokens } = require('../webhook_server');
const { generateSignedToken } = require('../hermes_link_generator');

const PORT = 3019;
const BASE = `http://localhost:${PORT}`;
const ORIGIN = process.env.APP_ORIGIN;
const TASK_ID = '12345678';
const TECH_ID = '3572565';
const PROPERTY_ID = '568713';
const FORM_DATA = {
  address: '1051 Lee Road',
  unitNumber: '101',
  propertyName: 'Lee Road Apartments',
  techName: 'J. Doe',
  taskTitles: ['Fix leaky faucet'],
  taskTrades: ['Plumbing'],
  importantNotes: '',
  accessInfo: 'Front gate'
};

let server = null;
let sessionCookie = null; // 'mf_session=<id>'
let csrfToken = null;

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function extractSetCookie(res) {
  const sc = res.headers['set-cookie'];
  if (!sc) return [];
  return Array.isArray(sc) ? sc : [sc];
}

function getCookieValue(cookieString, name) {
  const m = cookieString.match(new RegExp('(?:^|; )' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '=([^;]*)'));
  return m ? m[1] : null;
}

function sessionIdFromCookie() {
  return sessionCookie ? getCookieValue(sessionCookie, 'mf_session') : null;
}

// Raw HTTP helper that mirrors a browser: captures Set-Cookie, re-sends cookies,
// sends Origin + CSRF header on state-changing requests.
function req(method, url, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url, BASE);
    const h = { 'Content-Type': 'application/json', Origin: ORIGIN, ...headers };
    const cookieParts = [];
    if (sessionCookie) cookieParts.push(sessionCookie);
    if (csrfToken) cookieParts.push('mf_csrf=' + csrfToken);
    if (cookieParts.length) h.Cookie = cookieParts.join('; ');
    if (csrfToken && /^(POST|PUT|DELETE|PATCH)$/.test(method) && !h['x-csrf-token']) {
      h['x-csrf-token'] = csrfToken;
    }
    const r = http.request({
      hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: h
    }, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        for (const cookie of extractSetCookie(res)) {
          if (cookie.startsWith('mf_session=')) sessionCookie = cookie.split(';')[0];
          if (cookie.startsWith('mf_csrf=')) csrfToken = getCookieValue(cookie, 'mf_csrf');
        }
        let parsed;
        try { parsed = JSON.parse(data); } catch { parsed = data; }
        resolve({ status: res.statusCode, headers: res.headers, body: parsed });
      });
    });
    r.on('error', reject);
    if (body) r.write(JSON.stringify(body));
    r.end();
  });
}

function generateTechToken(overrides = {}) {
  // NOTE: hermes_link_generator.js computes iat/exp internally; caller-supplied
  // iat/exp are ignored. To expire a link, pass ttlMs that puts exp in the past.
  return generateSignedToken({
    taskId: TASK_ID,
    techId: TECH_ID,
    propertyId: PROPERTY_ID,
    formData: FORM_DATA,
    ...overrides
  });
}

function buildLink(token) {
  return `http://localhost:${PORT}/?token=${encodeURIComponent(token)}`;
}

function tamperSignature(token) {
  const parts = token.split('.');
  assert(parts.length === 3, 'token must have 3 parts');
  const last = parts[2];
  const ch = last.charAt(last.length - 1);
  parts[2] = ch === 'A' ? last.slice(0, -1) + 'B' : last.slice(0, -1) + 'A';
  return parts.join('.');
}

async function startServer() {
  return new Promise((resolve, reject) => {
    const app = createApp();
    server = app.listen(PORT, () => resolve());
    server.on('error', reject);
  });
}
async function stopServer() {
  return new Promise(resolve => server.close(resolve));
}

let passed = 0;
let failed = 0;
const results = [];

async function test(name, fn) {
  try {
    await fn();
    passed++;
    results.push(`PASS: ${name}`);
    console.log(`  PASS: ${name}`);
  } catch (err) {
    failed++;
    results.push(`FAIL: ${name} — ${err.message}`);
    console.log(`  FAIL: ${name} — ${err.message}`);
  }
}

async function run() {
  await startServer();
  try {
    console.log('=== Authentication Persistence Audit (simulated Render restart) ===\n');
    console.log(`Server: createApp() on ${BASE} | Origin: ${ORIGIN}`);
    console.log(`Signing secret: ${process.env.SIGNING_SECRET}\n`);

    // ---- Step 1: Generate a valid signed technician link via hermes_link_generator.js ----
    await test('Step 1: valid signed technician link generated (3-part JWT-like token)', async () => {
      const token = generateTechToken();
      const link = buildLink(token);
      console.log(`    Link: ${link}`);
      assert(typeof token === 'string' && token.split('.').length === 3, 'Expected JWT-like 3-part token');
    });

    // Persist token across steps for replay testing
    const token = generateTechToken();

    // ---- Step 2: Exchange it for a session via POST /api/auth/session ----
    await test('Step 2: link exchanged for session → 200, cookies set, scoped to task', async () => {
      const r1 = await req('POST', '/api/auth/session', { token });
      assert(r1.status === 200, `Expected 200, got ${r1.status}: ${JSON.stringify(r1.body)}`);
      assert(r1.body.success === true, `Expected success true, got ${JSON.stringify(r1.body)}`);
      assert(sessionCookie, 'No mf_session cookie set');
      assert(csrfToken, 'No mf_csrf cookie captured');
      assert(r1.body.taskId === TASK_ID && r1.body.techId === TECH_ID, `Session scoped wrong: ${JSON.stringify(r1.body)}`);
      console.log(`    Session: ${sessionIdFromCookie()} | expiresAt=${r1.body.expiresAt}`);
    });

    const sessionIdBefore = sessionIdFromCookie();

    // ---- Step 3: Simulate server restart — clear the in-memory sessions Map ----
    await test('Step 3: sessions Map cleared (Render restart simulation)', async () => {
      const before = sessions.size;
      sessions.clear();
      csrfTokens.clear();
      assert(sessions.size === 0, 'sessions Map not cleared');
      assert(csrfTokens.size === 0, 'csrfTokens Map not cleared');
      console.log(`    Cleared ${before} session(s); sessions.size=${sessions.size}, csrfTokens.size=${csrfTokens.size}`);
    });

    await test('Step 3b: stale session cookie rejected → 401 after restart', async () => {
      const r3 = await req('POST', '/api/send-status', { taskId: TASK_ID, status: 'completed' });
      assert(r3.status === 401, `Expected 401 with stale cookie, got ${r3.status}: ${JSON.stringify(r3.body)}`);
      console.log(`    Stale cookie → 401 (server lost in-memory session, as expected)`);
    });

    // ---- Step 4: Re-exchange the still-valid link (within 15-min TTL) ----
    await test('Step 4: still-valid link re-exchanged after restart → 200, new session', async () => {
      const r4 = await req('POST', '/api/auth/session', { token });
      assert(r4.status === 200, `Expected 200 on re-exchange, got ${r4.status}: ${JSON.stringify(r4.body)}`);
      assert(r4.body.success === true, `Expected success true, got ${JSON.stringify(r4.body)}`);
      assert(sessionCookie, 'No mf_session cookie set on re-exchange');
      const sessionIdAfter = sessionIdFromCookie();
      assert(sessionIdAfter && sessionIdAfter !== sessionIdBefore, 'Expected brand-new session after restart');
      assert(r4.body.taskId === TASK_ID && r4.body.techId === TECH_ID, `Session scoped wrong: ${JSON.stringify(r4.body)}`);
      console.log(`    New session: ${sessionIdAfter} (was ${sessionIdBefore}) — auth re-established from signed link alone`);
    });

    // ---- Step 5: Technician can access only their assigned task via protected endpoint ----
    await test('Step 5a: assigned task accepted via /api/send-status → 200', async () => {
      const r5a = await req('POST', '/api/send-status', { taskId: TASK_ID, status: 'completed' });
      assert(r5a.status === 200, `Assigned task rejected: ${r5a.status} ${JSON.stringify(r5a.body)}`);
      assert(r5a.body.success === true && r5a.body.taskId === TASK_ID, `Unexpected body: ${JSON.stringify(r5a.body)}`);
      console.log(`    Task ${TASK_ID} → 200 {success:true, taskId:${TASK_ID}}`);
    });

    await test('Step 5b: foreign task rejected → 403', async () => {
      const r5b = await req('POST', '/api/send-status', { taskId: '99999999', status: 'completed' });
      assert(r5b.status === 403, `Foreign task accepted: ${r5b.status}`);
      console.log(`    Task 99999999 → 403`);
    });

    await test('Step 5c: mismatched propertyId rejected → 403', async () => {
      const r5c = await req('POST', '/api/send-status', { taskId: TASK_ID, propertyId: 'WrongProperty', status: 'completed' });
      assert(r5c.status === 403, `Foreign property accepted: ${r5c.status}`);
      console.log(`    Mismatched propertyId → 403`);
    });

    await test('Step 5d: mismatched techId rejected → 403', async () => {
      const r5d = await req('POST', '/api/send-status', { taskId: TASK_ID, techId: '0000000', status: 'completed' });
      assert(r5d.status === 403, `Foreign techId accepted: ${r5d.status}`);
      console.log(`    Mismatched techId → 403`);
    });

    // ---- Step 6: Expired link cannot re-establish a session ----
    await test('Step 6: expired link (exp in past, within generator TTL rules) → 401', async () => {
      // iat=now, exp=now-60s via negative ttlMs; generator accepts, server rejects as expired
      const expiredToken = generateTechToken({ ttlMs: -60000 });
      const r6 = await req('POST', '/api/auth/session', { token: expiredToken });
      assert(r6.status === 401, `Expected 401 for expired link, got ${r6.status}: ${JSON.stringify(r6.body)}`);
      assert(/invalid or expired/i.test(String(r6.body.error || '')), `Unexpected error: ${JSON.stringify(r6.body)}`);
      console.log(`    Expired link → 401 '${r6.body.error}'`);
    });

    // ---- Step 7: Modified token (tampered signature) cannot re-establish a session ----
    await test('Step 7: tampered signature → 401', async () => {
      const badToken = tamperSignature(token);
      const r7 = await req('POST', '/api/auth/session', { token: badToken });
      assert(r7.status === 401, `Expected 401 for tampered token, got ${r7.status}: ${JSON.stringify(r7.body)}`);
      console.log(`    Tampered signature → 401 '${r7.body.error}'`);
    });

    // ---- Step 8: Replay / re-exchange behavior within TTL ----
    await test('Step 8: same token re-exchanged 3× within TTL → 200 each time', async () => {
      const replays = [];
      for (let i = 1; i <= 3; i++) {
        const ri = await req('POST', '/api/auth/session', { token });
        replays.push({ attempt: i, status: ri.status, sessionId: sessionIdFromCookie(), success: ri.body.success });
        console.log(`    Replay #${i}: ${ri.status} session=${sessionIdFromCookie()}`);
      }
      const allOk = replays.every(r => r.status === 200 && r.success === true);
      const uniqueSessions = new Set(replays.map(r => r.sessionId)).size;
      assert(allOk, `Not all replays accepted: ${JSON.stringify(replays)}`);
      console.log(`    Same token re-exchanged ${replays.length}× — all accepted: ${allOk}; distinct sessions: ${uniqueSessions}`);
    });

    console.log('\n=== Audit summary ===');
    console.log(`  Passed: ${passed}, Failed: ${failed}`);
    console.log(results.join('\n'));
    process.exit(failed > 0 ? 1 : 0);
  } finally {
    await stopServer();
  }
}

run().catch(err => {
  console.error('Audit runner error:', err);
  process.exit(1);
});
