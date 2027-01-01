# Infrastructure Defect Report
**Repository:** MaintenanceForm_GSuite_Working  
**Date:** 2027-01-01  
**Scope:** Render deployment, webhook_server.js, drive.js, package.json, static serving

---

## Summary
**Total defects: 17** (3 Critical, 6 High, 5 Medium, 3 Low)

---

## Defects

### 1. CRITICAL: Health check endpoint returns 200 before Drive is ready
**File:** `webhook_server.js`  
**Function:** `createApp()` / `/health` endpoint (line 905)  
**Defect:** The `/health` endpoint returns `{ status: 'ok' }` immediately on startup, **before** `drive.initDrive()` completes. Render's health check at `/health` will pass and mark the service "Live" while Drive credentials are still being initialized or failing.  
**Root Cause:** `drive.initDrive()` is started asynchronously at line 1295 (`drive.initDrive().catch(console.error)`) but the `/health` endpoint does not check `drive.isDriveReady()`.  
**Severity:** Critical — Render routes traffic to a service that cannot fulfill Drive-dependent requests (all media upload, folder creation, PDF sync).  
**Suggested Fix:**  
```javascript
// In createApp(), make /health reflect actual readiness:
app.get('/health', (req, res) => {
  const ready = drive.isDriveReady();
  res.status(ready ? 200 : 503).json({
    status: ready ? 'ok' : 'initializing',
    driveReady: ready,
    timestamp: new Date().toISOString()
  });
});
```
Also await `drive.initDrive()` before `app.listen()` (or gate listening behind readiness).

---

### 2. CRITICAL: Ephemeral filesystem data loss on Render restarts
**File:** `webhook_server.js`  
**Function:** `TEMP_DIR`, `QUEUE_DIR`, `replayCache`, `taskDataStore` persistence (lines 15-16, 42, 97, 49-79, 98-119)  
**Defect:** Four critical in-memory stores persist to **ephemeral local files** (`replay_cache.json`, `task_data_store.json`, `temp_uploads/`, `pdf_queue/`). Render's filesystem is **ephemeral** — any restart (deploy, crash, scaling, free-tier spin-down) **wipes all local files**.  
- **Replay cache loss** → Token replay protection reset → Replay attacks possible after restart  
- **Task data store loss** → Gate codes, lockbox info, access notes lost → Technicians cannot retrieve sensitive data  
- **Temp uploads / PDF queue loss** → In-flight uploads corrupted, PDFs staged but not uploaded lost  
**Root Cause:** Code assumes local filesystem persistence (lines 15-16, 42, 97) but Render provides no persistent volume on free/web service tiers.  
**Severity:** Critical — Data loss on every restart; security regression (replay cache); functional breakage (task data).  
**Suggested Fix:**  
- Move `replayCache` and `taskDataStore` to **Redis** (Render Redis addon) or **Firestore**  
- Use **Google Drive** as the authoritative store for task data (already has `shared-state.json` pattern)  
- For temp uploads: stream directly to Drive via resumable upload, or use signed Drive upload URLs — never stage locally  
- If local staging unavoidable, accept data loss and document; do not persist security-critical caches locally

---

### 3. CRITICAL: `drive.initDrive()` swallows errors, service starts in broken state
**File:** `drive.js`  
**Function:** `initDrive()` (lines 317-347)  
**Defect:** `initDrive()` catches all errors, logs them, sets `initError`, and **returns normally** (line 338). `webhook_server.js` line 1295: `drive.initDrive().catch(console.error)` — the catch never triggers because the promise resolves. The server starts listening on PORT with `initError` set and `accessToken = null`.  
**Root Cause:** `initDrive()` uses `try/catch` but does not `throw` or return a rejected promise on failure.  
**Severity:** Critical — Service appears healthy (health check passes, port listening) but all Drive operations fail with `MISSING_OAUTH_CREDENTIALS`.  
**Suggested Fix:**  
```javascript
// drive.js initDrive()
async function initDrive() {
  try {
    // ... existing init ...
    await ensureAccessToken(); // will throw DriveError on failure
    console.log('Google Drive client initialized');
  } catch (e) {
    initError = e.message;
    console.error('Google Drive init failed:', e.message);
    throw e; // <-- propagate so caller can decide
  }
}

// webhook_server.js
if (require.main === module) {
  await drive.initDrive(); // await, let it throw
  const server = app.listen(PORT, () => { ... });
}
```

