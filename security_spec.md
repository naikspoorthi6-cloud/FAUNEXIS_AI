# FAUNEXIS AI — Firestore Security Specification

## 1. Data Invariants

1. **Default Deny**: Every unmatched path under `/databases/{database}/documents` rejects all reads and writes.
2. **Verified Identity**: Every authenticated read/write requires `request.auth != null` and `request.auth.token.email_verified == true`.
3. **Strict Ownership**: A user may only access `/users/{userId}` and `/users/{userId}/detections/{detectionId}` when `userId == request.auth.uid` and `ownerId == request.auth.uid`.
4. **No Cross-User Listing**: `/users` and `/admins` have `allow list: if false`. `/users/{userId}/detections` requires `resource.data.ownerId == request.auth.uid`.
5. **Master Gate**: Creating a detection or community sighting requires the user's `/users/{uid}` profile document to exist.
6. **Path Variable Hardening**: Single-document operations validate IDs with `^[a-zA-Z0-9_\-]+$` and `size() <= 128`.
7. **Immutable Analysis Outcomes**: Once a `DetectionRecord` is created, its AI fields cannot be altered; only `isSaved`, `userNotes`, and `updatedAt` may change.
8. **Temporal Integrity**: `createdAt == request.time` on create (immutable thereafter); `updatedAt == request.time` on create and update.
9. **No Base64 / Unbounded Arrays**: Photos live in browser-local IndexedDB or Firebase Storage (`https://firebasestorage.googleapis.com/...` URLs only on sightings, max 1000 chars). `animals` is capped at `<= 15`, `animalCount == animals.size()`, and all strings enforce explicit `.size()` bounds.
10. **Strict Key Allowlists**: Every create checks `hasAll` and `hasOnly`; every update checks `affectedKeys().hasOnly(...)` wrapped inside `isValid[Entity](incoming())`.
11. **Moderation Integrity**: Newly submitted sightings MUST start with `moderationStatus == 'pending'`, empty `moderationNote`, and `reviewedBy == null`. Only verified administrators (`tech.operations123@gmail.com`, custom claim `admin == true`, or `/admins/{uid}`) may transition `moderationStatus` to `approved` or `rejected`. Unapproved sightings are never readable by other users.
12. **Sensitive Wildlife Location Privacy**: Sightings with `conservationStatus` in `['EW', 'CR', 'EN', 'VU', 'NT']` MUST set `isSensitive == true`, and any sensitive sighting MUST set `locationObfuscated == true` with `uncertaintyRadiusKm >= 10`. Exact coordinates (when provided for sensitive sightings) are isolated in `/sightings/{sightingId}/private/location`, readable only by the reporter or an admin.
13. **Sighting Photo Binding & Storage Isolation**: On create or when changing `photoUrl`, a non-null `photoUrl` MUST point to this project's Firebase Storage bucket under `sightings/{ownerUid}/{sightingId}.{jpg|jpeg|png|webp}` (with a tokenized download query string). Reporters may retry or replace `photoUrl` on their own `pending` sighting, or attach a missing `photoUrl` (`existing().photoUrl == null`) to an approved sighting which resets `moderationStatus` to `'pending'` for review. `storage.rules` denies bucket listing, restricts direct reads/writes to verified owners/admins, and enforces image MIME types (`image/jpeg`, `image/png`, `image/webp`) and a 5 MB max size.

## 2. Adversarial Payloads Verified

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
| 11 | Value Poisoning on Notes | `UPDATE /users/alice/detections/d1` | `userNotes: "x".repeat(5000)` | `PERMISSION_DENIED` |
| 12 | Array / Payload Bloat Attack | `CREATE /users/alice/detections/d1` | `animals` length `16` or count mismatch | `PERMISSION_DENIED` |
| 13 | Self-Approval on Sighting Create | `CREATE /sightings/s1` | `moderationStatus: "approved"` | `PERMISSION_DENIED` |
| 14 | Non-Admin Sighting Moderation | `UPDATE /sightings/s1` as non-admin | `affectedKeys: ['moderationStatus']` | `PERMISSION_DENIED` |
| 15 | Cross-User Sighting Edit | `UPDATE /sightings/s1` as `bob` | `reporterId == "alice"` | `PERMISSION_DENIED` |
| 16 | Unobfuscated Endangered Sighting | `CREATE /sightings/s1` | `conservationStatus: "EN", isSensitive: false` | `PERMISSION_DENIED` |
| 17 | Public Read of Exact Sensitive Coords | `GET /sightings/s1/private/location` as `bob` | Not owner, not admin | `PERMISSION_DENIED` |
| 18 | Admin Self-Grant | `CREATE /admins/bob` as `bob` | Writes to `/admins` forbidden | `PERMISSION_DENIED` |
| 19 | External / Unbound Photo URL | `CREATE /sightings/sgt_1` as `alice` | `photoUrl: "https://evil.example/a.jpg"` or another user's/sighting's path | `PERMISSION_DENIED` |
| 20 | Unreviewed Photo Swap on Approved Sighting | `UPDATE /sightings/sgt_1` as `alice` | `existing.moderationStatus == 'approved'`, `existing.photoUrl != null`, replacing `photoUrl` | `PERMISSION_DENIED` |
| 21 | Approved Photo Attach Without Re-Review | `UPDATE /sightings/sgt_1` as `alice` | `existing.photoUrl == null`, attaching `photoUrl` while keeping `moderationStatus: 'approved'` | `PERMISSION_DENIED` |
