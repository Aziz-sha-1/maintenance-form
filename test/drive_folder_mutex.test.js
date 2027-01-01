// Regression tests for findOrCreateFolder: atomic find-or-create with an
// in-memory mutex per folder path, closing the TOCTOU window between
// findFoldersByName and createFolder.
// Runs with: SIGNING_SECRET=audit-persistence-test-secret-do-not-use-in-production
//   APP_ORIGIN=http://localhost:3019 node --test
// No network, no OAuth credentials, no Render required.
const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const EventEmitter = require('node:events');
const https = require('node:https');

const ORIG_REQUEST = https.request;
const ORIG_HOME = process.env.HERMES_HOME;

let tempDirs = [];
function makeTempDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-folder-mutex-test-'));
  tempDirs.push(d);
  return d;
}
function writeCreds(dir) {
  fs.writeFileSync(path.join(dir, 'google_client_secret.json'), JSON.stringify({ installed: { client_id: 'cid', client_secret: 'csec' } }));
  fs.writeFileSync(path.join(dir, 'google_token.json'), JSON.stringify({ refresh_token: 'rt', access_token: null, expiry_date: 0 }));
}
function loadDrive(dir) {
  process.env.HERMES_HOME = dir;
  delete require.cache[require.resolve('../drive.js')];
  return require('../drive.js');
}

function fakeRespondDelayed(statusCode, body = '', headers = {}, delayMs = 40) {
  const res = new EventEmitter();
  res.statusCode = statusCode;
  res.headers = headers;
  setTimeout(() => {
    if (body !== undefined && body !== null) res.emit('data', Buffer.from(String(body)));
    res.emit('end');
  }, delayMs);
  return res;
}

// Mock Drive + OAuth backend. Simulated network latency (40ms per response)
// widens the race window so concurrent calls genuinely overlap.
function installMock() {
  const calls = [];
  const folders = new Map(); // folder name -> { id, name }
  let createCount = 0;
  https.request = (options, callback) => {
    const req = new EventEmitter();
    req.setTimeout = () => req;
    const chunks = [];
    req.write = (chunk) => { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)); return req; };
    req.on = (event, listener) => { if (event === 'error') req._onError = listener; return req; };
    req.end = () => {
      process.nextTick(() => {
        const { hostname, method, path: reqPath } = options;
        const body = Buffer.concat(chunks).toString('utf8');
        const [pathOnly, qs] = reqPath.split('?');
        const params = new URLSearchParams(qs || '');
        const q = params.get('q') || '';
        const respond = (status, payload, delay = 40) => {
          callback(fakeRespondDelayed(status, payload, {}, delay));
        };
        if (hostname === 'oauth2.googleapis.com') {
          respond(200, JSON.stringify({ access_token: 'mock-access-token', expires_in: 3600 }));
          return;
        }
        if (hostname === 'www.googleapis.com') {
          calls.push({ method, path: pathOnly, body, q });
          if (method === 'GET' && pathOnly === '/drive/v3/files') {
            const nameMatch = q.match(/name='([^']+)'/);
            const name = nameMatch ? nameMatch[1] : null;
            if (name === 'Maintenance Forms') {
              // Root folder pre-exists so initDrive never creates it.
              respond(200, JSON.stringify({ files: [{ id: 'root-maintenance-id', name: 'Maintenance Forms', createdTime: '2026-01-01T00:00:00Z' }] }));
            } else if (name && folders.has(name)) {
              respond(200, JSON.stringify({ files: [folders.get(name)] }));
            } else {
              respond(200, JSON.stringify({ files: [] }));
            }
          } else if (method === 'POST' && pathOnly === '/drive/v3/files') {
            const meta = JSON.parse(body || '{}');
            createCount++;
            const id = `folder-${createCount}`;
            const folder = { id, name: meta.name, createdTime: new Date().toISOString() };
            folders.set(meta.name, folder);
            respond(200, JSON.stringify({ id, name: meta.name, webViewLink: `https://drive.google.com/drive/folders/${id}` }));
          } else {
            respond(200, '{}');
          }
          return;
        }
        respond(200, '{}');
      });
    };
    return req;
  };
  return { calls, get createCount() { return createCount; } };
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

