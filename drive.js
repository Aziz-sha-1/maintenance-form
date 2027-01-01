// Google Drive integration using Google APIs client library
// OAuth credentials via Render environment variables:
//   GOOGLE_TOKEN_JSON       — base64-encoded google_token.json
//   GOOGLE_CLIENT_SECRET_JSON — base64-encoded google_client_secret.json
// Decoded to $HERMES_HOME/google_token.json and google_client_secret.json at container start.
const https = require('node:https');
const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { google } = require('googleapis');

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
let oauth2Client = null;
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

function driveRequest(method, pathUrl, body, contentType, queryParams) {
  return new Promise(async (resolve, reject) => {
    try {
      const token = await ensureAccessToken();
      const qs = queryParams ? '?' + new URLSearchParams(queryParams).toString() : '';
      const options = {
        hostname: 'www.googleapis.com',
        port: 443,
        path: `/drive/v3/${pathUrl}${qs}`,
        method,
        headers: {
          'Authorization': `Bearer ${token}`,
        },
      };
      if (body) {
        options.headers['Content-Type'] = contentType || 'application/json';
        options.headers['Content-Length'] = Buffer.byteLength(body);
      }
      const req = https.request(options, res => {
        let data = '';
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => {
          if (res.statusCode === 200) {
            resolve({ statusCode: res.statusCode, headers: res.headers, body: data });
          } else if (res.statusCode === 401) {
            // Token expired - force refresh and retry once
            accessToken = null;
            tokenExpiry = 0;
            ensureAccessToken().then(newToken => {
              const retryOptions = { ...options, headers: { ...options.headers, 'Authorization': `Bearer ${newToken}` } };
              const retryReq = https.request(retryOptions, retryRes => {
                let retryData = '';
                retryRes.on('data', chunk => { retryData += chunk; });
                retryRes.on('end', () => {
                  if (retryRes.statusCode === 200) {
                    resolve({ statusCode: retryRes.statusCode, headers: retryRes.headers, body: retryData });
                  } else {
                    reject(new DriveError(
                      `Drive API request failed after token refresh: HTTP ${retryRes.statusCode}`,
                      502,
                      DRIVE_ERROR_CLASSIFICATION.DRIVE_API_FAILURE
                    ));
                  }
                });
              });
              retryReq.on('error', reject);
              retryReq.setTimeout(60000, () => { retryReq.destroy(new Error('Drive API timeout')); });
              if (body) retryReq.write(body);
              retryReq.end();
            }).catch(reject);
          } else {
            reject(new DriveError(
              `Drive API request failed: HTTP ${res.statusCode}`,
              502,
              DRIVE_ERROR_CLASSIFICATION.DRIVE_API_FAILURE
            ));
          }
        });
      });
      req.on('error', reject);
      req.setTimeout(60000, () => { req.destroy(new Error('Drive API timeout')); });
      if (body) req.write(body);
      req.end();
    } catch (e) {
      if (e instanceof DriveError) reject(e);
      else reject(new DriveError(sanitizeDriveError(e.message), 502, DRIVE_ERROR_CLASSIFICATION.DRIVE_API_FAILURE));
    }
  });
}

