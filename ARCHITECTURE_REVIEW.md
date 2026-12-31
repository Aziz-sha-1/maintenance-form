# Maintenance Form — Architecture & Security Review

**Date:** 2026-12-29  
**Scope:** `webhook_server.js` (988 lines), `drive.js` (580 lines), `index.html` (4,124 lines), `Code.gs` (249 lines), `appsscript.json`, `render.yaml`, `package.json`  
**Status:** Read-only report — no files were modified.

---

## ⚠️ Critical — fix before production use

| # | Finding | Location | Impact |
|---|---------|----------|--------|
| C1 | **`express.static(__dirname)` serves the entire project tree with no access control.** `task_data_store.json` (gate codes, lockbox info per its own comments), `notes_and_rules.md` ("secrets"), `webhook_server.js`, `drive.js`, and any `.bak` files are publicly downloadable via `GET /<filename>`. Directly contradicts the comment at lines 593–596 stating these "must never be reachable over HTTP." | `webhook_server.js:598` | Info leak of source code and sensitive task data |
| C2 | **Signed bearer tokens live in URL query strings.** `buildFormLink` emits `?token=...`; the token is logged by the server, retained in browser history, sent as `Referer` to third-party resources, and URL-stripping code is commented out on the client. Token is bearer, valid 24h, `jti` is minted but never recorded → no replay detection or revocation. | `Code.gs:116-126`, `index.html` | Token theft → full session takeover for any task |
| C3 | **Shared-state write is a TOCTOU race.** `writeSharedState` reads the file, compares `expectedModifiedTime`, then PATCHes — two separate Drive calls with no server-side precondition (`If-Match`). Concurrent callers both pass; last writer wins, first update silently lost. | `drive.js:480-532` | Lost form data / state corruption |
| C4 | **Duplicate state file split-brain.** When no state file exists, concurrent callers both pass the existence check and POST-create `shared-state.json`. Drive allows same-named siblings; readers/writers then diverge onto arbitrary replicas with no reconciliation. | `drive.js:475-563` | State divergence, data loss |
| C5 | **Object URL memory leak.** `mediaDisplayUrl()` and `renderTaskMedia()` call `URL.createObjectURL()` on every render with no `URL.revokeObjectURL()`. Each gallery re-render leaks a blob URL; over a session with photos/videos, memory grows unboundedly. `applyResult` nulls `dataUrl` but keeps `file` alive, compounding it. | `index.html:1777-1778, 2740, 2757, 3043-3051` | Browser tab crash on long sessions |

---

## 🔴 High

