# Maintenance Form Project — Notes and Rules

## Permanent Cryptographic Secret
- **SIGNING_SECRET**: `REPLACE_WITH_YOUR_SECRET` — set via `.env`, Render dashboard, or Apps Script Script Properties; never commit real values here
- **Render Service ID**: `REPLACE_WITH_YOUR_SERVICE_ID`
- **Render API Key**: `REPLACE_WITH_YOUR_API_KEY`

*Rule:* Never commit real secrets to this file. Use placeholders here and inject real values via environment variables at deploy time (`.env`, Render dashboard, Apps Script Script Properties).

---

## Comprehensive End-to-End Integration & Persistence Test Plan

### Test Scenario: Browser Wipe & Google Drive Media Restoration

1. **Phase 1: Initial Load & Authentication**
   - **Action**: Open the signed form URL in a clean browser session.
   - **Verification**: `POST /api/auth/session` exchanges the JWT token and sets secure session cookies. `GET /api/task-data` fetches sensitive task info (`address`, `importantNotes`, `accessInfo`).

2. **Phase 2: Form Interaction & Media Upload**
   - **Action**: Fill out form fields (Issue Description, Technician Actions, Materials Used). Upload sample test images (e.g. `test_repair.jpg`).
   - **Verification**: Images are compressed, staged locally, and background-synced to Google Drive via `POST /api/sync-media`, returning `driveFileId` and `driveUrl`. Sync indicator turns green (`Synced`).

3. **Phase 3: Browser Cache & Storage Wipe (Simulating Device Reset)**
   - **Action**: Close the browser tab/window. Clear all browser cache, localStorage (`mf_signed_token`), and cookies.
   - **Verification**: Local browser state is completely wiped clean.

4. **Phase 4: Reload & State Restoration**
   - **Action**: Re-open the form URL in the fresh browser session.
   - **Verification**: 
     - Session re-establishes via token exchange.
     - App detects existing task folder in Google Drive (`Restoring from Drive…`).
     - Form text inputs, user notes, and previously uploaded test pictures are successfully re-downloaded from Google Drive and restored into the active form UI.

---

## Required Fields & Architecture Checklist

### 1. Non-Sensitive URL Query Parameters (`buildFormLink`)
Must be included in the Render form URL alongside `?token=`:
- `taskIds`: Task ID (e.g. `12999999`)
- `titles`: Task title (e.g. `Electrical — Living Room Power Loss`)
- `trades`: Trade category (e.g. `Electrical`)
- `property`: Property name (e.g. `Sumerset Apartments`)
- `unit`: Unit number (e.g. `101`)
- `tech`: Technician name (e.g. `Test Technician`)

### 2. Signed Token Payload (`generateSignedToken`)
Contains non-sensitive metadata and basic form data:
- `aud`: `"maintenance-form"`
- `exp`: Expiration timestamp (ms)
- `iat`: Issued at timestamp (ms)
- `iss`: `"hermes-maintenance-form"`
- `jti`: Unique token ID
- `taskId`: Task ID string
- `propertyId`: Property ID string
- `techId`: Technician ID string
- `formData`: `{ propertyName, unitNumber, techName, taskTitles, taskTrades }`

### 3. Sensitive Task Data (`/api/task-data` POST payload)
Never stored in token or URL parameters; posted server-side via `x-api-key`:
- `taskId`: Task ID string
- `address`: Full address format (`'1051 Lee Road, Orlando, FL 32810 unit 101'`)
- `importantNotes`: Gate codes, pet info, etc.
- `accessInfo`: Keybox location, entry instructions, etc.

### 4. Built-in Test Briefings (`TEST_ISSUE_BRIEFINGS`)
- Use test Task ID `12999999` to automatically prefill built-in issue description and technician actions in `index.html`.

