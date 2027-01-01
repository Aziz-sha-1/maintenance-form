// sync.js - Maintenance Form module
// ===== UPLOAD QUEUE =====
const UPLOAD_CONCURRENCY = 3;

function removeQueuedUpload(tempId) {
  if (!tempId) return;
  uploadQueue = uploadQueue.filter(item => item.metadata?.tempId !== tempId);
}

async function queueUpload(file, taskId, type, metadata) {
  uploadQueue.push({ file, dataUrl: metadata?.dataUrl, taskId, type, metadata, timestamp: Date.now(), retries: 0 });
  updateSyncIndicator(IS_OFFLINE ? 'offline' : 'syncing', IS_OFFLINE ? `Saved offline \u2014 ${uploadQueue.length} queued` : `Syncing ${uploadQueue.length} ${t('file(s)...')}`);
  if (!isSyncing) flushUploadQueue();
  await saveState();
}

function buildMediaFileName(taskId, type, sequence, file) {
  const mimeExtensions = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'video/mp4': '.mp4', 'video/quicktime': '.mov', 'application/pdf': '.pdf' };
  const extension = mimeExtensions[file?.type] || ((file?.name || '').match(/\.[a-z0-9]{1,8}$/i) || [''])[0].toLowerCase();
  const safeType = String(type || 'media').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'media';
  // Use per-task monotonic sequence numbers instead of batch index
  const taskSeq = taskSequenceNumbers.get(String(taskId)) || 1;
  taskSequenceNumbers.set(String(taskId), taskSeq + 1);
  return `${String(taskId).replace(/[^0-9]/g, '')}-${safeType}-${String(taskSeq).padStart(2, '0')}${extension}`;
}

// Per-task monotonic sequence numbers for media filenames
const taskSequenceNumbers = new Map();

async function flushUploadQueue() {
  if (IS_OFFLINE || uploadQueue.length === 0) return;
  if (isSyncing) {
    while (isSyncing) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    if (uploadQueue.length === 0) return;
  }
  isSyncing = true;
  try {
    while (uploadQueue.length > 0) {
      if (!driveFolderPath) {
        updateSyncIndicator('failed', 'Drive folder is not ready');
        break;
      }
      const batch = uploadQueue.splice(0, CONFIG.maxBatchSize);
      await uploadBatchParallel(batch);
      if (!driveFolderPath) break;
    }
  } finally {
    isSyncing = false;
  }
  if (uploadQueue.length === 0) {
    updateSyncIndicator('synced', 'All synced');
  } else if (driveFolderPath) {
    updateSyncIndicator('failed', 'Some files could not be synced');
  }
}

