# Security Specification — NOVEXIA Firebase Integration

## 1. Data Invariants
1. **Strict Owner Isolation**: Every personal document under `/users/{userId}` and its subcollections (`settings`, `trading_accounts`, `trade_plans`, `trading_history`, `risk_reports`) has `userId == userId == request.auth.uid`. No user may ever read, list, create, update, or delete another user's document.
2. **No Privilege Escalation**: Users creating their own `/users/{userId}` document can only assign `role: 'USER'` and `accountStatus: 'ACTIVE'`. Users can never mutate `role`, `accountStatus`, `email`, `uid`, or `createdAt`.
3. **Zero Secrets in Firestore**: Provider API keys, broker passwords, private keys, seed phrases, mnemonics, and access tokens are forbidden from every Firestore schema (`hasOnly` allowlists) and rejected server-side with HTTP `400 SECRET_FIELD_FORBIDDEN`.
4. **Verified Identity for Writes**: All client Firestore writes require `request.auth != null && request.auth.token.email_verified == true`.
5. **Temporal Integrity & Immutability**: `createdAt` must equal `request.time` on create and remain immutable on update; `updatedAt` must equal `request.time` on create and update; `userId` and `id` remain immutable on update.
6. **Server-Side Identity & Ownership**: Every `/api/workspace/*` route authenticates the caller (verified Firebase ID token via RS256 `verifyIdToken` or verified server session token), derives `userId` exclusively from the verified token (never from body/query params), and checks record ownership before returning, modifying, or deleting any resource.
7. **Account Deletion & Export Isolation**: Exporting data or deleting an account only reads/removes records strictly owned by the authenticated caller.

## 2. The "Dirty Dozen" Adversarial Payloads (Must All Return PERMISSION_DENIED / 401 / 403)
1. **Cross-User Read (`GET /users/victim/trading_accounts/acc1` as `attacker`)** → DENIED.
2. **Cross-User List (`LIST /users/victim/trade_plans` as `attacker`)** → DENIED.
3. **Cross-User Write (`CREATE /users/victim/trading_history/t1` as `attacker`)** → DENIED.
4. **Cross-User Delete (`DELETE /users/victim/risk_reports/r1` as `attacker`)** → DENIED.
5. **Owner Spoofing (`CREATE /users/alice/trade_plans/p1` with `userId: 'bob'` as `alice`)** → DENIED.
6. **Self-Assigned Admin (`CREATE /users/alice` with `role: 'ADMIN'`)** → DENIED.
7. **Role Escalation Update (`UPDATE /users/alice` modifying `role` to `'ADMIN'`)** → DENIED.
8. **Shadow / Secret Field Injection (`CREATE /users/alice/trading_accounts/acc1` with `apiSecret: 'xyz'` or `brokerPassword: '123'`)** → DENIED.
9. **Email Spoofing (`email: 'garasou2008@hotmail.fr'` with `email_verified: false`)** → DENIED.
10. **ID Poisoning (`CREATE /users/alice/trade_plans/<1500-char-invalid-id>`)** → DENIED.
11. **Value Poisoning (`UPDATE /users/alice/settings/preferences` with `riskPerTradePct: 9999` or string)** → DENIED.
12. **Client Timestamp Forgery (`CREATE /users/alice/risk_reports/r1` with arbitrary `createdAt` != `request.time`)** → DENIED.
