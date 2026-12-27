# Security Spec — ZUPLI: Water Sort Puzzle (BDA GAMES)

## Collections & Access Matrix
1. `/users/{userId}` — **Private player save & profile** (owner-only read/write, no public access, no PII emails stored in Firestore).
2. `/leaderboard/{userId}` — **Public non-PII leaderboard entry** (bounded public read/list with `limit <= 50`, owner-only write with verified email).
3. `/test/connection` — **Denied** by default-deny catch-all (used only for client reachability probe).

## Eight-Pillar Invariants
1. **Default-Deny First**: Catch-all `match /{document=**} { allow read, write: if false; }` at top of `match /databases/{database}/documents`.
2. **Validation Blueprints**: Standalone `isValidUserAccount(data)` and `isValidLeaderboardEntry(data)` called on BOTH `create` and `update`, enforcing `keys().hasAll(...)`, `keys().hasOnly(...)`, identity integrity (`data.uid == request.auth.uid`), strict type checks, numeric bounds, string length bounds, and regex patterns.
3. **Path Variable Hardening**: `isValidId(userId)` applied on all single-document ops (`get`, `create`, `update`, `delete`), never on `list`.
4. **Tiered Identity Logic**: Owner tier (`isOwner(userId) && isVerifiedEmail()`) only; `uid` is immutable on updates and `affectedKeys().hasOnly(...)` restricts updatable keys explicitly.
5. **Total Array Guarding**: `ownedThemes`, `ownedTubes`, `ownedBackgrounds`, and `unlockedAchievements` are strictly bounded in size with index-0 type checking (`size() == 0 || data.list[0] is string` or `size() > 0 && data.list[0] is string`).
6. **PII Isolation**: Zero email, phone, or address fields exist in either `/users/{userId}` or `/leaderboard/{userId}`.
7. **Timestamp Integrity**: Every create/update requires `updatedAt == request.time`.
8. **Secure List Queries**: `/users` list is denied (`allow list: if false;`). `/leaderboard` list requires `request.query.limit != null && request.query.limit <= 50` (every document strictly validated on write and free of PII).

## Dirty Dozen Adversarial Payloads (Must All Be Denied)
1. Unauthenticated write to `/users/alice` or `/leaderboard/alice`.
2. Authenticated `bob` reading or writing `/users/alice`.
3. Authenticated `bob` writing or deleting `/leaderboard/alice`.
4. Creating `/users/alice` with unverified email token (`email_verified == false`).
5. Creating `/users/alice` with extra shadow field `{ ..., role: "admin" }`.
6. Updating `/users/alice` changing immutable `uid` to `"bob"`.
7. Creating `/users/alice` with spoofed `updatedAt` (past/future timestamp instead of `request.time`).
8. Setting `coins: 999999999` or `coins: -50` or `highestLevel: 0`.
9. Injecting oversized `displayName` (> 32 chars) or oversized `levelStarsJson` (> 32000 chars).
10. Injecting oversized `ownedThemes` list (> 30 entries) or non-string first element `[123]`.
11. Listing `/users` collection directly.
12. Listing `/leaderboard` without query limit or with `limit: 500`.
13. Path poisoning with invalid doc ID (`"../../bad$id"` or > 128 chars).
14. Adding `email` PII field into `/leaderboard/{userId}`.
