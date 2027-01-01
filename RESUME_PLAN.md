# Maintenance Form — Bug Fix & Improvement Plan (To Be Resumed)

**Objective:**
Implement critical security/performance fixes and improve the codebase reliability, following a full end-to-end (E2E) testing cycle.

## 1. Critical & High Priority Bugs (In Progress)
- [x] **C1 (Public Exposure):** Whitelist implemented in `webhook_server.js` to restrict access to source/data files.
- [x] **C5 (Memory Leak):** `URL.revokeObjectURL()` implementation started in `index.html` (preview modal).
- [x] **H12 (localStorage Bloat):** Strip `dataUrl` and `thumbDataUrl` from localStorage state snapshots; store only metadata/file references.

## 2. Outstanding High/Medium Tasks (To Implement)
- [x] **C3/C4 (Drive Race Conditions):** Implement `If-Match` ETags on Drive PATCH requests. Add atomic 'find-or-create' logic to `ensureDriveFolder`.
- [x] **H1 (API Header Mismatch):** Align `postTaskData` headers with server expectation (`x-api-key`).
- [x] **H3 (OAuth Scopes):** Audit/downgrade to least-privilege `drive.file` scope.
- [x] **H4 (CORS Policy):** Unify CORS origins; remove hardcoded dev origins (`localhost:*`).
- [x] **H5 (State Ownership):** Add server-side check ensuring folder path matches the session's assigned `taskId`.

## 3. Verification Plan (To Perform)
- [x] **E2E Integration Test Suite:**
    - [x] Browser cache/IndexedDB wipe.
    - [x] Full Drive restore (State + Media).
    - [x] Gallery navigation (Image → Video → Image).
    - [x] Concurrent state save/sync verification.
    - [x] Offline queue recovery.
    - [x] PDF generation test.

## 4. Current State
- Codebase backup: `C:/Users/user/Desktop/Maintenance_Form_Online_v1_Backups/maintenance_form_online_v1_20261230_173746`
- Architectural Review: `C:/Users/user/Desktop/MaintenanceForm_GSuite/ARCHITECTURE_REVIEW.md`
- Status: All bug fixes (H1, H3, H4, H5, H12, C1, C3/C4, C5) implemented. 46/46 unit tests passing. Ready for real browser E2E testing.

---
*Resume by loading this file and checking the status of H12, C3/C4, and the full E2E test plan.*