// Regression tests for Google Drive error classification and OAuth / Drive API failure paths.
// Runs with: npm test (node --test) — no network, no OAuth credentials, no Render required.
const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const EventEmitter = require('node:events');
const https = require('node:https');

const ORIG_REQUEST = https.request;
const ORIG_HOME = process.env.HERMES_HOME;

const CLIENT_SECRET = JSON.stringify({ installed: { client_id: 'test-client-id', client_secret: 'test-client-secret' } });
const TOKEN_WITH_REFRESH = JSON.stringify({ refresh_token: 'test-refresh-token', access_token: null, expiry_date: 0 });

let tempDirs = [];
function makeTempDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-drive-test-'));
  tempDirs.push(d);
  return d;
}
function writeCreds(dir, clientSecretRaw = CLIENT_SECRET, tokenRaw = TOKEN_WITH_REFRESH) {
  fs.writeFileSync(path.join(dir, 'google_client_secret.json'), clientSecretRaw);
  fs.writeFileSync(path.join(dir, 'google_token.json'), tokenRaw);
}

function loadDrive(dir) {
  process.env.HERMES_HOME = dir;
  delete require.cache[require.resolve('../drive.js')];
  return require('../drive.js');
}

function fakeRespond(statusCode, body = '', headers = {}) {
  const res = new EventEmitter();
  res.statusCode = statusCode;
  res.headers = headers;
  process.nextTick(() => {
    if (body !== undefined && body !== null) res.emit('data', Buffer.from(String(body)));
    res.emit('end');
  });
  return res;
}

function installMock(handlers) {
  https.request = (options, callback) => {
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.write = () => req;
    req.on = (event, listener) => {
      if (event === 'error') req._onError = listener;
      return req;
    };
    req.end = () => {
      process.nextTick(() => {
        const { hostname } = options;
        if (hostname === 'oauth2.googleapis.com') {
          const h = handlers.oauth;
          if (h === 'network-error') { if (req._onError) req._onError(new Error('connect ECONNREFUSED')); return; }
          const status = h === 'ok' ? 200 : (h && h.status) || 200;
          const body = h === 'ok'
            ? JSON.stringify({ access_token: 'mock-access-token', expires_in: 3600 })
            : (h && h.body) || JSON.stringify({ error: 'mock' });
          callback(fakeRespond(status, body));
          return;
        }
        if (hostname === 'www.googleapis.com') {
          let h = handlers.drive;
          if (Array.isArray(h)) { h = h.shift(); }
          if (h === 'network-error') { if (req._onError) req._onError(new Error('connect ECONNREFUSED')); return; }
          const status = h === 'ok' ? 200 : typeof h === 'number' ? h : (h && h.status) || 200;
          let body = 'drive api error body';
          if (status === 200) {
            body = options.path && String(options.path).includes('/upload/')
              ? JSON.stringify({ id: 'mock-file-id', webViewLink: 'https://drive.google.com/file/d/mock-file-id/view' })
              : '{}';
          }
          callback(fakeRespond(status, body));
          return;
        }
        callback(fakeRespond(200, '{}'));
      });
    };
    return req;
  };
}
function restoreMock() { https.request = ORIG_REQUEST; }