## Deployment & Hosting
- **Render Backend URL**: `https://maintenance-form.onrender.com`
- **Google Sheet ID**: `1TjSEjAJ-2vlSjcLOhp1eKj5sBuRJ-yu2S6vs4Eut7Rs`
- **Google Apps Script ID**: `1W54U4pWA8-Tia0S5KPtX4s1TJvoeD1XZ-a8NYovJkaFIuCSwc6NGXZ4M`

---

## Known Issues — Architecture Review (2026-12-29)

### Critical — fix before production use

| # | Issue | Location | Impact |
|---|-------|----------|--------|
| C1 | `express.static(__dirname)` serves the entire project tree with no access control. `task_data_store.json`, `notes_and_rules.md`, `webhook_server.js`, `drive.js`, `.bak` files are publicly downloadable. Contradicts comment stating these "must never be reachable over HTTP." | `webhook_server.js:598` | Info leak of source code + sensitive task data |
| C2 | Signed bearer tokens live in URL query strings (`?token=`). Logged by server, retained in browser history, sent as `Referer` to third-party resources. `jti` is minted but never recorded → no replay detection or revocation. URL-stripping code is commented out on client. | `Code.gs`, `index.html` | Token theft → full session takeover |
| C3 | Shared-state write is a TOCTOU race: `writeSharedState` reads file, compares `expectedModifiedTime`, then PATCHes — two separate Drive calls with no server-side precondition (`If-Match`). Concurrent callers both pass; last writer wins, first update silently lost. | `drive.js:480-532` | Lost form data / state corruption |
| C4 | Duplicate state file split-brain: when no state file exists, concurrent callers both pass the existence check and POST-create `shared-state.json`. Drive allows same-named siblings; readers/writers diverge onto arbitrary replicas with no reconciliation. | `drive.js:475-563` | State divergence, data loss |
| C5 | Object URL memory leak: `mediaDisplayUrl()` and `renderTaskMedia()` call `URL.createObjectURL()` on every render with no `URL.revokeObjectURL()`. `applyResult` nulls `dataUrl` but keeps `file` alive, compounding it. | `index.html` | Browser tab crash on long sessions |

### High

| # | Issue | Location | Impact |
|---|-------|----------|--------|
| H1 | API-key mismatch on `/api/task-data`: Code.gs sends `x-api-key: ***`; server checks `x-api-key === WEBHOOK_API_KEY`. Unless Render sets both to same value, every server-side task-data post returns 401 — sensitive address/notes/accessInfo never lands in store. Same secret used for both token forgery and task-data injection. | `Code.gs`, `webhook_server.js` | Task data silently fails to sync |
| H2 | Apps Script web app is publicly invocable: `access: ANYONE_ANONYMOUS`, `executeAs: USER_DEPLOYING`. `doGet` mints valid signed links for arbitrary `taskId`s to any caller. | `appsscript.json`, `Code.gs` | Public link-generation oracle |
| H3 | Over-broad OAuth scope: requests `https://www.googleapis.com/auth/drive` (full access to all Drive files). App only needs `drive.file` for its own folders. | `appsscript.json` | Excessive blast radius if token compromised |
| H4 | CORS/origin inconsistency + hardcoded dev origins (`localhost:*`, stale `*.ngrok-free.dev`). `requireOrigin` prefers `APP_ORIGIN` but falls back to `ALLOWED_ORIGINS`. Split policy; dev origins ship in production source. | `webhook_server.js` | Credentialed cross-origin requests from unintended origins |
| H5 | No ownership check on `folderPath` for form-state endpoints. `/api/form-state/read`/`write` validate path format only, not that folder's task ID matches `session.taskId`. | `webhook_server.js` | Cross-task state read/write |
| H6 | Folder path resolution: N sequential Drive API calls per path segment, no caching (~5 sequential round trips per operation). Slow, rate-limit exposed. | `drive.js` | High latency, rate-limit exhaustion |
| H7 | Duplicate folder creation under concurrency: `ensureDriveFolder` concurrent calls both find nothing and both create same-named folders. | `drive.js` | Scattered data, duplicate folders |
| H8 | Query-string injection on names with apostrophes: `findFolderByName` interpolates names raw into Drive `q` filter (`name='${name}'`). `O'Brien` → malformed query → Drive 400 surfaced as 502. | `drive.js` | Drive API errors for valid property/unit names |
| H9 | No token refresh-on-401 retry: `ensureAccessToken` runs once before each Drive request; if token expires/revokes mid-request, operation hard-fails. | `drive.js` | Transient failures become hard errors |
| H10 | No retries/backoff anywhere for transient Drive/5xx errors, upload/download timeouts, DNS/TCP failures. | `drive.js` | Brittle under network flakiness |
| H11 | Async `beforeunload` handler is non-blocking: `await flushSave()` inside `beforeunload` — event does not await promises. Tab close while uploads in-flight → save/sync may not complete. No `e.returnValue` unsaved-changes warning. | `index.html` | Data loss on tab close |
| H12 | base64 data URLs saved to `localStorage` every 1s via `saveState()`. ~5-10 MB quota easily exceeded with several photos; slows every save cycle. | `index.html` | Storage quota errors, save lag |
| H13 | Work media visually "required" but not validated: `getMissingFields()` only checks status, issue description, issue media. Task can be submitted without after-photos/videos. | `index.html` | Incomplete work documentation |
| H14 | No cancellation or timeout on uploads: `fetch(CONFIG.syncMedia, ...)` has no `AbortController`, no timeout. Large video uploads on slow connections hang indefinitely. | `index.html` | Hangs, no user recovery |
| H15 | `send-pdf` trusts caller-supplied `driveFolderPath` with no `safeFolderPath` validation; empty string resolves to Drive root. | `webhook_server.js` | Arbitrary Drive root access |

