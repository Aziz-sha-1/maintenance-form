# Security Defect Report — MaintenanceForm_GSuite_Working

**Repository:** `C:/Users/user/Desktop/MaintenanceForm_GSuite_Working`  
**Analysis Date:** 2027-01-01  
**Files Analyzed:** `webhook_server.js`, `drive.js`, `js/modules/sync.js`, `Code.gs`, `public/js/app.js`, `public/index.html`, `test/auth.test.js`

---

## Summary

| Severity | Count |
|----------|-------|
| Critical | 2 |
| High     | 5 |
| Medium   | 6 |
| Low      | 4 |
| **Total** | **17** |

---

## Defects

### 1. [Critical] XSS in Diagnostic Panel — Unescaped User Input in innerHTML

**File:** `public/js/app.js`  
**Function:** `logDiag` (lines 418-430)  
**Defect:** User-controlled data (`operation`, `errMsg`, `stack`, `details.request`, `details.response`) directly interpolated into `innerHTML` without escaping.  
**Root Cause:** The diagnostic panel uses template literals with raw values:  
```js
diagLogEl.innerHTML += `<div class="diag-entry">...${operation}...${errMsg}...${stack}...${JSON.stringify(details.request)}...${JSON.stringify(details.response)}</div>`;
```
Error messages, stack traces, and request/response bodies can contain attacker-controlled input (e.g., malicious task titles, media filenames, form field values).  
**Severity:** Critical — Any API error reflecting user input triggers XSS.  
**Suggested Fix:** Escape all dynamic values with `escapeHtml()` before interpolation, or use `textContent`/`createTextNode` for safe rendering.

---

### 2. [Critical] XSS in Access Log — `trip.method` User Input Rendered Unescaped (PDF Generation Path)

**File:** `public/js/app.js`  
**Function:** `generatePDF` (line 3392) / `renderTripAccessRow` (line 2030)  
**Defect:** `trip.method` is user-controlled (set via access log UI) and used in PDF generation without sanitization. While frontend `renderAccessLog` doesn't render `method`, the PDF generation path does:  
```js
const methodLabel = String(trip.method || DASH);
const info = 'Entry: ' + entryStr + '  |  Waited: ' + ... + '  |  Method: ' + methodLabel + '...';
doc.text(info, ...);
```
jsPDF's `text()` is safe, but if this code path ever switches to HTML-based PDF (e.g., `doc.fromHTML`), it becomes exploitable.  
**Root Cause:** `trip.method` accepted from UI without validation/sanitization.  
**Severity:** Critical — Stored XSS if PDF generation changes to HTML renderer; defense-in-depth violation.  
**Suggested Fix:** Validate `trip.method` against allowlist (`['phone', 'in_person', 'keybox', 'lockbox', 'other']`) on write; escape in all output contexts.

---

### 3. [High] CSRF Token Not Rotated Per Request

**File:** `webhook_server.js`  
**Function:** `createApp` / `requireCsrf` (lines 898-915)  
**Defect:** CSRF token (`mf_csrf` cookie) generated once per session at login, never rotated. Double-submit pattern relies on secret token, but static token enables replay if leaked (e.g., via XSS, referer header, subdomain takeover).  
**Root Cause:** `res.cookie(CSRF_COOKIE_NAME, csrfToken, ...)` only called in `setSessionCookies` during initial auth; no rotation on each state-changing request.  
**Severity:** High — Token fixation / replay risk.  
**Suggested Fix:** Rotate CSRF token on each successful state-changing request (POST/PUT/DELETE) and update cookie + response header.

---

### 4. [High] SameSite: 'lax' on Session Cookies — Insufficient CSRF Protection

**File:** `webhook_server.js`  
**Function:** `setSessionCookies` (lines 788-810)  
**Defect:** Session cookies (`mf_session`, `mf_refresh`, `mf_csrf`) use `sameSite: 'lax'`. Allows cookies to be sent on top-level navigations (links, GET forms), enabling CSRF on endpoints that accept GET for state changes (none currently, but risky).  
**Root Cause:** `sameSite: 'lax'` chosen for compatibility; `'strict'` would break legitimate cross-site link flows.  
**Severity:** High — Reduces defense-in-depth; CSRF protection relies solely on double-submit token.  
**Suggested Fix:** Use `sameSite: 'strict'` for `mf_session` and `mf_refresh`; keep `mf_csrf` as `lax` if cross-site form POSTs needed, else `strict`. Add `SameSite=Strict` for all in high-security mode.

