// Google Drive integration using raw Google Drive REST API (Node.js built-in https)
// Replaces upload_to_drive.py and googleapis dependency.
// OAuth credentials via Render environment variables:
//   GOOGLE_TOKEN_JSON       — base64-encoded google_token.json
//   GOOGLE_CLIENT_SECRET_JSON — base64-encoded google_client_secret.json
// Decoded to $HERMES_HOME/google_token.json and google_client_secret.json at container start.
const https = require('node:https');
const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { PassThrough } = require('node:stream');

const HERMES_HOME = process.env.HERMES_HOME || '/opt/render/.hermes';
const TOKEN_PATH = path.join(HERMES_HOME, 'google_token.json');
const CLIENT_SECRET_PATH = path.join(HERMES_HOME, 'google_client_secret.json');

// ---- Drive error classification ----
// Classifications map Drive/OAuth failures to HTTP status codes and safe
// client-visible error types. Never include OAuth tokens, refresh tokens,
// signing secrets, cookies, or full request bodies in error messages.
const DRIVE_ERROR_CLASSIFICATION = {
  MISSING_OAUTH_CREDENTIALS: 'missing_oauth_credentials',
  OAUTH_REFRESH_FAILURE: 'oauth_refresh_failure',
  DRIVE_API_FAILURE: 'drive_api_failure',
};

// H3: OAuth scope audit — least-privilege scope required is 'drive.file'.
// This scope grants access only to files and folders created by this app.
// Drive operations used: files.create (folders, uploads), files.list (with q filter),
// files.get (metadata), files.patch (shared-state.json updates).
// Do NOT request broader scopes such as 'drive', 'drive.readonly', or 'drive.all'.
// Scope is configured in the Google Cloud Project OAuth consent screen and
// the refresh token's granted scopes — verify both match 'drive.file'.
// If using a service account, domain-wide delegation is NOT required with drive.file.
const GOOGLE_DRIVE_REQUIRED_SCOPE = 'https://www.googleapis.com/auth/drive.file';

class DriveError extends Error {
  constructor(message, statusCode, classification) {
    super(message);
    this.name = 'DriveError';
    this.statusCode = statusCode;
    this.classification = classification;
    Error.captureStackTrace(this, DriveError);
  }
}

function sanitizeDriveError(raw) {
  // Return a safe, client-visible message without leaking secrets.
  const msg = String(raw || '');
  return msg.replace(/[A-Za-z0-9\-_]{20,}/g, '[REDACTED]');
}

function extractDriveErrorInfo(e) {
  if (e instanceof DriveError) {
    return { message: e.message, statusCode: e.statusCode, classification: e.classification };
  }
  return { message: sanitizeDriveError(e.message), statusCode: 502, classification: DRIVE_ERROR_CLASSIFICATION.DRIVE_API_FAILURE };
}

let accessToken = null;
let refreshToken = null;
let clientId = null;
let clientSecret = null;
let tokenExpiry = 0;
let initError = null;

function readCredentials() {
  try {
    const clientSecretRaw = fs.readFileSync(CLIENT_SECRET_PATH, 'utf8');
    const tokenRaw = fs.readFileSync(TOKEN_PATH, 'utf8');
    const cs = JSON.parse(clientSecretRaw);
    const t = JSON.parse(tokenRaw);
    clientId = cs.installed?.client_id || cs.web?.client_id;
    clientSecret = cs.installed?.client_secret || cs.web?.client_secret;
    refreshToken = t.refresh_token;
    accessToken = t.access_token;
    tokenExpiry = t.expiry_date || 0;
    return true;
  } catch (e) {
    initError = 'Failed to read OAuth credentials';
    return false;
  }
}

function request(options, body) {
  return new Promise((resolve, reject) => {
    const req = https.request(options, res => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        resolve({ statusCode: res.statusCode, headers: res.headers, body: data });
      });
    });
    req.on('error', reject);
    req.setTimeout(30000, () => { req.destroy(new Error('Request timeout')); });
    if (body) req.write(body);
    req.end();
  });
}