---

### 4. HIGH: Missing required environment variable validation at startup
**File:** `webhook_server.js`  
**Function:** Module-level constants (lines 10-19) and `getSigningSecret()` (lines 21-27)  
**Defect:** No validation that required env vars (`GOOGLE_TOKEN_JSON`, `GOOGLE_CLIENT_SECRET_JSON`, `WEBHOOK_API_KEY`, `SIGNING_SECRET`, `APP_ORIGIN`, `GOOGLE_API_KEY`) are present **before** the server starts listening. `getSigningSecret()` throws only when first called (lazy), not at startup.  
**Root Cause:** Env vars read at module load but validated only on first use. Render sets `sync: false` vars in dashboard — typos or missing values detected only at first request.  
**Severity:** High — Silent misconfiguration; first user request fails with cryptic error; no fail-fast.  
**Suggested Fix:** Add startup validation in `createApp()` or at module top-level:
```javascript
const REQUIRED = ['SIGNING_SECRET', 'WEBHOOK_API_KEY', 'APP_ORIGIN', 'GOOGLE_API_KEY',
                  'GOOGLE_TOKEN_JSON', 'GOOGLE_CLIENT_SECRET_JSON'];
for (const key of REQUIRED) {
  if (!process.env[key]) throw new Error(`Missing required env var: ${key}`);
}
```

---