---

### 5. [High] Refresh Token Not Rotated — Token Replay Until Expiry

**File:** `webhook_server.js`  
**Function:** `verifyRefreshToken` / `rotateTokens` (lines 650-690, 812-840)  
**Defect:** Refresh token (`mf_refresh`) valid for 30 days (`REFRESH_TOKEN_TTL_SEC`) and **not rotated** on use. Same refresh token can be reused until expiry. If stolen (XSS, log leak, MITM), attacker gets persistent access.  
**Root Cause:** `verifyRefreshToken` validates signature/expiry/jti but does not invalidate/replace the refresh token after use. `rotateTokens` creates new access token but reuses same refresh token.  
**Severity:** High — Long-lived bearer token without rotation.  
**Suggested Fix:** Implement refresh token rotation: on each `/auth/refresh`, issue new refresh token, invalidate old (store revoked jti in replay cache), update cookie.

---

### 6. [High] Replay Cache Persisted to File — Bypass via File Deletion

**File:** `webhook_server.js`  
**Function:** `loadReplayCache` / `saveReplayCache` / `checkReplay` (lines 580-620)  
**Defect:** Replay cache (`replayCache` Map) persisted to `replay_cache.json`. If attacker deletes/truncates this file (via filesystem access, backup restore, container restart with empty volume), all historical `jti` records lost → replay protection reset.  
**Root Cause:** In-memory Map + JSON file persistence; no integrity protection, no append-only log, no external store.  
**Severity:** High — Single point of failure for replay protection.  
**Suggested Fix:** Use append-only log (e.g., SQLite with WAL, Redis, or signed journal); verify cache integrity on load; consider bloom filter for memory efficiency.

---

### 7. [High] Sensitive Form State Stored in localStorage Unencrypted

**File:** `public/js/app.js`  
**Function:** `scheduleSaveState` / `loadState` (lines 890-950, 950-1050)  
**Defect:** Full form state (including PII: `address`, `unitNumber`, `importantNotes`, `accessInfo`, `techActions`, `materials`, `tripAccess` timestamps) saved to `localStorage` under key `mf_form_state`. Accessible to any XSS on same origin; persists across sessions.  
**Root Cause:** Offline-first design requires local persistence; no encryption applied.  
**Severity:** High — PII exposure via XSS or physical device access.  
**Suggested Fix:** Encrypt sensitive fields before `localStorage.setItem` using Web Crypto API (AES-GCM with key derived from session); decrypt on load. Store only non-sensitive UI state in plaintext.

---

### 8. [High] Signed Token in localStorage — Token Theft via XSS

**File:** `public/js/app.js`  
**Function:** `setSignedToken` / `getSignedToken` (lines 920-930)  
**Defect:** Signed task link token (24-hour validity, grants task access) stored in `localStorage.mf_signed_token`. Any XSS steals token → full task access for 24h.  
**Root Cause:** Token needed for offline link opening; stored in plaintext localStorage.  
**Severity:** High — Bypasses signed-link expiry if stolen.  
**Suggested Fix:** Store in `sessionStorage` (cleared on tab close) or memory-only; if persistence required, encrypt with per-session key.

---

### 9. [Medium] `escapeHtml` Inconsistently Applied — Multiple innerHTML Sinks