async function ensureAccessToken() {
  const now = Date.now();
  if (accessToken && tokenExpiry > now + 60000) return accessToken;

  if (!refreshToken || !clientId || !clientSecret) {
    throw new DriveError(
      'Google OAuth credentials not configured — missing refresh token, client ID, or client secret',
      502,
      DRIVE_ERROR_CLASSIFICATION.MISSING_OAUTH_CREDENTIALS
    );
  }

  const postData = `client_id=${encodeURIComponent(clientId)}&client_secret=${encodeURIComponent(clientSecret)}&refresh_token=${encodeURIComponent(refreshToken)}&grant_type=refresh_token`;
  let res;
  try {
    res = await request({
      hostname: 'oauth2.googleapis.com',
      port: 443,
      path: '/token',
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(postData),
      },
    }, postData);
  } catch (e) {
    throw new DriveError(
      'OAuth token refresh failed — unable to reach Google token endpoint',
      502,
      DRIVE_ERROR_CLASSIFICATION.OAUTH_REFRESH_FAILURE
    );
  }

  if (res.statusCode !== 200) {
    throw new DriveError(
      `OAuth token refresh failed: HTTP ${res.statusCode}`,
      502,
      DRIVE_ERROR_CLASSIFICATION.OAUTH_REFRESH_FAILURE
    );
  }

  const tokens = JSON.parse(res.body);
  accessToken = tokens.access_token;
  if (tokens.expires_in) tokenExpiry = Date.now() + tokens.expires_in * 1000;
  // Persist updated token
  try {
    const t = JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf8'));
    t.access_token = accessToken;
    if (tokens.expires_in) t.expiry_date = tokenExpiry;
    fs.writeFileSync(TOKEN_PATH, JSON.stringify(t, null, 2), 'utf8');
  } catch {}
  return accessToken;
}

// ---- Folder path resolution cache ----
const folderPathCache = new Map(); // folderPath -> { folderId, expiresAt }
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

function getCachedFolderId(folderPath) {
  const cached = folderPathCache.get(folderPath);
  if (cached && cached.expiresAt > Date.now()) return cached.folderId;
  if (cached) folderPathCache.delete(folderPath);
  return null;
}

function setCachedFolderId(folderPath, folderId) {
  folderPathCache.set(folderPath, { folderId, expiresAt: Date.now() + CACHE_TTL_MS });
}

function invalidateFolderCache(folderPath) {
  folderPathCache.delete(folderPath);
}

