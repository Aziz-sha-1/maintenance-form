// media.js - Maintenance Form module
// ===== IMAGE UPLOAD COMPRESSION =====
// Keep the camera's native pixel dimensions; reduce JPEG/WebP encoding size only.
async function compressImageForUpload(file) {
  if (!file?.type?.startsWith('image/') || file.size <= CONFIG.imageCompressionThreshold) return file;
  
  // HEIC/HEIF detection - warn and attempt conversion
  const isHeic = file.type === 'image/heic' || file.type === 'image/heif' || 
                 /\.heic$/i.test(file.name) || /\.heif$/i.test(file.name);
  if (isHeic) {
    console.warn('HEIC/HEIF photo detected — conversion to JPEG may not be supported in all browsers');
    // Show user warning (non-blocking)
    try {
      const warningEl = document.getElementById('mediaCameraError') || document.getElementById('loadingProgress');
      if (warningEl && !warningEl.textContent.includes('HEIC')) {
        warningEl.textContent = '⚠️ HEIC photos may not upload — convert to JPEG first';
        setTimeout(() => { if (warningEl.textContent.includes('HEIC')) warningEl.textContent = ''; }, 10000);
      }
    } catch {}
  }
  
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    if (!context) return file;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const qualities = [CONFIG.imageCompressionQuality, 0.8, 0.72, 0.64, 0.56, 0.48, 0.42, 0.36, CONFIG.imageCompressionMinQuality]
      .filter((quality, index, all) => Number.isFinite(quality) && quality >= CONFIG.imageCompressionMinQuality && all.indexOf(quality) === index)
      .sort((a, b) => b - a);
    let bestBlob = null;
    for (const quality of qualities) {
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (!blob) continue;
      if (!bestBlob || blob.size < bestBlob.size) bestBlob = blob;
      if (blob.size <= CONFIG.imageCompressionTarget) {
        bestBlob = blob;
        break;
      }
    }
    if (!bestBlob || bestBlob.size >= file.size) return file;
    const baseName = (file.name || 'photo').replace(/\.[^.]+$/, '');
    return new File([bestBlob], `${baseName}.jpg`, { type: 'image/jpeg', lastModified: file.lastModified || Date.now() });
  } catch (error) {
    console.warn('Image compression skipped; uploading original:', error);
    if (isHeic) {
      console.error('HEIC/HEIF compression failed — original HEIC will be uploaded which may exceed Drive limits');
    }
    return file;
  } finally {
    bitmap?.close?.();
  }
}

// ===== THUMBNAIL =====
function createThumbnail(file, maxSize = 200, quality = 0.7) {
  // Modern, professional video thumbnail with dark backdrop and play icon overlay
  const videoTile = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="140" viewBox="0 0 200 140"><rect width="200" height="140" rx="12" fill="#1e293b"/><circle cx="100" cy="70" r="26" fill="rgba(255,255,255,0.2)"/><path d="M92 56l22 14-22 14V56z" fill="#ffffff"/><text x="100" y="122" text-anchor="middle" font-family="-apple-system, sans-serif" font-size="12" font-weight="600" fill="#94a3b8">VIDEO RECORDING</text></svg>');
  if (file?.type?.startsWith('video/')) return Promise.resolve(videoTile);
  if (file && !file.type?.startsWith('image/')) {
    const label = (file.name || 'FILE').split('.').pop().replace(/[^a-z0-9]/gi, '').slice(0, 8).toUpperCase() || 'FILE';
    return Promise.resolve('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="200" height="140"><rect width="200" height="140" rx="12" fill="#e5e7eb"/><path d="M65 25h48l24 24v66H65z" fill="#fff" stroke="#6b7280" stroke-width="3"/><path d="M113 25v26h24" fill="none" stroke="#6b7280" stroke-width="3"/><text x="100" y="96" text-anchor="middle" font-family="sans-serif" font-size="14" fill="#374151">${label}</text></svg>`));
  }
  return new Promise(resolve => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    const finish = value => { URL.revokeObjectURL(objectUrl); resolve(value); };
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        let { width, height } = img;
        if (width > height) {
          if (width > maxSize) { height = (height * maxSize) / width; width = maxSize; }
        } else if (height > maxSize) { width = (width * maxSize) / height; height = maxSize; }
        canvas.width = Math.max(1, Math.round(width)); canvas.height = Math.max(1, Math.round(height));
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        finish(canvas.toDataURL('image/jpeg', quality));
      } catch (e) { finish(videoTile); }
    };
    img.onerror = () => finish(videoTile);
    img.src = objectUrl;
  });
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error('Could not read file'));
    reader.readAsDataURL(file);
  });
}