function escapeDriveQuery(str) {
  return String(str).replace(/'/g, "\\'");
}

async function findFolderByName(parentId, name) {
  const res = await driveRequest('GET', 'files', null, null, {
    q: `mimeType='application/vnd.google-apps.folder' and name='${escapeDriveQuery(name)}' and '${parentId}' in parents and trashed=false`,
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
  return JSON.parse(res.body);
}

// In-memory mutex for findOrCreateFolder to prevent TOCTOU race conditions
const __folderMutex = new Map();
const __folderCache = new Map();
const __folderWork = new Map(); // stores the in-flight work promise per path
const FOLDER_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

function setFolderCache(path, folder) {
  __folderCache.set(path, { folder, ts: Date.now() });
}

function getFolderCache(path) {
  const entry = __folderCache.get(path);
  if (!entry) return null;
  if (Date.now() - entry.ts > FOLDER_CACHE_TTL_MS) {
    __folderCache.delete(path);
    return null;
  }
  return entry.folder;
}

function evictFolderCache(path) {
  __folderCache.delete(path);
}

async function findOrCreateFolder(parentPath, name, pathSuffix = '') {
  const fullPath = [parentPath, pathSuffix].filter(Boolean).join('/');
  const mutexKey = fullPath + '::' + name;
  const cacheKey = fullPath + '::' + name;
  
  // Return cached result if available and not expired
  const cached = getFolderCache(cacheKey);
  if (cached) {
    return cached;
  }
  
  // Check if there's already in-flight work for this path
  let workPromise = __folderWork.get(mutexKey);
  if (workPromise) {
    // Wait for existing work to complete and return its result
    return workPromise;
  }
  
  // No in-flight work, create it
  workPromise = (async () => {
    try {
      // Resolve parent path to folder ID
      let parentId;
      if (parentPath === 'root' || !parentPath) {
        parentId = await getRootFolderId();
      } else {
        parentId = await resolveFolderPath(parentPath);
        if (!parentId) {
          parentId = await getRootFolderId();
        }
      }
      
      // Find existing folder
      const existing = await findFolderByName(parentId, name);
      if (existing) {
        setFolderCache(cacheKey, existing);
        return existing;
      }
      
      // Create new folder
      const created = await createFolder(parentId, name);
      setFolderCache(cacheKey, created);
      return created;
    } catch (e) {
      // Evict cache on error (especially 404/not-found)
      evictFolderCache(cacheKey);
      throw e;
    } finally {
      // Clear in-flight work when done
      __folderWork.delete(mutexKey);
    }
  })();
  
  // Store work promise for other callers
  __folderWork.set(mutexKey, workPromise);
  
  return workPromise;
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
      throw new Error(initError);
    }
    // Verify credentials work by refreshing token
    try {
      await ensureAccessToken();
    } catch (e) {
      // Swallow refresh error — leave accessToken null, will retry on first use
      initError = e.message;
      console.warn('Google Drive init: token refresh failed, will retry on first use:', e.message);
    }
    console.log('Google Drive client initialized');
  } catch (e) {
    initError = e.message;
    console.error('Google Drive init failed:', e.message);
    throw e; // Propagate so caller can decide whether to start server
  }
}

function isDriveReady() {
  return !initError && !!accessToken;
}

// ---- Folder operations ----

async function ensureDriveFolder(property, unit, date, taskIds) {
    const rootId = await getRootFolderId();
    let parentId = rootId;

    const propertyFolder = await findOrCreateFolder('root', property, '');
    parentId = propertyFolder.id;

    const unitName = `Unit ${unit}`;
    const unitFolder = await findOrCreateFolder(property, unitName, '');
    parentId = unitFolder.id;

    const dateFolder = await findOrCreateFolder(`${property}/Unit ${unit}`, date, '');
    parentId = dateFolder.id;

    // Create per-task trip folders for multi-task sessions
    // Resolve existing trip numbers and increment
    const folders = [];
    for (const taskId of taskIds) {
      // Check existing trip folders for this task
      let tripNumber = 1;
      const existingTripFolders = await findFolderByName(parentId, `${taskId}-Trip`);
      // Actually we need to search for all Trip folders for this task
      const searchRes = await driveRequest('GET', 'files', null, null, {
        q: `mimeType='application/vnd.google-apps.folder' and name contains '${taskId}-Trip' and '${parentId}' in parents and trashed=false`,
        fields: 'files(id, name, webViewLink)',
        spaces: 'drive',
        pageSize: 10
      });
      if (searchRes.statusCode === 200) {
        const files = JSON.parse(searchRes.body).files || [];
        if (files.length > 0) {
          // Find the highest trip number
          for (const f of files) {
            const match = f.name.match(new RegExp(`${taskId}-Trip(\\d+)`));
            if (match) {
              const num = parseInt(match[1], 10);
              if (num >= tripNumber) tripNumber = num + 1;
            }
          }
        }
      }

      const tripName = `${taskId}-Trip${tripNumber}`;
      const tripFolder = await findOrCreateFolder(`${property}/Unit ${unit}/${date}`, tripName, '');
      folders.push({
        taskId,
        folderId: tripFolder.id,
        folderPath: `${property}/Unit ${unit}/${date}/${tripName}`,
        webViewLink: tripFolder.webViewLink,
        tripNumber
      });
    }

    // Backward compatibility: return first task's folder as primary
    const primary = folders[0] || { folderId: null, folderPath: '', webViewLink: null, tripNumber: 1 };
    return { 
      success: true, 
      folderId: primary.folderId, 
      folderPath: primary.folderPath, 
      webViewLink: primary.webViewLink,
      tripNumber: primary.tripNumber,
      folders 
    };
}

// In-process upload mutex storage (protects concurrent uploads within this Node process only)
// Does NOT provide cross-instance exactly-once delivery.
if (!global.__driveUploadMutex) global.__driveUploadMutex = new Map();

function _validateUploadIds(taskId, tempId) {
  if (!taskId || typeof taskId !== 'string') throw new Error('Invalid taskId for upload mutex');
  if (!tempId || typeof tempId !== 'string') throw new Error('Invalid tempId for upload mutex');
  return `${taskId}:${tempId}`;
}

async function uploadFileToDrive(filePath, fileName, folderPath, metadata = {}) {
    const folderId = await resolveFolderPath(folderPath);
    const stat = await fsp.stat(filePath);
    const fileSize = stat.size;

    // Determine MIME type from extension
    const mimeExtensions = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.pdf': 'application/pdf', '.txt': 'text/plain' };
    const ext = fileName.substring(fileName.lastIndexOf('.')).toLowerCase();
    const mimeType = mimeExtensions[ext] || 'application/octet-stream';

    // Initialize OAuth2 client if not already done
    if (!oauth2Client) {
      const clientSecretContent = await fsp.readFile(CLIENT_SECRET_PATH, 'utf8');
      const clientSecret = JSON.parse(clientSecretContent);
      const credentials = clientSecret.installed || clientSecret.web;
      oauth2Client = new google.auth.OAuth2(
        credentials.client_id,
        credentials.client_secret,
        credentials.redirect_uris?.[0] || 'urn:ietf:wg:oauth:2.0:oob'
      );
    }
    
    // Get access token
    const token = await ensureAccessToken();
    oauth2Client.setCredentials({ access_token: token });

    const drive = google.drive({ version: 'v3', auth: oauth2Client });

    // Idempotency: if tempId provided, search for existing file with same tempId in appProperties
    // Note: We rely on Drive-side check (appProperties query) as the source of truth.
    // In-process mutex added — protects concurrent requests within this Node process only.
    // Does NOT guarantee cross-instance exactly-once delivery.
    const tempId = metadata?.tempId;
    const taskId = metadata?.taskId;
    let mutexKey = null;
    let mutexReleased = false;

    if (tempId && taskId) {
      try {
        mutexKey = _validateUploadIds(taskId, tempId);
      } catch (e) {
        // Invalid IDs — proceed without mutex (will still do Drive-side check)
        console.warn('[Upload] Invalid mutex IDs, proceeding without mutex:', e.message);
      }
    }

    // Acquire mutex if we have valid IDs
    if (mutexKey) {
      if (!global.__driveUploadMutex.has(mutexKey)) {
        global.__driveUploadMutex.set(mutexKey, Promise.resolve());
      }
      const lockPromise = global.__driveUploadMutex.get(mutexKey);
      await lockPromise;
      // Update the mutex to a new promise that will resolve when this operation completes
      global.__driveUploadMutex.set(mutexKey, (async () => {
        try {
          // Search for existing file with this tempId
          const safeTempId = String(tempId).replace(/'/g, "\\'");
          const searchResponse = await drive.files.list({
            q: `'${folderId}' in parents and appProperties has { key='tempId' and value='${safeTempId}' } and trashed=false`,
            fields: 'files(id,name,webViewLink,appProperties)',
            spaces: 'drive',
            pageSize: 1
          });
          if (searchResponse.data.files && searchResponse.data.files.length > 0) {
            const existingFile = searchResponse.data.files[0];
            // Validate existing match belongs to the expected task
            const existingTaskId = existingFile.appProperties?.taskId;
            if (existingTaskId && existingTaskId !== taskId) {
              console.warn(`[Upload] Found existing file with tempId ${tempId} but different taskId: ${existingTaskId} vs ${taskId}`);
            }
            return { success: true, fileId: existingFile.id, webViewLink: existingFile.webViewLink, idempotent: true };
          }

          // No existing file found, create new one with tempId in appProperties
          const fileMetadata = {
            name: fileName,
            ...(folderId ? { parents: [folderId] } : {}),
            appProperties: { tempId, taskId },
          };

          const media = {
            mimeType,
            body: fs.createReadStream(filePath),
          };

          const response = await drive.files.create({
            resource: fileMetadata,
            media,
            fields: 'id,name,webViewLink',
            uploadType: 'multipart',
          });

          return { success: true, fileId: response.data.id, webViewLink: response.data.webViewLink, idempotent: false };
        } finally {
          mutexReleased = true;
          // Remove completed lock entry
          global.__driveUploadMutex.delete(mutexKey);
        }
      })());
    } else {
      // No valid mutex IDs, perform Drive-side check without mutex
      if (tempId) {
        const safeTempId = String(tempId).replace(/'/g, "\\'");
        const searchResponse = await drive.files.list({
          q: `'${folderId}' in parents and appProperties has { key='tempId' and value='${safeTempId}' } and trashed=false`,
          fields: 'files(id,name,webViewLink,appProperties)',
          spaces: 'drive',
          pageSize: 1
        });
        if (searchResponse.data.files && searchResponse.data.files.length > 0) {
          const existingFile = searchResponse.data.files[0];
          return { success: true, fileId: existingFile.id, webViewLink: existingFile.webViewLink, idempotent: true };
        }
      }

      // No existing file found (or no tempId), create new one with tempId in appProperties
      const fileMetadata = {
        name: fileName,
        ...(folderId ? { parents: [folderId] } : {}),
        ...(tempId ? { appProperties: { tempId } } : {}),
      };

      const media = {
        mimeType,
        body: fs.createReadStream(filePath),
      };

      const response = await drive.files.create({
        resource: fileMetadata,
        media,
        fields: 'id,name,webViewLink',
        uploadType: 'multipart',
      });

      return { success: true, fileId: response.data.id, webViewLink: response.data.webViewLink, idempotent: false };
    }
}

async function batchUploadToDrive(files, folderPath) {
  const results = [];
  for (const file of files) {
    try {
      const result = await uploadFileToDrive(file.filePath, file.fileName, folderPath, file.metadata);
      results.push({
        ...result,
        fileId: result.success ? result.fileId : null,
        webViewLink: result.success ? result.webViewLink : null,
      });
      if (!result.success) {
        // Continue with remaining files instead of aborting
        console.warn(`Upload failed for ${file.fileName}: ${result.error || 'Upload failed'}`);
      }
    } catch (e) {
      const info = extractDriveErrorInfo(e);
      results.push({
        success: false,
        error: info.message,
        classification: info.classification,
        fileId: null,
        webViewLink: null,
      });
      console.warn(`Upload exception for ${file.fileName}: ${info.message}`);
    }
  }
  const allSucceeded = results.every(r => r.success);
  return { success: allSucceeded, results, partial: results.some(r => !r.success) };
}

async function deleteDriveFile(id) {
  try {
    const res = await driveRequest('DELETE', `files/${id}`);
    if (res.statusCode === 204 || res.statusCode === 200) return { success: true };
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
  const segs = folderPath.split('/').filter(Boolean);
  if (!segs.length) return null;
  let parentId = await getRootFolderId();
  for (const seg of segs) {
    if (seg === 'Maintenance Forms') continue;
    const found = await findFolderByName(parentId, seg);
    if (!found) return null;
    parentId = found.id;
  }
  return parentId;
}

async function findStateFile(folderPath) {
  const folderId = await resolveFolderPath(folderPath);
  if (!folderId) return null;
  const res = await driveRequest('GET', 'files', null, null, {
    q: `name='shared-state.json' and '${folderId}' in parents and trashed=false`,
    fields: 'files(id, name, modifiedTime)',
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
      const parsed = JSON.parse(res.body);
      return { success: true, fileId: parsed.id, modifiedTime: parsed.modifiedTime };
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
      const parsed = JSON.parse(res.body);
      return { success: true, fileId: parsed.id, modifiedTime: parsed.modifiedTime };
    }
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