// Escape single quotes for Drive API q filter to prevent injection
function escapeDriveQueryValue(value) {
  return String(value).replace(/'/g, "\\'");
}

// ---- Retry/backoff configuration ----
const MAX_RETRIES = 3;
const BASE_DELAY_MS = 500;
const MAX_DELAY_MS = 8000;

async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function driveRequestOnce(method, pathUrl, body, contentType, queryParams, extraHeaders) {
  const token = await ensureAccessToken();
  const qs = queryParams ? '?' + new URLSearchParams(queryParams).toString() : '';
  const options = {
    hostname: 'www.googleapis.com',
    port: 443,
    path: `/drive/v3/${pathUrl}${qs}`,
    method,
    headers: {
      'Authorization': `Bearer ${token}`,
      ...(extraHeaders || {}),
    },
  };
  const resolvedBody = typeof body === 'function' ? body() : body;
  let isStream = false;
  if (resolvedBody) {
    options.headers['Content-Type'] = contentType || 'application/json';
    if (Buffer.isBuffer(resolvedBody) || typeof resolvedBody === 'string') {
      options.headers['Content-Length'] = Buffer.byteLength(resolvedBody);
    } else if (resolvedBody && typeof resolvedBody.pipe === 'function') {
      isStream = true;
      // Streamed bodies use chunked transfer encoding; no Content-Length.
    }
  }
  return await new Promise((resolve, reject) => {
    const req = https.request(options, res => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        if (res.statusCode === 200) {
          resolve({ statusCode: res.statusCode, headers: res.headers, body: data });
        } else if (res.statusCode === 401) {
          // Token expired/revoked - caller clears the cache and retries once
          const err = new DriveError(
            'Drive API returned 401',
            502,
            DRIVE_ERROR_CLASSIFICATION.OAUTH_REFRESH_FAILURE
          );
          err.kind = 'drive-401';
          reject(err);
        } else if (res.statusCode >= 500 || res.statusCode === 429) {
          // Retryable server error or rate limit
          const err = new DriveError(
            `Drive API request failed: HTTP ${res.statusCode}`,
            502,
            DRIVE_ERROR_CLASSIFICATION.DRIVE_API_FAILURE
          );
          err.kind = 'drive-retryable';
          err.statusCode = res.statusCode;
          reject(err);
        } else if (res.statusCode === 403 || res.statusCode === 404) {
          reject(new DriveError(
            `Drive API request failed: HTTP ${res.statusCode}`,
            502,
            DRIVE_ERROR_CLASSIFICATION.DRIVE_API_FAILURE
          ));
        } else {
          reject(new DriveError(
            `Drive API request failed: HTTP ${res.statusCode}`,
            502,
            DRIVE_ERROR_CLASSIFICATION.DRIVE_API_FAILURE
          ));
        }
      });
    });
    req.on('error', (e) => {
      // Network errors are retryable
      const err = new DriveError(e.message, 502, DRIVE_ERROR_CLASSIFICATION.DRIVE_API_FAILURE);
      err.kind = 'drive-network';
      reject(err);
    });
    req.setTimeout(60000, () => { req.destroy(new Error('Drive API timeout')); });
    if (resolvedBody) {
      if (isStream) {
        resolvedBody.on('data', (chunk) => { req.write(chunk); });
        resolvedBody.on('end', () => req.end());
        resolvedBody.on('error', (e) => { try { req.destroy(e); } catch {}; reject(e); });
      } else {
        req.write(resolvedBody);
        req.end();
      }
    } else {
      req.end();
    }
    });
}

async function driveRequestWithRetry(method, pathUrl, body, contentType, queryParams, extraHeaders) {
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await driveRequestOnce(method, pathUrl, body, contentType, queryParams, extraHeaders);
    } catch (e) {
      // Token expired/revoked - clear cache and retry once with refreshed token
      if (e && e.kind === 'drive-401') {
        accessToken = null;
        tokenExpiry = 0;
        if (attempt === 0) continue;
        throw new DriveError(
          'Drive API unauthorized after token refresh',
          502,
          DRIVE_ERROR_CLASSIFICATION.OAUTH_REFRESH_FAILURE
        );
      }
      // Retryable server error or rate limit
      if (e && e.kind === 'drive-retryable') {
        if (attempt === MAX_RETRIES) {
          throw new DriveError(
            `Drive API request failed after ${MAX_RETRIES} retries: HTTP ${e.statusCode}`,
            502,
            DRIVE_ERROR_CLASSIFICATION.DRIVE_API_FAILURE
          );
        }
        await sleep(Math.min(BASE_DELAY_MS * Math.pow(2, attempt), MAX_DELAY_MS));
        continue;
      }
      // Network errors (including timeouts) are retryable
      if (e && e.kind === 'drive-network') {
        if (attempt === MAX_RETRIES) {
          throw new DriveError(
            `Drive API network error after ${MAX_RETRIES} retries: ${e.message}`,
            502,
            DRIVE_ERROR_CLASSIFICATION.DRIVE_API_FAILURE
          );
        }
        await sleep(Math.min(BASE_DELAY_MS * Math.pow(2, attempt), MAX_DELAY_MS));
        continue;
      }
      // Non-retryable: 403, 404, other HTTP errors, OAuth setup failures
      throw e;
    }
  }
}

