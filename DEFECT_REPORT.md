# Frontend Defect Report — MaintenanceForm_GSuite_Working

**Repository:** `C:/Users/user/Desktop/MaintenanceForm_GSuite_Working`
**HEAD Commit:** Current
**Date:** 2027-01-01

---

## Summary

| Severity | Count |
|----------|-------|
| Critical | 4 |
| High | 7 |
| Medium | 11 |
| Low | 6 |
| **Total** | **28** |

---

## Defects by Category

### 1. Form Initialization & Task Prefill

| # | File | Function | Defect | Root Cause | Severity | Suggested Fix |
|---|------|----------|--------|------------|----------|---------------|
| 1 | `js/app.js` (config.js section) | `tasks` array initialization (line 43-45) | **Silent fallback to DEMO_TASKS when URL params incomplete** — If `taskIds` exists but `taskTitles` or `taskTrades` is missing/empty, the ternary condition fails and demo tasks are used instead, discarding real task IDs from URL. | The condition `CONFIG.taskIds.length && CONFIG.taskTitles.length && CONFIG.taskTrades.length` requires all three arrays to have equal non-zero length. A missing `titles` or `trades` param (common when backend sends only IDs) triggers demo mode. | **Critical** | Change to: `CONFIG.taskIds.length ? CONFIG.taskIds.map(...) : DEMO_TASKS` and provide defaults per-index: `title: CONFIG.taskTitles[i] || \`Task ${id}\`, trade: CONFIG.taskTrades[i] || 'General'`. |
| 2 | `js/app.js` (config.js) | `applyTestBriefings()` (line 640-650) | **Test briefings overwrite technician-entered issue descriptions** — `applyTestBriefings()` runs during init (step 5) and fills `issueDesc`/`technicianActions` if empty, but `TEST_ISSUE_BRIEFINGS` includes real task IDs (e.g., `12999998`, `12000001`). If a real task matches, pre-filled briefing text appears as if technician typed it. | `applyTestBriefings()` iterates all `TEST_ISSUE_BRIEFINGS` keys and writes to `taskStates[taskId]` if the field is empty. Production task IDs can collide with test keys. | **High** | Gate `applyTestBriefings()` behind a debug flag or `NODE_ENV !== 'production'`. Or prefix test keys with `test-` and only apply when `CONFIG.isDemo === true`. |
| 3 | `js/modules/init.js` | `init()` (line 19-97) | **No validation that required URL params exist before proceeding** — `tech`, `property`, `unit`, `taskIds`, `chatId` are optional in CONFIG. Form initializes with empty strings, leading to broken Drive folder paths, failed submissions, and confusing UI. | `params.get()` returns `''` if missing; no early-exit or redirect to error page. | **High** | Add early validation in `init()`: if `!CONFIG.techName || !CONFIG.propertyName || !CONFIG.unitNumber || !CONFIG.taskIds.length || !CONFIG.chatId` → show error screen with "Invalid form link — contact dispatcher" and stop. |
| 4 | `js/modules/init.js` | `populateStaticFields()` (line 117-123) | **Address display duplicates unit number when address already contains "Unit NNN"** — Regex `/\\s*unit\\s*\\d+/i` only strips "unit" prefix, not "Unit #", "Unit-", "Apt", etc. Result: "123 Main St Unit 204 Unit 204". | Regex is too narrow; real addresses use varied formats. | **Medium** | Use broader regex: `/\\s*(unit|apt|apartment|#)\\s*[\\w-]+/i` and normalize to single `Unit ${CONFIG.unitNumber}`. |

---

### 2. Camera & Multiple-Photo Handling