async function uploadBatchParallel(batch) {
  if (IS_OFFLINE) return;
  const groups = new Map();
  for (const item of batch) {
    const fp = item.taskId ? (taskFolderPaths.get(String(item.taskId)) || driveFolderPath) : driveFolderPath;
    if (!groups.has(fp)) groups.set(fp, { folderPath: fp, items: [], retryItems: [] });
    groups.get(fp).items.push(item);
  }
  function applyResult(item, result) {
    if (!(result?.success && (result.driveFileId || result.fileId) && (result.driveUrl || result.webViewLink))) return false;
    const driveFileId = result.driveFileId || result.fileId;
    const driveUrl = result.driveUrl || result.webViewLink;
    if (item.taskId === null && item.type === 'unit' && unitPhoto) {
      unitPhoto.driveFileId = driveFileId; unitPhoto.driveUrl = driveUrl; unitPhoto.syncStatus = 'synced'; unitPhoto.dataUrl = null; unitPhoto.thumbDataUrl = null;
      renderUnitPhotoPreview();
    } else if (item.taskId && taskStates[item.taskId] && item.type === 'issue') {
      const media = taskStates[item.taskId].issueMedia.find(m => m.tempId === item.metadata.tempId);
      if (media) { media.driveFileId = driveFileId; media.driveUrl = driveUrl; media.syncStatus = 'synced'; media.dataUrl = null; media.thumbDataUrl = null; }
      renderTaskMedia(item.taskId, 'issue', taskStates[item.taskId].issueMedia);
    } else if (item.taskId && taskStates[item.taskId] && item.type === 'work') {
      const media = taskStates[item.taskId].workMedia.find(m => m.tempId === item.metadata.tempId);
      if (media) { media.driveFileId = driveFileId; media.driveUrl = driveUrl; media.syncStatus = 'synced'; media.dataUrl = null; media.thumbDataUrl = null; }
      renderTaskMedia(item.taskId, 'work', taskStates[item.taskId].workMedia);
    }
    if (imageLike({ type: item.type, fileName: item.metadata?.fileName })) {
      ensureOriginalMedia({ ...item.metadata, tempId: item.metadata.tempId, driveFileId }).catch(() => {});
    }
    return true;
  }
  const groupEntries = Array.from(groups.entries());
  for (let i = 0; i < groupEntries.length; i += UPLOAD_CONCURRENCY) {
    const chunk = groupEntries.slice(i, i + UPLOAD_CONCURRENCY);
    await Promise.allSettled(chunk.map(async ([folderPath, group]) => {
      const formData = new FormData();
      formData.append('folderPath', folderPath);
      formData.append('tripNumber', tripNumber);
      const taskIds = Array.from(new Set(group.items.map(i => String(i.taskId || '').replace(/\D/g, '')))).filter(id => /^\d{7,8}$/.test(id));
      if (taskIds.length === 0 && CONFIG.taskIds && CONFIG.taskIds.length > 0) {
        taskIds.push(...CONFIG.taskIds);
      }
      formData.append('taskIds', JSON.stringify(taskIds));
      group.items.forEach((item, idx) => {
        formData.append(`file_${idx}`, item.file, buildMediaFileName(item.taskId, item.type, idx + 1, item.file));
        const uploadMetadata = { ...item.metadata };
        delete uploadMetadata.dataUrl;
        formData.append(`metadata_${idx}`, JSON.stringify({ ...uploadMetadata, taskId: item.taskId, type: item.type }));
      });
      let data = null;
      try {
        const csrfToken = readCookie(CSRF_COOKIE_NAME);
        // Adaptive timeout: 30s base + 1s per MB, max 10 min
        const totalBytes = group.items.reduce((sum, item) => sum + (item.file?.size || 0), 0);
        const timeoutMs = Math.min(600000, 30000 + totalBytes / (1024 * 1024) * 1000);
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), timeoutMs);
        const res = await fetch(CONFIG.syncUrl, {
          method: 'POST',
          credentials: 'include',
          body: formData,
          headers: csrfToken ? { 'x-csrf-token': csrfToken } : {},
          signal: controller.signal
        });
        clearTimeout(timeout);
        const bodyText = await res.text();
        try { data = JSON.parse(bodyText); } catch { data = { success: false, error: 'non-JSON response', _raw: bodyText.slice(0, 200) }; }
        if (res.status === 401) {
          // 401 retry - exchange token and retry
          const exchanged = await exchangeSignedToken();
          if (exchanged) {
            const res2 = await fetch(CONFIG.syncUrl, {
              method: 'POST',
              credentials: 'include',
              body: formData,
              headers: csrfToken ? { 'x-csrf-token': csrfToken } : {},
              signal: controller.signal
            });
            const bodyText2 = await res2.text();
            try { data = JSON.parse(bodyText2); } catch { data = { success: false, error: 'non-JSON response', _raw: bodyText2.slice(0, 200) }; }
          }
        }
        if (!res.ok && data?.error) throw new Error(`Upload server returned HTTP ${res.status}: ${data.error}`);
        if (!data || typeof data !== 'object') throw new Error('Upload server returned an invalid response');
        const results = Array.isArray(data.files) ? data.files : (Array.isArray(data.results) ? data.results : []);
        const resultsByTempId = new Map(results.filter(r => r.tempId).map(r => [r.tempId, r]));
        let groupSucceeded = 0;
        group.items.forEach((item, index) => {
          const result = resultsByTempId.get(item.metadata?.tempId) || results[index];
          if (applyResult(item, result)) groupSucceeded++;
          else {
            item.retries++;
            if (item.retries < 3) {
              group.retryItems = group.retryItems || [];
              group.retryItems.push(item);
            } else updateSyncIndicator('failed', `Upload failed after ${item.retries} attempts`);
          }
        });
        if (results.length !== group.items.length || !data.success) {
          console.warn('Some media uploads failed', data.error || `${results.length}/${group.items.length} results`);
        } else if (groupSucceeded === group.items.length) {
          console.log(`Media sync OK: ${groupSucceeded}/${group.items.length} files uploaded to ${folderPath}`);
        }
        const retryItems = (group.retryItems || []).filter(item => item.retries < 3);
        if (retryItems.length) {
          const delay = Math.min(30000, 2000 * (2 ** Math.max(...retryItems.map(item => item.retries - 1))));
          setTimeout(async () => {
            uploadQueue.push(...retryItems);
            await saveState();
            flushUploadQueue();
          }, delay);
        } else if (group.failedCount) {
          updateSyncIndicator('failed', 'Upload failed after retries');
        }
      } catch (e) {
        addDiagnostic('Media Upload (sync-media)', e, { request: { folderPath, itemCount: group.items.length, taskIds: group.items.map(i => i.taskId) }, response: data });
        console.error('Upload failed:', e);
        let failedBatch = group.items;
        try {
          if (data && typeof data === 'object') {
            const errResults = Array.isArray(data.files) ? data.files : (Array.isArray(data.results) ? data.results : []);
            const errByTempId = new Map(errResults.filter(r => r.tempId).map(r => [r.tempId, r]));
            failedBatch = [];
            group.items.forEach(item => {
              const result = errByTempId.get(item.metadata?.tempId) || errResults[group.items.indexOf(item)];
              if (!applyResult(item, result)) { item.retries++; failedBatch.push(item); }
            });
          } else {
            group.items.forEach(item => { item.retries++; failedBatch.push(item); });
          }
        } catch (parseErr) {
          console.warn('Could not parse partial upload results:', parseErr);
          group.items.forEach(item => { item.retries++; failedBatch.push(item); });
        }
        const retryItems = failedBatch.filter(item => item.retries < 3);
        if (retryItems.length) {
          const delay = Math.min(30000, 2000 * (2 ** Math.max(...retryItems.map(item => item.retries - 1))));
          setTimeout(async () => {
            uploadQueue.push(...retryItems);
            await saveState();
            flushUploadQueue();
          }, delay);
        } else if (failedBatch.length) {
          updateSyncIndicator('failed', 'Upload failed after retries');
        }
      }
    }));
  }
  await saveState();
}