// Backward compatibility wrapper
async function driveRequest(method, pathUrl, body, contentType, queryParams, extraHeaders) {
  return driveRequestWithRetry(method, pathUrl, body, contentType, queryParams, extraHeaders);
}

async function findFolderByName(parentId, name) {
  const safeName = escapeDriveQueryValue(name);
  const res = await driveRequest('GET', 'files', null, null, {
    q: `mimeType='application/vnd.google-apps.folder' and name='${safeName}' and '${parentId}' in parents and trashed=false`,
    fields: 'files(id, name)',
    spaces: 'drive',
  });
  if (res.statusCode !== 200) throw new Error(`Folder search failed: ${res.statusCode} ${res.body}`);
  const files = JSON.parse(res.body).files || [];
  return files[0] || null;
}

async function createFolder(parentId, name) {
  const body = JSON.stringify({
    name,
    mimeType: 'application/vnd.google-apps.folder',
    ...(parentId ? { parents: [parentId] } : {}),
  });
  const res = await driveRequest('POST', 'files', body, 'application/json', { fields: 'id, name, webViewLink' });
  if (res.statusCode !== 200) throw new Error(`Folder creation failed: ${res.statusCode} ${res.body}`);
  folderPathCache.clear(); // Invalidate cache on mutation
  return JSON.parse(res.body);
}

async function getRootFolderId() {
  const res = await driveRequest('GET', 'files', null, null, {
    q: "mimeType='application/vnd.google-apps.folder' and name='Maintenance Forms' and 'root' in parents and trashed=false",
    fields: 'files(id)',
    spaces: 'drive',
  });
  if (res.statusCode !== 200) {
    // If search fails, just use root
    return 'root';
  }
  const files = JSON.parse(res.body).files || [];
  if (files[0]) return files[0].id;
  const created = await createFolder(null, 'Maintenance Forms');
  return created.id;
}

async function initDrive() {
  try {
    await fsp.mkdir(HERMES_HOME, { recursive: true });
    // Auto-write credential files from env vars if present
    if (process.env.GOOGLE_TOKEN_JSON) {
      let val = process.env.GOOGLE_TOKEN_JSON.trim();
      if (!val.startsWith('{')) {
        val = Buffer.from(val, 'base64').toString('utf8');
      }
      fs.writeFileSync(TOKEN_PATH, val, 'utf8');
    }
    if (process.env.GOOGLE_CLIENT_SECRET_JSON) {
      let val = process.env.GOOGLE_CLIENT_SECRET_JSON.trim();
      if (!val.startsWith('{')) {
        val = Buffer.from(val, 'base64').toString('utf8');
      }
      fs.writeFileSync(CLIENT_SECRET_PATH, val, 'utf8');
    }
    if (!readCredentials()) {
      initError = initError || 'Failed to read credentials';
      console.error('Google Drive init failed:', initError);
      return;
    }
    // Verify credentials work by refreshing token
    await ensureAccessToken();
    console.log('Google Drive client initialized');
  } catch (e) {
    initError = e.message;
    console.error('Google Drive init failed:', e.message);
  }
}

function isDriveReady() {
  return !initError && !!accessToken;
}

// ---- Folder operations ----

async function findFoldersByName(parentId, name) {
  const safeName = escapeDriveQueryValue(name);
  const res = await driveRequest('GET', 'files', null, null, {
    q: `mimeType='application/vnd.google-apps.folder' and name='${safeName}' and '${parentId}' in parents and trashed=false`,
    fields: 'files(id, name, createdTime)',
    orderBy: 'createdTime asc',
    spaces: 'drive',
  });
  if (res.statusCode !== 200) return [];
  return JSON.parse(res.body).files || [];
}

// ---- Folder find-or-create mutex ----
// Serializes find-then-create per folder path to close the TOCTOU window
// where concurrent callers each see "not found" and both create same-named
// folders. The map key is the full folder path; the value is the in-flight
// creation promise so every concurrent caller shares exactly one createFolder
// request and one resulting folder.
const folderCreationMutex = new Map(); // folderPath -> Promise<folder>