function dataUrlToBlob(dataUrl) {
  const [header, body] = String(dataUrl).split(',');
  const mime = (header.match(/data:([^;]+)/) || [])[1] || 'application/octet-stream';
  const bytes = atob(body || '');
  const buffer = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) buffer[i] = bytes.charCodeAt(i);
  return new Blob([buffer], { type: mime });
}

const driveOriginalUrls = new Map();
let previewObjectUrl = null;
let previewGalleryUrls = new Set(); // Track all Object URLs created for gallery/preview
function releasePreviewObjectUrl() {
  if (!previewObjectUrl) return;
  for (const [key, url] of driveOriginalUrls) {
    if (url === previewObjectUrl) driveOriginalUrls.delete(key);
  }
  URL.revokeObjectURL(previewObjectUrl);
  previewObjectUrl = null;
}
function releaseAllPreviewGalleryUrls() {
  // Revoke all tracked preview/gallery Object URLs
  for (const url of previewGalleryUrls) {
    try { URL.revokeObjectURL(url); } catch {}
  }
  previewGalleryUrls.clear();
  // Also clear driveOriginalUrls (they use Object URLs too)
  for (const [key, url] of driveOriginalUrls) {
    try { URL.revokeObjectURL(url); } catch {}
  }
  driveOriginalUrls.clear();
  if (previewObjectUrl) {
    try { URL.revokeObjectURL(previewObjectUrl); } catch {}
    previewObjectUrl = null;
  }
}
let previewMediaGroup = [];   // array of media items for the current field
let previewMediaIndex = 0;    // current position in previewMediaGroup
const imageLike = m => /^image\//i.test(m?.type || '') || /\.(jpe?g|png|gif|webp|bmp|heic|heif)$/i.test(m?.fileName || '');
function mediaDisplayUrl(media) {
  const url = driveOriginalUrls.get(media?.tempId || media?.driveFileId) || media?.thumbDataUrl || media?.dataUrl || (media?.file ? URL.createObjectURL(media.file) : '');
  // Track Object URLs we create for gallery/preview so they can be revoked
  if (url && url.startsWith('blob:')) {
    previewGalleryUrls.add(url);
  }
  return url;
}
async function ensureOriginalMedia(media) {
  const key = media?.tempId || media?.driveFileId;
  if (!media || !key || !media.driveFileId || driveOriginalUrls.has(key)) return;
  const isVideo = (media?.type || '').startsWith('video/') || /\.(mp4|webm|ogg|mov|avi)$/i.test(media?.fileName || '');
  if (!isVideo && !imageLike(media)) return;
  const headers = { 'Content-Type': 'application/json' };
  // Ensure session cookies exist so requireCsrf can validate
  try {
    await exchangeSignedToken();
  } catch (e) {
    console.warn('ensureOriginalMedia: session exchange skipped:', e.message);
  }
  const response = await fetch(CONFIG.mediaDownloadUrl, getProtectedRequestOptions({ method: 'POST', headers, body: JSON.stringify({ driveFileId: media.driveFileId, fileName: media.fileName || 'restored-media' }) }));
  if (!response.ok) throw new Error(`Media download returned HTTP ${response.status}`);
  const blob = await response.blob();
  if (!isVideo && !blob.type.startsWith('image/')) throw new Error(`Drive returned non-image content (${blob.type || 'unknown type'})`);
  if (isVideo && !blob.type.startsWith('video/')) throw new Error(`Drive returned non-video content (${blob.type || 'unknown type'})`);
  driveOriginalUrls.set(key, URL.createObjectURL(blob));
}
async function hydrateRestoredMedia() {
  const all = [unitPhoto, ...tasks.flatMap(t => [...(taskStates[t.id]?.issueMedia || []), ...(taskStates[t.id]?.workMedia || [])])].filter(Boolean);
  await Promise.allSettled(all.map(ensureOriginalMedia));
  renderUnitPhotoPreview();
  tasks.forEach(t => { renderTaskMedia(t.id, 'issue', taskStates[t.id].issueMedia); renderTaskMedia(t.id, 'work', taskStates[t.id].workMedia); });
}
async function openMediaPreview(img) {
  const modal = document.getElementById('mediaPreviewModal');
  const preview = document.getElementById('mediaPreviewImage');
  const previewVideo = document.getElementById('mediaPreviewVideo');
  const counter = document.getElementById('mediaPreviewCounter');
  if (!modal || !preview || !previewVideo || !img?.src) return;
  releasePreviewObjectUrl();

  // Build the media group: all photos/videos in the same field (unit, issue, or work)
  const tempId = img.closest('[data-temp-id]')?.dataset.tempId;
  let media = unitPhoto?.tempId === tempId ? unitPhoto : null;
  let group = null;
  if (!media && tempId) {
    const mediaGrid = img.closest('.media-grid');
    for (const task of Object.values(taskStates)) {
      const found = [...(task.issueMedia || []), ...(task.workMedia || [])].find(item => item.tempId === tempId);
      if (found) {
        media = found;
        group = mediaGrid && typeof mediaGrid.querySelectorAll === 'function'
          ? [...mediaGrid.querySelectorAll('img, video')].map(el => {
            const tid = el.closest('[data-temp-id]')?.dataset.tempId;
            return [...(task.issueMedia || []), ...(task.workMedia || [])].find(m => m.tempId === tid);
          }).filter(Boolean)
          : null;
        break;
      }
    }
  }
  if (!media) return;

  // Detect video type
  const isVideo = (media?.type || '').startsWith('video/') || /\.(mp4|webm|ogg|mov|avi)$/i.test(media?.fileName || '');

  // Unit photo: single-item group
  if (unitPhoto?.tempId === tempId) {
    previewMediaGroup = [unitPhoto];
    previewMediaIndex = 0;
  } else if (group) {
    previewMediaGroup = group;
    previewMediaIndex = group.indexOf(media);
  } else {
    previewMediaGroup = [media];
    previewMediaIndex = 0;
  }

  try { await ensureOriginalMedia(media); }
  catch (error) { console.warn('Could not restore original Drive media:', error); }

  const key = media.tempId || media.driveFileId;
  const mediaUrl = driveOriginalUrls.get(key) || media.dataUrl || (media.file ? URL.createObjectURL(media.file) : (isVideo ? previewVideo.currentSrc || previewVideo.src : preview.currentSrc || preview.src));

  // Show video or image element based on type
  if (isVideo) {
    preview.style.display = 'none';
    previewVideo.style.display = 'block';
    previewVideo.src = mediaUrl;
    previewVideo.load();
    preview.alt = '';
  } else {
    previewVideo.style.display = 'none';
    preview.style.display = 'block';
    preview.src = mediaUrl;
    preview.alt = img.alt ? `${img.alt} enlarged` : 'Enlarged photo preview';
  }
  updatePreviewCounter(counter);
  updatePreviewNav();
  modal.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
}

