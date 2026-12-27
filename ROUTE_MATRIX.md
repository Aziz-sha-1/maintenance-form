# Maintenance Form — Route Matrix

Source: `webhook_server.js` (`createApp()`, route registrations at lines 579-822).

Middleware semantics:
- `requireCsrf`: skipped for GET/HEAD/OPTIONS; enforces `mf_csrf` cookie vs `x-csrf-token` header match via `crypto.timingSafeEqual` on POST/PUT/DELETE.
- `requireOrigin`: skipped for GET/HEAD/OPTIONS; `Origin` header must match `APP_ORIGIN` or an `ALLOWED_ORIGINS` entry.
- `requireSession`: valid `mf_session` cookie required.
- `requireTaskAccess`: taskId/propertyId in body must match the session.

| Route | Method | Category | Auth (session) | CSRF required | Origin required |
|---|---|---|---|---|---|
| `/health` | GET | read-only | No | No | No |
| `/server-time` | GET | read-only | No | No | No |
| `/api/auth/session` | POST | state-changing (creates session) | No — signed-token exchange, issues session + CSRF cookies | No — entry point, no pre-existing cookie | No |
| `/api/auth/logout` | POST | state-changing | Yes | Yes | Yes |
| `/api/ensure-folder` | POST | state-changing | Yes | Yes | Yes |
| `/api/sync-media` | POST | state-changing | Yes | Yes | Yes |
| `/api/delete-media` | POST | state-changing | Yes | Yes | Yes |
| `/api/media/download` | POST | state-changing | Yes | Yes | Yes |
| `/api/form-state/read` | POST | read-only (shared-state read) | Yes | Yes | Yes |
| `/api/form-state/write` | POST | state-changing | Yes | Yes | Yes |
| `/api/send-pdf` | POST | state-changing | Yes | Yes | Yes |
| `/api/send-status` | POST | state-changing | Yes | Yes | Yes |
| `/api/translate` | POST | state-changing | Yes | Yes | Yes |

## Cookie attributes (set at `webhook_server.js` lines 598-603)

| Cookie | Path | HttpOnly | Secure | SameSite | Notes |
|---|---|---|---|---|---|
| `mf_session` | `/` | true | true | strict | Session ID; HttpOnly so JS cannot read it |
| `mf_csrf` | `/` | false | true | strict | CSRF token; httpOnly=false by design — the frontend reads it via `document.cookie` and sends it as the `x-csrf-token` header (double-submit pattern), see `index.html` `readCookie`/`getProtectedRequestOptions` |

Verification against code:
- `mf_session`: `path: '/', httpOnly: true, secure: true, sameSite: 'strict'` — all four required attributes present.
- `mf_csrf`: `path: '/', httpOnly: false, secure: true, sameSite: 'strict'` — Path, Secure, SameSite=strict present; HttpOnly=false is intentional (frontend needs it).

Both cookies are only set on successful signed-token exchange (`POST /api/auth/session`) and cleared on logout with `path: '/', secure: true, sameSite: 'strict'`.

## Sensitive-field handling (Code.gs)

`address`, `importantNotes`, and `accessInfo` were removed from the signed token payload in `generateSignedToken` / `generateAllLinks` / `doGet`. `buildFormLink` never placed them in URL params. The token is base64url-encoded but NOT encrypted, so these fields must never travel inside it.