/**
 * Atomically find a folder by name under parentId, creating it if missing.
 * Concurrent calls for the same folderPath resolve against a single
 * in-flight promise, so at most one createFolder request is issued per path.
 * Duplicate folders (e.g. created out-of-band) are collapsed to the oldest.
 */
async function findOrCreateFolder(parentId, name, pathPrefix) {
  const folderPath = pathPrefix ? `${pathPrefix}/${name}` : name;
  const inFlight = folderCreationMutex.get(folderPath);
  if (inFlight) return inFlight;

  const creation = (async () => {
    const existing = await findFoldersByName(parentId, name);
    let folder = existing[0];
    if (!folder) {
      folder = await createFolder(parentId, name);
    } else if (existing.length > 1) {
      // Deduplicate — keep oldest, remove concurrent duplicates
      for (const dup of existing.slice(1)) await deleteDriveFile(dup.id);
    }
    return folder;
  })();

  folderCreationMutex.set(folderPath, creation);
  try {
    return await creation;
  } finally {
    folderCreationMutex.delete(folderPath);
  }
}

async function ensureDriveFolder(property, unit, date, taskIds) {
  try {
    const rootId = await getRootFolderId();
    const tripName = taskIds.length > 0 ? `${taskIds[0]}-Trip1` : 'Trip1';
    // Don't double-prefix "Unit " if unit already starts with it
    const unitName = String(unit).startsWith('Unit ') ? unit : `Unit ${unit}`;
    const folderPath = `${property}/${unitName}/${date}/${tripName}`;

    // Each level is resolved atomically via findOrCreateFolder so concurrent
    // requests for the same path share one createFolder call (no duplicates).
    let parentId = rootId;
    let pathPrefix = '';
    const push = (seg) => { pathPrefix = pathPrefix ? `${pathPrefix}/${seg}` : seg; };

    const propertyFolder = await findOrCreateFolder(parentId, property, pathPrefix);
    parentId = propertyFolder.id; push(property);

    const unitFolder = await findOrCreateFolder(parentId, unitName, pathPrefix);
    parentId = unitFolder.id; push(unitName);

    const dateFolder = await findOrCreateFolder(parentId, date, pathPrefix);
    parentId = dateFolder.id; push(date);

    const tripFolder = await findOrCreateFolder(parentId, tripName, pathPrefix);
    push(tripName);

    return { success: true, folderId: tripFolder.id, folderPath, webViewLink: tripFolder.webViewLink };
  } catch (e) {
    return { success: false, ...extractDriveErrorInfo(e) };
  }
}

// ---- File operations ----

async function uploadFileToDrive(filePath, fileName, folderPath) {
  try {
    const folderId = await resolveFolderPath(folderPath);
    const stat = await fsp.stat(filePath);
    const fileSize = stat.size;

    // Multipart upload
    const boundary = '----MaintenanceFormBoundary' + Date.now();
    const metadata = JSON.stringify({
      name: fileName,
      ...(folderId ? { parents: [folderId] } : {}),
    });

    const parts = [
      `--${boundary}`,
      'Content-Type: application/json; charset=UTF-8',
      '',
      metadata,
      `--${boundary}`,
      'Content-Type: application/octet-stream',
      '',
    ];
    const header = Buffer.from(parts.join('\r\n') + '\r\n');
    const footer = Buffer.from(`\r\n--${boundary}--`);

    const bodyFactory = () => {
      const combined = new PassThrough();
      combined.write(header);
      const fileStream = fs.createReadStream(filePath);
      fileStream.pipe(combined, { end: false });
      fileStream.on('end', () => {
        combined.write(footer);
        combined.end();
      });
      fileStream.on('error', (e) => combined.destroy(e));
      return combined;
    };

    const res = await driveRequestWithRetry(
      'POST',
      'upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink',
      bodyFactory,
      `multipart/related; boundary=${boundary}`,
    );

    if (res.statusCode === 200) {
      const info = JSON.parse(res.body);
      return { success: true, fileId: info.id, webViewLink: info.webViewLink };
    }
    return { success: false, error: `Upload failed: ${res.statusCode} ${res.body}` };
  } catch (e) {
    return { success: false, ...extractDriveErrorInfo(e) };
  }
}