function updatePreviewCounter(counterEl) {
  if (!counterEl) return;
  counterEl.textContent = previewMediaGroup.length > 1
    ? `${previewMediaIndex + 1} / ${previewMediaGroup.length}`
    : '';
}

function updatePreviewNav() {
  const prev = document.getElementById('mediaPreviewPrev');
  const next = document.getElementById('mediaPreviewNext');
  if (prev) prev.disabled = previewMediaIndex <= 0;
  if (next) next.disabled = previewMediaIndex >= previewMediaGroup.length - 1;
}

function previewPrev() {
  if (previewMediaIndex <= 0 || previewMediaGroup.length === 0) return;
  previewMediaIndex--;
  showPreviewMedia(previewMediaIndex);
}

function previewNext() {
  if (previewMediaIndex >= previewMediaGroup.length - 1 || previewMediaGroup.length === 0) return;
  previewMediaIndex++;
  showPreviewMedia(previewMediaIndex);
}

function showPreviewMedia(index) {
  const media = previewMediaGroup[index];
  if (!media) return;
  const preview = document.getElementById('mediaPreviewImage');
  const previewVideo = document.getElementById('mediaPreviewVideo');
  const counter = document.getElementById('mediaPreviewCounter');
  const key = media.tempId || media.driveFileId;
  const isVideo = (media?.type || '').startsWith('video/') || /\.(mp4|webm|ogg|mov|avi)$/i.test(media?.fileName || '');

  // Pause any playing video before switching
  if (previewVideo) { previewVideo.pause(); previewVideo.src = ''; previewVideo.style.display = 'none'; }
  preview.style.display = 'none';

  if (isVideo) {
    previewVideo.style.display = 'block';
    previewVideo.src = driveOriginalUrls.get(key) || media.dataUrl || (media.file ? URL.createObjectURL(media.file) : '');
    previewVideo.load();
    preview.alt = '';
  } else {
    preview.style.display = 'block';
    preview.src = driveOriginalUrls.get(key) || media.dataUrl || (media.file ? URL.createObjectURL(media.file) : '');
    preview.alt = 'Enlarged photo preview';
  }
  updatePreviewCounter(counter);
  updatePreviewNav();
}

