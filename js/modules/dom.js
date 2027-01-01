// dom.js - Maintenance Form module
// ===== ACCESS LOG (per-trip wait timer) =====
let accessWaitTimer = null;
let activeWaitTripIndex = null;

function renderAccessLog() {
  const container = document.getElementById('accessLogContainer');
  if (!tripAccess.length) {
    container.innerHTML = '<p style="color:#6b7280;font-size:13px">No trips recorded. Capture unit photo to start Trip 1.</p>';
    return;
  }
  container.innerHTML = tripAccess.map((trip, idx) => `
    <div class="trip-access" data-idx="${idx}" style="border:1px solid #e5e7eb;border-radius:8px;padding:12px;margin-bottom:12px;background:#fafafa">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
        <strong>Trip ${trip.tripNumber}</strong>
      </div>
      ${renderTripAccessRow(trip, idx)}
    </div>
    `).join('');
}

function renderTripAccessRow(trip, idx) {
  const isWaiting = trip.waitStart && !trip.entryTime && !trip.tenantStatus;
  const hasEntry = !!trip.entryTime;
  const hasOutcome = !!trip.tenantStatus;

  if (isWaiting && idx === activeWaitTripIndex) {
    startWaitTimer(idx);
  }

  // Waiting - counter running, show all 4 options
  if (isWaiting) {
    const waitDisplay = `<span style="color:#f59e0b;font-weight:600">⏱ Waiting… <span id="waitTimer-${idx}">${formatWaitDuration(trip.waitStart)}</span></span>`;
    return `
      <div class="field">
        <label>${t('Waiting since')}</label>
        <input type="hidden" id="waitStart-${idx}" value="${formatDateTimeLocal(trip.waitStart)}" onchange="updateWaitStart(${idx}, this.value)">
        <div style="font-weight:500;color:#1a1a2e">${formatTimeOfDay(trip.waitStart)}</div>
      </div>
      <div style="display:flex;gap:8px;align-items:center;margin-top:8px;flex-wrap:wrap">
        ${waitDisplay}
        <button class="btn primary" onclick="gotAccess(${idx})">${t('Got Access')}</button>
        <button class="btn secondary" onclick="noAccessOutcome(${idx}, 'no_answer')">${t('No Answer')}</button>
        <button class="btn secondary" onclick="noAccessOutcome(${idx}, 'refused')">${t('Refused Access')}</button>
        <button class="btn secondary" onclick="noAccessOutcome(${idx}, 'rescheduled')">${t('Ask to Reschedule')}</button>
      </div>
    `;
  }

  // Not started (shouldn't happen with auto-start, but fallback)
  if (!trip.waitStart && !hasEntry && !hasOutcome) {
    return `
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <span style="color:#6b7280">${t('Access not recorded')}</span>
        <button class="btn primary" onclick="startAccessTimer(${idx})">${t('Start Timer')}</button>
      </div>
    `;
  }

  // Got access - show entry details + tenant status (answered/not_home only)
  if (hasEntry && !hasOutcome) {
    const statusOptions = ['answered','not_home'].map(s => `<option value="${s}" ${trip.tenantStatus===s?'selected':''}>${s.replace('_',' ')}</option>`).join('');
    return `
      <div class="field">
        <label>${t('Entry Time')}</label>
        <input type="hidden" id="entryTime-${idx}" value="${formatDateTimeLocal(trip.entryTime)}" onchange="updateEntryTime(${idx}, this.value)">
        <div style="font-weight:500;color:#1a1a2e">${formatTimeOfDay(trip.entryTime)}</div>
      </div>
      <div class="field">
        <label>${t('Wait Time')}</label>
        <input type="hidden" id="waitMinutes-${idx}" value="${trip.waitMinutes || 0}" onchange="updateWaitMinutes(${idx}, this.value)">
        <div style="font-weight:500;color:#1a1a2e">${trip.waitMinutes || 0} min</div>
      </div>
      <div class="field">
        <label>${t('Tenant Status')}</label>
        <select id="status-${idx}" onchange="updateTenantStatus(${idx}, this.value)">${statusOptions}</select>
      </div>
    `;
  }

  // No access outcome (no_answer/refused/rescheduled) - show outcome with wait time
  if (hasOutcome && !hasEntry) {
    const labels = { no_answer: t('No Answer'), refused: t('Tenant Refused'), rescheduled: t('Rescheduled') };
    const outcomeLabel = labels[trip.tenantStatus] || trip.tenantStatus;
    const waitText = trip.waitMinutes > 0 ? ` (waited ${trip.waitMinutes} min)` : '';
    return `
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <span style="color:#991b1b;font-weight:600">${outcomeLabel}${waitText}</span>
      </div>
    `;
  }

  // Completed with access + status
  return `
    <div class="field">
      <label>${t('Entry Time')}</label>
      <input type="datetime-local" id="entryTime-${idx}" value="${formatDateTimeLocal(trip.entryTime)}" onchange="updateEntryTime(${idx}, this.value)">
    </div>
    <div class="field">
      <label>${t('Wait Time (minutes)')}</label>
      <input type="number" id="waitMinutes-${idx}" value="${trip.waitMinutes || 0}" min="0" onchange="updateWaitMinutes(${idx}, this.value)" style="width:80px">
    </div>
    <div class="field">
      <label>${t('Tenant Status')}</label>
      <select id="status-${idx}" onchange="updateTenantStatus(${idx}, this.value)">
        <option value="answered" ${trip.tenantStatus==='answered'?'selected':''}>${t('Answered')}</option>
        <option value="not_home" ${trip.tenantStatus==='not_home'?'selected':''}>${t('Not Home')}</option>
      </select>
    </div>
  `;
}