async function batchUploadToDrive(files, folderPath) {
  const results = [];
  for (const file of files) {
    const result = await uploadFileToDrive(file.filePath, file.fileName, folderPath);
    results.push({
      ...result,
      fileId: result.success ? result.fileId : null,
      webViewLink: result.success ? result.webViewLink : null,
    });
  }
  const allSuccess = results.every(r => r.success);
  return { success: allSuccess, results };
}

async function deleteDriveFile(id) {
  try {
    const res = await driveRequest('DELETE', `files/${id}`);
    if (res.statusCode === 204 || res.statusCode === 200) {
      folderPathCache.clear(); // Invalidate cache on mutation
      return { success: true };
    }
    return { success: false, error: `Delete failed: ${res.statusCode} ${res.body}` };
  } catch (e) {
    return { success: false, ...extractDriveErrorInfo(e) };
  }
}

async function downloadDriveMedia(id, outputPath) {
  try {
    const token = await ensureAccessToken();
    return new Promise((resolve, reject) => {
      const options = {
        hostname: 'www.googleapis.com',
        port: 443,
        path: `/drive/v3/files/${id}?alt=media`,
        method: 'GET',
        headers: { 'Authorization': `Bearer ${token}` },
      };
      const req = https.request(options, res => {
        if (res.statusCode !== 200) {
          let data = '';
          res.on('data', chunk => { data += chunk; });
          res.on('end', () => resolve({ success: false, error: `Download failed: ${res.statusCode} ${data}` }));
          return;
        }
        fsp.mkdir(path.dirname(outputPath), { recursive: true }).then(() => {
          const dest = fs.createWriteStream(outputPath);
          res.pipe(dest);
          dest.on('finish', () => resolve({ success: true }));
          dest.on('error', reject);
        }).catch(reject);
      });
      req.on('error', reject);
      req.setTimeout(120000, () => { req.destroy(new Error('Download timeout')); });
      req.end();
    });
  } catch (e) {
    return { success: false, ...extractDriveErrorInfo(e) };
  }
}

// ---- Shared state ----

async function resolveFolderPath(folderPath) {
  if (typeof folderPath === 'object' && folderPath !== null) {
    if (folderPath.folderId) return folderPath.folderId;
    folderPath = folderPath.folderPath || '';
  }
  if (typeof folderPath !== 'string') return null;
  
  // Check cache first
  const cached = getCachedFolderId(folderPath);
  if (cached) return cached;
  
  const segs = folderPath.split('/').filter(Boolean);
  if (!segs.length) return null;
  let parentId = await getRootFolderId();
  for (const seg of segs) {
    if (seg === 'Maintenance Forms') continue;
    const found = await findFolderByName(parentId, seg);
    if (!found) return null;
    parentId = found.id;
  }
  
  // Cache the result
  setCachedFolderId(folderPath, parentId);
  return parentId;
}

async function findStateFile(folderPath) {
  const folderId = await resolveFolderPath(folderPath);
  if (!folderId) return null;
  const res = await driveRequest('GET', 'files', null, null, {
    q: `name='shared-state.json' and '${folderId}' in parents and trashed=false`,
    fields: 'files(id, name, modifiedTime, etag)',
    spaces: 'drive',
  });
  if (res.statusCode !== 200) return null;
  const files = JSON.parse(res.body).files || [];
  return files[0] || null;
}