| # | Finding | Location | Impact |
|---|---------|----------|--------|
| H1 | **API-key mismatch on `/api/task-data`.** Code.gs sends `x-api-key: ***`; server checks `x-api-key === WEBHOOK_API_KEY`. Unless Render sets both to the same value, every server-side task-data post returns 401 — sensitive address/notes/accessInfo never lands in the store. Same secret used for both token forgery and task-data injection. | `Code.gs:147`, `webhook_server.js:533` | Task data silently fails to sync |
| H2 | **Apps Script web app is publicly invocable.** `access: ANYONE_ANONYMOUS`, `executeAs: USER_DEPLOYING`. `doGet` mints valid signed links for arbitrary `taskId`s to any caller, running as deployer with Script Properties + spreadsheet access. | `appsscript.json:7-8`, `Code.gs:226-248` | Public link-generation oracle |
| H3 | **Over-broad OAuth scope.** Requests `https://www.googleapis.com/auth/drive` (full access to all Drive files the deploying account can access). App only needs to create/read its own folders → `drive.file` is least-privilege. `spreadsheets` is similarly full R/W on all spreadsheets. | `appsscript.json:12-14` | Excessive blast radius if token compromised |
| H4 | **CORS/origin inconsistency + hardcoded dev origins.** CORS reflects any `ALLOWED_ORIGINS` origin with `Access-Control-Allow-Credentials: true`; defaults baked into source include `localhost:*` and stale `*.ngrok-free.dev`. `requireOrigin` prefers `APP_ORIGIN` but falls back to `ALLOWED_ORIGINS` → split policy; dev origins ship in production. | `webhook_server.js:17, 496-504, 602-611` | Credentialed cross-origin requests from unintended origins |
| H5 | **No ownership check on `folderPath` for form-state endpoints.** `/api/form-state/read`/`write` validate path *format* only, not that the folder's task ID matches `session.taskId`. A technician who can guess another task's folder path can read/write its shared state. | `webhook_server.js:862-878, 881-899` | Cross-task state read/write |
| H6 | **Folder path resolution: N sequential API calls, no caching.** `resolveFolderPath` does `getRootFolderId()` + one `files.list` per segment (root→property→unit→date→trip ≈ 5 sequential round trips) on every upload, state read, and state write. Slow, rate-limit exposed, each hop an independent failure. | `drive.js:431-447` | High latency, rate-limit exhaustion |
| H7 | **Duplicate folder creation under concurrency.** `ensureDriveFolder` walks and creates the same way; concurrent calls both find nothing and both create → same-named folders; media and state scattered across replicas. | `drive.js:271-301` | Scattered data, duplicate folders |
| H8 | **Query-string injection on names with apostrophes.** `findFolderByName` interpolates names raw into Drive `q` filter (`name='${name}'`). `O'Brien` → malformed query → Drive 400 surfaced as 502. `safeFolderPath`/`safeSegment` permit single quotes. | `drive.js:197` | Drive API errors for valid property/unit names |
| H9 | **No token refresh-on-401 retry.** `ensureAccessToken` runs once before each Drive request; if the access token expires/revokes mid-request, operation hard-fails — no retry with refreshed token. | `drive.js:145-193` | Transient failures become hard errors |
| H10 | **No retries/backoff anywhere.** Transient Drive/5xx errors, upload/download timeouts, DNS/TCP failures fail outright with no retry. | `drive.js` | Brittle under network flakiness |
| H11 | **Async `beforeunload` handler is non-blocking.** `await flushSave()` inside `beforeunload` — the event does not await promises. Tab close/navigate while uploads in-flight → save/sync may not complete. No `e.returnValue` unsaved-changes warning. | `index.html:1098-1101` | Data loss on tab close |
| H12 | **base64 data URLs saved to localStorage every 1 second.** `saveState()` serializes `dataUrl`/`thumbDataUrl` for every media item. `localStorage` ~5-10 MB quota easily exceeded with several photos; slows every save cycle. | `index.html:1176-1194` | Storage quota errors, save lag |
| H13 | **Work media visually "required" but not validated.** UI shows `required-badge` for after-photos/videos, but `getMissingFields()` only checks status, issue description, and issue media. Task can be submitted without after-photos. | `index.html:2917-2934` | Incomplete work documentation |
| H14 | **No cancellation or timeout on uploads.** `fetch(CONFIG.syncMedia, ...)` has no `AbortController`, no timeout. Large video uploads on slow connections hang indefinitely. | `index.html:3088` | Hangs, no user recovery |
| H15 | **`send-pdf` trusts caller-supplied `driveFolderPath`** with no `safeFolderPath` validation; empty string resolves to Drive root via `resolveFolderPath`. | `webhook_server.js:918` | Arbitrary Drive root access |

---

## 🟠 Medium

| # | Finding | Location |
|---|---------|----------|
| M1 | `safeTaskId` silently substitutes fallback `11234588` for invalid IDs instead of rejecting | `webhook_server.js:155` |
| M2 | Rate limit keyed by `req.ip` with no `trust proxy` — behind Render's load balancer all clients may share one IP, collapsing the 60 req/min limit | `webhook_server.js:377-390` |
| M3 | No security headers (CSP, `X-Content-Type-Options`, `X-Frame-Options`, HSTS) | `webhook_server.js:590-611` |
| M4 | Lazy session/CSRF cleanup — expired entries evicted only on `createSession`/`getSession` hits; memory leak for abandoned sessions until Render restart | `webhook_server.js:366-374` |
| M5 | Legacy signature path uses non-timing-safe `sig === expected` and accepts credentials from query/body/headers | `webhook_server.js:512-528` |
| M6 | Docs/code TTL mismatch: Code.gs docstring says "TTL: 15 minutes" but `TOKEN_TTL_MS` is 24h | `Code.gs:72`, `webhook_server.js:33` |
| M7 | Hardcoded `techId='3572565'` / `propertyId='568713'` in `generateAllLinks` — techId claim is decorative | `Code.gs:170-171, 199` |
| M8 | `downloadDriveMedia` leaves response stream dangling on early error | `drive.js:406-411` |
| M9 | `saveTaskDataStore` uses non-atomic `fs.writeFileSync` (an `atomicWrite` helper exists but is unused); concurrent calls can corrupt the file | `webhook_server.js:48-55, 206-211` |
| M10 | `pdf_queue` never cleaned → unbounded disk growth; `temp_uploads` orphans on mid-stream rejection | `webhook_server.js:917, 576` |
| M11 | Non-200s all lumped as `DRIVE_API_FAILURE`/502 — clients can't distinguish "re-auth needed" from "transient, retry" | `drive.js:169-181` |
| M12 | All state in-memory with no durable backup; lost on Render restart (documented as acceptable, but outage for in-progress forms) | `webhook_server.js:40-46` |

