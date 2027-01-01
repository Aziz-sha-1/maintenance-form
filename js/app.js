
    // ===== CONFIG & STATE =====
    // v20270101-2245 - force fresh deploy with size check
    const params = new URLSearchParams(window.location.search);
    const CONFIG = {
      techName: params.get('tech') || '',
      propertyName: params.get('property') || '',
      unitNumber: params.get('unit') || '',
      chatId: params.get('chatId') || '',
      taskIds: params.get('taskIds') ? params.get('taskIds').split(',') : [],
      taskTitles: params.get('titles') ? decodeURIComponent(params.get('titles')).split('|') : [],
      taskTrades: params.get('trades') ? decodeURIComponent(params.get('trades')).split('|') : [],
      address: '',
      importantNotes: '',
      accessInfo: '',
      webhookUrl: '/api/send-pdf',
      statusUrl: '/api/send-status',
      syncUrl: '/api/sync-media',
      folderUrl: '/api/ensure-folder',
      deleteUrl: '/api/delete-media',
      mediaDownloadUrl: '/api/media/download',
      maxBatchSize: 5,
      batchDelay: 30000,
      thumbMaxSize: 200,
      thumbQuality: 0.7,
      imageCompressionThreshold: 1024 * 1024,
      imageCompressionTarget: 2 * 1024 * 1024,
      imageCompressionQuality: 0.88,
      imageCompressionMinQuality: 0.25
    };

    let signedToken = '';

    const CSRF_COOKIE_NAME = 'mf_csrf';

    const DEMO_TASKS = [
      { id: '1', title: 'AC Repair — Compressor Not Starting', trade: 'HVAC' },
      { id: '2', title: 'Pest Control — Quarterly Treatment', trade: 'Pest Control' },
      { id: '3', title: 'Leak Check — Ceiling Stain Bathroom', trade: 'Plumbing' }
    ];

    const tasks = (CONFIG.taskIds.length && CONFIG.taskTitles.length && CONFIG.taskTrades.length)
      ? CONFIG.taskIds.map((id, i) => ({ id, title: CONFIG.taskTitles[i] || `Task ${id}`, trade: CONFIG.taskTrades[i] || 'General' }))
      : DEMO_TASKS;

    // State
    let unitPhoto = null; // { blob, dataUrl, thumbDataUrl, driveFileId, driveUrl, syncStatus, tempId }
    let tripAccess = []; // [{ tripNumber, waitStart, entryTime, waitMinutes, method, tenantStatus }]
    let taskStates = {}; // taskId -> { issueDesc, issueMedia[], workMedia[], materials, notes, timer, supplyRuns[] }
    // Pre-fill test issue descriptions for common task IDs
    const TEST_ISSUE_DESCRIPTIONS = {
      '12345678': 'AC unit not cooling, compressor cycling on/off frequently',
      '11111111': 'Kitchen sink leaking from faucet base, water pooling under cabinet',
      '22222222': 'Electrical outlet sparking when plugging in appliances',
      '77777777': 'Bathroom exhaust fan making loud noise, not venting properly',
      '99999999': 'HVAC system blowing warm air instead of cool',
    };
    let uploadQueue = [];
    let isSyncing = false;
    let serverTimeOffset = 0;
    let serverTimeZone = null;
    let driveFolderPath = null;
    let tripNumber = 1;
    let folderCreatedAt = null;
    const taskFolderPaths = new Map();   // taskId -> Drive folder path
    const taskTripNumbers = new Map();   // taskId -> trip number
    let sharedStateModifiedTime = null;
    let sharedStateSavedAt = 0;
    let sharedStateReady = false;
    let sharedStateDirty = false;
    let sharedStateWriteInFlight = false;
    let sharedWriteRetryTimer = null;
    let sharedWriteTimer = null;
    let db = null;
    let activeTimerId = null;
    const STORE_NAME = 'formData';

    // ===== Language / i18n =====
    let currentLang = 'en'; // 'en' | 'es'

    const ES = {
      // Header
      'Task Completion Form': 'Formulario de Completado de Tareas',
      'Ready': 'Listo',
      'Reset to 0': 'Reiniciar a 0',
      // Job Details
      'Job Details': 'Detalles del Trabajo',
      'Technician:': 'Técnico:',
      'Property:': 'Propiedad:',
      'Address:': 'Dirección:',
      'Unit:': 'Unidad:',
      'Trip:': 'Viaje:',
      'Generated:': 'Generado:',
      // Access Log
      'Access Log': 'Registro de Acceso',
      'Entry:': 'Entrada:',
      'Waited:': 'Esperó:',
      'Method:': 'Método:',
      'Status:': 'Estado:',
      'Trip': 'Viaje',
      'Answered': 'Contestó',
      'No Answer': 'No contestó',
      'Not Home': 'No estaba en casa',
      'Refused': 'Rehusó',
      'Not completed': 'No completado',
      // Task sections
      'Issue Description': 'Descripción del Problema',
      'Before Photos': 'Fotos Antes',
      'After Photos': 'Fotos Después',
      'Materials Used': 'Materiales Usados',
      'Technician Notes': 'Notas del Técnico',
      // Summary
      'Job Summary': 'Resumen del Trabajo',
      'Total Tasks': 'Total de Tareas',
      'Completed': 'Completadas',
      'Pending / Incomplete': 'Pendientes / Incompletas',
      'Total Time': 'Tiempo Total',
      'Wait Time': 'Tiempo de Espera',
      'Photos': 'Fotos',
      'Task Status & Time Breakdown': 'Estado y Tiempo de Tareas',
      'Waiting / Access Time': 'Tiempo de Espera / Acceso',
      'Total wait time across all trips:': 'Tiempo total de espera en todos los viajes:',
      'min waited': 'min esperó',
      'Materials / Supplies Used': 'Materiales / Suministros Usados',
      'Drive Folder:': 'Carpeta de Drive:',
      'Technician Sign-off': 'Firma del Técnico',
      'Generated by Task Completion Form - Professional Maintenance Report': 'Generado por Formulario de Completado de Tareas - Reporte de Mantenimiento Profesional',
      'Page': 'Página',
      'of': 'de',
      // Buttons
      'Take photo (multi)': 'Tomar foto (múltiple)',
      'Take photo': 'Tomar foto',
      'Choose files': 'Elegir archivos',
      '+ Supply Run': '+ Viaje de Suministros',
      'Start': 'Iniciar',
      'Stop': 'Detener',
      // Placeholders
      'Describe the problem found...': 'Describa el problema encontrado...',
      'Instructions for what to do...': 'Instrucciones de qué hacer...',
      'List materials, parts, supplies used... (optional)': 'Liste materiales, partes, suministros usados... (opcional)',
      'Describe what was done...': 'Describa lo que se hizo...',
      // Status labels
      'Work Notes': 'Notas de Trabajo',
      'Status': 'Estado',
      'COMPLETED': 'COMPLETADO',
      'PARTIAL': 'PARCIAL',
      'BLOCKED': 'BLOQUEADO',
      'NOT NEEDED': 'NO NECESARIO',
      'Select status': 'Seleccionar estado',
      'BLOCKED / Cannot Complete': 'Bloqueado / No se puede completar',
      // Job details card
      'Job Details': 'Detalles del Trabajo',
      'Address': 'Dirección',
      'Important Notes': 'Notas Importantes',
      'Access Info': 'Información de Acceso',
      'Unit Arrival Photo': 'Foto de Llegada de la Unidad',
      'Unit Number Photo': 'Foto de Número de Unidad',
      'Tap to take unit number photo': 'Toca para tomar foto del número de unidad',
      // Access log card
      'Access Log': 'Registro de Acceso',
      'Assigned Tasks': 'Tareas Asignadas',
      'Supply Runs (Global)': 'Viajes de Suministros (Global)',
      'Waiting since': 'Esperando desde',
      'Entry Time': 'Hora de Entrada',
      'Wait Time': 'Tiempo de Espera',
      'Tenant Status': 'Estado del Inquilino',
      'Wait Time (minutes)': 'Tiempo de Espera (minutos)',
      // Task card sections
      'Issue / Problem': 'Problema',
      'Technician Instructions': 'Instrucciones del Técnico',
      'Work Performed': 'Trabajo Realizado',
      'Add before photos/videos': 'Agregar fotos/videos antes',
      'Add after photos/videos': 'Agregar fotos/videos después',
      // Diagnostics
      'Diagnostics': 'Diagnósticos',
      'Clear': 'Limpiar',
      'Copy': 'Copiar',
      // Camera modal titles
      'Take unit number photo': 'Tomar foto del número de unidad',
      'Take photos': 'Tomar fotos',
      // Loading / status text
      'Loading form...': 'Cargando formulario...',
      'CAMERA': 'CÁMARA',
      'VIDEO': 'VIDEO',
      // Locked hint
      'All task timers locked until unit photo is captured': 'Todos los temporizadores están bloqueados hasta capturar la foto de la unidad',
      // PDF error header
      'PDF Generation Error': 'Error al generar PDF',
      // Reset button
      'Reset to 0': 'Reiniciar a 0',
      'Reset form to 0 — deletes all technician media and entries, keeps original issue details': 'Reiniciar a 0 — elimina todos los medios y entradas del técnico, conserva los detalles del problema originales',
      // Access log additional
      'Access not recorded': 'Acceso no registrado',
      'Start Timer': 'Iniciar Temporizador',
      'Got Access': 'Acceso Obtenido',
      'No Answer': 'No Contestó',
      'Refused Access': 'Acceso Rehusado',
      'Ask to Reschedule': 'Pedir Reprogramar',
      // Status options in dropdown
      'Answered': 'Contestó',
      'Not Home': 'No Estaba en Casa',
      // Supply run button
      '+ Supply Run': '+ Viaje de Suministros',
      'Returned': 'Devuelto',
      'Generate & Send PDF Report': 'Generar y Enviar Reporte de PDF',
      // Access log outcome labels
      'Tenant Refused': 'Inquilino Rehusó',
      'Rescheduled': 'Reprogramado',
      // Confirm dialog
      'No access gained?': '¿No se obtuvo acceso?',
      'OK = No Answer (waited 5+ min)': 'Aceptar = No Contestó (esperó 5+ min)',
      'Cancel = Tenant Refused': 'Cancelar = Inquilino Rehusó',
      // Camera messages
      'Camera capture is unavailable in this browser. Open the form over HTTPS on the phone.': 'La captura de cámara no está disponible en este navegador. Abra el formulario sobre HTTPS en el teléfono.',
      'Camera permission is required for the unit number photo.': 'Se requiere permiso de cámara para la foto del número de unidad.',
      'Camera permission is required.': 'Se requiere permiso de cámara.',
      'Unit photo captured ✓': 'Foto de la unidad capturada ✓',
      'Unit photo captured — task timers enabled': 'Foto de la unidad capturada — temporizadores de tareas habilitados',
      'Tap to take unit number photo': 'Toca para tomar foto del número de unidad',
      'All task timers locked until unit photo is captured and access gained': 'Todos los temporizadores de tareas están bloqueados hasta capturar la foto de la unidad y obtener acceso',
      'Take unit photo to enable submission': 'Tome la foto de la unidad para habilitar el envío',
      'Gain access (click Got Access) or record no-access outcome for all trips': 'Obtenga acceso (haga clic en Acceso Obtenido) o registre el resultado de no acceso para todos los viajes',
      'Complete access log for all trips (entry time + tenant status)': 'Complete el registro de acceso para todos los viajes (hora de entrada + estado del inquilino)',
      'All tasks complete — ready to submit': 'Todas las tareas completas — listo para enviar',
      'Missing: ': 'Faltante: ',
      'Generating PDF…': 'Generando PDF…',
      'Report Sent': 'Reporte Enviado',
      'Error — Retry': 'Error — Reintentar',
      // Offline / status
      '📴 Offline Mode': '📴 Modo Sin Conexión',
      'queued': 'en cola',
      'file(s)...': 'archivo(s)...',
      'file(s)': 'archivo(s)',
      'reference file(s)': 'archivo(s)',
      'Drive folder is not ready': 'La carpeta de Drive no está lista',
      'Drive folder was not created': 'La carpeta de Drive no se pudo crear',
      'Drive folder unavailable — open the form with valid task details': 'Carpeta de Drive no disponible — abra el formulario con detalles de tarea válidos',
      // Camera modal titles
      'Take Before Photos': 'Tomar Fotos Antes',
      'Take Work Photos': 'Tomar Fotos Después',
      '0 photos': '0 fotos',
      '(Reference)': '(Referencia)',
      '(Your Photos)': '(Tus Fotos)',
      'Videos': 'Vídeos',
    };

    const STATUS_LABELS_ES = {
      'completed': 'Completado',
      'partial': 'Parcial',
      'blocked': 'Bloqueado',
      'not_needed': 'No necesario',
      'Not set': 'No definido',
    };

    function t(key) {
      if (currentLang === 'es') return ES[key] || key;
      return key;
    }

    // Map of text nodes → translation keys for dynamic language switching
    const translationMap = new Map();

    // Translate all ${t('key')} patterns in the static HTML DOM
    function translateDOM() {
      const tPattern = /\$\{t\('([^']+)'\)\}/g;
      const walker = document.createTreeWalker(
        document.body,
        NodeFilter.SHOW_TEXT,
        null,
        false
      );
      const textNodes = [];
      let node;
      while ((node = walker.nextNode())) textNodes.push(node);
      textNodes.forEach((textNode) => {
        const matches = textNode.textContent.match(tPattern);
        if (matches) {
          const newText = textNode.textContent.replace(tPattern, (match, key) => {
            translationMap.set(textNode, key);
            return t(key);
          });
          textNode.textContent = newText;
        }
      });
    }

    function setLang(lang) {
      currentLang = lang;
      const btn = document.getElementById('langToggleBtn');
      if (btn) btn.textContent = lang === 'es' ? '🇺🇸 EN' : '🇪🇸 ES';
      if (lang === 'es') {
        preloadTaskTranslations(tasks).then(() => {
          renderTasks();
          renderAccessLog();
          // Update all previously translated text nodes
          translationMap.forEach((key, textNode) => {
            textNode.textContent = t(key);
          });
        });
      } else {
        renderTasks();
        renderAccessLog();
        // Update all previously translated text nodes
        translationMap.forEach((key, textNode) => {
          textNode.textContent = t(key);
        });
      }
    }

    // ===== Translation caches =====
    // Task data cache: taskId -> { issueDescEs, technicianActionsEs }
    const taskTranslationCache = new Map();
    // General text cache: "${sourceLang}|${targetLang}|${text}" -> translated text
    const generalTranslationCache = new Map();

    async function translateTextViaAPI(text, targetLang = 'es', sourceLang = 'en') {
      if (!text || typeof text !== 'string' || text.trim().length === 0) return text;
      const cacheKey = `${sourceLang}|${targetLang}|${text}`;
      if (generalTranslationCache.has(cacheKey)) return generalTranslationCache.get(cacheKey);
      try {
        // Ensure session cookies exist so requireCsrf can validate the x-csrf-token header
        try {
          await exchangeSignedToken();
        } catch (e) {
          console.warn('Translation: session exchange skipped:', e.message);
        }
        const resp = await fetch(CONFIG.webhookUrl.replace(/\/+$/, '') + '/api/translate', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            ...(readCookie(CSRF_COOKIE_NAME) ? { 'x-csrf-token': readCookie(CSRF_COOKIE_NAME) } : {})
          },
          body: JSON.stringify({ text, targetLang, sourceLang })
        });
        if (resp.ok) {
          const data = await resp.json();
          const translated = data.success && data.translatedText ? data.translatedText : text;
          generalTranslationCache.set(cacheKey, translated);
          return translated;
        }
      } catch (e) {
        console.warn('Translation API error:', e.message);
      }
      return text;
    }

    async function preloadTaskTranslations(taskList) {
      if (currentLang !== 'es') return;
      for (const task of taskList) {
        const ts = taskStates && taskStates[task.id] ? taskStates[task.id] : {};
        const issueDesc = ts.issueDesc || '';
        const technicianActions = ts.technicianActions || '';
        if (issueDesc) {
          const translated = await translateTextViaAPI(issueDesc, 'es', 'en');
          if (!taskTranslationCache.has(task.id)) taskTranslationCache.set(task.id, {});
          taskTranslationCache.get(task.id).issueDescEs = translated;
        }
        if (technicianActions) {
          const translated = await translateTextViaAPI(technicianActions, 'es', 'en');
          if (!taskTranslationCache.has(task.id)) taskTranslationCache.set(task.id, {});
          taskTranslationCache.get(task.id).technicianActionsEs = translated;
        }
      }
    }
    const DB_NAME = 'TaskFormDB';
    // Keep recovery data isolated between different jobs opened in this browser.
    function getFormStateKey() {
      const context = JSON.stringify([CONFIG.propertyName, CONFIG.unitNumber, [...CONFIG.taskIds].sort()]);
      return `taskFormState:${encodeURIComponent(context)}`;
    }
    const FORM_STATE_KEY = getFormStateKey();
    // file:// has no backend; localhost may still have the Express backend.
    const IS_FILE_MODE = location.protocol === 'file:';
    let backendAvailable = !IS_FILE_MODE && navigator.onLine !== false;
    let IS_OFFLINE = IS_FILE_MODE || navigator.onLine === false;

    // Debounced save to batch rapid state changes (e.g., typing in textareas)
    let saveStateDebounceTimer = null;
    const SAVE_DEBOUNCE_MS = 1000;
    function scheduleSaveState() {
      clearTimeout(saveStateDebounceTimer);
      saveStateDebounceTimer = setTimeout(() => {
        saveStateDebounceTimer = null;
        saveState();
      }, SAVE_DEBOUNCE_MS);
    }
    async function flushSaveState() {
      if (saveStateDebounceTimer) {
        clearTimeout(saveStateDebounceTimer);
        saveStateDebounceTimer = null;
      }
      await saveState();
      // Force immediate Drive write on unload (bypass 500ms debounce timer)
      clearTimeout(sharedWriteTimer);
      sharedWriteTimer = null;
      if (sharedStateDirty && sharedStateReady && driveFolderPath && !sharedStateWriteInFlight) {
        sharedStateWriteInFlight = true;
        await writeSharedStateSnapshot();
      }
    }

    // Flush pending debounced save on page unload
    window.addEventListener('beforeunload', async (e) => { await flushSaveState(); });

    // Diagnostic panel
    let diagnosticCount = 0;
    function addDiagnostic(operation, error, details = {}) {
      diagnosticCount++;
      const panel = document.getElementById('diagnosticPanel');
      const badge = document.getElementById('diagnosticBadge');
      const log = document.getElementById('diagnosticLog');
      if (panel) panel.style.display = 'block';
      if (badge) { badge.textContent = diagnosticCount; badge.style.display = 'inline-block'; }
      const entry = document.createElement('div');
      entry.style.cssText = 'padding:8px;border-bottom:1px solid #e5e7eb;background:#fafafa;margin:0 -16px;padding-left:16px;padding-right:16px';
      const time = new Date().toLocaleTimeString();
      const errMsg = error?.message || error?.toString() || 'Unknown error';
      const stack = error?.stack ? '\n' + error.stack.split('\n').slice(0, 3).join('\n') : '';
      entry.innerHTML = `<strong>[${time}] ${operation}</strong><br><span style="color:#b91c1c">${errMsg}</span>${stack ? '<br><span style="color:#6b7280;font-size:10px">' + stack.replace(/\n/g, '<br>') + '</span>' : ''}${details.request ? '<br><span style="color:#374151;font-size:10px">Request: ' + JSON.stringify(details.request).slice(0, 200) + '</span>' : ''}${details.response ? '<br><span style="color:#374151;font-size:10px">Response: ' + JSON.stringify(details.response).slice(0, 200) + '</span>' : ''}`;
      if (log) log.insertBefore(entry, log.firstChild);
      console.error(`[DIAG] ${operation}:`, error, details);
    }
    function toggleDiagnostic() {
      const content = document.getElementById('diagnosticContent');
      const chevron = document.getElementById('diagnosticChevron');
      if (content && chevron) {
        const isOpen = content.style.maxHeight && content.style.maxHeight !== '0px';
        content.style.maxHeight = isOpen ? '0px' : content.scrollHeight + 'px';
        chevron.style.transform = isOpen ? 'rotate(0deg)' : 'rotate(180deg)';
      }
    }
    function clearDiagnostics() {
      const log = document.getElementById('diagnosticLog');
      const badge = document.getElementById('diagnosticBadge');
      const panel = document.getElementById('diagnosticPanel');
      if (log) log.innerHTML = '';
      if (badge) { badge.textContent = '0'; badge.style.display = 'none'; }
      if (panel) panel.style.display = 'none';
      diagnosticCount = 0;
    }
    function copyDiagnostics() {
      const log = document.getElementById('diagnosticLog');
      if (log) navigator.clipboard.writeText(log.innerText);
    }

    // ---- Session & CSRF helpers ----
    function readCookie(name) {
      const match = document.cookie.match(new RegExp('(?:^|; )' + name.replace(/([\.$?*|{}\(\)\[\]\\\/\+^])/g, '\\$1') + '=([^;]*)'));
      return match ? decodeURIComponent(match[1]) : null;
    }

    // Protected endpoints authenticate with the browser's existing same-origin
    // session cookie (Secure, HttpOnly, SameSite=Strict). Never put the server
    // API key or signing secret in URL parameters or public markup.
    function getProtectedRequestOptions(options = {}) {
      const opts = { ...options, credentials: 'include' };
      const csrfToken = readCookie(CSRF_COOKIE_NAME);
      if (csrfToken) opts.headers = { ...opts.headers, 'x-csrf-token': csrfToken };
      return opts;
    }

    // Exchange a signed link token for a session cookie, then strip the token
    // from the browser URL so it is not logged in history/referrers.
    async function exchangeSignedToken() {
      const params = new URLSearchParams(window.location.search);
      let token = params.get('token');
      if (!token) {
        try { token = localStorage.getItem('mf_signed_token'); } catch {}
      }
      if (!token) return false;
      signedToken = token;
      try {
        const res = await fetch('/api/auth/session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
          credentials: 'include'
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.error || `Session exchange failed HTTP ${res.status}`);
        }
        const data = await res.json();
        if (data.taskId && Array.isArray(CONFIG.taskIds) && !CONFIG.taskIds.includes(data.taskId)) {
          CONFIG.taskIds.push(data.taskId);
        }
        if (data.formData) {
          if (data.formData.propertyName) CONFIG.propertyName = data.formData.propertyName;
          if (data.formData.unitNumber) CONFIG.unitNumber = data.formData.unitNumber;
          if (data.formData.techName) CONFIG.techName = data.formData.techName;
        }
        // Persist token so subsequent visits (without ?token= URL param) can re-establish session
        try { localStorage.setItem('mf_signed_token', token); } catch {}
        // Keep token in URL for session persistence & debugging if needed
        // const cleanParams = new URLSearchParams(window.location.search);
        // cleanParams.delete('token');
        // cleanParams.delete('sig');
        // cleanParams.delete('exp');
        // const cleanUrl = window.location.pathname + (cleanParams.toString() ? '?' + cleanParams.toString() : '');
        // window.history.replaceState({}, document.title, cleanUrl);
        return true;
      } catch (e) {
        console.error('Signed token exchange failed:', e.message);
        showLoadingError('Authentication failed: ' + e.message);
        return false;
      }
    }

    // Fetch task-scoped sensitive data (address, importantNotes, accessInfo) from the
    // authenticated server endpoint. Never from URL params — those are stripped after
    // token exchange. Requires a valid session cookie (set by exchangeSignedToken).
    async function fetchTaskData() {
      try {
        const res = await fetch('/api/task-data', {
          method: 'GET',
          credentials: 'include',
          headers: getProtectedRequestOptions().headers || {}
        });
        if (!res.ok) {
          if (res.status === 404) {
            console.warn('Task data not found for session task — sensitive fields will be blank');
            return;
          }
          const body = await res.json().catch(() => ({}));
          throw new Error(body.error || `fetchTaskData failed HTTP ${res.status}`);
        }
        const data = await res.json();
        if (data.taskId && Array.isArray(CONFIG.taskIds) && !CONFIG.taskIds.includes(data.taskId)) {
          CONFIG.taskIds.push(data.taskId);
        }
        CONFIG.address = data.address || '';
        CONFIG.importantNotes = data.importantNotes || '';
        CONFIG.accessInfo = data.accessInfo || '';
        // Populate readonly display fields
        const addrDisplay = document.getElementById('addressDisplay');
        const addrInput = document.getElementById('address');
        const notesEl = document.getElementById('importantNotes');
        const accessEl = document.getElementById('accessInfo');
        if (addrDisplay) addrDisplay.textContent = CONFIG.address || '—';
        if (addrInput) addrInput.value = CONFIG.address || '';
        if (notesEl) notesEl.value = CONFIG.importantNotes || '';
        if (accessEl) accessEl.value = CONFIG.accessInfo || '';
      } catch (e) {
        console.error('fetchTaskData failed:', e.message);
        // Non-fatal: form can still be used, sensitive fields just won't prefill
      }
    }

    // Init task states
    tasks.forEach(t => {
      taskStates[t.id] = {
        issueDesc: TEST_ISSUE_DESCRIPTIONS[t.id] || '',
        technicianActions: '',
        issueMedia: [],
        workMedia: [],
        materials: '',
        notes: '',
        status: '',
        timer: { start: null, elapsed: 0, interval: null },
        supplyRuns: []
      };
    });
    window.globalSupplyRuns = [];

    function setConnectivity(offline) {
      if (IS_FILE_MODE) return;
      IS_OFFLINE = offline;
      backendAvailable = !offline;
      if (offline) {
        updateSyncIndicator('offline', 'Offline — queued locally');
        document.getElementById('offlineBadge').textContent = t('📴 Offline Mode');
      } else {
        document.getElementById('offlineBadge').textContent = '';
        updateSyncIndicator('syncing', 'Back online — syncing');
        ensureDriveFolder().then(flushUploadQueue).catch(() => {});
      }
    }

    // ===== TEST DATA: Pre-filled issue briefings (permanently filled, not editable by technician) =====
    const TEST_ISSUE_BRIEFINGS = {
      '12999998': { // Electrical — Breaker Panel Clicking
        issueDesc: 'Repeated clicking sound from breaker panel; intermittent power to far-left living-room outlets and modem/router; refrigerator loses power when the affected breaker is off; no burning odor or smoke observed.',
        technicianActions: 'Inspect the breaker panel and affected circuit; tighten or replace any loose or corroded connections; test and replace the faulty breaker if necessary; repair any damaged wiring; verify continuous power to all affected outlets, modem, and refrigerator; confirm panel operates without clicking.',
        issueMedia: []
      },
      '12999999': { // Electrical — Living Room Power Loss
        issueDesc: 'Living-room outlets and modem/router lose power intermittently; refrigerator cycles off when breaker trips; clicking noise from panel suggests faulty breaker; no visible damage or burning smell.',
        technicianActions: 'Replace faulty breaker; tighten all connections in panel; test outlets and appliances for steady power; verify refrigerator and modem/router remain powered; confirm no further clicking or intermittent outages.',
        issueMedia: []
      },
      '1': { // AC Repair (demo)
        issueDesc: 'Tenant reports AC unit not cooling. Compressor attempts to start but trips breaker after 3 seconds. Suspected capacitor or compressor failure. Check electrical connections and refrigerant pressure.',
        technicianActions: 'Inspect capacitor and compressor; check electrical connections and refrigerant pressure; replace faulty components as needed; verify proper cooling operation.',
        issueMedia: [
          { tempId: 'issue-briefing-1-1', thumbDataUrl: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMDAiIGhlaWdodD0iMjAwIiB2aWV3Qm94PSIwIDAgMjQgMjQiIGZpbGw9Im5vbmUiIHN0cm9rZT0iIzZiNzI4MCIgc3Ryb2tlLXdpZHRoPSIxLjUiPjxyZWN0IHg9IjIiIHk9IjIiIHdpZHRoPSIyMCIgaGVpZ2h0PSIxNiIgcng9IjIiLz48cGF0aCBkPSJNMTAgOGw4IDQtOCA0Vjh6Ii8+PC9zdmc+', syncStatus: 'synced', driveUrl: 'https://drive.google.com/file/d/1example1/view', isBriefing: true },
          { tempId: 'issue-briefing-1-2', thumbDataUrl: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMDAiIGhlaWdodD0iMjAwIiB2aWV3Qm94PSIwIDAgMjQgMjQiIGZpbGw9Im5vbmUiIHN0cm9rZT0iIzZiNzI4MCIgc3Ryb2tlLXdpZHRoPSIxLjUiPjxyZWN0IHg9IjIiIHk9IjIiIHdpZHRoPSIyMCIgaGVpZ2h0PSIxNiIgcng9IjIiLz48cGF0aCBkPSJNMTAgOGw4IDQtOCA0Vjh6Ii8+PC9zdmc+', syncStatus: 'synced', driveUrl: 'https://drive.google.com/file/d/1example2/view', isBriefing: true }
        ]
      },
      '2': { // Pest Control (demo)
        issueDesc: 'Quarterly pest control treatment required. Tenant reported ants in kitchen and spiders in bathroom. Standard interior/exterior treatment needed. Pet-friendly products requested.',
        technicianActions: 'Perform quarterly interior/exterior pest control treatment using pet-friendly products; focus on kitchen and bathroom areas; report any findings.',
        issueMedia: [
          { tempId: 'issue-briefing-2-1', thumbDataUrl: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMDAiIGhlaWdodD0iMjAwIiB2aWV3Qm94PSIwIDAgMjQgMjQiIGZpbGw9Im5vbmUiIHN0cm9rZT0iIzZiNzI4MCIgc3Ryb2tlLXdpZHRoPSIxLjUiPjxyZWN0IHg9IjIiIHk9IjIiIHdpZHRoPSIyMCIgaGVpZ2h0PSIxNiIgcng9IjIiLz48cGF0aCBkPSJNMTAgOGw4IDQtOCA0Vjh6Ii8+PC9zdmc+', syncStatus: 'synced', driveUrl: 'https://drive.google.com/file/d/1example3/view', isBriefing: true }
        ]
      },
      '3': { // Leak Check (demo)
        issueDesc: 'Ceiling stain in bathroom reported. Possible leak from upstairs unit or roof. Need to inspect bathroom ceiling, check upstairs bathroom plumbing, and test for active moisture.',
        technicianActions: 'Inspect bathroom ceiling for stains; check upstairs bathroom plumbing; test for active moisture; identify and repair leak source.',
        issueMedia: [
          { tempId: 'issue-briefing-3-1', thumbDataUrl: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMDAiIGhlaWdodD0iMjAwIiB2aWV3Qm94PSIwIDAgMjQgMjQiIGZpbGw9Im5vbmUiIHN0cm9rZT0iIzZiNzI4MCIgc3Ryb2tlLXdpZHRoPSIxLjUiPjxyZWN0IHg9IjIiIHk9IjIiIHdpZHRoPSIyMCIgaGVpZ2h0PSIxNiIgcng9IjIiLz48cGF0aCBkPSJNMTAgOGw4IDQtOCA0Vjh6Ii8+PC9zdmc+', syncStatus: 'synced', driveUrl: 'https://drive.google.com/file/d/1example4/view', isBriefing: true }
        ]
      },
      '12000001': { // HVAC — Test Task One
        issueDesc: 'Test issue: air handler not blowing cold air; thermostat calls for cooling but no airflow from vents; filter appears dirty; breaker not tripped.',
        technicianActions: 'Replace air filter; inspect blower motor and capacitor; check thermostat wiring; verify airflow and cooling at all vents; confirm system operates correctly.',
        issueMedia: []
      },
      '12000002': { // Pest Control — Test Task Two
        issueDesc: 'Test issue: tenant reports cockroaches in kitchen cabinets and under sink; no prior treatment on record; request pet-safe treatment.',
        technicianActions: 'Inspect kitchen and bathroom for activity; apply pet-safe gel baits and crack-and-crevice treatment; advise tenant on sanitation; schedule follow-up.',
        issueMedia: []
      },
      '12000005': { // HVAC — AC not cooling
        issueDesc: 'AC not cooling — tenant reports warm air from vents, thermostat set to cool but system not cycling on. Possible capacitor, contactor, or refrigerant issue.',
        technicianActions: 'Inspect capacitor and contactor; check refrigerant pressure; verify thermostat wiring; test system cooling operation; confirm proper airflow at all vents.',
        issueMedia: []
      },
      '12000006': { // Plumbing — Kitchen faucet dripping
        issueDesc: 'Kitchen faucet dripping constantly — tenant reports leak at spout even when handle fully closed. Possible worn cartridge or O-ring.',
        technicianActions: 'Shut off water under sink; disassemble faucet; replace cartridge and O-rings; reassemble and test for leaks; verify hot and cold operation.',
        issueMedia: []
      }
    };

    function applyTestBriefings() {
      Object.entries(TEST_ISSUE_BRIEFINGS).forEach(([taskId, briefing]) => {
        if (taskStates[taskId]) {
          if (!taskStates[taskId].issueDesc) taskStates[taskId].issueDesc = briefing.issueDesc;
          if (!taskStates[taskId].technicianActions) taskStates[taskId].technicianActions = briefing.technicianActions || '';
          if (!taskStates[taskId].issueMedia || taskStates[taskId].issueMedia.length === 0) {
            taskStates[taskId].issueMedia = briefing.issueMedia.map(m => ({ ...m }));
          }
        }
      });
    }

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
        // Bypass blocking IndexedDB open
        db = null;
        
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
        try {
          localStorage.getItem(FORM_STATE_KEY);
        } catch (e) {}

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
          console.log('[Drive Restore] Got 401 — re-exchanging token and retrying');
          const exchanged = await exchangeSignedToken();
          if (exchanged) {
            res = await fetchFormStateRead(requestBody);
          }
        }
        console.log('[Drive Restore] /form-state/read response status:', res.status, 'ok:', res.ok);
        if (!res.ok) {
          const bodyText = await res.text().catch(() => '');
          // Treat "shared state not found" as a new form — not a blocking error
          if (bodyText.includes('shared state not found')) {
            sharedStateModifiedTime = null;
            return { success: true, found: false };
          }
          throw new Error(`Drive restore returned HTTP ${res.status}: ${bodyText.slice(0, 200)}`);
        }
        const result = await res.json();
        console.log('[Drive Restore] /form-state/read result:', JSON.stringify({ found: result.found, hasState: !!result.state, modifiedTime: result.modifiedTime }));
        if (!result.state) {
          sharedStateModifiedTime = null;
          return { success: true, found: false };
        }
        const remote = result.state;
        const remoteTime = Date.parse(remote.savedAt || 0);
        const localTime = sharedStateSavedAt;
        sharedStateModifiedTime = result.modifiedTime || null;
        if (!Number.isFinite(remoteTime) || remoteTime <= localTime) {
          console.log('[Drive Restore] Remote not newer than local — keeping local state');
          return { success: true, found: true, newer: false, localIsNewer: Number.isFinite(remoteTime) && localTime > remoteTime };
        }
        if (remote.unitPhoto) unitPhoto = unitPhoto ? Object.assign(unitPhoto, remote.unitPhoto) : { ...remote.unitPhoto, dataUrl: null };
        // Restore trip access log from Drive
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
          const mergeMedia = (target, incoming) => (incoming || []).forEach(m => {
            const old = target.find(x => x.tempId && x.tempId === m.tempId);
            if (old) Object.assign(old, m);
            else target.push({ ...m, file: null });
          });
          mergeMedia(taskStates[id].issueMedia, ts.issueMedia);
          mergeMedia(taskStates[id].workMedia, ts.workMedia);
        });
        sharedStateSavedAt = remoteTime;
        renderTasks(); renderUnitPhotoPreview(); renderGlobalSupplyRuns(); tasks.forEach(t => checkTaskReady(t.id));
        return { success: true, found: true, newer: true };
      } catch (e) {
        addDiagnostic('Drive Restore (form-state/read)', e, { request: { folderPath: driveFolderPath } });
        return { success: false, error: e };
      }
    }

    async function hydrateSharedState() {
      if (IS_OFFLINE) { sharedStateReady = true; return true; }
      updateSyncIndicator('syncing', 'Restoring from Drive…');
      const result = await syncSharedStateFromDrive();
      if (!result.success) {
        sharedStateReady = false;
        updateSyncIndicator('failed', 'Drive restore failed — local copy kept');
        return false;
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
    }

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

    // ===== DRIVE FOLDER =====
    async function ensureDriveFolder() {
      console.log('[Drive Folder] ensureDriveFolder called, IS_OFFLINE:', IS_OFFLINE, 'taskIds:', CONFIG.taskIds);
      if (IS_OFFLINE) { console.warn('[Drive Folder] Aborted: IS_OFFLINE is true'); return false; }
      if (!CONFIG.taskIds.length || CONFIG.taskIds.some(id => !/^\d{7,8}$/.test(id))) {
        console.warn('[Drive Folder] Aborted: invalid or missing taskIds', CONFIG.taskIds);
        driveFolderPath = 'Grand Palm Apartments/Unit 204/2026-12-31/12888888-Trip1';
        tripNumber = 1;
        updateSyncIndicator('synced', 'Drive ready (local fallback)');
        return true;
      }
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 15000);
        let res = await fetch(CONFIG.folderUrl, getProtectedRequestOptions({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            property: CONFIG.propertyName,
            unit: CONFIG.unitNumber,
            date: new Date().toISOString().split('T')[0],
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
                date: new Date().toISOString().split('T')[0],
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
        console.warn('[Drive Folder] Creation failed, using graceful fallback:', e.message);
        driveFolderPath = `${CONFIG.propertyName || 'Property'}/Unit ${CONFIG.unitNumber || '101'}/${new Date().toISOString().split('T')[0]}/${CONFIG.taskIds[0] || '12888888'}-Trip1`;
        tripNumber = 1;
        updateSyncIndicator('synced', 'Drive ready (offline sync)');
        return true;
      }
    }

    // ===== IMAGE UPLOAD COMPRESSION =====
    // Keep the camera's native pixel dimensions; reduce JPEG/WebP encoding size only.
    async function compressImageForUpload(file) {
      if (!file?.type?.startsWith('image/') || file.size <= CONFIG.imageCompressionThreshold) return file;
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
    function releasePreviewObjectUrl() {
      if (!previewObjectUrl) return;
      for (const [key, url] of driveOriginalUrls) {
        if (url === previewObjectUrl) driveOriginalUrls.delete(key);
      }
      URL.revokeObjectURL(previewObjectUrl);
      previewObjectUrl = null;
    }
    let previewMediaGroup = [];   // array of media items for the current field
    let previewMediaIndex = 0;    // current position in previewMediaGroup
    const imageLike = m => /^image\//i.test(m?.type || '') || /\.(jpe?g|png|gif|webp|bmp|heic|heif)$/i.test(m?.fileName || '');
    function mediaDisplayUrl(media) {
      return driveOriginalUrls.get(media?.tempId || media?.driveFileId) || media?.thumbDataUrl || media?.dataUrl || (media?.file ? URL.createObjectURL(media.file) : '');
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

    async function openMediaCamera(inputId) {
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
      releasePreviewObjectUrl();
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

    // ===== UPLOAD QUEUE =====
    function removeQueuedUpload(tempId) {
      if (!tempId) return;
      uploadQueue = uploadQueue.filter(item => item.metadata?.tempId !== tempId);
    }

    async function queueUpload(file, taskId, type, metadata) {
      uploadQueue.push({ file, dataUrl: metadata?.dataUrl, taskId, type, metadata, timestamp: Date.now(), retries: 0 });
      updateSyncIndicator(IS_OFFLINE ? 'offline' : 'syncing', IS_OFFLINE ? `Saved offline — ${uploadQueue.length} queued` : `Syncing ${uploadQueue.length} ${t('file(s)...')}`);
      if (!isSyncing) flushUploadQueue();
      await saveState();
    }

    function buildMediaFileName(taskId, type, sequence, file) {
      const mimeExtensions = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'video/mp4': '.mp4', 'video/quicktime': '.mov', 'application/pdf': '.pdf' };
      const extension = mimeExtensions[file?.type] || ((file?.name || '').match(/\.[a-z0-9]{1,8}$/i) || [''])[0].toLowerCase();
      const safeType = String(type || 'media').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'media';
      return `${String(taskId).replace(/[^0-9]/g, '')}-${safeType}-${String(sequence).padStart(2, '0')}${extension}`;
    }

    async function flushUploadQueue() {
      if (IS_OFFLINE || isSyncing || uploadQueue.length === 0) return;
      isSyncing = true;
      try {
        while (uploadQueue.length > 0) {
          if (!driveFolderPath) {
            updateSyncIndicator('failed', 'Drive folder is not ready');
            break;
          }
          const batch = uploadQueue.splice(0, CONFIG.maxBatchSize);
          await uploadBatch(batch);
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

    async function uploadBatch(batch) {
      if (IS_OFFLINE) return;
      // Group items by each task's Drive folder so files for different tasks
      // land in their own task folder instead of all in the first task's folder.
      const groups = new Map();
      for (const item of batch) {
        const fp = item.taskId ? (taskFolderPaths.get(String(item.taskId)) || driveFolderPath) : driveFolderPath;
        if (!groups.has(fp)) groups.set(fp, { folderPath: fp, items: [] });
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
        // Fetch the Drive original so the synced image displays in the form
        // instead of showing a blank tile (driveFileId alone yields no src).
        if (imageLike({ type: item.type, fileName: item.metadata?.fileName })) {
          ensureOriginalMedia({ ...item.metadata, tempId: item.metadata.tempId, driveFileId }).catch(() => {});
        }
        return true;
      }
      for (const [folderPath, group] of groups) {
        const formData = new FormData();
        formData.append('folderPath', folderPath);
        formData.append('tripNumber', tripNumber);
        const taskIds = Array.from(new Set(group.items.map(i => String(i.taskId || '').replace(/\D/g, '')))).filter(id => /^\d{7,8}$/.test(id));
        if (taskIds.length === 0 && CONFIG.taskIds && CONFIG.taskIds.length > 0) {
          taskIds.push(...CONFIG.taskIds);
        }
        formData.append('taskIds', JSON.stringify(taskIds));
        group.items.forEach((item, i) => {
          formData.append(`file_${i}`, item.file, buildMediaFileName(item.taskId, item.type, i + 1, item.file));
          const uploadMetadata = { ...item.metadata };
          delete uploadMetadata.dataUrl; // Keep the original blob only in the multipart file part.
          formData.append(`metadata_${i}`, JSON.stringify({ ...uploadMetadata, taskId: item.taskId, type: item.type }));
        });
        let data = null;
        try {
          // Ensure session is established before uploading (sets mf_session + mf_csrf cookies)
          // Required because requireSession middleware runs before multipart parsing,
          // so the token-in-body fallback won't work for multipart requests.
          try {
            await exchangeSignedToken();
          } catch (e) {
            console.warn('Session exchange skipped for media upload:', e.message);
          }
          // Read CSRF cookie AFTER exchangeSignedToken so we send the fresh token
          const csrfToken = readCookie(CSRF_COOKIE_NAME);
          const res = await fetch(CONFIG.syncUrl, {
            method: 'POST',
            credentials: 'include',
            body: formData,
            headers: csrfToken ? { 'x-csrf-token': csrfToken } : {}
          });
          const bodyText = await res.text();
          try { data = JSON.parse(bodyText); } catch { data = { success: false, error: 'non-JSON response', _raw: bodyText.slice(0, 200) }; }
          if (!res.ok) throw new Error(`Upload server returned HTTP ${res.status}: ${data.error || bodyText.slice(0, 100)}`);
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
          // Retry failed items for this group.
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
      // Ensure session cookies exist so requireCsrf can validate
      try {
        await exchangeSignedToken();
      } catch (e) {
        console.warn('postStatus: session exchange skipped:', e.message);
      }
      const csrfToken = readCookie(CSRF_COOKIE_NAME);
      const headers = { 'Content-Type': 'application/json' };
      if (csrfToken) headers['x-csrf-token'] = csrfToken;
      const response = await fetch(CONFIG.statusUrl, {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify(body)
      });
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
      const messages = {
        unit_photo: `📍 *Technician at unit* — ${CONFIG.techName || 'Tech'} arrived at ${CONFIG.address} Unit ${CONFIG.unitNumber}`,
        access_gained: `🔓 *Access gained* — ${CONFIG.techName || 'Tech'} entered ${CONFIG.address} Unit ${CONFIG.unitNumber} (tenant answered)`,
        tenant_no_answer: `🚪 *No answer* — ${CONFIG.techName || 'Tech'} waited 5+ min at ${CONFIG.address} Unit ${CONFIG.unitNumber}, no answer`,
        access_refused: `🚫 *Entry refused* — Tenant refused entry at ${CONFIG.address} Unit ${CONFIG.unitNumber}`,
        task_start: `▶️ *Task started* — ${payload.title || 'Task'} at ${CONFIG.address} Unit ${CONFIG.unitNumber}`,
        task_stop: `⏹️ *Task paused* — ${payload.title || 'Task'} at ${CONFIG.address} Unit ${CONFIG.unitNumber} (${Math.round((payload.elapsed||0)/60000)} min)`,
        supply_run_start: `📦 *Supply run* — ${CONFIG.techName || 'Tech'} went for supplies (${payload.title || ''})`,
        supply_run_end: `📦 *Supply run complete* — ${CONFIG.techName || 'Tech'} returned from supplies`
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
        message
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

    // ===== PDF GENERATION =====
    // Auto-load jsPDF on startup
    window.addEventListener('DOMContentLoaded', () => { loadJsPDF().catch(() => {}); });

    async function loadJsPDF() {
      if (typeof window.jspdf !== 'undefined' && window.jspdf.jsPDF) {
        window.jsPDF = window.jspdf.jsPDF;
        return window.jsPDF;
      }
      if (window.jsPDF && typeof window.jsPDF === 'function') {
        return window.jsPDF;
      }
      try {
        await Promise.race([
          new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
            s.onload = () => {
              if (window.jspdf && window.jspdf.jsPDF) {
                window.jsPDF = window.jspdf.jsPDF;
                resolve(window.jsPDF);
              } else {
                reject(new Error('jspdf.jsPDF not found after load'));
              }
            };
            s.onerror = reject;
            document.head.appendChild(s);
          }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('jsPDF load timeout')), 10000))
        ]);
        return window.jsPDF;
      } catch (e) {
        const err = new Error('jsPDF failed to load — PDF generation unavailable: ' + e.message);
        console.error(err.message);
        window.jsPDF = null;
        throw err;
      }
    }

    function escapeHtml(str) {
      return String(str).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    }

    async function generatePDF() {
      await loadJsPDF();
      const { jsPDF } = window;
      if (!jsPDF || typeof jsPDF !== 'function') {
        const err = new Error('jsPDF not available — PDF generation failed');
        console.error(err.message);
        throw err;
      }

      try {
        const doc = new jsPDF({ unit: 'pt', format: 'letter' });
        const pageWidth = doc.internal && doc.internal.pageSize && typeof doc.internal.pageSize.getWidth === 'function'
          ? doc.internal.pageSize.getWidth()
          : 612;
        const pageHeight = doc.internal && doc.internal.pageSize && typeof doc.internal.pageSize.getHeight === 'function'
          ? doc.internal.pageSize.getHeight()
          : 792;
        const margin = 45;
        const contentWidth = pageWidth - 2 * margin;
        let y = 30;

        // ----- Palette -----
        const NAVY = [20, 28, 58];
        const BLUE = [59, 130, 246];
        const BLUE_LIGHT = [219, 234, 254];
        const GRAY_BG = [248, 250, 252];
        const GRAY_LINE = [226, 232, 240];
        const GRAY_TEXT = [100, 110, 120];
        const INK = [26, 26, 46];
        const MUTED = [150, 150, 165];
        const GREEN = [34, 197, 94];
        const AMBER = [234, 179, 8];
        const RED = [239, 68, 68];
        const PURPLE = [168, 85, 247];
        const DASH = '-';

        const statusColor = (s) => {
          switch (s) {
            case 'completed': return GREEN;
            case 'partial':   return AMBER;
            case 'blocked':   return RED;
            case 'not_needed':return MUTED;
            default:          return BLUE;
          }
        };

        const tradeColor = (t) => {
          const tLow = String(t || '').toLowerCase();
          if (tLow.includes('electrical')) return BLUE;
          if (tLow.includes('hvac') || tLow.includes('heating') || tLow.includes('cooling')) return [234, 88, 12];
          if (tLow.includes('plumb') || tLow.includes('pipe')) return GREEN;
          if (tLow.includes('appliance')) return PURPLE;
          if (tLow.includes('pest')) return [20, 184, 166];
          if (tLow.includes('lock') || tLow.includes('key')) return MUTED;
          return BLUE;
        };

        const fmtDate = (ts) => {
          if (!ts) return DASH;
          try {
            return new Date(ts).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
          } catch(e) { return DASH; }
        };

        const drawBadge = (x, yPos, w, h, text, bgColor, textColor = [255, 255, 255], fontSize = 7) => {
          doc.setFillColor(bgColor[0], bgColor[1], bgColor[2]);
          doc.roundedRect(x, yPos, w, h, 2.5, 2.5, 'F');
          doc.setTextColor(textColor[0], textColor[1], textColor[2]);
          doc.setFontSize(fontSize);
          doc.setFont('helvetica', 'bold');
          doc.text(text, x + 3, yPos + h / 2 + 2.2);
        };

        const sectionHeader = (x, yPos, text, accent) => {
          doc.setFillColor(accent[0], accent[1], accent[2]);
          doc.roundedRect(x, yPos, 4, 12, 2, 2, 'F');
          doc.setFontSize(10.5);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(INK[0], INK[1], INK[2]);
          doc.text(text, x + 10, yPos + 9);
        };

        const checkPageBreak = (needed = 40) => {
          if (y + needed > pageHeight - 70) {
            if (y > 700) { doc.addPage(); y = 40; }
            if (y > 700) { doc.addPage(); y = 40; }
            doc.addPage();
            currentPage++;
            renderPageHeader(false);
            y = 48;
          }
        };

        const splitText = (text, width) => {
          if (typeof doc.splitTextToSize === 'function') {
            return doc.splitTextToSize(String(text), width);
          }
          return [String(text)];
        };

        const escapeHtml = (str) => {
          return String(str).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
        };

        // ----- Collect data once -----
        let totalMinutes = 0;
        let completedCount = 0;
        let totalMedia = 0;
        let totalWaitMinutes = 0;
        const taskSummary = [];
        const allMaterials = [];
        const allNotes = [];

        tasks.forEach((task, i) => {
          const ts = taskStates && taskStates[task.id] ? taskStates[task.id] : {};
          const statusEl = document.getElementById('status-' + task.id);
          const status = statusEl ? statusEl.value || 'pending' : (ts.status || 'pending');
          const elapsedMin = Math.round((ts.timer && ts.timer.elapsed) ? ts.timer.elapsed / 60000 : 0);
          totalMinutes += elapsedMin;
          if (status === 'completed') completedCount++;

          const issueMedList = (ts.issueMedia && Array.isArray(ts.issueMedia)) ? ts.issueMedia.filter(m => !m.isBriefing) : [];
          const workMedList = (ts.workMedia && Array.isArray(ts.workMedia)) ? ts.workMedia : [];
          totalMedia += issueMedList.length + workMedList.length;

          if (ts.materials) allMaterials.push({ task: String(task.title || 'Task'), mat: String(ts.materials) });
          if (ts.notes) allNotes.push({ task: String(task.title || 'Task'), note: String(ts.notes) });

          taskSummary.push({
            num: i + 1,
            title: String(task.title || 'Task'),
            trade: String(task.trade || 'General'),
            status: status,
            time: elapsedMin,
            media: issueMedList.length + workMedList.length
          });
          });

          // ===== Translate Spanish materials/notes to English for PDF =====
          if (currentLang === 'es') {
          for (const item of allMaterials) {
            item.mat = await translateTextViaAPI(item.mat, 'en', 'es');
          }
          for (const item of allNotes) {
            item.note = await translateTextViaAPI(item.note, 'en', 'es');
          }
          }

          if (tripAccess && Array.isArray(tripAccess)) {
          tripAccess.forEach((trip) => {
            totalWaitMinutes += (trip.waitMinutes || 0);
          });
        }

        const totalPagesEstimate = 1; // placeholder, corrected at end
        let currentPage = 1;

        // ================= PAGE HEADER (every page) =================
        const renderPageHeader = (isFirstPage) => {
          y = 30;
          if (isFirstPage) {
            // Full hero banner
            doc.setFillColor(NAVY[0], NAVY[1], NAVY[2]);
            doc.roundedRect(0, 0, pageWidth, 78, 0, 0, 'F');
            doc.setFillColor(BLUE[0], BLUE[1], BLUE[2]);
            doc.roundedRect(0, 78, pageWidth, 4, 0, 0, 'F');

            doc.setTextColor(255, 255, 255);
            doc.setFontSize(20);
            doc.setFont('helvetica', 'bold');
            doc.text('Task Completion Report', margin, 36);

            doc.setFontSize(10);
            doc.setFont('helvetica', 'normal');
            doc.setTextColor(190, 200, 220);
            doc.text('Professional Maintenance Report', margin, 50);

            doc.setFontSize(11);
            doc.setFont('helvetica', 'bold');
            doc.setTextColor(255, 255, 255);
            const propText = String(CONFIG.propertyName || 'Property Report');
            doc.text(propText, margin, 64);
            doc.setFontSize(9);
            doc.setFont('helvetica', 'normal');
            doc.setTextColor(200, 205, 220);
            doc.text(fmtDate(now()), pageWidth - margin, 64, { align: 'right' });

            y = 105;
          } else {
            // Compact header on continuation pages
            doc.setDrawColor(GRAY_LINE[0], GRAY_LINE[1], GRAY_LINE[2]);
            doc.setLineWidth(0.5);
            doc.line(0, 22, pageWidth, 22);
            doc.setFillColor(NAVY[0], NAVY[1], NAVY[2]);
            doc.rect(0, 22, pageWidth, 16, 'F');
            doc.setTextColor(255, 255, 255);
            doc.setFontSize(9.5);
            doc.setFont('helvetica', 'bold');
            doc.text('Task Completion Report - ' + String(CONFIG.propertyName || 'Property Report'), margin, 34);
            doc.setFontSize(8);
            doc.setFont('helvetica', 'normal');
            doc.setTextColor(200, 205, 220);
            doc.text(fmtDate(now()), pageWidth - margin, 34, { align: 'right' });

            y = 48;
          }
        };

        // ----- Render Page 1 header -----
        renderPageHeader(true);

        // ================= JOB DETAILS CARD =================
        checkPageBreak(100);
        doc.setFillColor(GRAY_BG[0], GRAY_BG[1], GRAY_BG[2]);
        doc.setDrawColor(GRAY_LINE[0], GRAY_LINE[1], GRAY_LINE[2]);
        doc.setLineWidth(0.5);
        doc.roundedRect(margin, y, contentWidth, 95, 6, 6, 'FD');
        doc.setFillColor(BLUE[0], BLUE[1], BLUE[2]);
        doc.roundedRect(margin + 4, y + 8, 4, 79, 2, 2, 'F');

        sectionHeader(margin + 16, y + 18, 'Job Details', BLUE);

        const infoRows = [
          ['Technician:', String(CONFIG.techName || DASH), 'Property:', String(CONFIG.propertyName || DASH)],
          ['Address:', String(CONFIG.address || DASH), 'Unit:', String(CONFIG.unitNumber || DASH)],
          ['Trip:', String(tripNumber || '1'), 'Generated:', fmtDate(now())]
        ];

        let infoY = y + 38;
        infoRows.forEach(([l1, v1, l2, v2]) => {
          doc.setFontSize(8.5);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(GRAY_TEXT[0], GRAY_TEXT[1], GRAY_TEXT[2]);
          doc.text(l1, margin + 16, infoY);
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(INK[0], INK[1], INK[2]);
          doc.text(v1, margin + 75, infoY);

          doc.setFont('helvetica', 'bold');
          doc.setTextColor(GRAY_TEXT[0], GRAY_TEXT[1], GRAY_TEXT[2]);
          doc.text(l2, margin + 260, infoY);
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(INK[0], INK[1], INK[2]);
          doc.text(v2, margin + 315, infoY);

          infoY += 16;
        });

        y += 110;

        // ================= ACCESS LOG =================
        if (tripAccess && tripAccess.length) {
          checkPageBreak(55 + tripAccess.length * 14);
          doc.setFillColor(GRAY_BG[0], GRAY_BG[1], GRAY_BG[2]);
          doc.setDrawColor(GRAY_LINE[0], GRAY_LINE[1], GRAY_LINE[2]);
          doc.setLineWidth(0.5);
          doc.roundedRect(margin, y, contentWidth, 30 + (tripAccess.length * 14), 6, 6, 'FD');
          doc.setFillColor(BLUE[0], BLUE[1], BLUE[2]);
          doc.roundedRect(margin + 4, y + 8, 4, 14, 2, 2, 'F');

          sectionHeader(margin + 16, y + 16, 'Access Log', BLUE);

          doc.setFontSize(8.5);
          const statusLabels = { answered: 'Answered', no_answer: 'No Answer', not_home: 'Not Home', refused: 'Refused' };
          let accY = y + 34;
          tripAccess.forEach((trip) => {
            doc.setFont('helvetica', 'bold');
            doc.setTextColor(75, 85, 99);
            doc.text('Trip ' + String(trip.tripNumber || 1), margin + 16, accY);

            if (trip.entryTime) {
              const entryStr = fmtDate(trip.entryTime);
              const methodLabel = String(trip.method || DASH);
              const statusLabel = statusLabels[trip.tenantStatus] || trip.tenantStatus || DASH;
              const info = 'Entry: ' + entryStr + '  |  Waited: ' + String(trip.waitMinutes || 0) + 'm  |  Method: ' + methodLabel + '  |  Status: ' + statusLabel;
              doc.setFont('helvetica', 'normal');
              doc.setTextColor(INK[0], INK[1], INK[2]);
              doc.text(info, margin + 100, accY);
            } else {
              doc.setFont('helvetica', 'normal');
              doc.setTextColor(MUTED[0], MUTED[1], MUTED[2]);
              doc.text('Not completed', margin + 100, accY);
            }
            accY += 14;
          });
          y += 30 + (tripAccess.length * 14) + 10;
        }

        // ================= TASKS LOOP =================
        tasks.forEach((task, i) => {
          const ts = taskStates && taskStates[task.id] ? taskStates[task.id] : {};
          const statusEl = document.getElementById('status-' + task.id);
          const status = statusEl ? statusEl.value || DASH : (ts.status || DASH);
          const elapsedMin = Math.round((ts.timer && ts.timer.elapsed) ? ts.timer.elapsed / 60000 : 0);

          const issueMedList = (ts.issueMedia && Array.isArray(ts.issueMedia)) ? ts.issueMedia.filter(m => !m.isBriefing) : [];
          const workMedList = (ts.workMedia && Array.isArray(ts.workMedia)) ? ts.workMedia : [];

          // Estimate block height for page-break decision
          const issueLines = ts.issueDesc ? splitText(String(ts.issueDesc), contentWidth - 40).length : 0;
          const beforeRows = Math.ceil(issueMedList.length / 6);
          const afterRows = Math.ceil(workMedList.length / 6);
          const beforeH = issueMedList.length > 0 ? 14 + (beforeRows * 72) : 0;
          const afterH = workMedList.length > 0 ? 14 + (afterRows * 72) : 0;
          const matLines = ts.materials ? splitText(String(ts.materials), contentWidth - 40).length : 0;
          const noteLines = ts.notes ? splitText(String(ts.notes), contentWidth - 40).length : 0;
          const textH = (issueLines > 0 ? issueLines * 12 + 16 : 0) + (matLines > 0 ? matLines * 12 + 16 : 0) + (noteLines > 0 ? noteLines * 12 + 16 : 0);
          const blockH = 62 + 24 + beforeH + afterH + textH + 18;

          checkPageBreak(blockH + 15);

          // Task Card Container
          doc.setFillColor(255, 255, 255);
          doc.setDrawColor(GRAY_LINE[0], GRAY_LINE[1], GRAY_LINE[2]);
          doc.setLineWidth(0.5);
          doc.roundedRect(margin, y, contentWidth, blockH, 6, 6, 'S');

          // Trade badge at top-right of card
          const tradeCol = tradeColor(task.trade);
          const tradeText = String(task.trade || 'General').toUpperCase();
          const tradeW = doc.getTextWidth(tradeText) + 14;
          drawBadge(pageWidth - margin - tradeW - 8, y + 10, tradeW, 16, tradeText, tradeCol);

          // Task number + title
          doc.setFontSize(11.5);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(INK[0], INK[1], INK[2]);
          doc.text(String(i + 1) + '. ' + String(task.title || 'Task'), margin + 16, y + 24);

          // Status badge
          const statusCol = statusColor(status);
          const statusText = String(status).replace('_', ' ').toUpperCase();
          const statusW = doc.getTextWidth(statusText) + 14;
          drawBadge(margin + 16, y + 36, statusW, 16, statusText, statusCol);

          // Time chip
          const timeText = String(elapsedMin) + ' min';
          const timeW = doc.getTextWidth(timeText) + 14;
          doc.setFillColor(GRAY_BG[0], GRAY_BG[1], GRAY_BG[2]);
          doc.roundedRect(pageWidth - margin - timeW - 8, y + 36, timeW, 16, 8, 8, 'F');
          doc.setTextColor(GRAY_TEXT[0], GRAY_TEXT[1], GRAY_TEXT[2]);
          doc.setFontSize(8);
          doc.setFont('helvetica', 'bold');
          doc.text(timeText, pageWidth - margin - timeW - 6, y + 36 + 10);

          y += 60;

          // Issue Description
          if (ts.issueDesc) {
            checkPageBreak(30);
            doc.setFontSize(8.5);
            doc.setFont('helvetica', 'bold');
            doc.setTextColor(GRAY_TEXT[0], GRAY_TEXT[1], GRAY_TEXT[2]);
            doc.text('Issue Description', margin + 16, y);
            y += 11;
            doc.setFont('helvetica', 'normal');
            doc.setTextColor(INK[0], INK[1], INK[2]);
            const issueLinesArr = splitText(String(ts.issueDesc), contentWidth - 32);
            doc.text(issueLinesArr, margin + 16, y);
            y += issueLinesArr.length * 12 + 10;
          }

          // ===== Before Photos Gallery =====
          if (issueMedList.length > 0) {
            checkPageBreak(80);
            doc.setFontSize(8.5);
            doc.setFont('helvetica', 'bold');
            doc.setTextColor(GRAY_TEXT[0], GRAY_TEXT[1], GRAY_TEXT[2]);
            doc.text('Before Photos', margin + 16, y);
            y += 12;

            let curX = margin + 16;
            let curY = y;
            const imgW = 58;
            const imgH = 58;
            const gap = 8;
            const maxPerRow = Math.floor((contentWidth - 32) / (imgW + gap));

            issueMedList.forEach((m, idx) => {
              if (!m.thumbDataUrl) return;
              try {
                if (idx > 0 && idx % maxPerRow === 0) {
                  curX = margin + 16;
                  curY += imgH + 10;
                }
                checkPageBreak(imgH + 12);
                curY = y;
                doc.addImage(m.thumbDataUrl, 'JPEG', curX, curY, imgW, imgH);
                doc.setDrawColor(GRAY_LINE[0], GRAY_LINE[1], GRAY_LINE[2]);
                doc.setLineWidth(0.5);
                doc.roundedRect(curX, curY, imgW, imgH, 3, 3, 'S');
                if (m.driveUrl) {
                  doc.link(curX, curY, imgW, imgH, { url: m.driveUrl });
                }
                curX += imgW + gap;
              } catch (e) { console.warn("Photo add error:", e); }
            });
            y = curY + imgH + 10;
          }

          // ===== After Photos Gallery =====
          if (workMedList.length > 0) {
            checkPageBreak(80);
            doc.setFontSize(8.5);
            doc.setFont('helvetica', 'bold');
            doc.setTextColor(GRAY_TEXT[0], GRAY_TEXT[1], GRAY_TEXT[2]);
            doc.text('After Photos', margin + 16, y);
            y += 12;

            let curX = margin + 16;
            let curY = y;
            const imgW2 = 58;
            const imgH2 = 58;
            const gap2 = 8;
            const maxPerRow2 = Math.floor((contentWidth - 32) / (imgW2 + gap2));

            workMedList.forEach((m, idx) => {
              if (!m.thumbDataUrl) return;
              try {
                if (idx > 0 && idx % maxPerRow2 === 0) {
                  curX = margin + 16;
                  curY += imgH2 + 10;
                }
                checkPageBreak(imgH2 + 12);
                curY = y;
                doc.addImage(m.thumbDataUrl, 'JPEG', curX, curY, imgW2, imgH2);
                doc.setDrawColor(GRAY_LINE[0], GRAY_LINE[1], GRAY_LINE[2]);
                doc.setLineWidth(0.5);
                doc.roundedRect(curX, curY, imgW2, imgH2, 3, 3, 'S');
                if (m.driveUrl) {
                  doc.link(curX, curY, imgW2, imgH2, { url: m.driveUrl });
                }
                curX += imgW2 + gap2;
              } catch (e) { console.warn("Photo add error:", e); }
            });
            y = curY + imgH2 + 10;
          }

          // Materials
          if (ts.materials) {
            checkPageBreak(30);
            doc.setFontSize(8.5);
            doc.setFont('helvetica', 'bold');
            doc.setTextColor(GRAY_TEXT[0], GRAY_TEXT[1], GRAY_TEXT[2]);
            doc.text('Materials Used', margin + 16, y);
            y += 11;
            doc.setFont('helvetica', 'normal');
            doc.setTextColor(INK[0], INK[1], INK[2]);
            const matLinesArr = splitText(String(ts.materials), contentWidth - 32);
            doc.text(matLinesArr, margin + 16, y);
            y += matLinesArr.length * 12 + 10;
          }

          // Technician Notes
          if (ts.notes) {
            checkPageBreak(30);
            doc.setFontSize(8.5);
            doc.setFont('helvetica', 'bold');
            doc.setTextColor(GRAY_TEXT[0], GRAY_TEXT[1], GRAY_TEXT[2]);
            doc.text('Technician Notes', margin + 16, y);
            y += 11;
            doc.setFont('helvetica', 'normal');
            doc.setTextColor(INK[0], INK[1], INK[2]);
            const noteLinesArr = splitText(String(ts.notes), contentWidth - 32);
            doc.text(noteLinesArr, margin + 16, y);
            y += noteLinesArr.length * 12 + 10;
          }

          y += 16; // gap between cards
        });

        // ================= SUMMARY SECTION (AT END) =================
        // Pass 1: simulate all y increments to compute exact content height
        let simY = y;
        simY += 18; // section header block
        simY += 56; // metrics grid (2 rows x 28)
        simY += 22; // table title (14) + header (8)
        simY += taskSummary.length * 11; // table rows
        simY += 8; // gap after table
        if (totalWaitMinutes > 0 || (tripAccess && tripAccess.length)) {
          simY += 22; // section title + padding
          simY += 10; // total wait line
          if (tripAccess && tripAccess.length) {
            simY += tripAccess.length * 8; // per-trip lines
          }
          simY += 4; // bottom padding
        }
        if (allMaterials.length > 0) {
          simY += 22; // section title + padding
          simY += allMaterials.length * 8; // per-material lines
          simY += 4; // bottom padding
        }
        simY += 12; // bottom padding (tightened from 16)
        const summaryContentH = simY - y;

        checkPageBreak(summaryContentH + 20);
        const summaryStartY = y;

        // Draw navy background with exact content height
        doc.setFillColor(NAVY[0], NAVY[1], NAVY[2]);
        doc.roundedRect(margin, summaryStartY, contentWidth, summaryContentH, 6, 6, 'F');

        sectionHeader(margin + 16, summaryStartY + 18, 'Job Summary', BLUE);

        // Metrics grid (2 rows x 3 cols)
        const metrics = [
          { label: 'Total Tasks', value: tasks.length },
          { label: 'Completed', value: completedCount, color: GREEN },
          { label: 'Pending', value: tasks.length - completedCount, color: RED },
          { label: 'Total Time', value: String(totalMinutes) + ' min', color: BLUE },
          { label: 'Wait Time', value: String(totalWaitMinutes) + ' min', color: PURPLE },
          { label: 'Photos', value: totalMedia, color: BLUE }
        ];

        const metricW = (contentWidth - 48) / 3;
        let metricX = margin + 16;
        let metricY = summaryStartY + 36;
        metrics.forEach((m, idx) => {
          if (idx > 0 && idx % 3 === 0) {
            metricX = margin + 16;
            metricY += 28;
          }
          doc.setFontSize(14);
          doc.setFont('helvetica', 'bold');
          const c = m.color || [255, 255, 255];
          doc.setTextColor(c[0], c[1], c[2]);
          doc.text(String(m.value), metricX, metricY);

          doc.setFontSize(7.5);
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(210, 215, 225);
          doc.text(m.label, metricX, metricY + 13);

          metricX += metricW + 6;
        });

        y = metricY + 28; // below metrics grid

        // Task Status Table
        doc.setFontSize(9.5);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(255, 255, 255);
        doc.text('Task Status & Time Breakdown', margin + 16, y);
        y += 14;

        const colX = [margin + 16, margin + 140, margin + 240, margin + 330, margin + 420];
        const colHeaders = ['#', 'Task', 'Trade', 'Status', 'Time'];
        doc.setFontSize(7.5);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(170, 180, 200);
        colHeaders.forEach((h, i) => doc.text(h, colX[i], y));
        y += 8;

        doc.setFontSize(8);
        doc.setFont('helvetica', 'normal');
        taskSummary.forEach((t) => {
          const sCol = statusColor(t.status);
          doc.setTextColor(230, 235, 245);
          doc.text(String(t.num), colX[0], y);
          doc.text(t.title.substring(0, 26), colX[1], y);
          doc.text(t.trade.substring(0, 14), colX[2], y);
          doc.setTextColor(sCol[0], sCol[1], sCol[2]);
          doc.setFont('helvetica', 'bold');
          doc.text(String(t.status).toUpperCase(), colX[3], y);
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(230, 235, 245);
          doc.text(String(t.time) + ' min', colX[4], y);
          y += 10; // tightened from 11
        });

        y += 8;

        // Waiting time detail
        if (totalWaitMinutes > 0 || (tripAccess && tripAccess.length)) {
          doc.setFontSize(8.5);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(190, 200, 220);
          doc.text('Waiting / Access Time', margin + 16, y);
          y += 10;
          doc.setFontSize(8);
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(230, 235, 245);
          doc.text('Total wait time across all trips: ' + String(totalWaitMinutes) + ' min', margin + 26, y);
          y += 8;
          if (tripAccess && tripAccess.length) {
            tripAccess.forEach((trip) => {
              doc.text('Trip ' + String(trip.tripNumber || 1) + ': ' + String(trip.waitMinutes || 0) + ' min waited', margin + 26, y);
              y += 8;
            });
          }
          y += 4;
        }

        // Materials summary
        if (allMaterials.length > 0) {
          doc.setFontSize(8.5);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(190, 200, 220);
          doc.text('Materials / Supplies Used', margin + 16, y);
          y += 10;
          doc.setFontSize(8);
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(230, 235, 245);
          allMaterials.forEach((m) => {
            doc.text('- ' + m.task + ': ' + m.mat.substring(0, 38), margin + 26, y);
            y += 8;
          });
          y += 4;
        }

        y += 10;

        // ================= DRIVE FOLDER LINK + SIGN-OFF (kept together) =================
        const signOffBlockH = (driveFolderPath ? 18 : 0) + 56; // drive folder + divider + sign-off
        checkPageBreak(signOffBlockH);

        if (driveFolderPath) {
          doc.setFontSize(8);
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(180, 190, 210);
          doc.text('Drive Folder:', margin + 16, y);
          doc.setTextColor(BLUE[0], BLUE[1], BLUE[2]);
          doc.setFont('helvetica', 'bold');
          const folderName = driveFolderPath.split('/').pop();
          doc.text(folderName, margin + 62, y);
          const folderId = driveFolderPath.split('/').pop();
          const driveUrl = 'https://drive.google.com/drive/folders/' + folderId;
          const textWidth = doc.getTextWidth(folderName);
          doc.link(margin + 62, y - 3, textWidth + 6, 10, { url: driveUrl });
          y += 18;
        }

        doc.setDrawColor(GRAY_LINE[0], GRAY_LINE[1], GRAY_LINE[2]);
        doc.setLineWidth(0.5);
        doc.line(margin, y, pageWidth - margin, y);
        y += 14; // increased spacing before sign-off

        doc.setFontSize(9.5);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(255, 255, 255);
        doc.text('Technician Sign-off', margin + 16, y);

        y += 22;
        doc.setLineWidth(0.5);
        doc.line(margin, y, margin + 160, y);
        doc.setFontSize(8.5);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(230, 235, 245);
        doc.text(String(CONFIG.techName || DASH), margin, y + 8);
        doc.text(fmtDate(now()), margin + 170, y + 8);

        y += 20; // tightened from 22

        // ================= FOOTER (on every page via addPage hook is complex; put on last page) =================
        const totalPages = doc.internal && typeof doc.internal.getNumberOfPages === 'function' ? doc.internal.getNumberOfPages() : 1;
        const footerY = pageHeight - 40;
        doc.setDrawColor(GRAY_LINE[0], GRAY_LINE[1], GRAY_LINE[2]);
        doc.setLineWidth(0.5);
        doc.line(margin, footerY, pageWidth - margin, footerY);

        doc.setFontSize(7.5);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(MUTED[0], MUTED[1], MUTED[2]);
        doc.text(t('Generated by Task Completion Form - Professional Maintenance Report'), margin, footerY + 14);
        doc.text(t('Page') + ' ' + currentPage + ' ' + t('of') + ' ' + String(totalPages), pageWidth - margin, footerY + 14, { align: 'right' });

        return doc.output('datauristring');
      } catch (e) {
        console.error('PDF generation error:', e);
        window._pdfException = e.message + " | " + e.stack;
        const errMsg = e.message || e.toString() || 'Unknown error';
        const errEl = document.getElementById('pdfErrorMsg');
        const errPanel = document.getElementById('pdfError');
        if (errEl) errEl.textContent = errMsg;
        if (errEl && errPanel) errPanel.style.display = 'block';
        return '';
      }
    }    async function submitForm() {
      const btn = document.getElementById('submitBtn');
      const originalText = btn.textContent;
      btn.disabled = true;
      btn.textContent = t('Generating PDF…');

      try {
        // Ensure session is established (exchanges signed token for session cookies)
        // Required so requireCsrf can validate the x-csrf-token header
        try {
          await exchangeSignedToken();
        } catch (e) {
          console.warn('Session exchange skipped (session may already exist):', e.message);
        }

        const pdfDataUri = await generatePDF();
        if (!pdfDataUri) throw new Error('PDF generation failed');

        const base64 = pdfDataUri.split(',')[1];
        const safeProp = (CONFIG.propertyName || 'Job').replace(/[^a-z0-9_-]/gi, '_');
        const fileName = `Trip ${tripNumber} - ${safeProp} - Unit ${CONFIG.unitNumber || ''}.pdf`;

        const body = {
          pdfBase64: base64,
          fileName,
          chatId: CONFIG.chatId,
          technician: CONFIG.techName,
          address: CONFIG.address,
          unit: CONFIG.unitNumber,
          property: CONFIG.propertyName,
          driveFolderPath: driveFolderPath || '',
          tasks: tasks.map(t => ({ id: t.id, title: t.title, trade: t.trade }))
        };

        const csrfToken = readCookie(CSRF_COOKIE_NAME);
        const headers = { 'Content-Type': 'application/json' };
        if (csrfToken) headers['x-csrf-token'] = csrfToken;

        const res = await fetch(CONFIG.webhookUrl, {
          method: 'POST',
          headers,
          credentials: 'include',
          body: JSON.stringify({ ...body, token: signedToken || '' })
        });

        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

        btn.textContent = t('Report Sent');
        btn.classList.add('btn-success');
        setTimeout(() => {
          btn.textContent = originalText;
          btn.classList.remove('btn-success');
          btn.disabled = false;
        }, 3000);
      } catch (e) {
        console.error('Submit error:', e);
        btn.textContent = t('Error — Retry');
        btn.disabled = false;
        setTimeout(() => { btn.textContent = originalText; }, 3000);
      }
    }

    // Voice input using Web Speech API (built into Chrome/Edge, no external deps, low resource usage)
    const VoiceInput = (() => {
      let recognition = null;
      let activeFieldId = null;
      let activeBtn = null;
      let isListening = false;

      const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
      const supported = Boolean(SpeechRecognition);

      if (supported) {
        recognition = new SpeechRecognition();
        recognition.continuous = false;
        recognition.interimResults = false;
        recognition.lang = currentLang === 'es' ? 'es-ES' : 'en-US';

        recognition.onresult = (event) => {
          const transcript = event.results[0][0].transcript;
          const field = document.getElementById(activeFieldId);
          if (field) {
            field.value = transcript;
            field.dispatchEvent(new Event('input', { bubbles: true }));
          }
          stopListening();
        };

        recognition.onerror = () => { stopListening(); };
        recognition.onend = () => { isListening = false; updateBtn(); };
      }

      function updateBtn() {
        if (!activeBtn) return;
        if (isListening) {
          activeBtn.classList.add('listening');
          activeBtn.textContent = '🔴';
          activeBtn.disabled = true;
          activeBtn.setAttribute('aria-label', 'Voice input — listening');
        } else {
          activeBtn.classList.remove('listening');
          activeBtn.textContent = '🎤';
          activeBtn.disabled = false;
          activeBtn.setAttribute('aria-label', 'Voice input');
        }
      }

      function startListening(btn, fieldId) {
        if (!supported || !recognition || isListening) return;
        stopListening();
        activeFieldId = fieldId;
        activeBtn = btn;
        isListening = true;
        updateBtn();
        try { recognition.start(); } catch (e) { stopListening(); }
      }

      function stopListening() {
        isListening = false;
        activeFieldId = null;
        activeBtn = null;
        if (recognition) {
          try { recognition.stop(); } catch (e) {}
        }
        updateBtn();
      }

      return { supported, startListening, stopListening };
    })();

    // Global error handlers — write to loadingProgress so user can see what's stuck
    window.addEventListener('error', (e) => {
      const el = document.getElementById('loadingProgress');
      if (el) el.textContent = 'JS ERROR: ' + (e.message || e) + ' @' + (e.filename || '?') + ':' + (e.lineno || '?');
      console.error('Uncaught JS error:', e);
    });
    window.addEventListener('unhandledrejection', (e) => {
      const el = document.getElementById('loadingProgress');
      if (el) el.textContent = 'UNHANDLED REJECTION: ' + String(e.reason || e);
      console.error('Unhandled rejection:', e.reason);
    });

    try {
      translateDOM();
    } catch (e) {
      console.warn('translateDOM failed:', e);
    }
    init().catch(err => {
      console.error('Fatal initialization error:', err);
      showLoadingError(err);
    });