async function readSharedState(folderPath) {
  try {
    const file = await findStateFile(folderPath);
    if (!file) return { success: false, error: 'shared state not found', notFound: true };
    const res = await driveRequest('GET', `files/${file.id}`, null, null, { alt: 'media' });
    if (res.statusCode !== 200) return { success: false, error: `Read failed: ${res.statusCode} ${res.body}` };
    const state = JSON.parse(res.body);
    return { success: true, state, fileId: file.id, modifiedTime: file.modifiedTime };
  } catch (e) {
    return { success: false, ...extractDriveErrorInfo(e) };
  }
}

async function writeSharedState(folderPath, state, expectedModifiedTime) {
  try {
    const folderId = await resolveFolderPath(folderPath);
    if (!folderId) return { success: false, error: 'folder not found' };

    const existing = await findStateFile(folderPath);
    if (existing && expectedModifiedTime && existing.modifiedTime !== expectedModifiedTime) {
      return { conflict: true, error: 'shared state was modified by another client' };
    }

    const content = JSON.stringify(state, null, 2);
    const boundary = '----StateBoundary' + Date.now();
    const metadata = existing
      ? { name: 'shared-state.json' }
      : { name: 'shared-state.json', ...(folderId ? { parents: [folderId] } : {}) };
    const metadataStr = JSON.stringify(metadata);
    const parts = [
      `--${boundary}`,
      'Content-Type: application/json; charset=UTF-8',
      '',
      metadataStr,
      `--${boundary}`,
      'Content-Type: application/json',
      '',
      content,
    ];
    const body = Buffer.concat([
      Buffer.from(parts.join('\r\n') + '\r\n'),
      Buffer.from(`\r\n--${boundary}--`),
    ]);

    if (existing) {
      const res = await new Promise((resolve, reject) => {
        const token = ensureAccessToken().then(t => {
          const options = {
            hostname: 'www.googleapis.com',
            port: 443,
            path: `/upload/drive/v3/files/${existing.id}?uploadType=multipart`,
            method: 'PATCH',
            headers: {
              'Authorization': `Bearer ${t}`,
              'Content-Type': `multipart/related; boundary=${boundary}`,
              'Content-Length': body.length,
              ...(existing.etag ? { 'If-Match': existing.etag } : {}),
            },
          };
          const req = https.request(options, res => {
            let data = '';
            res.on('data', chunk => { data += chunk; });
            res.on('end', () => resolve({ statusCode: res.statusCode, body: data }));
          });
          req.on('error', reject);
          req.setTimeout(60000, () => { req.destroy(new Error('Update timeout')); });
          req.write(body);
          req.end();
        }).catch(reject);
      });
      if (res.statusCode !== 200) return { success: false, error: `Update failed: ${res.statusCode} ${res.body}` };
    } else {
      const res = await new Promise((resolve, reject) => {
        const token = ensureAccessToken().then(t => {
          const options = {
            hostname: 'www.googleapis.com',
            port: 443,
            path: '/upload/drive/v3/files?uploadType=multipart&fields=id,modifiedTime',
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${t}`,
              'Content-Type': `multipart/related; boundary=${boundary}`,
              'Content-Length': body.length,
            },
          };
          const req = https.request(options, res => {
            let data = '';
            res.on('data', chunk => { data += chunk; });
            res.on('end', () => resolve({ statusCode: res.statusCode, body: data }));
          });
          req.on('error', reject);
          req.setTimeout(60000, () => { req.destroy(new Error('Create timeout')); });
          req.write(body);
          req.end();
        }).catch(reject);
      });
      if (res.statusCode !== 200) return { success: false, error: `Create failed: ${res.statusCode} ${res.body}` };
    }
    return { success: true };
  } catch (e) {
    return { success: false, ...extractDriveErrorInfo(e) };
  }
}

module.exports = {
  initDrive,
  isDriveReady,
  ensureDriveFolder,
  findOrCreateFolder,
  uploadFileToDrive,
  batchUploadToDrive,
  deleteDriveFile,
  downloadDriveMedia,
  readSharedState,
  writeSharedState,
  ensureAccessToken,
  driveRequest,
  DriveError,
  DRIVE_ERROR_CLASSIFICATION,
  extractDriveErrorInfo,
};
