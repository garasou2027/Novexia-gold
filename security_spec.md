# NOVEXIA GOLD IA — Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. Default-deny catch-all: every undefined Firestore path is denied (`read, write: if false`).
2. PII Isolation: `/users/{userId}` and `/profiles/{userId}` are readable only by their verified owner or a verified admin.
3. No Self-Escalation: clients cannot create or modify `role`, `accountStatus`, `/subscriptions`, `/payment_invoices`, `/payment_transactions`, `/admins`, or `/admin_audit_logs`.
4. Strict Key Allowlists: `isValidProfile` and `isValidNotification` enforce exact keys, types, regex IDs, and `.size()` caps.
5. Server Timestamps: client-submitted timestamps are rejected unless matching `request.time`.
6. Secure List Queries: every `allow list` validates `resource.data.userId == request.auth.uid` or `isAdmin()`.
7. Financial Integrity: subscriptions (`9 USD / 30 days`) and USDT transactions (`(network, txHash)` unique) are mutated exclusively server-side after verified on-chain confirmation or authenticated admin action.

## 2. Dirty Dozen Attack Payloads (All Must Be Denied)
1. Unauthenticated read of `/users/u1`.
2. User `u1` reading `/users/u2` (cross-tenant PII leak).
3. User `u1` creating `/users/u1` with `{ role: "ADMIN" }` (privilege escalation).
4. User `u1` updating `/subscriptions/u1` to `{ status: "ACTIVE" }` (paywall bypass).
5. User `u1` creating `/payment_transactions/TRC20_fake` (forged blockchain receipt).
6. User `u1` updating `/wallet_settings/TRC20` to attacker address (fund diversion).
7. User `u1` writing `/admins/u1` (admin takeover).
8. Unverified email user writing `/profiles/u1`.
9. User `u1` injecting shadow field `{ isVerified: true }` on `/profiles/u1`.
10. User `u1` poisoning `/profiles/u1` with a 10KB `displayName`.
11. User `u1` listing `/payment_invoices` without `where('userId', '==', 'u1')`.
12. User `u1` tampering with `/admin_audit_logs/log1` (audit erasure).