async function openFileInput(inputId) {
  const input = document.getElementById(inputId);
  if (!input) return;
  // Keep camera capture and gallery selection separate. On phones, capture
  // must be present without `multiple`, which commonly opens the picker.
  input.value = '';
  input.click();
}

function closeMediaPreview() {
  const modal = document.getElementById('mediaPreviewModal');
  const preview = document.getElementById('mediaPreviewImage');
  const previewVideo = document.getElementById('mediaPreviewVideo');
  if (!modal || !preview || !previewVideo) return;
  modal.classList.add('hidden');
  preview.removeAttribute('src');
  preview.style.display = 'none';
  previewVideo.pause();
  previewVideo.removeAttribute('src');
  previewVideo.style.display = 'none';
  releaseAllPreviewGalleryUrls();
  document.body.style.overflow = '';
}

function deleteCurrentPreviewMedia() {
  if (!previewMediaGroup || previewMediaIndex < 0 || previewMediaIndex >= previewMediaGroup.length) return;
  const media = previewMediaGroup[previewMediaIndex];
  if (!media) return;

  // Find where this media lives (unitPhoto or taskStates)
  if (unitPhoto && unitPhoto.tempId === media.tempId) {
    deleteUnitPhoto();
    closeMediaPreview();
    return;
  }

  for (const [taskId, ts] of Object.entries(taskStates)) {
    for (const type of ['issue', 'work']) {
      const arr = type === 'issue' ? ts.issueMedia : ts.workMedia;
      const idx = arr.findIndex(m => m.tempId === media.tempId);
      if (idx !== -1) {
        deleteTaskMedia(taskId, type, media.tempId);
        closeMediaPreview();
        return;
      }
    }
  }
  closeMediaPreview();
}

if (window.addEventListener) {
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape') closeMediaPreview();
  });
}

// ===== UNIT PHOTO =====
let cameraStream = null;

async function openCameraCapture() {
  const modal = document.getElementById('cameraModal');
  const error = document.getElementById('cameraError');
  error.textContent = '';
  if (!navigator.mediaDevices?.getUserMedia) {
    error.textContent = t('Camera capture is unavailable in this browser. Open the form over HTTPS on the phone.');
    modal.classList.remove('hidden');
    return;
  }
  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    const video = document.getElementById('cameraPreview');
    video.srcObject = cameraStream;
    modal.classList.remove('hidden');
    await video.play();
  } catch (e) {
    error.textContent = t('Camera permission is required for the unit number photo.');
    modal.classList.remove('hidden');
  }
}

function closeCameraCapture() {
  if (cameraStream) cameraStream.getTracks().forEach(track => track.stop());
  cameraStream = null;
  document.getElementById('cameraPreview').srcObject = null;
  document.getElementById('cameraModal').classList.add('hidden');
}