describe('findOrCreateFolder — per-path mutex', () => {
  it('issues exactly one createFolder under concurrent callers; all resolve to the same folder', async () => {
    const dir = makeTempDir();
    writeCreds(dir);
    const d = loadDrive(dir);
    const { calls } = installMock();
    await d.initDrive();

    const N = 10;
    const results = await Promise.all(
      Array.from({ length: N }, () => d.findOrCreateFolder('root', 'Concurrent Folder', ''))
    );

    const creates = calls.filter(c => c.method === 'POST' && c.path === '/drive/v3/files' && JSON.parse(c.body || '{}').name === 'Concurrent Folder');
    const searches = calls.filter(c => c.method === 'GET' && c.path === '/drive/v3/files' && !c.q.includes("Maintenance Forms"));
    assert.equal(creates.length, 1, `expected exactly one folder creation, got ${creates.length}`);
    assert.equal(searches.length, 1, `expected exactly one folder search, got ${searches.length}`);
    assert.equal(results.length, N);
    for (const r of results) {
      assert.equal(r.id, 'folder-1');
      assert.equal(r.name, 'Concurrent Folder');
      assert.equal(r.webViewLink, 'https://drive.google.com/drive/folders/folder-1');
    }
  });

  it('sequential calls for the same path find the existing folder without recreating', async () => {
    const dir = makeTempDir();
    writeCreds(dir);
    const d = loadDrive(dir);
    const mock = installMock();
    await d.initDrive();

    const first = await d.findOrCreateFolder('root', 'Seq Folder', '');
    const second = await d.findOrCreateFolder('root', 'Seq Folder', '');
    const creates = mock.calls.filter(c => c.method === 'POST' && c.path === '/drive/v3/files' && JSON.parse(c.body || '{}').name === 'Seq Folder');
    assert.equal(creates.length, 1, 'expected only one creation for sequential calls');
    assert.equal(mock.createCount, 1);
    assert.equal(second.id, first.id);
    assert.equal(second.name, 'Seq Folder');
  });

  it('different folder paths are created independently (no cross-path blocking)', async () => {
    const dir = makeTempDir();
    writeCreds(dir);
    const d = loadDrive(dir);
    const mock = installMock();
    await d.initDrive();

    const [a, b] = await Promise.all([
      d.findOrCreateFolder('root', 'Folder A', ''),
      d.findOrCreateFolder('root', 'Folder B', ''),
    ]);
    const creates = mock.calls.filter(c => c.method === 'POST' && c.path === '/drive/v3/files');
    assert.equal(mock.createCount, 2, 'expected one creation per distinct path');
    assert.equal(creates.length, 2);
    assert.notEqual(a.id, b.id);
    assert.equal(a.name, 'Folder A');
    assert.equal(b.name, 'Folder B');
  });
});

describe('ensureDriveFolder — concurrent calls produce no duplicate folders', () => {
  it('N concurrent ensureDriveFolder calls create each path segment exactly once', async () => {
    const dir = makeTempDir();
    writeCreds(dir);
    const d = loadDrive(dir);
    const { calls } = installMock();
    await d.initDrive();

    const N = 6;
    const results = await Promise.all(
      Array.from({ length: N }, () => d.ensureDriveFolder('Lee Road Apartments', '101', '2026-12-28', ['11234567']))
    );

    const createByName = {};
    for (const c of calls) {
      if (c.method === 'POST' && c.path === '/drive/v3/files') {
        const name = JSON.parse(c.body || '{}').name;
        createByName[name] = (createByName[name] || 0) + 1;
      }
    }
    for (const seg of ['Lee Road Apartments', 'Unit 101', '2026-12-28', '11234567-Trip1']) {
      assert.equal(createByName[seg], 1, `expected exactly one creation of '${seg}', got ${createByName[seg]}`);
    }
    assert.equal(results.length, N);
    const first = results[0];
    assert.equal(first.success, true);
    for (const r of results) {
      assert.equal(r.success, true);
      assert.equal(r.folderId, first.folderId);
      assert.equal(r.folderPath, 'Lee Road Apartments/Unit 101/2026-12-28/11234567-Trip1');
    }
  });
});