afterEach(() => {
  restoreMock();
  for (const d of tempDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
  tempDirs = [];
  delete require.cache[require.resolve('../drive.js')];
  if (ORIG_HOME === undefined) delete process.env.HERMES_HOME;
  else process.env.HERMES_HOME = ORIG_HOME;
});

describe('Drive error classification', () => {
  it('exposes missing_oauth_credentials, oauth_refresh_failure, drive_api_failure', () => {
    const d = loadDrive(makeTempDir());
    assert.equal(d.DRIVE_ERROR_CLASSIFICATION.MISSING_OAUTH_CREDENTIALS, 'missing_oauth_credentials');
    assert.equal(d.DRIVE_ERROR_CLASSIFICATION.OAUTH_REFRESH_FAILURE, 'oauth_refresh_failure');
    assert.equal(d.DRIVE_ERROR_CLASSIFICATION.DRIVE_API_FAILURE, 'drive_api_failure');
  });

  it('DriveError carries name, statusCode, classification, message', () => {
    const d = loadDrive(makeTempDir());
    const e = new d.DriveError('refresh failed', 502, 'oauth_refresh_failure');
    assert.equal(e.name, 'DriveError');
    assert.equal(e.statusCode, 502);
    assert.equal(e.classification, 'oauth_refresh_failure');
    assert.equal(e.message, 'refresh failed');
  });

  it('extractDriveErrorInfo maps each DriveError classification', () => {
    const d = loadDrive(makeTempDir());
    const cases = [
      ['missing creds', 502, 'missing_oauth_credentials'],
      ['refresh failed', 502, 'oauth_refresh_failure'],
      ['api 404', 502, 'drive_api_failure'],
    ];
    for (const [msg, status, classification] of cases) {
      const info = d.extractDriveErrorInfo(new d.DriveError(msg, status, classification));
      assert.equal(info.message, msg);
      assert.equal(info.statusCode, status);
      assert.equal(info.classification, classification);
    }
  });

  it('extractDriveErrorInfo maps generic errors to 502 drive_api_failure and sanitizes long secrets', () => {
    const d = loadDrive(makeTempDir());
    const longSecret = 'x'.repeat(30);
    const info = d.extractDriveErrorInfo(new Error('failure with ' + longSecret));
    assert.equal(info.statusCode, 502);
    assert.equal(info.classification, 'drive_api_failure');
    assert.ok(info.message.includes('[REDACTED]'));
    assert.ok(!info.message.includes(longSecret));
  });
});

describe('ensureAccessToken — missing OAuth credentials', () => {
  it('rejects with 502 missing_oauth_credentials when no credentials are loaded', async () => {
    const d = loadDrive(makeTempDir()); // empty dir; readCredentials never run -> creds stay null
    let err = null;
    try { await d.ensureAccessToken(); } catch (e) { err = e; }
    assert.ok(err instanceof d.DriveError, 'expected a DriveError');
    assert.equal(err.statusCode, 502);
    assert.equal(err.classification, 'missing_oauth_credentials');
  });
});

describe('ensureAccessToken — OAuth refresh failure', () => {
  it('rejects with 502 oauth_refresh_failure when the token endpoint is unreachable', async () => {
    const dir = makeTempDir();
    writeCreds(dir);
    const d = loadDrive(dir);
    installMock({ oauth: 'network-error' });
    // initDrive loads credentials from file but swallows the refresh error internally,
    // leaving creds loaded with accessToken null.
    await d.initDrive();
    let err = null;
    try { await d.ensureAccessToken(); } catch (e) { err = e; }
    assert.ok(err instanceof d.DriveError, 'expected a DriveError');
    assert.equal(err.statusCode, 502);
    assert.equal(err.classification, 'oauth_refresh_failure');
  });
});

describe('driveRequest — Drive API 401 / 403 / 404', () => {
  it('rejects with 502 oauth_refresh_failure on Drive API HTTP 401', async () => {
    const dir = makeTempDir();
    writeCreds(dir);
    const d = loadDrive(dir);
    installMock({ oauth: 'ok', drive: 401 });
    await d.initDrive(); // refresh succeeds, accessToken cached
    let err = null;
    try { await d.driveRequest('GET', 'files'); } catch (e) { err = e; }
    assert.ok(err instanceof d.DriveError, 'expected a DriveError');
    assert.equal(err.statusCode, 502);
    assert.equal(err.classification, 'oauth_refresh_failure');
  });

  for (const status of [403, 404]) {
    it(`rejects with 502 drive_api_failure on Drive API HTTP ${status}`, async () => {
      const dir = makeTempDir();
      writeCreds(dir);
      const d = loadDrive(dir);
      installMock({ oauth: 'ok', drive: status });
      await d.initDrive(); // refresh succeeds, accessToken cached
      let err = null;
      try { await d.driveRequest('GET', 'files'); } catch (e) { err = e; }
      assert.ok(err instanceof d.DriveError, 'expected a DriveError');
      assert.equal(err.statusCode, 502);
      assert.equal(err.classification, 'drive_api_failure');
    });
  }

  it('resolves when the Drive API returns 200', async () => {
    const dir = makeTempDir();
    writeCreds(dir);
    const d = loadDrive(dir);
    installMock({ oauth: 'ok', drive: 200 });
    await d.initDrive();
    const res = await d.driveRequest('GET', 'files');
    assert.equal(res.statusCode, 200);
  });
});

describe('uploadFileToDrive — retry scenarios', () => {
  function writeTestFile(dir, name = 'form.pdf') {
    const p = path.join(dir, name);
    fs.writeFileSync(p, Buffer.from('maintenance form upload contents'));
    return p;
  }

  it('resolves with fileId and webViewLink on a successful upload', async () => {
    const dir = makeTempDir();
    writeCreds(dir);
    const filePath = writeTestFile(dir);
    const d = loadDrive(dir);
    installMock({ oauth: 'ok', drive: 200 });
    await d.initDrive();
    const res = await d.uploadFileToDrive(filePath, 'form.pdf', { folderId: 'folder123' });
    assert.equal(res.success, true);
    assert.equal(res.fileId, 'mock-file-id');
    assert.ok(res.webViewLink);
  });

  it('retries on 5xx and succeeds after the first retry', async () => {
    const dir = makeTempDir();
    writeCreds(dir);
    const filePath = writeTestFile(dir);
    const d = loadDrive(dir);
    installMock({ oauth: 'ok', drive: [500, 200] });
    await d.initDrive();
    const res = await d.uploadFileToDrive(filePath, 'form.pdf', { folderId: 'folder123' });
    assert.equal(res.success, true);
  });

  it('retries on 429 and succeeds', async () => {
    const dir = makeTempDir();
    writeCreds(dir);
    const filePath = writeTestFile(dir);
    const d = loadDrive(dir);
    installMock({ oauth: 'ok', drive: [429, 200] });
    await d.initDrive();
    const res = await d.uploadFileToDrive(filePath, 'form.pdf', { folderId: 'folder123' });
    assert.equal(res.success, true);
  });

  it('fails with drive_api_failure after max retries when 5xx persists', async () => {
    const dir = makeTempDir();
    writeCreds(dir);
    const filePath = writeTestFile(dir);
    const d = loadDrive(dir);
    installMock({ oauth: 'ok', drive: [500, 500, 500, 500] });
    await d.initDrive();
    const res = await d.uploadFileToDrive(filePath, 'form.pdf', { folderId: 'folder123' });
    assert.equal(res.success, false);
    assert.equal(res.classification, 'drive_api_failure');
  });

  it('retries on network error and succeeds', async () => {
    const dir = makeTempDir();
    writeCreds(dir);
    const filePath = writeTestFile(dir);
    const d = loadDrive(dir);
    installMock({ oauth: 'ok', drive: ['network-error', 200] });
    await d.initDrive();
    const res = await d.uploadFileToDrive(filePath, 'form.pdf', { folderId: 'folder123' });
    assert.equal(res.success, true);
  });

  it('handles 401 by refreshing the token and retrying once', async () => {
    const dir = makeTempDir();
    writeCreds(dir);
    const filePath = writeTestFile(dir);
    const d = loadDrive(dir);
    installMock({ oauth: 'ok', drive: [401, 200] });
    await d.initDrive();
    const res = await d.uploadFileToDrive(filePath, 'form.pdf', { folderId: 'folder123' });
    assert.equal(res.success, true);
  });
});

describe('driveRequestWithRetry — memory stability under repeated retries', () => {
  it('bounds heap growth across many sequential requests that exhaust retries', async () => {
    const dir = makeTempDir();
    writeCreds(dir);
    const d = loadDrive(dir);
    installMock({ oauth: 'ok', drive: 500 });
    await d.initDrive(); // only touches the OAuth mock; initDrive makes no Drive API call

    const N = 100;
    const errors = [];
    const heapBefore = process.memoryUsage().heapUsed;

    // Collapse backoff sleeps so the test can exercise many retry cycles quickly.
    const origSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (cb, ...args) => origSetTimeout(cb, 0);
    try {
      for (let i = 0; i < N; i++) {
        try { await d.driveRequest('GET', 'files'); } catch (e) { errors.push(e); }
      }
    } finally {
      globalThis.setTimeout = origSetTimeout;
    }

    assert.equal(errors.length, N, 'every request should exhaust retries and reject');
    for (const e of errors) {
      assert.ok(e instanceof d.DriveError, 'expected a DriveError');
      assert.equal(e.statusCode, 502);
      assert.equal(e.classification, d.DRIVE_ERROR_CLASSIFICATION.DRIVE_API_FAILURE);
      assert.match(e.message, /after 3 retries: HTTP 500/);
    }

    if (typeof global.gc === 'function') global.gc();
    const heapAfter = process.memoryUsage().heapUsed;
    const growthMB = ((heapAfter - heapBefore) / 1024 / 1024).toFixed(2);
    // eslint-disable-next-line no-console
    console.log(`[memory-stability] ${N} retried requests: heap growth ${growthMB} MB`);
    assert.ok(heapAfter - heapBefore < 64 * 1024 * 1024, `heap grew by ${growthMB} MB over ${N} retried requests`);
  });
});