async function captureUnitPhoto() {
  const video = document.getElementById('cameraPreview');
  if (!cameraStream || !video.videoWidth) return;
  const canvas = document.getElementById('cameraCanvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9));
  if (!blob) return;
  const cameraFile = new File([blob], `unit-${Date.now()}.jpg`, { type: 'image/jpeg' });
  const file = await compressImageForUpload(cameraFile);
  closeCameraCapture();
  const thumbDataUrl = await createThumbnail(file, CONFIG.thumbMaxSize, CONFIG.thumbQuality);
  const dataUrl = await fileToDataUrl(file);
  const tempId = 'unit-' + Date.now();
  unitPhoto = { file, dataUrl, thumbDataUrl, syncStatus: 'pending', tempId };
  queueUpload(file, null, 'unit', { tempId, fileName: file.name, fileType: file.type, dataUrl });
  renderUnitPhotoPreview();
  document.getElementById('unitPhotoText').textContent = t('Unit photo captured ✓');
  document.getElementById('unitPhotoUpload').classList.add('has-media');
  document.getElementById('unitPhotoHint').textContent = t('Unit photo captured — task timers enabled');

  // Auto-create Trip 1 access log and START TIMER immediately
  if (!tripAccess.length) {
    const now = new Date().toISOString();
    tripAccess.push({
      tripNumber: 1,
      waitStart: now,        // Timer starts NOW with unit photo
      entryTime: null,
      waitMinutes: 0,
      tenantStatus: null,
      taskTitle: tasks[0]?.title || ''
    });
    activeWaitTripIndex = 0;
    startWaitTimer(0);
    document.getElementById('accessLogCard').style.display = 'block';
    renderAccessLog();
    scheduleSaveState();
    sendStatus('awaiting_access', { address: CONFIG.address, unit: CONFIG.unitNumber, tripNumber: 1 });
  }

  sendStatus('unit_photo', { address: CONFIG.address, unit: CONFIG.unitNumber });
  renderTasks();
  checkSubmitReady();
  await saveState();
}

function renderUnitPhotoPreview() {
  const container = document.getElementById('unitPhotoPreview');
  if (!unitPhoto) { container.innerHTML = ''; return; }
  container.innerHTML = `
    <div class="media-item" data-temp-id="${unitPhoto.tempId}">
      <img src="${mediaDisplayUrl(unitPhoto)}" alt="Unit photo" onclick="openMediaPreview(this)">
      <div class="sync-status ${unitPhoto.syncStatus || 'pending'}">${unitPhoto.driveFileId ? '✓' : '⏳'}</div>
      <button class="delete-btn" onclick="deleteUnitPhoto()">×</button>
    </div>
  `;
}

async function deleteUnitPhoto() {
  if (!unitPhoto) return;
  removeQueuedUpload(unitPhoto.tempId);
  if (unitPhoto.driveFileId) {
    try {
      // Ensure session cookies exist so requireCsrf can validate
      try {
        await exchangeSignedToken();
      } catch (e) {
        console.warn('deleteUnitPhoto: session exchange skipped:', e.message);
      }
      await fetch(CONFIG.deleteUrl, getProtectedRequestOptions({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ driveFileId: unitPhoto.driveFileId })
      }));
    } catch (e) { console.warn('Delete from Drive failed:', e); }
  }
  unitPhoto = null;
  document.getElementById('unitPhotoPreview').innerHTML = '';
  document.getElementById('unitPhotoText').textContent = t('Tap to take unit number photo');
  document.getElementById('unitPhotoUpload').classList.remove('has-media');
  document.getElementById('unitPhotoHint').textContent = t('All task timers locked until unit photo is captured and access gained');
  renderTasks();
  checkSubmitReady();
  await saveState();
}

// ===== MEDIA CAMERA (Issue/Work photos - multiple per session) =====
let mediaCameraStream = null;
let mediaCameraTarget = null; // { taskId, type: 'issue'|'work' }
let mediaCameraSessionPhotos = []; // Array of { file, dataUrl, thumbDataUrl, tempId, type, taskId } for current session

async function openMediaCamera(taskId, type) {
  mediaCameraTarget = { taskId, type };
  mediaCameraSessionPhotos = []; // Reset session photos
  const modal = document.getElementById('mediaCameraModal');
  const title = document.getElementById('mediaCameraModalTitle');
  const error = document.getElementById('mediaCameraError');
  error.textContent = '';
  title.textContent = type === 'issue' ? t('Take Before Photos') : t('Take Work Photos');
  document.getElementById('mediaCameraCount').textContent = t('0 photos');
  if (!navigator.mediaDevices?.getUserMedia) {
    error.textContent = t('Camera capture is unavailable in this browser. Open the form over HTTPS on the phone.');
    modal.classList.remove('hidden');
    return;
  }
  try {
    mediaCameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    const video = document.getElementById('mediaCameraPreview');
    video.srcObject = mediaCameraStream;
    document.getElementById('mediaCameraModal').classList.remove('hidden');
    await video.play();
  } catch (e) {
    error.textContent = t('Camera permission is required.');
    document.getElementById('mediaCameraModal').classList.remove('hidden');
  }
}

function closeMediaCamera() {
  // Cancel - delete all session photos and close
  cancelMediaCamera();
}

