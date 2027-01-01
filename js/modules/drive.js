// drive.js - Maintenance Form module
// ===== SERVER TIME (works offline too) =====
async function getServerTime() {
  if (IS_OFFLINE) { serverTimeOffset = 0; return; }
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1500);
    const res = await fetch('/server-time', { signal: controller.signal });
    clearTimeout(timeout);
    if (!res.ok) throw new Error(`Server time HTTP ${res.status}`);
    const text = await res.text();
    if (!text) throw new Error('Empty response');
    const data = JSON.parse(text);
    serverTimeOffset = data.serverTime - Date.now();
    serverTimeZone = null;
    if (typeof data.timeZone === 'string' && data.timeZone.trim()) {
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: data.timeZone }).format();
        serverTimeZone = data.timeZone;
      } catch (e) {
        console.warn('Invalid server timezone:', data.timeZone);
      }
    }
  } catch (e) {
    serverTimeOffset = 0;
    serverTimeZone = null;
  }
}

function now() {
  return Date.now() + serverTimeOffset;
}

function formatTime(ms) {
  const totalSec = Math.floor(ms / 1000);
  const m = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const s = String(totalSec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function formatTimestamp(ts) {
  const d = new Date(ts);
  const options = { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true };
  if (serverTimeZone) options.timeZone = serverTimeZone;
  return d.toLocaleString('en-US', options);
}

function formatDate(ts) {
  const d = new Date(ts);
  const options = { month: 'short', day: 'numeric', year: 'numeric' };
  if (serverTimeZone) options.timeZone = serverTimeZone;
  return d.toLocaleString('en-US', options);
}

// ===== DRIVE FOLDER CACHE =====
const FOLDER_CACHE_TTL = 5 * 60 * 1000; // 5 minutes
const folderCache = new Map(); // path -> { id, ts }

function getFolderCacheKey(path) {
  return `drive:folder:${path}`;
}

async function getCachedFolderId(path) {
  const key = getFolderCacheKey(path);
  // Check memory cache first
  const mem = folderCache.get(path);
  if (mem && Date.now() - mem.ts < FOLDER_CACHE_TTL) {
    return mem.id;
  }
  // Check IndexedDB
  if (db) {
    try {
      const cached = await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(key);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      if (cached && Date.now() - cached.ts < FOLDER_CACHE_TTL) {
        folderCache.set(path, { id: cached.id, ts: cached.ts });
        return cached.id;
      }
    } catch (e) {
      console.warn('Folder cache read failed:', e);
    }
  }
  return null;
}

async function setCachedFolderId(path, folderId) {
  const ts = Date.now();
  folderCache.set(path, { id: folderId, ts });
  if (db) {
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const req = tx.objectStore(STORE_NAME).put({ id: folderId, ts }, getFolderCacheKey(path));
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    } catch (e) {
      console.warn('Folder cache write failed:', e);
    }
  }
}

// ===== DRIVE FOLDER =====
async function ensureDriveFolder() {
  console.log('[Drive Folder] ensureDriveFolder called, IS_OFFLINE:', IS_OFFLINE, 'taskIds:', CONFIG.taskIds);
  if (IS_OFFLINE) { console.warn('[Drive Folder] Aborted: IS_OFFLINE is true'); return false; }
  if (!CONFIG.taskIds.length || CONFIG.taskIds.some(id => !/^\d{7,8}$/.test(id))) {
    console.warn('[Drive Folder] Aborted: invalid or missing taskIds', CONFIG.taskIds);
    showStatus('error', 'Invalid task ID — cannot create Drive folder');
    updateSyncIndicator('error', 'Drive folder creation failed: invalid task ID');
    return false;
  }
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    // Compute date using local/property timezone (serverTimeZone || 'America/New_York')
    const tz = serverTimeZone || 'America/New_York';
    const nowLocal = new Date(now());
    const dateStr = nowLocal.toLocaleDateString('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
    let res = await fetch(CONFIG.folderUrl, getProtectedRequestOptions({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        property: CONFIG.propertyName,
        unit: CONFIG.unitNumber,
        date: dateStr,
        taskIds: CONFIG.taskIds,
        token: signedToken
      }),
      signal: controller.signal
    }));
    clearTimeout(timeout);
    console.log('[Drive Folder] /ensure-folder response status:', res.status, 'ok:', res.ok);
    if (res.status === 401) {
      const exchanged = await exchangeSignedToken();
      if (exchanged) {
        res = await fetch(CONFIG.folderUrl, getProtectedRequestOptions({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            property: CONFIG.propertyName,
            unit: CONFIG.unitNumber,
            date: dateStr,
            taskIds: CONFIG.taskIds,
            token: signedToken
          }),
          signal: controller.signal
        }));
        clearTimeout(timeout);
        console.log('[Drive Folder] /ensure-folder retry status:', res.status, 'ok:', res.ok);
      }
    }
    if (!res.ok) throw new Error(`Folder server returned HTTP ${res.status}`);
    const data = await res.json();
    console.log('[Drive Folder] /ensure-folder response data:', JSON.stringify(data));
    if (!data || data.success !== true || !data.folderPath) throw new Error(data?.error || t('Drive folder was not created'));
    driveFolderPath = data.folderPath;
    tripNumber = Number(data.tripNumber) || 1;
    folderCreatedAt = new Date().toISOString();
    if (Array.isArray(data.folders)) {
      taskFolderPaths.clear();
      taskTripNumbers.clear();
      data.folders.forEach(f => {
        if (f && f.taskId) {
          taskFolderPaths.set(String(f.taskId), f.folderPath || driveFolderPath);
          if (f.tripNumber) taskTripNumbers.set(String(f.taskId), Number(f.tripNumber));
        }
      });
    }
    showStatus('info', `📁 Drive folder ready: ${driveFolderPath}`);
    updateSyncIndicator('synced', 'Drive ready');
    return true;
  } catch (e) {
    console.warn('[Drive Folder] Creation failed:', e.message);
    showStatus('error', `Drive folder creation failed: ${e.message}`);
    updateSyncIndicator('error', 'Drive folder creation failed');
    return false;
  }
}