| # | File | Function | Defect | Root Cause | Severity | Suggested Fix |
|---|------|----------|--------|------------|----------|---------------|
| 5 | `js/modules/media.js` | `openMediaCamera()` (line 431-455) | **Camera modal opens but `capture="environment"` not enforced on the file input** — The camera modal uses `getUserMedia` directly, but the fallback file inputs (`issueCameraInput`, `workCameraInput`) have `capture="environment"` only on the camera-specific input, not the multi-file input. On iOS Safari, the multi-file picker ignores `capture` and opens photo library instead of camera. | Two separate file inputs: one with `capture="environment"` (camera), one with `multiple` (gallery). The "Take photo (multi)" button clicks the camera input, but iOS requires `capture` on the input that receives the click. | **Critical** | Unify: single `<input type="file" accept="image/*" capture="environment" multiple>` and handle both camera and gallery in one `onchange`. Remove the separate camera-only input. |
| 6 | `js/modules/media.js` | `captureMediaPhoto()` (line 520-555) | **No validation that `mediaCameraTarget` is set before capturing** — If user opens camera modal, switches tasks, then clicks capture, `mediaCameraTarget` may be stale or null, causing photos to be attached to wrong task or crash. | `mediaCameraTarget` is set in `openMediaCamera()` but cleared in `closeMediaCameraKeepPhotos()`. No guard in `captureMediaPhoto()`. | **High** | Add guard: `if (!mediaCameraTarget) { console.error('No active camera target'); return; }` at start of `captureMediaPhoto()`. |
| 7 | `js/modules/media.js` | `cancelMediaCamera()` (line 462-484) | **Cancel deletes photos from task state but NOT from upload queue if upload already started** — `removeQueuedUpload()` is called, but if upload is in-flight (`isSyncing=true`), the file may already be sent to Drive. Orphaned Drive files remain. | `flushUploadQueue()` processes batches asynchronously; `cancelMediaCamera()` synchronously removes from queue but cannot abort in-flight `fetch`. | **High** | Track in-flight uploads by `tempId`. In `cancelMediaCamera()`, also call `deleteFromDrive(tempId)` for any item with `driveFileId`. Or disable cancel button while `isSyncing` for that session's photos. |
| 8 | `js/modules/media.js` | `openMediaCamera()` (line 431-455) | **Media camera modal title not translated when language switches** — Title set via `title.textContent = type === 'issue' ? t('Take Before Photos') : t('Take Work Photos')` but `setLang()` only re-renders tasks/access log, not open modals. | `setLang()` calls `renderTasks()` and `renderAccessLog()` but modals are not re-rendered. | **Medium** | In `setLang()`, if `mediaCameraModal` is visible (not hidden), update its title and button labels dynamically. |
| 9 | `js/modules/media.js` | `mediaCameraSessionPhotos` (line 429) | **Session photo array persists across task switches** — If user takes photos for Task A issue, closes modal, opens Task B work camera, `mediaCameraSessionPhotos` is reset (good), but `deleteLastMediaPhoto()` uses `mediaCameraSessionPhotos` which only tracks current session. No way to delete a photo from a previous session without reopening that specific camera modal. | `mediaCameraSessionPhotos` is cleared on `openMediaCamera()` and `closeMediaCameraKeepPhotos()`. Photos from earlier sessions are only deletable via the media grid delete button, not the camera modal. | **Low** | This is a UX limitation, not a bug. Document: "Use media grid delete button for photos from previous sessions." |

---

### 3. Photo Compression & Previews

