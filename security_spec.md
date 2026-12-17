# FAUNEXIS AI — Firestore Security Specification (Phase 0)

## 1. Data Invariants

1. **Default Deny**: Every unmatched path under `/databases/{database}/documents` rejects all reads and writes.
2. **Verified Identity**: Every authenticated read/write requires `request.auth != null` and `request.auth.token.email_verified == true`.
3. **Strict Ownership**: A user may only access `/users/{userId}` and `/users/{userId}/detections/{detectionId}` when `userId == request.auth.uid` and `ownerId == request.auth.uid`.
4. **No Cross-User Listing**: `/users` has `allow list: if false`. `/users/{userId}/detections` requires `resource.data.ownerId == request.auth.uid` in `allow list`.
5. **Master Gate**: Creating a detection under `/users/{userId}/detections/{detectionId}` requires the parent `/users/{userId}` document to already exist.
6. **Path Variable Hardening**: Single-document operations (`get`, `create`, `update`, `delete`) validate IDs with `^[a-zA-Z0-9_\-]+$` and `size() <= 128`.
7. **Immutable Analysis Outcomes**: Once a `DetectionRecord` is created, its AI fields (`status`, `animals`, `summaryMessage`, `animalCount`, `primaryName`, `primaryCategory`, `primaryConfidence`, `source`, `hasLocalPhoto`, `ownerId`, `createdAt`) cannot be altered. Only `isSaved`, `userNotes`, and `updatedAt` may change.
8. **Temporal Integrity**: `createdAt == request.time` on create (immutable thereafter); `updatedAt == request.time` on both create and update.
9. **No Base64 / Unbounded Arrays**: Photos live in browser-local IndexedDB. `animals` is strictly capped at `<= 15` items, `animalCount == animals.size()`, and all strings enforce explicit `.size()` bounds.
10. **Strict Key Allowlists**: Every create checks `hasAll` and `hasOnly`; every update checks `affectedKeys().hasOnly(...)` wrapped inside `isValid[Entity](incoming())`.

## 2. The "Dirty Dozen" Adversarial Payloads

| # | Attack Name | Target | Payload / Violation | Expected Result |
|---|-------------|--------|---------------------|-----------------|
| 1 | Unauthenticated Read | `GET /users/alice/detections/d1` | `auth: null` | `PERMISSION_DENIED` |
| 2 | Unverified Email Write | `CREATE /users/alice` | `email_verified: false` | `PERMISSION_DENIED` |
| 3 | Cross-User Profile Read | `GET /users/bob` as `alice` | `userId != auth.uid` | `PERMISSION_DENIED` |
| 4 | Owner Spoofing on Create | `CREATE /users/alice/detections/d1` | `{ ownerId: "bob", ... }` | `PERMISSION_DENIED` |
| 5 | Ghost / Shadow Field Injection | `CREATE /users/alice` | `{ ..., isAdmin: true, role: "owner" }` | `PERMISSION_DENIED` |
| 6 | Blanket User Collection Scrape | `LIST /users` as `alice` | Unscoped list query | `PERMISSION_DENIED` |
| 7 | Path ID Poisoning | `CREATE /users/alice/detections/<200 chars>` | `detectionId.size() > 128` | `PERMISSION_DENIED` |
| 8 | Backdated Timestamp Forgery | `CREATE /users/alice/detections/d1` | `createdAt: "2020-01-01T00:00:00Z"` | `PERMISSION_DENIED` |
| 9 | Orphaned Detection Create | `CREATE /users/ghost/detections/d1` | Parent `/users/ghost` missing | `PERMISSION_DENIED` |
| 10 | Immutable Outcome Tampering | `UPDATE /users/alice/detections/d1` | `affectedKeys: ['primaryConfidence']` | `PERMISSION_DENIED` |
| 11 | Value Poisoning on Notes | `UPDATE /users/alice/detections/d1` | `userNotes: "x".repeat(5000)` or `12345` | `PERMISSION_DENIED` |
| 12 | Array / Payload Bloat Attack | `CREATE /users/alice/detections/d1` | `animals` length `16` or count mismatch | `PERMISSION_DENIED` |