function startAccessTimer(idx) {
  // Fallback if timer wasn't auto-started
  const now = new Date().toISOString();
  tripAccess[idx].waitStart = now;
  tripAccess[idx].entryTime = null;
  tripAccess[idx].waitMinutes = 0;
  tripAccess[idx].tenantStatus = null;
  activeWaitTripIndex = idx;
  startWaitTimer(idx);
  renderAccessLog();
  scheduleSaveState();
  sendStatus('awaiting_access', { address: CONFIG.address, unit: CONFIG.unitNumber, tripNumber: tripAccess[idx].tripNumber });
}

function showNoAccessOptions(idx) {
  const choice = confirm(t('No access gained?') + '\n\n' + t('OK = No Answer (waited 5+ min)') + '\n' + t('Cancel = Tenant Refused'));
  const status = choice ? 'no_answer' : 'refused';
  noAccessOutcome(idx, status);
}

function noAccessOutcome(idx, status) {
  tripAccess[idx].tenantStatus = status;
  tripAccess[idx].entryTime = null;
  tripAccess[idx].waitMinutes = 0;
  activeWaitTripIndex = null;
  if (accessWaitTimer) { clearInterval(accessWaitTimer); accessWaitTimer = null; }
  renderAccessLog();
  scheduleSaveState();
  checkSubmitReady();
  sendStatus('access_denied', { address: CONFIG.address, unit: CONFIG.unitNumber, tripNumber: tripAccess[idx].tripNumber, reason: status });
}

function gotAccess(idx) {
  const now = new Date();
  // If no waitStart (immediate access), waitMinutes = 0
  if (tripAccess[idx].waitStart) {
    const waitStart = new Date(tripAccess[idx].waitStart);
    const waitMs = now - waitStart;
    tripAccess[idx].waitMinutes = Math.max(0, Math.round(waitMs / 60000));
  } else {
    tripAccess[idx].waitMinutes = 0;
    tripAccess[idx].waitStart = now.toISOString();
  }
  tripAccess[idx].entryTime = now.toISOString();
  tripAccess[idx].tenantStatus = 'answered'; // Default to answered when access gained
  activeWaitTripIndex = null;
  if (accessWaitTimer) { clearInterval(accessWaitTimer); accessWaitTimer = null; }
  renderAccessLog();
  checkSubmitReady();
  scheduleSaveState();
  sendStatus('access_gained', { address: CONFIG.address, unit: CONFIG.unitNumber, tripNumber: tripAccess[idx].tripNumber, waitMinutes: tripAccess[idx].waitMinutes });
  // Enable task timers now that access is gained
  checkTaskTimersEnabled();
}

function formatWaitDuration(iso) {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  const secs = Math.floor((diff % 60000) / 1000);
  if (mins === 0) return `${secs} sec`;
  if (secs === 0) return `${mins} min`;
  return `${mins} min ${secs} sec`;
}