| # | File | Function | Defect | Root Cause | Severity | Suggested Fix |
|---|------|----------|--------|------------|----------|---------------|
| 10 | `js/modules/media.js` | `compressImageForUpload()` (line 4-37) | **HEIC/HEIF files not compressed — uploaded as-is, may exceed Drive limits** — `file.type` for HEIC is `image/heic` or `image/heif`; `createImageBitmap` supports HEIC in Chrome 100+/Safari 15+, but `canvas.toBlob('image/jpeg')` re-encodes. However, the threshold check `file.size <= CONFIG.imageCompressionThreshold` (1MB) skips compression for small HEICs, but large HEICs >1MB go through compression path. **Actual defect:** `createImageBitmap` with HEIC fails silently on some browsers (Firefox, older Safari), `catch` returns original file — **no compression attempted, original HEIC uploaded**. | `createImageBitmap` throws on unsupported formats; `catch` block returns `file` unchanged. No fallback to server-side conversion or warning. | **High** | Add format detection: if `file.type.includes('heic') || file.type.includes('heif')`, show warning "HEIC photos may not upload — convert to JPEG first" and/or use `heic2any` polyfill (adds ~50KB). At minimum, log warning and set `syncStatus: 'warning'`. |
| 11 | `js/modules/media.js` | `createThumbnail()` (line 40-68) | **Video thumbnails are hardcoded SVG, not actual video frames** — Returns static "VIDEO RECORDING" SVG for all videos. Technician cannot verify which video is which in preview grid. | No `createVideoThumbnail()` implementation; `createImageBitmap` doesn't work on video blobs. | **Medium** | Implement video frame extraction: `const video = document.createElement('video'); video.src = URL.createObjectURL(file); video.currentTime = 1; video.onseeked = () => { canvas.drawImage(video, ...); }`. |
| 12 | `js/modules/media.js` | `mediaDisplayUrl()` (line 101-103) | **Priority order wrong: `thumbDataUrl` preferred over `driveOriginalUrls`** — Returns `driveOriginalUrls.get(key) || media.thumbDataUrl || media.dataUrl`. When original is restored from Drive, `driveOriginalUrls` has the high-res blob URL, but `thumbDataUrl` (low-res) is returned first if `driveOriginalUrls` key missing. Actually the order is correct (driveOriginalUrls first), but `driveOriginalUrls` key is `tempId || driveFileId` while `mediaDisplayUrl` uses `media.tempId || media.driveFileId`. If `media` has `driveFileId` but no `tempId` (restored state), key matches. **Real defect:** `mediaDisplayUrl` creates new `URL.createObjectURL(media.file)` as fallback, but `media.file` is `null` for restored state → returns empty string → broken image. | Restored media has `file: null`. Fallback `media.file ? URL.createObjectURL(media.file) : ''` returns `''`. | **High** | Change fallback: `media.driveUrl ? media.driveUrl : (media.file ? URL.createObjectURL(media.file) : media.dataUrl || media.thumbDataUrl || '')`. Ensure `driveUrl` is used for restored media. |
| 13 | `js/modules/dom.js` | `renderTaskMedia()` (line 513-565) | **`mediaDisplayUrl(m)` can return empty string → broken image icon in grid** — When `m.file` is null (restored state) and `driveOriginalUrls` not yet populated (hydration pending), `mediaDisplayUrl` returns `''`. `<img src="">` triggers browser to request current page URL, showing corrupted thumbnail. | `hydrateRestoredMedia()` runs asynchronously after `renderTasks()`. Race condition: render runs before hydration completes. | **High** | In `renderTaskMedia()`, if `imgSrc` is falsy, use placeholder SVG: `imgSrc || 'data:image/svg+xml;base64,PHN2Zy...'`. Or defer rendering media until `hydrateRestoredMedia()` resolves. |
| 14 | `js/modules/media.js` | `ensureOriginalMedia()` (line 104-122) | **No deduplication: same Drive file downloaded multiple times if opened in preview from different grids** — `driveOriginalUrls` keyed by `tempId || driveFileId`. If same file appears in issue and work media (different `tempId`), downloaded twice. | `tempId` differs per upload session; `driveFileId` same but key check uses `tempId` first. | **Low** | Normalize key: always use `driveFileId` as primary key when available. `const key = media.driveFileId || media.tempId;`. |

---

### 4. PDF Generation (jsPDF)