---

## 🟡 UX / Error-handling gaps (frontend)

| # | Finding | Location |
|---|---------|----------|
| U1 | No per-file upload progress — only a global sync indicator | `index.html` upload flow |
| U2 | Failed media shows "⏳" forever — no per-item error state or retry button | `index.html` sync retry |
| U3 | No `accept` attribute on file picker — users can select non-media files that fail silently | `index.html` media input |
| U4 | Failed media tiles never transition to error state after 3 retries | `index.html` upload queue |
| U5 | Offline state is sticky — uploadQueue restored but no immediate retry on restore when backend available | `index.html` queue logic |
| U6 | Silent failures: `hydrateRestoredMedia` individual download failures blank media with no user indication; `deleteTaskMedia`/`deleteUnitPhoto` swallow Drive delete errors (orphaned Drive files); `fetchTaskData` failure silent to user | `index.html` |
| U7 | Double `saveState()` on media add — `queueUpload()` calls it, then handlers call it again; concurrent debounced saves interleave | `index.html:2995, 2697, 2714` |
| U8 | State restored from Drive can overwrite pending local uploads (`mergeMedia` uses `Object.assign`, no last-write-wins or field-level merge) | `index.html:1300-1306` |
| U9 | `unitPhoto` merge can blank local preview — remote state (no `file`/`dataUrl`) overwrites local fields | `index.html:1287` |
| U10 | `flushUploadQueue` called from multiple entry points (30s interval, `visibilitychange`, `online` event, `init`, `queueUpload`) — guarded but `driveFolderPath` check mid-batch can strand items | `index.html:3006-3010` |

---

## 🏗️ Architectural concerns

| # | Concern |
|---|---------|
| A1 | **Monolithic single-file structure:** 4,124 lines mixing CSS, HTML, i18n, state management, API clients, IndexedDB, media compression, PDF generation, camera handling. No module boundaries, no separation of concerns. |
| A2 | **Global mutable state** (~30 module-level variables mutated from dozens of functions). No centralized store, no change tracking, no undo/redo. |
| A3 | **Media state model conflates local and remote concerns** — `file`, `dataUrl`, `thumbDataUrl`, `driveFileId`, `driveUrl`, `syncStatus`, `tempId` all mixed; no clear "local-only / uploading / synced / restored" lifecycle. |
| A4 | **Drive restore downloads full media blobs** just to display them (`ensureOriginalMedia` POSTs to `/api/media/download` per item). Expensive for videos; no thumbnail-first approach, no range requests. |
| A5 | **No service worker, no Background Sync API** — offline support limited to localStorage/IndexedDB queuing; nothing when browser is closed. |
| A6 | **Fragile auth:** token re-exchanged before nearly every API call; no token refresh, no expiry handling, no centralized auth interceptor; token stored in localStorage (XSS-vulnerable). |

---

## Comparison with modern best practices

| Area | Current | Better approach |
|------|---------|-----------------|
| File upload | Manual multipart batches of 5, no progress, no cancel, no resume | Resumable uploads (tus), `XMLHttpRequest`/`fetch` progress events, per-file pause/resume |
| Media preview | `URL.createObjectURL` never revoked, memory leaks | Ref-counted blob URL cache, lazy loading, poster frames |
| Offline-first | IndexedDB + localStorage, timestamp conflict resolution | CRDTs, Background Sync API, service worker cache-first |
| State | Global vars, 1s debounced save, manual serialization | Centralized store (Zustand/Redux), immutable updates |
| Auth/CSRF | Token in URL + localStorage, manual cookie reads | Centralized auth interceptor, `Authorization: Bearer`, short-lived rotating tokens |
| Error UX | Global indicator, console errors, silent failures | Per-item error states, retry buttons, offline queue count |

---

## Bottom line

Three issues are **production-blocking**: the public static file server leaking the task data store and source code (C1), bearer tokens in URLs with no replay protection (C2), and the shared-state write race that silently loses data or creates duplicate state files (C3/C4). The object URL leak (C5) will crash tabs over time. Everything else degrades reliability, security posture, or UX but does not cause immediate data loss.

No code was changed by this review — all findings are reported for remediation planning.