// ===== STATUS UPDATES =====
const STATUS_RETRY_KEY = 'taskFormStatusRetryQueue';
function loadStatusRetryQueue() {
  try {
    const queued = JSON.parse(localStorage.getItem(STATUS_RETRY_KEY) || '[]');
    return Array.isArray(queued) ? queued : [];
  } catch (_) { return []; }
}
function saveStatusRetryQueue(queue) {
  try { localStorage.setItem(STATUS_RETRY_KEY, JSON.stringify(queue.slice(-50))); } catch (_) {}
}
async function postStatus(body) {
  const csrfToken = readCookie(CSRF_COOKIE_NAME);
  const headers = { 'Content-Type': 'application/json' };
  if (csrfToken) headers['x-csrf-token'] = csrfToken;
  const response = await fetch(CONFIG.statusUrl, {
    method: 'POST',
    credentials: 'include',
    headers,
    body: JSON.stringify(body)
  });
  if (response.status === 401) {
    const exchanged = await exchangeSignedToken();
    if (exchanged) {
      const res2 = await fetch(CONFIG.statusUrl, {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify(body)
      });
      if (!res2.ok) throw new Error(`Status notification HTTP ${res2.status}`);
      const result = await res2.json();
      if (result.success !== true || result.queued !== true) throw new Error('Status notification was not queued');
      return result;
    }
  }
  if (!response.ok) throw new Error(`Status notification HTTP ${response.status}`);
  const result = await response.json();
  if (result.success !== true || result.queued !== true) throw new Error('Status notification was not queued');
  return result;
}
async function flushStatusRetryQueue() {
  if (IS_OFFLINE || !CONFIG.chatId) return;
  const queue = loadStatusRetryQueue();
  if (!queue.length) return;
  const remaining = [];
  for (const body of queue) {
    try { await postStatus(body); } catch (_) { remaining.push(body); }
  }
  saveStatusRetryQueue(remaining);
}
function sendStatus(eventType, payload = {}) {
  if (!CONFIG.chatId) {
    showStatus('warn', '⚠️ WhatsApp notifications disabled: open the form with a chatId in the URL');
    console.warn('Status notification skipped: missing chatId', eventType);
    return;
  }
  // Include top-level taskId for tracking
  const primaryTaskId = Array.isArray(CONFIG.taskIds) && CONFIG.taskIds.length > 0 ? CONFIG.taskIds[0] : null;
  const messages = {
    unit_photo: `📍 *Technician at unit* — ${CONFIG.techName || 'Tech'} arrived at ${CONFIG.address} Unit ${CONFIG.unitNumber}`,
    access_gained: `🔓 *Access gained* — ${CONFIG.techName || 'Tech'} entered ${CONFIG.address} Unit ${CONFIG.unitNumber} (tenant answered)`,
    tenant_no_answer: `🚪 *No answer* — ${CONFIG.techName || 'Tech'} waited 5+ min at ${CONFIG.address} Unit ${CONFIG.unitNumber}, no answer`,
    access_refused: `🚫 *Entry refused* — Tenant refused entry at ${CONFIG.address} Unit ${CONFIG.unitNumber}`,
    task_start: `▶️ *Task started* — ${payload.title || 'Task'} at ${CONFIG.address} Unit ${CONFIG.unitNumber}`,
    task_stop: `⏹️ *Task paused* — ${payload.title || 'Task'} at ${CONFIG.address} Unit ${CONFIG.unitNumber} (${Math.round((payload.elapsed||0)/60000)} min)`,
    supply_run_start: `📦 *Supply run* — ${CONFIG.techName || 'Tech'} went for supplies (${payload.title || ''})`,
    supply_run_end: `📦 *Supply run complete* — ${CONFIG.techName || 'Tech'} returned from supplies`,
    awaiting_access: `⏳ *Awaiting access* — ${CONFIG.techName || 'Tech'} at ${CONFIG.address} Unit ${CONFIG.unitNumber}, waiting for tenant`
  };
  const message = messages[eventType] || `${eventType} at ${CONFIG.address} Unit ${CONFIG.unitNumber}`;
  const body = {
    chatId: CONFIG.chatId,
    technician: CONFIG.techName,
    property: CONFIG.propertyName,
    address: CONFIG.address,
    unit: CONFIG.unitNumber,
    eventType,
    payload,
    timestamp: formatTimestamp(now()),
    message,
    taskId: primaryTaskId
  };
  if (IS_OFFLINE) {
    const queue = loadStatusRetryQueue();
    queue.push(body);
    saveStatusRetryQueue(queue);
    return;
  }
  postStatus(body).catch(() => {
    const queue = loadStatusRetryQueue();
    queue.push(body);
    saveStatusRetryQueue(queue);
  });
}
window.addEventListener('online', () => {
  setConnectivity(false);
  flushStatusRetryQueue();
});

