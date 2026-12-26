# Security Specification (Phase 0 — Payload-First Security TDD)

## 1. Data Invariants
1. **Strict Owner Isolation (PII & Credentials)**: A `/users/{userId}` document contains sensitive credentials (`iqEmail`, `iqPassword`, `telegramToken`, `telegramChatId`). Only the verified authenticated owner (`request.auth.uid == userId && request.auth.token.email_verified == true`) may `get`, `create`, `update`, or `delete` it. Collection `list` on `/users` is strictly denied (`false`).
2. **Master Gate Relational Integrity**: A `/users/{userId}/scripts/{scriptId}` document can ONLY be read, created, updated, or deleted if the parent `/users/{userId}` document exists and its `ownerId == request.auth.uid`, and the script's own `ownerId == request.auth.uid`.
3. **Immutable Ownership & Timestamps**: `ownerId` and `createdAt` are strictly immutable after creation. `createdAt == request.time` on create; `updatedAt == request.time` on both create and update.
4. **Volumetric & Regex Boundaries**: All document IDs match `^[a-zA-Z0-9_\-]+$` (<= 128 chars). Every string field enforces exact `maxLength` bounds matching `firebase-blueprint.json` (`code <= 65536`, `iqPassword <= 256`, `telegramToken <= 256`, `chartVisibleBars` in `10..100`, `globalTimeframe` in `[60, 300, 900]`).
5. **Anti-Shadow-Field Gate**: Only explicitly allowlisted keys are permitted on create (`hasAll` + `hasOnly`) and on action-scoped updates (`affectedKeys().hasOnly(...)`).

## 2. The "Dirty Dozen" Adversarial Payloads (All MUST Return PERMISSION_DENIED)
1. **Cross-User Vault Read**: Authenticated user B attempts `get /users/userA`.
2. **Unverified Email Write**: Authenticated user A with `email_verified: false` attempts `create /users/userA`.
3. **Collection Scraping**: Authenticated user A attempts `list /users`.
4. **Identity Spoofing on Create**: User A attempts `create /users/userA` with `{ ownerId: "userB", ... }`.
5. **Shadow Field Injection on Vault**: User A attempts `update /users/userA` adding `{ isAdmin: true }`.
6. **Immutable `ownerId` Tampering**: User A attempts `update /users/userA` modifying `ownerId`.
7. **Forged Client Timestamp**: User A attempts `create /users/userA` with client timestamp instead of `serverTimestamp()` (`request.time`).
8. **Out-of-Bounds Zoom Value**: User A attempts `update /users/userA` with `{ chartVisibleBars: 500 }`.
9. **ID Poisoning on Script**: User A attempts `create /users/userA/scripts/../../evil!@#` or 200-char ID.
10. **Orphaned Script Write**: User A attempts `create /users/userA/scripts/s1` when parent `/users/userA` does not exist.
11. **Oversized Script Code DoW**: User A attempts `create /users/userA/scripts/s1` with 100KB string in `code`.
12. **Script Owner Spoofing / Cross-User Script List**: User B attempts `list /users/userA/scripts` or `update /users/userA/scripts/s1`.