**File:** `public/js/app.js`  
**Functions:** `renderTasks` (line 2303 ✓), `renderAccessLog` (line 2030 ✗), `renderTaskMedia` (line 2534 ✗), `logDiag` (line 421 ✗)  
**Defect:** `escapeHtml` helper exists but only used in `renderTasks` for `task.title` and `task.trade`. Other render functions interpolate user data directly:  
- `renderAccessLog`: `trip.tenantStatus` (select, safe), `trip.waitMinutes` (numeric, safe) — **but** `trip.method` if ever rendered  
- `renderTaskMedia`: `m.driveUrl` used in `onclick="openMediaPreview(this)"` — if `driveUrl` contains `javascript:`, triggers XSS  
- `logDiag`: All error details unescaped (see Defect #1)  
**Root Cause:** Inconsistent escaping discipline; no linting/CSP to catch.  
**Severity:** Medium — Defense-in-depth gap; exploitable if data flow changes.  
**Suggested Fix:** Apply `escapeHtml` to ALL dynamic values in HTML contexts; add ESLint rule `no-unsafe-innerhtml`; consider CSP `script-src 'self'` to block inline handlers.

---

### 10. [Medium] `driveUrl` Used in onclick Handler — Potential javascript: Protocol XSS

**File:** `public/js/app.js`  
**Function:** `renderTaskMedia` (lines 2534, 2545, 2562)  
**Defect:** Media items render `<img onclick="openMediaPreview(this)">` where `this.src` comes from `mediaDisplayUrl(m)`. `mediaDisplayUrl` returns `m.driveUrl` for Drive files. If `m.driveUrl` is `javascript:alert(1)`, clicking image executes script.  
**Root Cause:** `driveUrl` from Google Drive API (attacker-controlled if Drive compromised or malicious file metadata); no protocol validation.  
**Severity:** Medium — Requires Drive compromise or malicious file upload; low probability but high impact.  
**Suggested Fix:** Validate `driveUrl` starts with `https://` before use; sanitize `onclick` to use `data-url` attribute + event delegation.

---

### 11. [Medium] No Content Security Policy (CSP) Header

**File:** `webhook_server.js`  
**Function:** `createApp` (lines 740-770)  
**Defect:** No `Content-Security-Policy` header set. Allows inline scripts, inline event handlers (`onclick`), `eval`-like patterns (dynamic `new Function` not used but possible). XSS impact amplified.  
**Root Cause:** CSP not configured; legacy inline handlers (`onclick="..."` in templates) would break.  
**Severity:** Medium — Missing critical mitigation layer.  
**Suggested Fix:** Implement CSP: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self' https://www.googleapis.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`. Refactor inline handlers to event delegation.

---

### 12. [Medium] Rate Limiter Uses In-Memory Store — Bypass via Horizontal Scaling

**File:** `webhook_server.js`  
**Function:** `rateLimiter` (lines 710-740)  
**Defect:** Rate limit (`RATE_MAX: 60` req/min) tracked in `rateLimitMap` (in-memory `Map<ip, {count, resetTime}>`). On Render (or any multi-instance deployment), each instance has independent counter → effective limit = `60 * instances`.  
**Root Cause:** Single-process design; no shared store (Redis).  
**Severity:** Medium — DoS/brute-force resistance reduced in production.  
**Suggested Fix:** Use Redis-backed rate limiter (`express-rate-limit` with `redis-store`) or sticky sessions.

---

### 13. [Medium] Task Data Store Persisted to World-Readable JSON File

**File:** `webhook_server.js`  
**Function:** `saveTaskDataStore` / `loadTaskDataStore` (lines 540-570)  
**Defect:** `taskDataStore` (Map<taskId, {address, importantNotes, accessInfo, ...}>) saved to `task_data_store.json` with default file permissions. Contains PII. On shared hosting/container, other processes/users may read.  
**Root Cause:** Simple file persistence for dev convenience; no encryption or permission hardening.  
**Severity:** Medium — PII exposure via filesystem access.  
**Suggested Fix:** Encrypt file at rest (AES-256-GCM with key from env); set restrictive file mode (0600); consider SQLite with encryption.

---

### 14. [Medium] Signed Token Algorithm Not Explicitly Verified — Algorithm Confusion Risk

**File:** `webhook_server.js` / `Code.gs`  
**Function:** `verifySignedToken` (line 605) / `generateSignedToken` (Code.gs line 15)  
**Defect:** Both implementations hardcode `HS256` (HMAC-SHA256), but `verifySignedToken` does not explicitly check `alg` header in token. If token format ever changes to support multiple algorithms, missing `alg` validation enables algorithm confusion (RS256 public key as HMAC secret).  
**Root Cause:** Current token is custom format (base64url(header).base64url(payload).signature) without standard JWT `alg` header; but design resembles JWT.  
**Severity:** Medium — Future-proofing; low current risk.  
**Suggested Fix:** Include `alg: "HS256"` in token header; verify `header.alg === "HS256"` in `verifySignedToken`; reject `none` or asymmetric algs.

---

### 15. [Low] Access Token TTL 30 Minutes — Long Window for Token Theft

**File:** `webhook_server.js`  
**Constant:** `ACCESS_TOKEN_TTL_SEC = 30 * 60` (line 55)  
**Defect:** Access token valid 30 minutes. If stolen (XSS, log leak), attacker has 30-min window.  
**Root Cause:** Balance between UX (fewer refreshes) and security.  
**Severity:** Low — Standard for SPA; mitigated by httpOnly cookie + short refresh TTL.  
**Suggested Fix:** Reduce to 15 minutes; implement token binding (e.g., TLS cert hash, device fingerprint) if high-value target.

---

### 16. [Low] No Secure Flag Enforcement Check for Cookies in Development

**File:** `webhook_server.js`  
**Function:** `setSessionCookies` (line 795)  
**Defect:** `secure: process.env.NODE_ENV === 'production'`. In development (`NODE_ENV !== 'production'`), cookies sent over HTTP → visible in dev tools, network logs, MITM on localhost.  
**Root Cause:** Convenience for local HTTP development.  
**Severity:** Low — Dev-only; but encourages bad habits.  
**Suggested Fix:** Use `lucia`/`iron-session` pattern: always `secure: true`; provide HTTPS localhost via `mkcert` for dev.

---

### 17. [Low] Error Responses May Leak Stack Traces / Internal Details

**File:** `webhook_server.js`  
**Function:** Various route handlers (e.g., line 1150, 1200)  
**Defect:** Some error paths return `err.message` or `err.stack` directly to client (e.g., `res.status(500).json({ error: err.message })`). While `sanitizeDriveError` redacts long alphanumeric strings, other errors (DB, FS, validation) may leak paths, config, logic.  
**Root Cause:** Inconsistent error handling; no centralized error sanitizer.  
**Severity:** Low — Information disclosure; aids reconnaissance.  
**Suggested Fix:** Central error handler: log full error server-side, return generic `{ error: 'Internal server error' }` to client; only expose safe, user-facing messages (validation errors).

---

## Cross-Cutting Recommendations

1. **Adopt CSP** — Highest ROI mitigation for XSS defects (#1, #2, #9, #10).
2. **Encrypt localStorage** — Addresses #7, #8; use Web Crypto API with session-derived key.
3. **Refresh Token Rotation** — Addresses #5; implement rotating refresh tokens with revocation list.
4. **Shared Rate Limit / Replay Cache** — Addresses #6, #12; use Redis or SQLite for multi-instance safety.
5. **Input Validation Allowlists** — For `trip.method`, `tenantStatus`, media metadata; reject unexpected values.
6. **Security Headers** — Add `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`.
7. **Dependency Audit** — Run `npm audit` regularly; `googleapis`, `express`, `jsonwebtoken` are high-value targets.
8. **Penetration Test** — Focus on signed link flow, offline sync, Drive webhook endpoints.

---

## Verification Checklist

| Defect | Test Case |
|--------|-----------|
| #1 XSS Diag | Trigger API error with payload `<img src=x onerror=alert(1)>` in task title; open diagnostic panel |
| #2 XSS PDF | Set `trip.method` to `<script>alert(1)</script>`; generate PDF (if HTML renderer added) |
| #3 CSRF Rotate | Login, capture CSRF token, make 10 POST requests — token should change each time |
| #4 SameSite | Verify `Set-Cookie` headers include `SameSite=Strict` for session cookies |
| #5 Refresh Rotate | Call `/auth/refresh` twice with same refresh token — second should fail (revoked) |
| #6 Replay Cache | Delete `replay_cache.json`, restart server, replay old signed token — should be rejected (currently passes) |
| #7 localStorage PII | Inspect `localStorage.mf_form_state` after filling form — PII visible in plaintext |
| #8 Token in LS | Inspect `localStorage.mf_signed_token` — token visible |
| #9 escapeHtml | Audit all `innerHTML` assignments for unescaped user data |
| #10 driveUrl XSS | Craft media item with `driveUrl: "javascript:alert(1)"`; click preview |
| #11 CSP | Check `Content-Security-Policy` header in response — absent |
| #12 Rate Limit | Deploy 2 instances, send 120 req/min from same IP — both succeed (should block) |
| #13 File Perms | Check `task_data_store.json` permissions — world-readable |
| #14 Alg Confusion | Send token with `alg: "none"` or RS256 header — currently not parsed, but future risk |
| #15 Token TTL | Verify access token expires in 30 min; measure window |
| #16 Secure Flag | Run dev server on HTTP; check cookie `Secure` flag — absent |
| #17 Error Leak | Trigger 500 error (e.g., invalid Drive creds); check response body for stack trace |

---

## Files Requiring Immediate Attention

1. `public/js/app.js` — XSS sinks (diag panel, media preview, access log)
2. `webhook_server.js` — CSRF rotation, refresh rotation, replay cache, rate limiter, CSP, cookie flags
3. `Code.gs` — Algorithm validation in token verification
4. `drive.js` — Error sanitization completeness

---

*Report generated by automated security analysis. Manual verification recommended for all Critical/High findings.*