function formatDuration(ms) {
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins} min ${secs} sec`;
}

function startWaitTimer(idx) {
  if (accessWaitTimer) clearInterval(accessWaitTimer);
  accessWaitTimer = setInterval(() => {
    const el = document.getElementById(`waitTimer-${idx}`);
    if (el && tripAccess[idx] && tripAccess[idx].waitStart && !tripAccess[idx].entryTime) {
      el.textContent = formatWaitDuration(tripAccess[idx].waitStart);
    } else {
      clearInterval(accessWaitTimer);
      accessWaitTimer = null;
    }
  }, 1000);
}

function updateWaitStart(idx, val) {
  tripAccess[idx].waitStart = new Date(val).toISOString();
  if (tripAccess[idx].entryTime) {
    const diff = new Date(tripAccess[idx].entryTime) - new Date(tripAccess[idx].waitStart);
    tripAccess[idx].waitMinutes = Math.max(0, Math.round(diff / 60000));
  }
  scheduleSaveState();
}

function updateEntryTime(idx, val) {
  tripAccess[idx].entryTime = new Date(val).toISOString();
  if (tripAccess[idx].waitStart) {
    const diff = new Date(tripAccess[idx].entryTime) - new Date(tripAccess[idx].waitStart);
    tripAccess[idx].waitMinutes = Math.max(0, Math.round(diff / 60000));
    const waitEl = document.getElementById(`waitMinutes-${idx}`);
    if (waitEl) waitEl.value = tripAccess[idx].waitMinutes;
  }
  scheduleSaveState();
}

function updateWaitMinutes(idx, val) {
  tripAccess[idx].waitMinutes = parseInt(val) || 0;
  scheduleSaveState();
}



function updateTenantStatus(idx, val) {
  tripAccess[idx].tenantStatus = val;
  scheduleSaveState();
  checkSubmitReady();
}

function addTripAccess() {
  const nextTrip = (tripAccess.length > 0 ? Math.max(...tripAccess.map(t => t.tripNumber)) : 0) + 1;
  const now = new Date().toISOString();
  tripAccess.push({
    tripNumber: nextTrip,
    waitStart: now,        // Timer starts immediately
    entryTime: null,
    waitMinutes: 0,
    tenantStatus: null,
    taskTitle: tasks[0]?.title || ''
  });
  const newIdx = tripAccess.length - 1;
  activeWaitTripIndex = newIdx;
  startWaitTimer(newIdx);
  document.getElementById('accessLogCard').style.display = 'block';
  renderAccessLog();
  scheduleSaveState();
  sendStatus('awaiting_access', { address: CONFIG.address, unit: CONFIG.unitNumber, tripNumber: nextTrip });
}



function checkTripAccessReady() {
  if (!tripAccess || !tripAccess.length) return true; // back-compat for tests/legacy state
  return tripAccess.every(t => (t.entryTime && t.tenantStatus) || (t.tenantStatus && !t.entryTime));
}

function checkTaskTimersEnabled() {
  // Timers enabled only if: unit photo exists AND at least one trip has access gained
  const hasAccess = tripAccess.some(t => t.entryTime);
  renderTasks(); // Re-render to update timer button states
  checkSubmitReady();
}

function formatDateTimeLocal(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = n => n.toString().padStart(2,'0');
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatTimeOfDay(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});
}

// ===== TASKS ====
function renderTasks() {
  const container = document.getElementById('tasksContainer');
  const unitPhotoReady = !!unitPhoto;
  // Back-compat: if tripAccess not initialized or empty, assume access granted
  const hasAccess = (typeof tripAccess !== 'undefined' && tripAccess.length)
    ? tripAccess.some(t => t.entryTime)
    : true; // At least one trip with access granted
  container.innerHTML = tasks.map((task, i) => {
    const ts = taskStates && taskStates[task.id] ? taskStates[task.id] : {};
    return `
    <div class="collapsible" id="task-section-${task.id}">
      <div class="collapsible-header" onclick="toggleSection('task-section-${task.id}')">
        <div class="collapsible-title">
          <span class="task-badge">${i+1}</span>
          ${escapeHtml(task.title)}
          <span class="trade-badge">${escapeHtml(task.trade)}</span>
        </div>
        <div class="status-badge" id="taskStatusBadge-${task.id}"></div>
        <svg class="collapsible-chevron" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="6 9 12 15 18 9"></polyline>
        </svg>
      </div>
      <div class="collapsible-content">
        <!-- ISSUE SECTION -->
        <div class="collapsible" id="issue-section-${task.id}">
          <div class="collapsible-header" onclick="toggleSection('issue-section-${task.id}')">
            <div class="collapsible-title">🔍 ${t('Issue / Problem')} <span class="required-badge">*</span></div>
            <div class="status-badge" id="issueStatusBadge-${task.id}"></div>
            <svg class="collapsible-chevron" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </div>
          <div class="collapsible-content">
            <div class="field">
              <label>${t('Issue Description')} <span class="required-badge">*</span></label>
              <textarea id="issueDesc-${task.id}" placeholder="${t('Describe the problem found...')}" readonly>${escapeHtml(currentLang === 'es' && taskTranslationCache.get(task.id)?.issueDescEs ? taskTranslationCache.get(task.id).issueDescEs : ts.issueDesc || '')}</textarea>
            </div>
            <div class="field">
              <label>${t('Before Photos')} ${t('(Reference)')} <span style="font-weight:normal;color:#6b7280;"> — Pre-loaded for reference</span></label>
              <div class="media-grid" id="issuePreview-${task.id}"></div>
              <div class="media-count" id="issueCount-${task.id}">${t('0 files')}</div>
            </div>
            <div class="field">
              <label>${t('Technician Instructions')}</label>
              <textarea id="techActions-${task.id}" placeholder="${t('Instructions for what to do...')}" readonly>${escapeHtml(currentLang === 'es' && taskTranslationCache.get(task.id)?.technicianActionsEs ? taskTranslationCache.get(task.id).technicianActionsEs : ts.technicianActions || '')}</textarea>
            </div>
            </div>
          </div>
        </div>

        <!-- WORK SECTION -->
        <div class="collapsible" id="work-section-${task.id}">
          <div class="collapsible-header" onclick="toggleSection('work-section-${task.id}')">
            <div class="collapsible-title">🛠️ ${t('Work Performed')}</div>
            <div class="status-badge" id="workStatusBadge-${task.id}"></div>
            <svg class="collapsible-chevron" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </div>
          <div class="collapsible-content">
            <div class="timer ${!unitPhotoReady || !hasAccess ? 'locked' : ''}" id="timer-container-${task.id}">
              <span class="timer-display" id="timer-${task.id}">00:00</span>
              <button class="timer-btn start" id="btn-start-${task.id}" onclick="startTimer('${task.id}')" ${!unitPhotoReady || !hasAccess ? 'disabled' : ''}>${t('Start')}</button>
              <button class="timer-btn stop" id="btn-stop-${task.id}" onclick="stopTimer('${task.id}')">${t('Stop')}</button>
              <span class="active-task-indicator" id="active-indicator-${task.id}">● ACTIVE</span>
            </div>
            <div class="field">
              <label>${t('Before Photos')} ${t('(Your Photos)')} <span class="required-badge">*</span></label>
               <div class="photo-upload" id="issueUpload-${task.id}" ${!unitPhotoReady ? 'class="photo-upload"' : ''}>
                <div class="upload-text">${t('Add before photos/videos')}</div>
                <div class="btn-row" style="justify-content:center;margin-top:8px">
                  <button class="btn secondary" type="button" onclick="openMediaCamera('${task.id}', 'issue')">📷 ${t('Take photo (multi)')}</button>
                  <button class="btn secondary" type="button" onclick="document.getElementById('issueFileInput-${task.id}').click()">${t('Choose files')}</button>
                </div>
                <input type="file" id="issueCameraInput-${task.id}" accept="image/*" capture="environment" style="display:none" onchange="handleIssueMedia(this, '${task.id}')">
                <input type="file" id="issueFileInput-${task.id}" multiple style="display:none" onchange="handleIssueMedia(this, '${task.id}')">
              </div>
              <div class="media-grid" id="issueUserPreview-${task.id}"></div>
              <div class="media-count" id="issueUserCount-${task.id}">${t('0 files')}</div>
            </div>

            <div class="field">
              <label>${t('Materials Used')}</label>
              <div class="voice-wrap">
                <div class="voice-row">
                  <button type="button" class="voice-btn" onclick="VoiceInput.startListening(this, 'materials-${task.id}')" title="Voice input" aria-label="Voice input">🎤</button>
                </div>
                <textarea id="materials-${task.id}" placeholder="${t('List materials, parts, supplies used... (optional)')}" oninput="updateTaskField('${task.id}', 'materials', this.value)"></textarea>
              </div>
            </div>
            <div class="field">
              <label>${t('After Photos')} / ${t('Videos')} <span class="required-badge">*</span></label>
              <div class="photo-upload" id="workUpload-${task.id}">
                <div class="upload-text">${t('Add after photos/videos')}</div>
                <div class="btn-row" style="justify-content:center;margin-top:8px">
                  <button class="btn secondary" type="button" onclick="openMediaCamera('${task.id}', 'work')">📷 ${t('Take photo (multi)')}</button>
                  <button class="btn secondary" type="button" onclick="document.getElementById('workFileInput-${task.id}').click()">${t('Choose files')}</button>
                </div>
                <input type="file" id="workCameraInput-${task.id}" accept="image/*" capture="environment" style="display:none" onchange="handleWorkMedia(this, '${task.id}')">
                <input type="file" id="workFileInput-${task.id}" multiple style="display:none" onchange="handleWorkMedia(this, '${task.id}')">
              </div>
              <div class="media-grid" id="workPreview-${task.id}"></div>
              <div class="media-count" id="workCount-${task.id}">${t('0 files')}</div>
            </div>
            <div class="field">
              <label>${t('Work Notes')} <span class="required-badge">*</span></label>
              <div class="voice-wrap">
                <div class="voice-row">
                  <button type="button" class="voice-btn" onclick="VoiceInput.startListening(this, 'notes-${task.id}')" title="Voice input" aria-label="Voice input">🎤</button>
                </div>
                <textarea id="notes-${task.id}" placeholder="${t('Describe what was done...')}" oninput="updateTaskField('${task.id}', 'notes', this.value)"></textarea>
              </div>
            </div>
            <div class="field">
              <label>${t('Supply Runs')}</label>
              <div id="supplyRuns-${task.id}"></div>
              <button class="btn secondary" onclick="addTaskSupplyRun('${task.id}')" style="width:auto;margin-top:8px">${t('+ Supply Run')}</button>
            </div>
            <div class="field">
              <label>${t('Status')} <span class="required-badge">*</span></label>
              <select id="status-${task.id}" onchange="updateTaskStatus('${task.id}', this.value)">
                <option value="">${t('Select status')}</option>
                <option value="completed">${t('COMPLETED')}</option>
                <option value="partial">${t('PARTIAL')}</option>
                <option value="blocked">${t('BLOCKED / Cannot Complete')}</option>
                <option value="not_needed">${t('NOT NEEDED')}</option>
              </select>
            </div>
          </div>
        </div>
      </div>
    </div>
    `;
  }).join('');

  // Restore task state
  tasks.forEach(task => {
    const ts = taskStates && taskStates[task.id] ? taskStates[task.id] : {};
    const issueDescEl = document.getElementById(`issueDesc-${task.id}`);
    const issueDescVal = currentLang === 'es' && taskTranslationCache.get(task.id)?.issueDescEs ? taskTranslationCache.get(task.id).issueDescEs : ts.issueDesc || '';
    if (issueDescEl && issueDescVal) issueDescEl.value = issueDescVal;
    const techActionsEl = document.getElementById(`techActions-${task.id}`);
    const techActionsVal = currentLang === 'es' && taskTranslationCache.get(task.id)?.technicianActionsEs ? taskTranslationCache.get(task.id).technicianActionsEs : ts.technicianActions || '';
    if (techActionsEl && techActionsVal) techActionsEl.value = techActionsVal;
    const materialsEl = document.getElementById(`materials-${task.id}`);
    if (materialsEl && ts.materials) materialsEl.value = ts.materials;
    const notesEl = document.getElementById(`notes-${task.id}`);
    if (notesEl && ts.notes) notesEl.value = ts.notes;
    if (ts.timer.elapsed) updateTimerDisplay(task.id, ts.timer.elapsed);
    const statusEl = document.getElementById(`status-${task.id}`);
    if (statusEl && ts.status) statusEl.value = ts.status;
    const taskBadgeEl = document.getElementById(`taskStatusBadge-${task.id}`);
    if (taskBadgeEl) {
      if (ts.status) {
        let badgeLabel = ts.status.charAt(0).toUpperCase() + ts.status.slice(1);
        if (currentLang === 'es') badgeLabel = STATUS_LABELS_ES[ts.status] || badgeLabel;
        taskBadgeEl.textContent = badgeLabel;
        taskBadgeEl.className = `status-badge ${ts.status}`;
      } else {
        taskBadgeEl.textContent = currentLang === 'es' ? STATUS_LABELS_ES['Not set'] : 'Not set';
        taskBadgeEl.className = 'status-badge empty';
      }
    }
    renderTaskMedia(task.id, 'issue', ts.issueMedia);
    renderTaskMedia(task.id, 'work', ts.workMedia);
    renderTaskSupplyRuns(task.id);
    checkTaskReady(task.id);
    // Open first task by default
    if (task.id === tasks[0].id) toggleSection(`task-section-${task.id}`, true);
  });
  checkSubmitReady();
}

function toggleSection(id, forceOpen = null) {
  const el = document.getElementById(id);
  if (!el) return;
  const isOpen = el.classList.contains('open');
  const shouldOpen = forceOpen !== null ? forceOpen : !isOpen;
  if (shouldOpen) el.classList.add('open');
  else el.classList.remove('open');
}

async function updateTaskField(taskId, field, value) {
  taskStates[taskId][field] = value;
  scheduleSaveState();
}

function updateTaskStatus(taskId, value) {
  taskStates[taskId].status = value;
  let label = value ? value.charAt(0).toUpperCase() + value.slice(1) : 'Not set';
  if (currentLang === 'es') label = STATUS_LABELS_ES[value] || label;
  const cls = value ? `status-badge ${value}` : 'status-badge empty';
  [document.getElementById(`issueStatusBadge-${taskId}`), document.getElementById(`workStatusBadge-${taskId}`), document.getElementById(`taskStatusBadge-${taskId}`)].forEach(badge => {
    if (badge) { badge.textContent = label; badge.className = cls; }
  });
  scheduleSaveState();
  checkTaskReady(taskId);
  checkSubmitReady();
}

// ===== TASK MEDIA =====
async function handleIssueMedia(input, taskId) {
  const files = Array.from(input.files);
  Promise.all(files.map(async originalFile => {
    const file = await compressImageForUpload(originalFile);
    const tempId = `issue-${taskId}-${Date.now()}-${Math.random()}`;
    const thumbDataUrl = await createThumbnail(file, CONFIG.thumbMaxSize, CONFIG.thumbQuality);
    const dataUrl = await fileToDataUrl(file);
    taskStates[taskId].issueMedia.push({ file, dataUrl, tempId, thumbDataUrl, fileName: file.name, fileType: file.type, syncStatus: 'pending' });
    queueUpload(file, taskId, 'issue', { tempId, fileName: file.name, fileType: file.type, dataUrl });
  })).then(async () => {
    renderTaskMedia(taskId, 'issue', taskStates[taskId].issueMedia);
    input.value = '';
    checkTaskReady(taskId);
    await saveState();
  });
}

async function handleWorkMedia(input, taskId) {
  const files = Array.from(input.files);
  Promise.all(files.map(async originalFile => {
    const file = await compressImageForUpload(originalFile);
    const tempId = `work-${taskId}-${Date.now()}-${Math.random()}`;
    const thumbDataUrl = await createThumbnail(file, CONFIG.thumbMaxSize, CONFIG.thumbQuality);
    const dataUrl = await fileToDataUrl(file);
    taskStates[taskId].workMedia.push({ file, dataUrl, tempId, thumbDataUrl, fileName: file.name, fileType: file.type, syncStatus: 'pending' });
    queueUpload(file, taskId, 'work', { tempId, fileName: file.name, fileType: file.type, dataUrl });
  })).then(async () => {
    renderTaskMedia(taskId, 'work', taskStates[taskId].workMedia);
    input.value = '';
    checkTaskReady(taskId);
    await saveState();
  });
}

function renderTaskMedia(taskId, type, media) {
  if (type === 'issue') {
    // Separate reference (pre-filled) from user-uploaded
    const referenceMedia = media.filter(m => m.isBriefing);
    const userMedia = media.filter(m => !m.isBriefing);
    const refContainer = document.getElementById(`issuePreview-${taskId}`);
    const userContainer = document.getElementById(`issueUserPreview-${taskId}`);
    const refCountEl = document.getElementById(`issueCount-${taskId}`);
    const userCountEl = document.getElementById(`issueUserCount-${taskId}`);
    
    refContainer.innerHTML = referenceMedia.map(m => {
      let imgSrc = m.thumbDataUrl || 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMDAiIGhlaWdodD0iMjAwIiB2aWV3Qm94PSIwIDAgMjQgMjQiIGZpbGw9Im5vbmUiIHN0cm9rZT0iIzZiNzI4MCIgc3Ryb2tlLXdpZHRoPSIxLjUiPjxyZWN0IHg9IjIiIHk9IjIiIHdpZHRoPSIyMCIgaGVpZ2h0PSIxNiIgcng9IjIiLz48cGF0aCBkPSJNMTAgOGw4IDQtOCA0Vjh6Ii8+PC9zdmc+';
      const isVideo = m.driveUrl && m.driveUrl.includes('video');
      return `
        <div class="media-item reference" data-temp-id="${m.tempId}">
          <img src="${imgSrc}" alt="Reference media" onclick="openMediaPreview(this)">
          <div class="media-type">${isVideo ? '🎥 Video' : '📷 Photo'}</div>
          <div class="sync-status synced">✓ Ref</div>
        </div>
      `;
    }).join('');
    userContainer.innerHTML = userMedia.map(m => {
      let imgSrc = mediaDisplayUrl(m) || (m.file ? URL.createObjectURL(m.file) : 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMDAiIGhlaWdodD0iMjAwIiB2aWV3Qm94PSIwIDAgMjQgMjQiIGZpbGw9Im5vbmUiIHN0cm9rZT0iIzZiNzI4MCIgc3Ryb2tlLXdpZHRoPSIxLjUiPjxyZWN0IHg9IjIiIHk9IjIiIHdpZHRoPSIyMCIgaGVpZ2h0PSIxNiIgcng9IjIiLz48cGF0aCBkPSJNMTAgOGw4IDQtOCA0Vjh6Ii8+PC9zdmc+');
      const isVideo = m.file?.type?.startsWith('video/') || (m.driveUrl && m.driveUrl.includes('video'));
      return `
        <div class="media-item" data-temp-id="${m.tempId}">
          <img src="${imgSrc}" alt="Issue media" onclick="openMediaPreview(this)">
          <div class="media-type">${isVideo ? '🎥 Video' : '📷 Photo'}</div>
          <div class="sync-status ${m.syncStatus || (m.driveFileId ? 'synced' : 'pending')}">${m.driveFileId ? '✓' : '⏳'}</div>
          <button class="delete-btn" onclick="deleteTaskMedia('${taskId}', 'issue', '${m.tempId}')">×</button>
        </div>
      `;
    }).join('');
    refCountEl.textContent = `${referenceMedia.length} ${t('reference file(s)')}`;
    userCountEl.textContent = `${userMedia.length} ${t('file(s)')}`;
  } else if (type === 'work') {
    const container = document.getElementById(`workPreview-${taskId}`);
    const countEl = document.getElementById(`workCount-${taskId}`);
    container.innerHTML = media.map(m => {
      let imgSrc = mediaDisplayUrl(m) || (m.file ? URL.createObjectURL(m.file) : 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMDAiIGhlaWdodD0iMjAwIiB2aWV3Qm94PSIwIDAgMjQgMjQiIGZpbGw9Im5vbmUiIHN0cm9rZT0iIzZiNzI4MCIgc3Ryb2tlLXdpZHRoPSIxLjUiPjxyZWN0IHg9IjIiIHk9IjIiIHdpZHRoPSIyMCIgaGVpZ2h0PSIxNiIgcng9IjIiLz48cGF0aCBkPSJNMTAgOGw4IDQtOCA0Vjh6Ii8+PC9zdmc+');
      const isVideo = m.file?.type?.startsWith('video/') || (m.driveUrl && m.driveUrl.includes('video'));
      return `
        <div class="media-item" data-temp-id="${m.tempId}">
          <img src="${imgSrc}" alt="Work media" onclick="openMediaPreview(this)">
          <div class="media-type">${isVideo ? '🎥 Video' : '📷 Photo'}</div>
          <div class="sync-status ${m.syncStatus || (m.driveFileId ? 'synced' : 'pending')}">${m.driveFileId ? '✓' : '⏳'}</div>
          <button class="delete-btn" onclick="deleteTaskMedia('${taskId}', 'work', '${m.tempId}')">×</button>
        </div>
      `;
    }).join('');
    countEl.textContent = `${media.length} ${t('file(s)')}`;
  }
}

async function deleteTaskMedia(taskId, type, tempId) {
  const arr = taskStates[taskId][type === 'issue' ? 'issueMedia' : 'workMedia'];
  const idx = arr.findIndex(m => m.tempId === tempId);
  if (idx === -1) return;
  const media = arr[idx];
  removeQueuedUpload(tempId);
  if (media.driveFileId) {
    try {
      // Ensure session cookies exist so requireCsrf can validate
      try {
        await exchangeSignedToken();
      } catch (e) {
        console.warn('deleteTaskMedia: session exchange skipped:', e.message);
      }
      await fetch(CONFIG.deleteUrl, getProtectedRequestOptions({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ driveFileId: media.driveFileId })
      }));
    } catch (e) { console.warn('Delete from Drive failed:', e); }
  }
  arr.splice(idx, 1);
  renderTaskMedia(taskId, type, arr);
  checkTaskReady(taskId);
  await saveState();
}

// ===== TIMERS =====
function stopAllOtherTimers(exceptId) {
  if (activeTimerId && activeTimerId !== exceptId) {
    stopTimer(activeTimerId, true);
  }
}

async function startTimer(taskId) {
  if (!unitPhoto) return;
  stopAllOtherTimers(taskId);

  const t = taskStates[taskId].timer;
  if (t.interval) return;
  t.start = now() - t.elapsed;
  t.interval = setInterval(() => {
    t.elapsed = now() - t.start;
    updateTimerDisplay(taskId, t.elapsed);
  }, 1000);

  const container = document.getElementById(`timer-container-${taskId}`);
  container.classList.add('running');
  document.getElementById(`btn-start-${taskId}`).style.display = 'none';
  document.getElementById(`btn-stop-${taskId}`).style.display = 'inline-block';

  activeTimerId = taskId;
  const task = tasks.find(t => t.id === taskId);
  sendStatus('task_start', { taskId, title: task?.title, address: CONFIG.address, unit: CONFIG.unitNumber });
  await saveState();
}

async function stopTimer(taskId, silent = false) {
  const t = taskStates[taskId].timer;
  if (!t.interval) return;
  clearInterval(t.interval);
  t.interval = null;
  t.elapsed = now() - t.start;

  const container = document.getElementById(`timer-container-${taskId}`);
  container.classList.remove('running');
  document.getElementById(`btn-start-${taskId}`).style.display = 'inline-block';
  document.getElementById(`btn-stop-${taskId}`).style.display = 'none';

  if (activeTimerId === taskId) activeTimerId = null;
  if (!silent) {
    const task = tasks.find(t => t.id === taskId);
    sendStatus('task_stop', { taskId, title: task?.title, elapsed: t.elapsed, address: CONFIG.address, unit: CONFIG.unitNumber });
  }
  checkSubmitReady();
  await saveState();
}

function updateTimerDisplay(taskId, elapsed) {
  document.getElementById(`timer-${taskId}`).textContent = formatTime(elapsed);
}

// ===== SUPPLY RUNS =====
async function addTaskSupplyRun(taskId) {
  if (!unitPhoto) return;
  taskStates[taskId].supplyRuns.push({ start: formatTimestamp(now()), end: null });
  renderTaskSupplyRuns(taskId);
  const task = tasks.find(t => t.id === taskId);
  sendStatus('supply_run_start', { taskId, title: task?.title, address: CONFIG.address, unit: CONFIG.unitNumber });
  await saveState();
}

async function endTaskSupplyRun(taskId, index) {
  const run = taskStates[taskId].supplyRuns[index];
  if (!run || run.end) return;
  run.end = formatTimestamp(now());
  renderTaskSupplyRuns(taskId);
  const task = tasks.find(t => t.id === taskId);
  sendStatus('supply_run_end', { taskId, title: task?.title, address: CONFIG.address, unit: CONFIG.unitNumber });
  await saveState();
}

function renderTaskSupplyRuns(taskId) {
  const container = document.getElementById(`supplyRuns-${taskId}`);
  const runs = taskStates[taskId].supplyRuns;
  container.innerHTML = runs.map((run, i) => `
    <div class="supply-run">
      <span class="sr-start">Started ${run.start}</span>
      ${run.end ? `<span class="sr-end">Ended ${run.end}</span>` : `<button class="btn small secondary" onclick="endTaskSupplyRun('${taskId}', ${i})">${t('Returned')}</button>`}
    </div>
  `).join('');
}

async function addGlobalSupplyRun() {
  if (!unitPhoto) return;
  window.globalSupplyRuns.push({ start: formatTimestamp(now()), end: null, note: '' });
  renderGlobalSupplyRuns();
  sendStatus('supply_run_start', { taskId: 'global', title: 'Global supply run', address: CONFIG.address, unit: CONFIG.unitNumber });
  await saveState();
}

async function endGlobalSupplyRun(index) {
  const run = window.globalSupplyRuns[index];
  if (!run || run.end) return;
  run.end = formatTimestamp(now());
  renderGlobalSupplyRuns();
  sendStatus('supply_run_end', { taskId: 'global', title: 'Global supply run', address: CONFIG.address, unit: CONFIG.unitNumber });
  await saveState();
}

function renderGlobalSupplyRuns() {
  const container = document.getElementById('globalSupplyRuns');
  container.innerHTML = window.globalSupplyRuns.map((run, i) => {
    const startTime = run.start ? new Date(run.start).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}) : '';
    const endTime = run.end ? new Date(run.end).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}) : '';
    const duration = run.start && run.end ? formatDuration(new Date(run.end) - new Date(run.start)) : '';
    return `
    <div class="supply-run">
      <span style="font-size:12px;color:#6b7280;min-width:100px">${startTime}</span>
      ${run.end ? `<span style="font-size:12px;color:#22c55e;min-width:100px">${endTime} · ${duration}</span>` : `<button class="btn secondary" onclick="endGlobalSupplyRun(${i})" style="padding:4px 12px;font-size:12px">${t('Returned')}</button>`}
    </div>
  `}).join('');
}

// ===== VALIDATION =====
function getMissingFields(taskId) {
  const ts = taskStates[taskId];
  const status = document.getElementById(`status-${taskId}`)?.value;
  const hasIssueDesc = ts.issueDesc.trim().length > 0;
  const hasUserIssueMedia = ts.issueMedia.some(m => !m.isBriefing);
  const hasStatus = !!status;
  const missing = [];
  
  // Check if any trip has a no-access outcome
  const anyTripNoAccess = tripAccess.some(t => t.tenantStatus && !t.entryTime);
  
  if (!anyTripNoAccess) {
    if (!hasStatus) missing.push('Status');
    if (!hasIssueDesc) missing.push('Issue Description');
    if (!hasUserIssueMedia) missing.push('Before Photos (Your Photos)');
  }
  // If any trip has no-access outcome, no task fields are required
  return missing;
}

function checkTaskReady(taskId, silent = false) {
  const missing = getMissingFields(taskId);
  return missing.length === 0;
}

function checkSubmitReady() {
  const unitPhotoReady = !!unitPhoto;
  // Back-compat: if tripAccess not initialized or empty, don't block on access
  const hasAccess = (typeof tripAccess !== 'undefined' && tripAccess.length) 
    ? tripAccess.some(t => t.entryTime) 
    : true;
  const allTripsNoAccess = (typeof tripAccess !== 'undefined' && tripAccess.length)
    ? tripAccess.every(t => t.tenantStatus && !t.entryTime)
    : false;
  
  if (!unitPhotoReady) {
    document.getElementById('submitBtn').disabled = true;
    document.getElementById('submitHint').textContent = t('Take unit photo to enable submission');
    return;
  }
  // Allow submit if: has access gained OR all trips are no-access outcomes
  if (!hasAccess && !allTripsNoAccess) {
    document.getElementById('submitBtn').disabled = true;
    document.getElementById('submitHint').textContent = t('Gain access (click Got Access) or record no-access outcome for all trips');
    return;
  }
  const accessReady = (typeof checkTripAccessReady === 'function' ? checkTripAccessReady() : true);
  if (!accessReady) {
    document.getElementById('submitBtn').disabled = true;
    document.getElementById('submitHint').textContent = t('Complete access log for all trips (entry time + tenant status)');
    return;
  }
  let allMissing = [];
  tasks.forEach(t => {
    const missing = getMissingFields(t.id);
    if (missing.length > 0) {
      allMissing.push(`${t.title}: ${missing.join(', ')}`);
    }
  });
  const allReady = allMissing.length === 0;
  document.getElementById('submitBtn').disabled = !allReady;
  if (allReady) {
    document.getElementById('submitHint').textContent = t('All tasks complete — ready to submit');
  } else {
    document.getElementById('submitHint').textContent = t('Missing: ') + allMissing.join('; ');
  }
}