### 5. HIGH: `APP_ORIGIN` default empty string breaks `requireOrigin` in production
**File:** `webhook_server.js`  
**Function:** `requireOrigin()` (lines 765-776), `APP_ORIGIN` constant (line 19)  
**Defect:** `APP_ORIGIN = process.env.APP_ORIGIN || ''` defaults to empty string. `requireOrigin()` only allows requests when `origin === APP_ORIGIN` (line 768). If `APP_ORIGIN` is not set in Render dashboard, **all state-changing requests (POST/PUT/DELETE) return 403 "Origin not allowed"**. The render.yaml comment (lines 33-38) warns about this but the code provides no fallback or clear error.  
**Root Cause:** Empty-string default + strict equality check + no startup validation.  
**Severity:** High — Production deployment silently rejects all mutations if `APP_ORIGIN` missing.  
**Suggested Fix:** Validate `APP_ORIGIN` at startup (see defect #4). In `requireOrigin()`, if `!APP_ORIGIN`, return 503 with clear message: "Server misconfiguration: APP_ORIGIN not set".

---

### 6. HIGH: Express 5.x (`^5.3.0`) is unstable / pre-release
**File:** `package.json`  
**Function:** `dependencies.express` (line 20)  
**Defect:** `express@^5.3.0` installs Express 5.x (currently in beta/rc). Express 5 has breaking changes (e.g., `req.param()` removed, path regex changes, async handler error handling). The codebase uses Express 4 patterns (e.g., `req.get()`, `res.json()`, middleware signatures).  
**Root Cause:** Version specifier `^5.3.0` allows any 5.x version.  
**Severity:** High — Next `npm install` may pull breaking changes; no lock to stable 4.x.  
**Suggested Fix:** Pin to Express 4: `"express": "4.19.x"` or `"express": "^4.19.0"`.

---

### 7. HIGH: `googleapis@^144.0.0` major version drift risk
**File:** `package.json`  
**Function:** `dependencies.googleapis` (line 21)  
**Defect:** `^144.0.0` allows any 144.x or 145.x+. Google APIs client has occasional breaking changes in major versions. The code uses `google.auth.OAuth2` and `google.drive({ version: 'v3', auth })` — stable but not immune.  
**Root Cause:** Caret range on major version.  
**Severity:** High — Unpredictable upgrades on deploy.  
**Suggested Fix:** Pin to exact minor: `"googleapis": "144.0.0"` or `"googleapis": "^144.0.0"` with `package-lock.json` committed (already present).

---

### 8. HIGH: No graceful shutdown — in-flight requests killed, temp files orphaned
**File:** `webhook_server.js`  
**Function:** `createApp()` / module main (lines 1293-1299)  
**Defect:** No `SIGTERM`/`SIGINT` handlers. Render sends `SIGTERM` on deploy/scale-down; Node process exits immediately, killing in-flight uploads, leaving temp files in `TEMP_DIR`, and not flushing `replayCache`/`taskDataStore` to disk.  
**Root Cause:** Missing `process.on('SIGTERM', ...)` and `server.close()` logic.  
**Severity:** High — Data corruption, incomplete uploads, cache inconsistency on every deploy.  
**Suggested Fix:**
```javascript
if (require.main === module) {
  await drive.initDrive();
  const server = app.listen(PORT, () => { ... });
  const shutdown = async (signal) => {
    console.log(`${signal} received, closing server...`);
    server.close(async () => {
      saveReplayCache();
      saveTaskDataStore();
      // cleanup temp_uploads/ pdf_queue/ if needed
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000); // force after 10s
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
```

---

### 9. HIGH: `pino` logger declared but never used
**File:** `package.json` (line 22), `webhook_server.js`  
**Function:** N/A  
**Defect:** `pino@^10.4.0` in dependencies but **never imported or used** in `webhook_server.js`. All logging uses `console.log/console.error/console.warn` (lines 62, 77, 103, 116, 1295, 1297, 338, 345 in drive.js). No structured logging, no log levels, no JSON output for log aggregation.  
**Root Cause:** Dependency added but integration incomplete.  
**Severity:** High — Observability gap; cannot filter/aggregate logs in Render dashboard.  
**Suggested Fix:** Initialize pino at top of `webhook_server.js` and `drive.js`:
```javascript
const pino = require('pino');
const logger = pino({ level: process.env.LOG_LEVEL || 'info' });
// Replace console.log → logger.info, console.error → logger.error, etc.
```

---

### 10. HIGH: Rate limiter uses in-memory Map — ineffective under multiple instances
**File:** `webhook_server.js`  
**Function:** `rateLimit()` (lines 591-604), `rateLimitMap` (line 85)  
**Defect:** `rateLimitMap` is an in-memory `Map`. On Render, if service scales to multiple instances (or even single instance with multiple processes via cluster), each instance has its own map — **rate limiting is per-instance, not global**. Attackers can bypass by hitting different instances.  
**Root Cause:** No distributed rate limiting (Redis).  
**Severity:** High — DoS protection ineffective at scale.  
**Suggested Fix:** Use Redis-backed rate limiter (e.g., `rate-limiter-flexible` with Redis) or accept per-instance limiting with documentation.

---

### 11. MEDIUM: `ALLOWED_ORIGINS` defaults to empty Set — no dev fallback in production
**File:** `webhook_server.js`  
**Function:** `ALLOWED_ORIGINS` (line 17), CORS middleware (lines 879-890)  
**Defect:** `ALLOWED_ORIGINS = new Set((process.env.ALLOWED_ORIGINS || '').split(',')...)` — if not set, empty Set. CORS middleware (line 883) only sets `Access-Control-Allow-Origin` when `allowedOrigins.has(origin)`. With empty `APP_ORIGIN` and empty `ALLOWED_ORIGINS`, **no CORS headers returned** — browser blocks all cross-origin requests.  
**Root Cause:** No default for development; production requires explicit `APP_ORIGIN`.  
**Severity:** Medium — Misconfiguration causes silent CORS failures.  
**Suggested Fix:** Document `ALLOWED_ORIGINS` as required for non-production; or provide safe defaults (localhost, ngrok) gated by `NODE_ENV !== 'production'`.

---

### 12. MEDIUM: Static file serving exposes no cache headers for immutable assets
**File:** `webhook_server.js`  
**Function:** `express.static(PUBLIC_DIR)` (line 876)  
**Defect:** `express.static()` called without `maxAge` or `immutable` options. Render's free tier has bandwidth limits; static assets (JS, CSS, images) re-downloaded on every page load. No `Cache-Control` headers set.  
**Root Cause:** Default `express.static()` behavior — no caching config.  
**Severity:** Medium — Unnecessary bandwidth usage, slower loads.  
**Suggested Fix:**
```javascript
app.use(express.static(PUBLIC_DIR, {
  maxAge: '1y',      // for hashed/versioned assets
  immutable: true,   // tells browser never revalidate
  etag: true,
  lastModified: true
}));
```
Note: Requires asset versioning (hash in filename) for `immutable` to be safe.

---

### 13. MEDIUM: `compression` middleware applied to all responses including binary
**File:** `webhook_server.js`  
**Function:** `createApp()` line 868-869  
**Defect:** `app.use(compression())` compresses **all** responses including already-compressed media (images, PDFs, videos) served via `/api/media/download` (line 1155-1170) and static files. Wastes CPU, can corrupt binary if misconfigured.  
**Root Cause:** Global compression without `filter` option.  
**Severity:** Medium — CPU waste, potential corruption.  
**Suggested Fix:**
```javascript
app.use(compression({
  filter: (req, res) => {
    if (req.path.startsWith('/api/media/download')) return false;
    if (res.getHeader('Content-Type')?.startsWith('image/')) return false;
    if (res.getHeader('Content-Type')?.startsWith('video/')) return false;
    if (res.getHeader('Content-Type')?.startsWith('application/pdf')) return false;
    return compression.filter(req, res);
  }
}));
```

---

### 14. MEDIUM: `GOOGLE_API_KEY` used in `/api/translate` but not validated at startup
**File:** `webhook_server.js`  
**Function:** `/api/translate` (lines 1258-1278)  
**Defect:** `process.env.GOOGLE_API_KEY` checked at request time (line 1262): `if (!process.env.GOOGLE_API_KEY) throw new Error('Google API key not configured on server')`. Fails at first translation request, not at startup.  
**Root Cause:** Lazy validation pattern.  
**Severity:** Medium — Late failure; should be in required env validation (defect #4).  
**Suggested Fix:** Add to REQUIRED list in startup validation.

---

### 15. MEDIUM: No request timeout middleware — hanging requests exhaust connection pool
**File:** `webhook_server.js`  
**Function:** `createApp()`  
**Defect:** No global request timeout. Large uploads (50MB max, 20 files) or slow Drive API calls can hold connections indefinitely. Render's load balancer has its own timeout (~30s) but Node process keeps processing.  
**Root Cause:** Missing `express-timeout` or custom timeout middleware.  
**Severity:** Medium — Resource exhaustion under load.  
**Suggested Fix:** Add timeout middleware:
```javascript
app.use((req, res, next) => {
  req.setTimeout(120000, () => { // 2 min for large uploads
    if (!res.headersSent) res.status(408).json({ error: 'Request timeout' });
    req.destroy();
  });
  next();
});
```

---

### 16. LOW: `render.yaml` build command suppresses npm output with `2>&1 | cat`
**File:** `render.yaml`  
**Function:** `buildCommand` (line 8)  
**Defect:** `npm install 2>&1 | cat` forces npm to think it's not a TTY, disabling progress bar and color output. Makes build logs harder to read; no functional harm.  
**Root Cause:** Workaround for Render log formatting.  
**Severity:** Low — Observability only.  
**Suggested Fix:** Use `npm ci --prefer-offline --no-audit --progress=false` for faster, cleaner builds.

---

### 17. LOW: `render.yaml` specifies `rootDir: .` but repo has mixed concerns
**File:** `render.yaml`  
**Function:** `rootDir` (line 7)  
**Defect:** Repository root contains Apps Script files (`Code.gs`, `appsscript.json`), Python scripts, test files, documentation — all bundled into the Node.js web service build context. Increases build time, docker context size, and attack surface.  
**Root Cause:** Monorepo structure without service separation.  
**Severity:** Low — Build performance and hygiene.  
**Suggested Fix:** Move Node.js web service to subdirectory (e.g., `services/webhook/`) and set `rootDir: services/webhook` in render.yaml.

---

## Validation Checklist for Fixes
- [ ] Health check returns 503 until `drive.isDriveReady() === true`
- [ ] `initDrive()` throws on failure; `await drive.initDrive()` before `listen()`
- [ ] All required env vars validated at startup with clear error messages
- [ ] `APP_ORIGIN` validated non-empty at startup
- [ ] Express pinned to 4.x (`"express": "4.19.x"`)
- [ ] `googleapis` pinned to exact version
- [ ] Graceful shutdown handlers for SIGTERM/SIGINT
- [ ] Pino logger initialized and used throughout
- [ ] Rate limiter migrated to Redis (or documented as per-instance)
- [ ] Static assets served with long-term cache headers
- [ ] Compression filter excludes binary responses
- [ ] Request timeout middleware added
- [ ] Ephemeral filesystem assumptions documented or migrated to persistent stores

---

## Files Requiring Changes
| File | Defects Addressed |
|------|-------------------|
| `webhook_server.js` | 1, 2, 3, 4, 5, 8, 9, 10, 11, 12, 13, 14, 15 |
| `drive.js` | 3, 9 |
| `package.json` | 6, 7 |
| `render.yaml` | 16, 17 |
| New: Redis config / persistent store migration | 2, 10 |