### Medium

| # | Issue | Location |
|---|-------|----------|
| M1 | `safeTaskId` silently substitutes fallback `11234588` for invalid IDs instead of rejecting | `webhook_server.js` |
| M2 | Rate limit keyed by `req.ip` with no `trust proxy` — behind Render load balancer all clients may share one IP | `webhook_server.js` |
| M3 | No security headers (CSP, `X-Content-Type-Options`, `X-Frame-Options`, HSTS) | `webhook_server.js` |
| M4 | Lazy session/CSRF cleanup — expired entries evicted only on `createSession`/`getSession` hits | `webhook_server.js` |
| M5 | Legacy signature path uses non-timing-safe `sig === expected` | `webhook_server.js` |
| M6 | Docs/code TTL mismatch: Code.gs docstring says "TTL: 15 minutes" but `TOKEN_TTL_MS` is 24h | `Code.gs`, `webhook_server.js` |
| M7 | Hardcoded `techId='3572565'` / `propertyId='568713'` in `generateAllLinks` | `Code.gs` |
| M8 | `downloadDriveMedia` leaves response stream dangling on early error | `drive.js` |
| M9 | `saveTaskDataStore` uses non-atomic `fs.writeFileSync` (an `atomicWrite` helper exists but is unused) | `webhook_server.js` |
| M10 | `pdf_queue` never cleaned → unbounded disk growth | `webhook_server.js` |
| M11 | Non-200s all lumped as `DRIVE_API_FAILURE`/502 — clients can't distinguish "re-auth needed" from "transient, retry" | `drive.js` |
| M12 | All state in-memory with no durable backup; lost on Render restart | `webhook_server.js` |

### UX / Error-handling gaps (frontend)