| # | File | Function | Defect | Root Cause | Severity | Suggested Fix |
|---|------|----------|--------|------------|----------|---------------|
| 15 | `js/modules/init.js` | `generatePDF()` (line 45-721) | **jsPDF loaded from CDN with no integrity hash — supply-chain risk** — `<script src="https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js">` loaded dynamically. If CDN compromised, malicious code executes in technician's browser with form data access. | No `integrity` attribute, no fallback to local copy. | **Critical** | Add Subresource Integrity: `s.integrity = 'sha512-...'`. Or bundle jsPDF locally (it's 200KB minified). |
| 16 | `js/modules/init.js` | `generatePDF()` (line 183-191) | **Spanish→English translation during PDF generation is sequential and blocks UI** — `translateTextViaAPI()` called in loop for each material/note. Each call does `fetch` with 4s timeout. 10 materials = 40s blocked. No progress indicator. | `await translateTextViaAPI()` inside `for...of` loop. | **High** | Batch translations: collect all Spanish texts, single `fetch` to `/api/translate-batch`, or parallelize with `Promise.all()` and show "Translating..." spinner. |
| 17 | `js/modules/init.js` | `generatePDF()` (line 422-442) | **Photo addition to PDF fails silently — no user feedback** — `doc.addImage()` wrapped in `try/catch` that only `console.warn`s. If thumbnail data URL corrupted (e.g., truncated), photo omitted from PDF with no indication. | `catch (e) { console.warn("Photo add error:", e); }` swallows error. | **Medium** | Track failed images; at end of PDF generation, if any failed, add a page note: "⚠️ N photos could not be embedded — see Drive folder for originals." |
| 18 | `js/modules/init.js` | `generatePDF()` (line 540-545) | **Summary section height calculation (`simY`) inaccurate for multi-page tasks** — `simY` simulates content height but doesn't account for page breaks inside task cards. If a task card splits across pages, `summaryContentH` is wrong, causing summary to overlap or leave large gaps. | `checkPageBreak` adds pages during real render, but `simY` assumes continuous flow. | **Medium** | Use jsPDF's `getTextDimensions` and measure actual rendered positions, or render summary on a new page unconditionally (`doc.addPage()` before summary). |
| 19 | `js/modules/init.js` | `generatePDF()` (line 660-674) | **Drive folder link uses folder name as file ID — broken link** — `const folderId = driveFolderPath.split('/').pop();` assumes last path segment is Drive folder ID. But `driveFolderPath` is a human-readable path like `"Grand Palm Apartments/Unit 204/2026-12-31/12888888-Trip1"`, not a Drive ID. Link becomes `https://drive.google.com/drive/folders/12888888-Trip1` → 404. | Server returns `folderPath` as display path, not Drive folder ID. The actual Drive folder ID is not stored in frontend. | **Critical** | Backend must return `driveFolderId` alongside `folderPath`. Frontend: `const driveUrl = 'https://drive.google.com/drive/folders/' + driveFolderId;`. Store `driveFolderId` in `CONFIG` or global state. |

---

### 5. English/Spanish Switching (i18n)

| # | File | Function | Defect | Root Cause | Severity | Suggested Fix |
|---|------|----------|--------|------------|----------|---------------|
| 20 | `js/modules/config.js` | `translateDOM()` (line 265-286) | **Only translates text nodes matching `${t('key')}` pattern — misses static HTML text** — `translateDOM()` walks text nodes and replaces `${t('key')}` patterns. But `index.html` contains raw English text (e.g., "Task Completion Form", "Technician:", "Property:") without `${t()}` wrappers. These never translate. | HTML authored with raw English; translation map only covers dynamic `${t()}` placeholders. | **High** | Option A: Wrap all static text in HTML with `<span data-i18n="key">English</span>` and update `translateDOM()` to use `data-i18n` attributes. Option B: Keep `${t()}` in HTML but requires templating. |
| 21 | `js/modules/config.js` | `setLang()` (line 288-309) | **Switching to Spanish triggers `preloadTaskTranslations()` which calls API per-task — slow, blocks UI** — `preloadTaskTranslations()` iterates tasks and calls `translateTextViaAPI()` sequentially for `issueDesc` and `technicianActions`. No caching across sessions (cache is in-memory only). | `translateTextViaAPI()` does `fetch` per text. `generalTranslationCache` and `taskTranslationCache` are module-scoped, lost on reload. | **High** | Persist translation cache to `localStorage` (keyed by source text hash). Use `Promise.all()` for parallel translation. Show "Translating..." indicator. |
| 22 | `js/modules/config.js` | `t()` function (line 256-259) | **Missing translations fall back to English key — key appears in UI** — `return ES[key] || key;`. If key not in `ES` object, raw key like `'Job Details'` shows in Spanish mode. Many keys in `dom.js` (e.g., `'Waiting since'`, `'Entry Time'`) are missing from `ES`. | `ES` object incomplete; ~40 keys used in `dom.js`/`init.js` not in `ES`. | **Medium** | Audit all `t('...')` calls across codebase; add missing entries to `ES`. Or auto-extract keys at build time. |
| 23 | `js/modules/config.js` | `translateTextViaAPI()` (line 317-347) | **Translation API requires CSRF token but `exchangeSignedToken()` may fail silently** — `translateTextViaAPI` calls `exchangeSignedToken()` in try/catch that logs warning and continues. If session expired, `fetch` to `/api/translate` sends no `x-csrf-token` → 403. Translation silently returns original text. | `exchangeSignedToken()` failure caught and ignored; `csrfToken` may be null. | **Medium** | If `exchangeSignedToken()` fails, show user-visible error: "Translation unavailable — session expired. Reload form." Don't silently fail. |
| 24 | `js/modules/dom.js` | `renderTasks()` (line 313, 322) | **Textarea values set via `.value` bypass `translationMap` — not updated on language switch** — `issueDescEl.value = issueDescVal` sets raw value. `translationMap` only tracks text nodes with `${t()}` pattern. Textarea content not re-translated on `setLang()`. | `setLang()` updates `translationMap` text nodes, but `<textarea>` values are not text nodes. | **High** | In `setLang()`, after `translationMap` update, also update all `<textarea>` and `<select>` values by re-reading from `taskStates` with current language. Or store translation key on element: `el.dataset.i18nKey = 'issueDesc'`. |