function cancelMediaCamera() {
  // Delete all session photos from task state and queue
  mediaCameraSessionPhotos.forEach(photo => {
    const { taskId, type, tempId } = photo;
    const ts = taskStates[taskId];
    if (type === 'issue') {
      const idx = ts.issueMedia.findIndex(m => m.tempId === photo.tempId);
      if (idx >= 0) {
        removeQueuedUpload(ts.issueMedia[idx].tempId);
        ts.issueMedia.splice(idx, 1);
      }
    } else if (type === 'work') {
      const idx = ts.workMedia.findIndex(m => m.tempId === photo.tempId);
      if (idx >= 0) {
        removeQueuedUpload(ts.workMedia[idx].tempId);
        ts.workMedia.splice(idx, 1);
      }
    }
    renderTaskMedia(photo.taskId, type, type === 'issue' ? taskStates[photo.taskId].issueMedia : taskStates[photo.taskId].workMedia);
  });
  mediaCameraSessionPhotos = [];
  closeMediaCameraKeepPhotos();
}

function closeMediaCameraKeepPhotos() {
  // Close camera but keep photos in task state
  if (mediaCameraStream) mediaCameraStream.getTracks().forEach(track => track.stop());
  mediaCameraStream = null;
  document.getElementById('mediaCameraPreview').srcObject = null;
  document.getElementById('mediaCameraModal').classList.add('hidden');
  mediaCameraTarget = null;
  mediaCameraSessionPhotos = [];
}

function deleteLastMediaPhoto() {
  if (mediaCameraSessionPhotos.length === 0) return;
  const lastPhoto = mediaCameraSessionPhotos.pop();
  const { taskId, type, tempId } = lastPhoto;
  const ts = taskStates[taskId];
  if (type === 'issue') {
    const idx = ts.issueMedia.findIndex(m => m.tempId === tempId);
    if (idx >= 0) {
      removeQueuedUpload(ts.issueMedia[idx].tempId);
      ts.issueMedia.splice(idx, 1);
    }
  } else if (type === 'work') {
    const idx = ts.workMedia.findIndex(m => m.tempId === tempId);
    if (idx >= 0) {
      removeQueuedUpload(ts.workMedia[idx].tempId);
      ts.workMedia.splice(idx, 1);
    }
  }
  renderTaskMedia(lastPhoto.taskId, type, type === 'issue' ? taskStates[lastPhoto.taskId].issueMedia : taskStates[lastPhoto.taskId].workMedia);
  document.getElementById('mediaCameraCount').textContent = mediaCameraSessionPhotos.length + ' photos';
  checkSubmitReady();
  saveState();
}

async function captureMediaPhoto() {
  if (!mediaCameraTarget) {
    console.error('No active camera target — cannot capture photo');
    return;
  }
  const video = document.getElementById('mediaCameraPreview');
  if (!mediaCameraStream || !video.videoWidth) return;
  const canvas = document.getElementById('mediaCameraCanvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  // Flash animation on capture
  const flash = document.getElementById('mediaCameraFlash');
  flash.classList.add('flash');
  setTimeout(() => flash.classList.remove('flash'), 200);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9));
  if (!blob) return;
  const cameraFile = new File([blob], `media-${Date.now()}.jpg`, { type: 'image/jpeg' });
  const file = await compressImageForUpload(cameraFile);
  const thumbDataUrl = await createThumbnail(file, CONFIG.thumbMaxSize, CONFIG.thumbQuality);
  const dataUrl = await fileToDataUrl(file);
  const tempId = 'media-' + Date.now();
  const { taskId, type } = mediaCameraTarget;
  const photoData = { file, dataUrl, thumbDataUrl, tempId, type, taskId };
  mediaCameraSessionPhotos.push(photoData);
  if (type === 'issue') {
    const ts = taskStates[taskId];
    ts.issueMedia.push({ file, dataUrl, thumbDataUrl, syncStatus: 'pending', tempId, fileName: file.name, fileType: file.type });
    queueUpload(file, taskId, 'issue', { tempId, fileName: file.name, fileType: file.type, dataUrl });
    renderTaskMedia(taskId, 'issue', ts.issueMedia);
  } else if (type === 'work') {
    const ts = taskStates[taskId];
    ts.workMedia.push({ file, dataUrl, thumbDataUrl, syncStatus: 'pending', tempId, fileName: file.name, fileType: file.type });
    queueUpload(file, taskId, 'work', { tempId, fileName: file.name, fileType: file.type, dataUrl });
    renderTaskMedia(taskId, 'work', ts.workMedia);
  }
  document.getElementById('mediaCameraCount').textContent = mediaCameraSessionPhotos.length + ' photos';
  checkSubmitReady();
  await saveState();
}

// ===== ACCESS =====