| # | Issue | Location |
|---|-------|----------|
| U1 | No per-file upload progress — only a global sync indicator | `index.html` |
| U2 | Failed media shows "⏳" forever — no per-item error state or retry button | `index.html` |
| U3 | No `accept` attribute on file picker — users can select non-media files | `index.html` |
| U4 | Failed media tiles never transition to error state after 3 retries | `index.html` |
| U5 | Offline state is sticky — no immediate retry on restore when backend available | `index.html` |
| U6 | Silent failures: `hydrateRestoredMedia` individual download failures blank media with no user indication | `index.html` |
| U7 | Double `saveState()` on media add — concurrent debounced saves interleave | `index.html` |
| U8 | State restored from Drive can overwrite pending local uploads (`mergeMedia` uses `Object.assign`) | `index.html` |
| U9 | `unitPhoto` merge can blank local preview — remote state overwrites local fields | `index.html` |
| U10 | `flushUploadQueue` called from multiple entry points — `driveFolderPath` check mid-batch can strand items | `index.html` |

### Architectural concerns

| # | Concern |
|---|---------|
| A1 | Monolithic single-file structure (4,124 lines) mixing CSS, HTML, i18n, state management, API clients, IndexedDB, media compression, PDF generation, camera handling |
| A2 | Global mutable state (~30 module-level variables) — no centralized store, no change tracking |
| A3 | Media state model conflates local and remote concerns (`file`, `dataUrl`, `driveFileId`, `syncStatus`, `tempId` all mixed) |
| A4 | Drive restore downloads full media blobs just to display them — no thumbnail-first approach, no range requests |
| A5 | No service worker, no Background Sync API — offline support limited to localStorage/IndexedDB queuing |
| A6 | Fragile auth — token re-exchanged before nearly every API call; no token refresh, no expiry handling, no centralized auth interceptor |

---

## Deployed Fixes (2026-12-29)

| Fix | Location | Status |
|-----|----------|--------|
| Video playback: added `<video>` element to preview modal | `index.html` | Deployed live |
| `ensureOriginalMedia()` handles video types (not images only) | `index.html` | Deployed live |
| `openMediaPreview()` shows `<video>` with controls for videos | `index.html` | Deployed live |
| `closeMediaPreview()` pauses and cleans video on close | `index.html` | Deployed live |
| Regex escape bug fixed (double-escaped backslashes caused `i is not defined`) | `index.html` | Deployed live |
| `object-fit: contain` CSS for video preview (aspect ratio) | `index.html` | Deployed live |
| `showPreviewMedia()` handles video items in gallery navigation | `index.html` | Deployed live |
| Drive save: strips `dataUrl`/`thumbDataUrl` from all media regardless of syncStatus | `index.html` | Deployed live |
| Drive restore fallback: `loadState()` calls `restoreFromDrive()` when local state empty | `index.html` | Deployed live |
| `restoreFromDrive()` calls `ensureDriveFolder()` before sync + `hydrateRestoredMedia()` after | `index.html` | Deployed live |
| `syncSharedStateFromDrive()` creates missing task states from remote instead of skipping | `index.html` | Deployed live |
| `syncSharedStateFromDrive()` checks `result.state` instead of missing `result.found` | `index.html` | Deployed live |
| `ts.timer.elapsed` crash fixed when `timer` is undefined | `index.html` | Deployed live |
| MAX_FILE_SIZE increased to 300MB (314572800 bytes) on Render | Render env var | Deployed live |

---

## Deployment & Hosting

- **Render Backend URL**: `https://maintenance-form.onrender.com`
- **Render Service ID**: `REPLACE_WITH_YOUR_SERVICE_ID`
- **Render API Key**: `REPLACE_WITH_YOUR_API_KEY`
- **Google Sheet ID**: `1TjSEjAJ-2vlSjcLOhp1eKj5sBuRJ-yu2S6vs4Eut7Rs`
- **Google Apps Script ID**: `1W54U4pWA8-Tia0S5KPtX4s1TJvoeD1XZ-a8NYovJkaFIuCSwc6NGXZ4M`
- **MAX_FILE_SIZE**: `314572800` (300 MB) — Render env var
- **TOKEN_TTL_MS**: `86400000` (24 hours)
