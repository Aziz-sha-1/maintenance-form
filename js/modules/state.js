// state.js - Maintenance Form module
// ===== INIT =====
function showLoadingError(err) {
  const el = document.getElementById('loadingProgress');
  if (el) el.textContent = t('Error: ') + (err && err.message ? err.message : err);
  const screen = document.getElementById('loadingScreen');
  if (screen) screen.style.display = 'none';
  const content = document.getElementById('formContent');
  if (content) content.style.display = 'block';
  console.error('Form load error:', err);
}

function showStatus(type, msg) {
  const el = document.getElementById('loadingProgress');
  if (el) el.textContent = msg;
  console.log(`[Status ${type}]`, msg);
}

async function init() {
  if (typeof document === 'undefined' || !document.getElementById) return;
  if (!document.getElementById('loadingScreen') || !document.getElementById('formContent')) return;
  function showProgress(msg) {
    const el = document.getElementById('loadingProgress');
    if (el) el.textContent = msg;
    console.log('[Init]', msg);
  }
  try {
    showProgress('Step 1: Initializing...');
    // Open IndexedDB for offline persistence
    await openDB();
    
    // Exchange signed link token for session cookie before any protected API calls
    showProgress('Step 1a: Authenticating session...');
    try {
      await Promise.race([
        exchangeSignedToken(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Auth timeout')), 4000))
      ]);
    } catch (e) {
      console.warn('Auth token exchange warning:', e.message);
    }

    // Fetch task-scoped sensitive data
    showProgress('Step 1b: Loading task data...');
    try {
      await Promise.race([
        fetchTaskData(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Task data timeout')), 4000))
      ]);
    } catch (e) {
      console.warn('Task data fetch warning:', e.message);
    }

    showProgress('Step 2: Loading saved state...');
    // Try to restore local state first (IndexedDB or localStorage)
    const localRestored = await loadState();
    if (!localRestored) {
      console.log('[Init] No local state found, starting fresh');
    }

    showProgress('Step 3: Populating fields...');
    populateStaticFields();

    if (!IS_OFFLINE) {
      showProgress('Step 4: Drive folder check...');
      try {
        await Promise.race([
          ensureDriveFolder(),
          new Promise((_, reject) => setTimeout(() => reject(new Error('Drive timeout')), 5000))
        ]);
        hydrateSharedState().catch(() => {});
      } catch (e) {
        console.warn('Drive setup warning:', e.message);
        updateSyncIndicator('failed', 'Drive folder setup warning');
      }
    } else {
      updateSyncIndicator('offline', 'Offline — local only');
    }

    showProgress('Step 5: Applying test data...');
    applyTestBriefings();

    showProgress('Step 6: Rendering tasks...');
    renderTasks();
    renderUnitPhotoPreview();
    renderAccessLog();
    renderGlobalSupplyRuns();

    showProgress('Step 7: Setup complete...');
    checkSubmitReady();
  } catch (err) {
    console.error('Init error caught gracefully:', err);
  }

  const screen = document.getElementById('loadingScreen');
  if (screen) screen.classList.add('hidden');
  const content = document.getElementById('formContent');
  if (content) content.style.display = 'block';
}

function updateSyncIndicator(state, text) {
  const el = document.getElementById('syncIndicator');
  const textEl = document.getElementById('syncText');
  el.className = 'sync-indicator';
  if (state === 'syncing') el.classList.add('syncing');
  else if (state === 'synced') el.classList.add('synced');
  else if (state === 'offline') { el.style.background = '#f3f4f6'; el.style.color = '#6b7280'; }
  textEl.textContent = text;
}

// Periodic background sync
function startOnlineSync() {
  if (IS_OFFLINE) return;
  setInterval(() => {
    if (!document.hidden) flushUploadQueue();
  }, 30000);
}

function populateStaticFields() {
  // Strip any existing "unit NNN" from address so it isn't duplicated when we append cleanly
  let cleanAddress = (CONFIG.address || '').replace(/\s*unit\s*\d+/i, '').trim();
  const fullAddress = cleanAddress + (CONFIG.unitNumber ? ` Unit ${CONFIG.unitNumber}` : '');
  document.getElementById('addressDisplay').textContent = fullAddress || '—';
  document.getElementById('address').value = fullAddress || '';
}

// ===== INDEXEDDB (with localStorage fallback) =====
function openDB() {
  return new Promise((resolve) => {
    if (IS_OFFLINE) {
      resolve(null);
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = e => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
    };
    req.onsuccess = e => { db = e.target.result; resolve(db); };
    req.onerror = e => { console.warn('IndexedDB blocked, using localStorage'); resolve(null); };
    // Timeout fallback - IndexedDB can hang in some browsers
    setTimeout(() => {
      console.warn('IndexedDB open timeout, using localStorage');
      resolve(null);
    }, 3000);
  });
}

let pendingSave = Promise.resolve();
let sharedStateWriteRetries = 0;
const MAX_SHARED_STATE_WRITE_RETRIES = 3;

async function saveState() {
  const savedAt = new Date(now()).toISOString();
  const state = {
    savedAt,
    unitNumber: CONFIG.unitNumber,
    unitPhoto: unitPhoto ? { dataUrl: unitPhoto.dataUrl, thumbDataUrl: unitPhoto.thumbDataUrl, driveFileId: unitPhoto.driveFileId, driveUrl: unitPhoto.driveUrl, syncStatus: unitPhoto.syncStatus, tempId: unitPhoto.tempId, fileName: unitPhoto.file?.name || unitPhoto.fileName, type: unitPhoto.file?.type || unitPhoto.type } : null,
    // New trip-based access log
    tripAccess: (typeof tripAccess !== 'undefined' ? tripAccess : []).map(t => ({ ...t })),
    // Back-compat fields for tests/legacy state
    tenantAccess: (typeof tenantAccess !== 'undefined' ? tenantAccess : null),
    accessTime: (typeof accessTime !== 'undefined' ? accessTime : null),
    taskStates: {},
    driveFolderPath,
    tripNumber,
    folderCreatedAt,
    globalSupplyRuns: window.globalSupplyRuns,
    uploadQueue: uploadQueue.map(item => ({ taskId: item.taskId, type: item.type, metadata: item.metadata, timestamp: item.timestamp, retries: item.retries, fileName: item.file?.name, fileType: item.file?.type, dataUrl: item.dataUrl || item.fileDataUrl }))
  };
  tasks.forEach(t => {
    const ts = taskStates[t.id];
    state.taskStates[t.id] = {
      issueDesc: ts.issueDesc,
      technicianActions: ts.technicianActions,
      issueMedia: ts.issueMedia.map(m => ({ tempId: m.tempId, dataUrl: m.dataUrl, thumbDataUrl: m.thumbDataUrl, driveFileId: m.driveFileId, driveUrl: m.driveUrl, syncStatus: m.syncStatus, type: m.type || m.file?.type, fileName: m.fileName || m.file?.name, isBriefing: m.isBriefing })),
      workMedia: ts.workMedia.map(m => ({ tempId: m.tempId, dataUrl: m.dataUrl, thumbDataUrl: m.thumbDataUrl, driveFileId: m.driveFileId, driveUrl: m.driveUrl, syncStatus: m.syncStatus, type: m.type || m.file?.type, fileName: m.fileName || m.file?.name })),
      materials: ts.materials,
      notes: ts.notes,
      status: ts.status,
      timer: { elapsed: (ts.timer && ts.timer.elapsed) || 0 },
      supplyRuns: ts.supplyRuns
    };
  });
  const data = JSON.stringify(state);
  // Serialize pending saves so IndexedDB transactions don't collide.
  pendingSave = pendingSave.then(async () => {
    try {
      if (db) {
        await new Promise((resolve, reject) => {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          const req = tx.objectStore(STORE_NAME).put(state, FORM_STATE_KEY);
          req.onsuccess = () => resolve();
          req.onerror = () => reject(req.error);
          tx.onerror = () => reject(tx.error);
        });
        sharedStateSavedAt = Math.max(sharedStateSavedAt, Date.parse(savedAt));
      } else {
        try { localStorage.setItem(FORM_STATE_KEY, data); } catch (e) { console.warn('localStorage save failed:', e); }
      }
    } catch (e) {
      console.error('saveState persistence failed:', e);
    }
  });
  await pendingSave;
  queueSharedStateSave();
}

// Ensures any in-flight save has completed before navigating away.
async function flushSave() {
  await pendingSave;
}

async function persistAfterSuccessfulReport() {
  await saveState();
}

async function fetchFormStateRead(requestBody) {
  // Ensure session cookies exist so requireCsrf can validate
  try {
    await exchangeSignedToken();
  } catch (e) {
    console.warn('fetchFormStateRead: session exchange skipped:', e.message);
  }
  const csrfToken = readCookie(CSRF_COOKIE_NAME);
  const headers = { 'Content-Type': 'application/json' };
  if (csrfToken) headers['x-csrf-token'] = csrfToken;
  const body = { ...requestBody, token: signedToken };
  return await fetch('/api/form-state/read', getProtectedRequestOptions({ method: 'POST', headers, body: JSON.stringify(body) }));
}

async function syncSharedStateFromDrive() {
  console.log('[Drive Restore] syncSharedStateFromDrive called, IS_OFFLINE:', IS_OFFLINE, 'driveFolderPath:', driveFolderPath);
  if (IS_OFFLINE || !driveFolderPath) { console.warn('[Drive Restore] Skipped: IS_OFFLINE:', IS_OFFLINE, 'driveFolderPath:', driveFolderPath); return { success: false, reason: 'unavailable' }; }
  try {
    const requestBody = { folderPath: driveFolderPath, taskIds: CONFIG.taskIds };
    let res = await fetchFormStateRead(requestBody);
    if (res.status === 401) {
      console.log('[Drive Restore] Got 401 \u2014 re-exchanging token and retrying');
      const exchanged = await exchangeSignedToken();
      if (exchanged) {
        res = await fetchFormStateRead(requestBody);
      } else {
        // exchangeSignedToken handles "Link expired" - token cleared, user notified
        console.log('[Drive Restore] Token exchange failed (likely expired link), skipping restore');
        return { success: false, reason: 'auth_failed' };
      }
    }
    console.log('[Drive Restore] /form-state/read response status:', res.status, 'ok:', res.ok);
    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      if (bodyText.includes('shared state not found')) {
        sharedStateModifiedTime = null;
        return { success: true, found: false };
      }
      if (bodyText.includes('Link expired')) {
        console.log('[Drive Restore] Link expired, skipping restore');
        return { success: false, reason: 'auth_failed' };
      }
      throw new Error(`Drive restore returned HTTP ${res.status}: ${bodyText.slice(0, 200)}`);
    }
    const result = await res.json();
    console.log('[Drive Restore] /form-state/read result:', JSON.stringify({ found: result.found, hasState: !!result.state, modifiedTime: result.modifiedTime, etag: result.etag }));
    if (!result.state) {
      sharedStateModifiedTime = null;
      return { success: true, found: false };
    }
    const remote = result.state;
    const remoteTime = Date.parse(remote.savedAt || 0);
    const localTime = sharedStateSavedAt;
    sharedStateModifiedTime = result.modifiedTime || null;
    
    // Compare timestamps/modifiedTime instead of ETag hash
    if (result.modifiedTime && localTime && localTime >= Date.parse(result.modifiedTime)) {
      console.log('[Drive Restore] Local state timestamp >= Drive modifiedTime — skipping restore');
      return { success: true, found: true, newer: false, skipped: true, timestampMatch: true };
    }
    
    if (!Number.isFinite(remoteTime) || remoteTime <= localTime) {
      console.log('[Drive Restore] Remote not newer than local \u2014 keeping local state');
      return { success: true, found: true, newer: false, localIsNewer: Number.isFinite(remoteTime) && localTime > remoteTime };
    }
    if (remote.unitPhoto) unitPhoto = unitPhoto ? Object.assign(unitPhoto, remote.unitPhoto) : { ...remote.unitPhoto, dataUrl: null };
    if (remote.tripAccess) {
      tripAccess = remote.tripAccess.map(t => ({ ...t }));
      if (tripAccess.length) {
        document.getElementById('accessLogCard').style.display = 'block';
        renderAccessLog();
      }
    }
    if (remote.taskStates) Object.entries(remote.taskStates).forEach(([id, ts]) => {
      if (!taskStates[id]) taskStates[id] = { issueDesc: '', technicianActions: '', issueMedia: [], workMedia: [], materials: '', notes: '', status: '', supplyRuns: [], timer: { elapsed: 0 } };
      Object.assign(taskStates[id], { issueDesc: ts.issueDesc || '', technicianActions: ts.technicianActions || '', materials: ts.materials || '', notes: ts.notes || '', status: ts.status || '', supplyRuns: ts.supplyRuns || [] });
      taskStates[id].timer.elapsed = ts.timer?.elapsed || 0;
      
      // Collect local pending media before merge to prevent data loss
      const localPendingIssue = (taskStates[id].issueMedia || []).filter(m => m.syncStatus === 'pending' && (!m.driveFileId || m.driveFileId === ''));
      const localPendingWork = (taskStates[id].workMedia || []).filter(m => m.syncStatus === 'pending' && (!m.driveFileId || m.driveFileId === ''));
      
      const mergeMedia = (target, incoming) => (incoming || []).forEach(m => {
        const old = target.find(x => x.tempId && x.tempId === m.tempId);
        if (old) Object.assign(old, m);
        else target.push({ ...m, file: null });
      });
      mergeMedia(taskStates[id].issueMedia, ts.issueMedia);
      mergeMedia(taskStates[id].workMedia, ts.workMedia);
      
      // Re-add local pending media that aren't in remote
      localPendingIssue.forEach(m => {
        if (!taskStates[id].issueMedia.find(x => x.tempId === m.tempId)) {
          taskStates[id].issueMedia.push({ ...m, file: null });
        }
      });
      localPendingWork.forEach(m => {
        if (!taskStates[id].workMedia.find(x => x.tempId === m.tempId)) {
          taskStates[id].workMedia.push({ ...m, file: null });
        }
      });
    });
    sharedStateSavedAt = remoteTime;
    renderTasks(); renderUnitPhotoPreview(); renderGlobalSupplyRuns(); tasks.forEach(t => checkTaskReady(t.id));
    return { success: true, found: true, newer: true };
  } catch (e) {
    addDiagnostic('Drive Restore (form-state/read)', e, { request: { folderPath: driveFolderPath } });
    return { success: false, error: e };
  }
}

async function computeLocalStateHash() {
  const state = {
    savedAt: new Date(sharedStateSavedAt).toISOString(),
    tripAccess: (typeof tripAccess !== 'undefined' ? tripAccess : []).map(t => ({ ...t })),
    tenantAccess: (typeof tenantAccess !== 'undefined' ? tenantAccess : null),
    accessTime: (typeof accessTime !== 'undefined' ? accessTime : null),
    taskStates: {},
    unitNumber: CONFIG.unitNumber,
    driveFolderPath,
    tripNumber,
    folderCreatedAt,
    taskFolderPaths: Object.fromEntries(taskFolderPaths),
    taskTripNumbers: Object.fromEntries(taskTripNumbers),
    globalSupplyRuns: window.globalSupplyRuns
  };
  if (unitPhoto) state.unitPhoto = { tempId: unitPhoto.tempId, fileName: unitPhoto.file?.name || unitPhoto.fileName, type: unitPhoto.file?.type || unitPhoto.type, driveFileId: unitPhoto.driveFileId, driveUrl: unitPhoto.driveUrl, syncStatus: unitPhoto.syncStatus };
  tasks.forEach(t => { const ts = taskStates[t.id]; state.taskStates[t.id] = { issueDesc: ts.issueDesc, technicianActions: ts.technicianActions, issueMedia: ts.issueMedia.map(m => ({ tempId: m.tempId, driveFileId: m.driveFileId, driveUrl: m.driveUrl, syncStatus: m.syncStatus, type: m.type || m.file?.type, fileName: m.fileName || m.file?.name, isBriefing: m.isBriefing })), workMedia: ts.workMedia.map(m => ({ tempId: m.tempId, driveFileId: m.driveFileId, driveUrl: m.driveUrl, syncStatus: m.syncStatus, type: m.type || m.file?.type, fileName: m.fileName || m.file?.name })), materials: ts.materials, notes: ts.notes, status: ts.status, timer: { elapsed: (ts.timer && ts.timer.elapsed) || 0 }, supplyRuns: ts.supplyRuns }; });
  const str = JSON.stringify(state);
  // Simple hash - 32-bit FNV-1a
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

async function hydrateSharedState() {
  if (IS_OFFLINE) { sharedStateReady = true; return true; }
  updateSyncIndicator('syncing', 'Restoring from Drive\u2026');
  const result = await syncSharedStateFromDrive();
  if (!result.success) {
    sharedStateReady = false;
    updateSyncIndicator('failed', 'Drive restore failed \u2014 local copy kept');
    return false;
  }
  if (result.skipped) {
    sharedStateReady = true;
    updateSyncIndicator('synced', 'Up to date (local cache)');
    return true;
  }
  await hydrateRestoredMedia();
  sharedStateReady = true;
  if (result.localIsNewer || (!result.found && sharedStateSavedAt > 0) || sharedStateDirty) {
    sharedStateDirty = true;
    queueSharedStateSave();
  } else {
    updateSyncIndicator(result.found ? 'synced' : 'saved', result.found ? 'Restored from Drive' : 'Ready');
  }
  return true;
}

function queueSharedStateSave() {
  if (IS_OFFLINE) { console.warn('[Drive Save] Skipped: IS_OFFLINE is true'); return; }
  if (!driveFolderPath) { console.warn('[Drive Save] Skipped: driveFolderPath is null — Drive folder not ready'); return; }
  if (!sharedStateReady) { sharedStateDirty = true; console.warn('[Drive Save] Skipped: sharedStateReady is false — deferring until restore completes'); return; }
  sharedStateDirty = true;
  console.log('[Drive Save] Queuing shared state write (dirty=true)');
  clearTimeout(sharedWriteTimer);
  sharedWriteTimer = setTimeout(writeSharedStateSnapshot, 500);
}

async function fetchFormStateWrite(requestBody) {
  const csrfToken = readCookie(CSRF_COOKIE_NAME);
  const headers = { 'Content-Type': 'application/json' };
  if (csrfToken) headers['x-csrf-token'] = csrfToken;
  const body = { ...requestBody, token: signedToken };
  return await fetch('/api/form-state/write', getProtectedRequestOptions({ method: 'POST', headers, body: JSON.stringify(body) }));
}

async function writeSharedStateSnapshot() {
  console.log('[Drive Save] writeSharedStateSnapshot entered');
  if (!sharedStateReady) { console.warn('[Drive Save] Aborted: sharedStateReady is false'); sharedStateDirty = true; return; }
  if (!driveFolderPath) { console.warn('[Drive Save] Aborted: driveFolderPath is null'); sharedStateDirty = true; updateSyncIndicator('failed', 'Drive save failed — folder not ready'); return; }
  if (sharedStateWriteInFlight) { console.warn('[Drive Save] Aborted: write already in flight'); return; }
  if (!sharedStateDirty) { console.log('[Drive Save] Aborted: nothing dirty to save'); return; }
  sharedStateWriteInFlight = true;
  sharedStateDirty = false;
  const savedAt = new Date(now()).toISOString();
  const state = { savedAt, tripAccess: (typeof tripAccess !== 'undefined' ? tripAccess : []).map(t => ({ ...t })), tenantAccess: (typeof tenantAccess !== 'undefined' ? tenantAccess : null), accessTime: (typeof accessTime !== 'undefined' ? accessTime : null), taskStates: {}, unitNumber: CONFIG.unitNumber, driveFolderPath, tripNumber, folderCreatedAt, taskFolderPaths: Object.fromEntries(taskFolderPaths), taskTripNumbers: Object.fromEntries(taskTripNumbers), globalSupplyRuns: window.globalSupplyRuns };
        if (unitPhoto) state.unitPhoto = { tempId: unitPhoto.tempId, fileName: unitPhoto.file?.name || unitPhoto.fileName, type: unitPhoto.file?.type || unitPhoto.type, driveFileId: unitPhoto.driveFileId, driveUrl: unitPhoto.driveUrl, syncStatus: unitPhoto.syncStatus };
        tasks.forEach(t => { const ts = taskStates[t.id]; state.taskStates[t.id] = { issueDesc: ts.issueDesc, technicianActions: ts.technicianActions, issueMedia: ts.issueMedia.map(m => ({ tempId: m.tempId, driveFileId: m.driveFileId, driveUrl: m.driveUrl, syncStatus: m.syncStatus, type: m.type || m.file?.type, fileName: m.fileName || m.file?.name, isBriefing: m.isBriefing })), workMedia: ts.workMedia.map(m => ({ tempId: m.tempId, driveFileId: m.driveFileId, driveUrl: m.driveUrl, syncStatus: m.syncStatus, type: m.type || m.file?.type, fileName: m.fileName || m.file?.name })), materials: ts.materials, notes: ts.notes, status: ts.status, timer: { elapsed: (ts.timer && ts.timer.elapsed) || 0 }, supplyRuns: ts.supplyRuns }; });
  updateSyncIndicator('syncing', 'Saving to Drive…');
  try {
    console.log('[Drive Save] POST /api/form-state/write with folderPath:', driveFolderPath);
    const requestBody = { folderPath: driveFolderPath, taskIds: CONFIG.taskIds, state, expectedModifiedTime: sharedStateModifiedTime };

    // Ensure session is established before writing so requireCsrf can validate
    // the x-csrf-token header against the mf_csrf cookie (cookies set by the
    // session exchange are only available on subsequent requests).
    try {
      await exchangeSignedToken();
    } catch (e) {
      console.warn('[Drive Save] Session exchange skipped:', e.message);
    }

    let res = await fetchFormStateWrite(requestBody);
    if (res.status === 401) {
      console.log('[Drive Save] Got 401 — re-exchanging token and retrying');
      const exchanged = await exchangeSignedToken();
      if (exchanged) {
        res = await fetchFormStateWrite(requestBody);
      }
    }
    console.log('[Drive Save] Response status:', res.status, 'ok:', res.ok);
    if (res.status === 409) {
      sharedStateWriteRetries++;
      if (sharedStateWriteRetries > MAX_SHARED_STATE_WRITE_RETRIES) {
        sharedStateDirty = false;
        sharedStateWriteRetries = 0;
        updateSyncIndicator('failed', 'Drive conflict — local copy kept; reload to restore');
        return;
      }
      try {
        const conflict = await syncSharedStateFromDrive();
        if (conflict.success) {
          sharedStateDirty = true;
          clearTimeout(sharedWriteRetryTimer);
          sharedWriteRetryTimer = setTimeout(() => {
            sharedWriteRetryTimer = null;
            writeSharedStateSnapshot();
          }, 1000);
          updateSyncIndicator('syncing', 'Drive changed — retrying save…');
          return;
        }
      } catch (e) {
        console.error('Conflict sync failed:', e);
      }
      sharedStateDirty = false;
      sharedStateWriteRetries = 0;
      updateSyncIndicator('failed', 'Drive conflict — local copy kept; reload to restore');
      return;
    }
    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      throw new Error(`Drive save returned HTTP ${res.status}: ${bodyText.slice(0, 200)}`);
    }
    const result = await res.json();
    if (!result.success) throw new Error(result.error || 'Drive rejected the save');
    sharedStateModifiedTime = result.modifiedTime || sharedStateModifiedTime;
    sharedStateSavedAt = Date.parse(savedAt);
    sharedStateWriteRetries = 0;
    updateSyncIndicator('synced', `Saved to Drive · ${formatTimestamp(sharedStateSavedAt)}`);
    console.log('[Drive Save] Save successful');
  } catch (e) {
    addDiagnostic('Drive Save (form-state/write)', e, { request: { folderPath: driveFolderPath, stateKeys: Object.keys(state) }, response: null });
    console.error('[Drive Save] Save failed:', e.message);
    sharedStateDirty = true;
    updateSyncIndicator('failed', 'Drive save failed — retrying');
    clearTimeout(sharedWriteRetryTimer);
    sharedWriteRetryTimer = setTimeout(() => { sharedWriteRetryTimer = null; writeSharedStateSnapshot(); }, 5000);
  } finally {
    sharedStateWriteInFlight = false;
    if (sharedStateDirty && !sharedWriteRetryTimer) clearTimeout(sharedWriteTimer), sharedWriteTimer = setTimeout(writeSharedStateSnapshot, 500);
  }
}
async function loadState() {
  let foundState = false;
  const restoreLocal = () => {
    try {
      const data = localStorage.getItem(FORM_STATE_KEY);
      if (!data) return false;
      restoreState(JSON.parse(data));
      return true;
    } catch (e) {
      console.warn('Could not restore local state:', e);
      return false;
    }
  };
  if (restoreLocal()) return true;
  try {
    await exchangeSignedToken();
    if (!driveFolderPath) {
      await ensureDriveFolder();
    }
    const result = await syncSharedStateFromDrive();
    if (result.success && result.found) {
      await hydrateRestoredMedia();
      return true;
    }
  } catch (e) {
    console.warn('Cloud restore skipped:', e);
  }
  return false;
}

function restoreState(state) {
    if (!state) return;
    const localSavedAt = Date.parse(state.savedAt || 0);
    if (Number.isFinite(localSavedAt)) sharedStateSavedAt = Math.max(sharedStateSavedAt, localSavedAt);
    if (state.unitPhoto && (state.unitPhoto.dataUrl || state.unitPhoto.driveFileId || state.unitPhoto.driveUrl || state.unitPhoto.thumbDataUrl)) {
      unitPhoto = { ...state.unitPhoto, dataUrl: state.unitPhoto.dataUrl || null, file: null };
      // The DOM is rendered after loadState; init re-renders restored media.
    }
    // Restore trip access log
    tripAccess = (state.tripAccess || []).map(t => ({ ...t }));
    if (tripAccess.length) {
      document.getElementById('accessLogCard').style.display = 'block';
      renderAccessLog();
    }
    driveFolderPath = state.driveFolderPath;
    tripNumber = state.tripNumber || 1;
    folderCreatedAt = state.folderCreatedAt || null;
    if (state.taskFolderPaths) {
      for (const [tid, fp] of Object.entries(state.taskFolderPaths)) taskFolderPaths.set(tid, fp);
    }
    if (state.taskTripNumbers) {
      for (const [tid, tn] of Object.entries(state.taskTripNumbers)) taskTripNumbers.set(tid, Number(tn));
    }
    window.globalSupplyRuns = state.globalSupplyRuns || [];
    uploadQueue = (state.uploadQueue || []).filter(item => item.dataUrl).map(item => {
      const blob = dataUrlToBlob(item.dataUrl);
      const file = new File([blob], item.fileName || 'upload', { type: item.fileType || blob.type });
      return { ...item, file, dataUrl: item.dataUrl };
    });
    if (state.taskStates) {
      Object.entries(state.taskStates).forEach(([taskId, ts]) => {
        if (!taskStates[taskId]) return;
        taskStates[taskId].issueDesc = ts.issueDesc || '';
        taskStates[taskId].technicianActions = ts.technicianActions || '';
        taskStates[taskId].materials = ts.materials || '';
        taskStates[taskId].notes = ts.notes || '';
        taskStates[taskId].status = ts.status || '';
        taskStates[taskId].timer.elapsed = ts.timer?.elapsed || 0;
        taskStates[taskId].supplyRuns = ts.supplyRuns || [];
        // Restore status select value
        const statusEl = document.getElementById(`status-${taskId}`);
        if (statusEl && ts.status) statusEl.value = ts.status;
        ts.issueMedia?.forEach(m => {
          if (m.dataUrl || m.driveFileId || m.driveUrl || m.thumbDataUrl) taskStates[taskId].issueMedia.push({ ...m, file: null, dataUrl: m.dataUrl || null, thumbDataUrl: m.thumbDataUrl, isBriefing: m.isBriefing });
        });
        ts.workMedia?.forEach(m => {
          if (m.dataUrl || m.driveFileId || m.driveUrl || m.thumbDataUrl) taskStates[taskId].workMedia.push({ ...m, file: null, dataUrl: m.dataUrl || null, thumbDataUrl: m.thumbDataUrl });
        });
        // Media is rendered after renderTasks() creates the containers.
        checkTaskReady(taskId);
      });
    }
    renderGlobalSupplyRuns();
    renderTasks();
  }