---

### 6. Speech Recognition

| # | File | Function | Defect | Root Cause | Severity | Suggested Fix |
|---|------|----------|--------|------------|----------|---------------|
| 25 | `js/modules/init.js` | `VoiceInput` (line 785-851) | **`recognition.lang` set once at init — doesn't update when language switches** — `recognition.lang = currentLang === 'es' ? 'es-ES' : 'en-US'` runs only when `VoiceInput` IIFE executes (page load). `setLang()` updates `currentLang` but not `recognition.lang`. | `recognition` object created once; `lang` property not reactive. | **High** | In `setLang()`, if `VoiceInput.supported`, update `VoiceInput.recognition.lang = currentLang === 'es' ? 'es-ES' : 'en-US'`. Expose `recognition` on `VoiceInput` or add `VoiceInput.setLanguage(lang)`. |
| 26 | `js/modules/init.js` | `VoiceInput.startListening()` (line 830-838) | **No handling of `not-allowed` / `service-not-allowed` errors — user sees broken mic button** — `recognition.onerror = () => { stopListening(); }` swallows error. If microphone permission denied, button stays "listening" red, then reverts with no feedback. | `onerror` handler doesn't inspect `event.error`. | **Medium** | `recognition.onerror = (e) => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') alert('Microphone permission denied. Enable in browser settings.'); stopListening(); };` |
| 27 | `js/modules/init.js` | `VoiceInput` (line 792-793) | **`continuous: false` + `interimResults: false` — single utterance only, no dictation mode** — Technician cannot pause and continue; long notes cut off at first silence. | Configuration hardcoded for single-shot recognition. | **Low** | Add `continuous: true` and `interimResults: true` for dictation mode. Append interim results to textarea. Provide "Stop Dictation" button. |

---

### 7. Browser Compatibility

| # | File | Function | Defect | Root Cause | Severity | Suggested Fix |
|---|------|----------|--------|------------|----------|---------------|
| 28 | `js/modules/media.js` | `compressImageForUpload()` (line 8) | **`createImageBitmap` with `imageOrientation: 'from-image'` not supported in Firefox < 104, Safari < 15.4** — Throws, caught, returns original file. No compression on affected browsers. | Browser API gap; no polyfill. | **Medium** | Detect support: `if (!('createImageBitmap' in window) || !supportsOrientation) return file;`. Or use `EXIF.js` to read orientation and rotate manually on canvas. |
| 29 | `js/modules/state.js` | `openDB()` (line 126-145) | **IndexedDB open timeout (3s) too short for slow devices — falls back to localStorage silently** — `setTimeout(() => resolve(null), 3000)`. On low-end Android, IndexedDB can take 5-10s to open. Form works but loses Drive sync persistence. | Arbitrary 3s timeout. | **Medium** | Increase to 8s. Or use `indexedDB.open` with `onsuccess`/`onerror` only, no timeout — let browser handle it. |
| 30 | `js/modules/media.js` | `openCameraCapture()` (line 311-330) | **`facingMode: { ideal: 'environment' }` — on desktop Chrome, requests rear camera (doesn't exist), fails with `OverconstrainedError`** — Falls back to error message "Camera permission required" which is misleading. | `ideal` means "prefer but not required"; but if no rear camera, some browsers fail instead of falling back to front. | **Medium** | Use `facingMode: 'environment'` (exact) with fallback: `try { env } catch { try { user } catch { error } }`. |
| 31 | `js/modules/init.js` | `loadJsPDF()` (line 6-39) | **jsPDF load timeout 10s — on slow mobile, PDF generation fails with "jsPDF load timeout"** — `Promise.race` with 10s timeout. 3G mobile may take 15s to download 200KB from CDN. | Fixed 10s timeout. | **Low** | Increase to 30s. Or bundle jsPDF locally to avoid network dependency. |
| 32 | `js/modules/config.js` | `readCookie()` (line 449-452) | **Cookie regex fails for cookie names with special chars (e.g., `__Host-prefix`)** — `name.replace(/([\\.$?*|{}\\(\\)\\[\\]\\\\\\/\\+^])/g, '\\\\$1')` doesn't escape `-`. Cookie `mf_csrf` works, but if backend changes to `__Host-mf_csrf`, regex breaks. | Incomplete regex escaping. | **Low** | Escape `-` in regex: `name.replace(/([\\.$?*|{}\\(\\)\\[\\]\\\\\\/\\+^-])/g, '\\\\$1')`. |

---

### 8. IndexedDB Persistence & Recovery

| # | File | Function | Defect | Root Cause | Severity | Suggested Fix |
|---|------|----------|--------|------------|----------|---------------|
| 33 | `js/modules/state.js` | `saveState()` (line 151-205) | **`uploadQueue` serialization stores `dataUrl` but not `file` blob — restored queue has blob recreated from dataUrl, but `file.name`/`file.type` may differ** — Line 167: `dataUrl: item.dataUrl || item.fileDataUrl`. Line 1243-1246 in `restoreState()`: `const blob = dataUrlToBlob(item.dataUrl); const file = new File([blob], item.fileName || 'upload', { type: item.fileType || blob.type })`. If `fileName`/`fileType` missing, defaults used → Drive upload may name file `upload` with wrong MIME. | `queueUpload()` stores `fileName`/`fileType` in `metadata`, but `saveState()` serializes `item.file?.name` and `item.file?.type` which may be undefined if `file` already uploaded and nulled. | **High** | In `queueUpload()`, always store `fileName` and `fileType` in the queue item itself (not just metadata). In `saveState()`, use `item.metadata.fileName` and `item.metadata.fileType`. |
| 34 | `js/modules/state.js` | `restoreState()` (line 1243-1246) | **Restored upload queue files have `lastModified: Date.now()` — breaks idempotency if re-uploaded** — `new File([blob], ..., { type: ..., lastModified: Date.now() })` uses current time. Server-side idempotency key may include timestamp → duplicate uploads. | `File` constructor defaults `lastModified` to now. Original `lastModified` not stored. | **Medium** | Store `lastModified` in queue item at queue time. In `restoreState()`, pass `{ lastModified: item.lastModified }`. |
| 35 | `js/modules/state.js` | `syncSharedStateFromDrive()` (line 230-309) | **Hash-based conflict detection uses FNV-1a 32-bit — collision risk** — `computeLocalStateHash()` returns 32-bit hash. With many state versions, birthday paradox: ~77k states for 50% collision probability. Low but non-zero; silent data loss if collision. | 32-bit hash space too small for long-term uniqueness. | **Low** | Use 64-bit hash (e.g., `BigInt` FNV-1a) or include `savedAt` timestamp in comparison (already done as secondary check). |
| 36 | `js/modules/state.js` | `hydrateSharedState()` (line 338-361) | **If Drive restore finds newer state, local changes silently overwritten** — `syncSharedStateFromDrive()` merges remote state (line 282-301) without checking if local has unsynced media (`syncStatus: 'pending'`). Remote state may lack those media entries → lost. | Merge logic `Object.assign(old, m)` only updates existing by `tempId`; new remote media added, but local-only pending media not in remote → not merged back. | **Critical** | Before overwriting, collect local `pending` media. After merge, re-add local pending media that aren't in remote. Or: never auto-merge if `sharedStateDirty === true`; prompt user "Drive has newer data — merge or keep local?" |
| 37 | `js/modules/state.js` | `writeSharedStateSnapshot()` (line 381-466) | **No exponential backoff on repeated 409 conflicts — immediate retry loops** — On 409, `sharedStateWriteRetries` increments, syncs from Drive, then `setTimeout(writeSharedStateSnapshot, 1000)`. If conflict persists (e.g., two devices editing), retries every 1s indefinitely. | Fixed 1s retry delay. | **Medium** | Exponential backoff: `delay = Math.min(30000, 1000 * 2 ** sharedStateWriteRetries)`. Max 5 retries then alert user. |

---

### 9. Duplicate / Inconsistent Frontend Modules (js/ vs public/js/)

| # | File | Function | Defect | Root Cause | Severity | Suggested Fix |
|---|------|----------|--------|------------|----------|---------------|
| 38 | `js/app.js` vs `public/js/app.js` | Entire file | **Exact duplicate (178,479 bytes each) — maintenance burden, divergence risk** — `public/js/app.js` is a copy of `js/app.js`. Build process unclear; no bundler. Changes to `js/app.js` not automatically reflected in `public/`. | No build step; manual copy or symlink missing. | **High** | Remove `public/js/app.js`. Serve `js/app.js` directly via Express static middleware: `app.use('/js', express.static('js'))`. Or add a build script (`cp js/app.js public/js/app.js`) in `package.json` `prepare` hook. |
| 39 | `index.html` vs `public/index.html` | Entire file | **Identical except line endings (CRLF vs LF) — same divergence risk** — Root `index.html` likely LF, `public/index.html` CRLF. No build process. | Manual copy. | **Medium** | Same fix: serve root `index.html` directly, or add build step. |
| 40 | `js/modules/` vs (no `public/js/modules/`) | Module files | **Modules only in `js/modules/` — `public/js/` has only `app.js`** — If `public/` is the served directory, modules 404. But `index.html` loads modules from `/js/modules/...` (absolute path). Express must serve `js/` at `/js`. | Inconsistent structure. | **Medium** | Verify Express static config: `app.use('/js', express.static('js'))` serves both `js/app.js` and `js/modules/*`. Remove `public/` entirely or make it the sole served root with full copy. |

---

## Priority Fix Order (Recommended)

1. **Critical - Data Loss / Broken Core Flow**
   - #1: Silent demo task fallback
   - #15: jsPDF CDN without integrity
   - #19: Drive folder link broken
   - #36: Drive restore overwrites local pending media

2. **High - Workflow Blocking**
   - #3: No URL param validation
   - #5: iOS camera `capture` attribute missing
   - #6: Stale `mediaCameraTarget`
   - #7: Cancel doesn't abort in-flight uploads
   - #10: HEIC upload silently fails
   - #12: Restored media shows broken images
   - #13: Race condition media render vs hydration
   - #16: Sequential translation blocks UI
   - #20: Static text not translated
   - #21: Translation slow, no caching
   - #24: Textarea values not updated on lang switch
   - #25: Speech recognition language not updated
   - #33: Upload queue serialization loses file metadata
   - #38: Duplicate `app.js` divergence risk

3. **Medium - UX Degradation**
   - #2: Test briefings leak into production
   - #4: Address unit duplication
   - #8: Modal titles not translated
   - #11: Video thumbnails not real frames
   - #14: Drive file re-download deduplication
   - #17: PDF photo errors silent
   - #18: PDF summary layout bugs
   - #22: Missing translation keys
   - #23: Translation API silent auth failure
   - #26: Speech recognition permission errors silent
   - #28: `createImageBitmap` browser gaps
   - #29: IndexedDB timeout too short
   - #30: Desktop camera facingMode failure
   - #34: Restored queue loses `lastModified`
   - #37: Conflict retry no backoff
   - #39: Duplicate `index.html`
   - #40: Module serving structure inconsistent

4. **Low - Polish / Edge Cases**
   - #9: Cross-session photo deletion UX
   - #27: No dictation mode
   - #31: jsPDF load timeout
   - #32: Cookie regex edge case
   - #35: 32-bit hash collision

---

## Verification Checklist for Fixes

- [ ] Form loads with valid URL params → shows real tasks (not demo)
- [ ] Form loads with missing params → shows clear error screen
- [ ] Unit photo capture works on iOS Safari, Android Chrome, Desktop Chrome
- [ ] Multiple photos captured in one camera session attach to correct task
- [ ] Cancel during camera session cleans up Drive orphans
- [ ] HEIC photos show warning and upload as JPEG
- [ ] Video thumbnails show actual frame
- [ ] Restored media displays correctly after reload
- [ ] PDF generates with all photos, Drive link works
- [ ] Spanish mode translates all static + dynamic text
- [ ] Language switch updates speech recognition, modals, textareas
- [ ] Offline → online sync preserves pending uploads
- [ ] Drive conflict shows user prompt, not silent overwrite
- [ ] No duplicate files in `public/` — single source of truth