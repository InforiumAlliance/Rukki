# MVP Release Checklist (PRD §47 condensed)

## Product
- [x] Discord OAuth works (M2) — needs live credentials to verify end-to-end
- [x] Server authority validated server-side (PM-002)
- [ ] Bot installation verified live (needs bot token)
- [x] Channel validation save-time + execution-time design
- [x] Ping safety: Free = never; paid gated; allowed-mentions enforced (M3/M6)
- [x] Ads immutable versions up to 4000 chars (M3)
- [x] Reciprocal matching: hard filters + weighted scoring + fairness (M5)
- [x] Cooldowns + blocked servers enforced (M5)
- [x] Schedule/timezone/quiet-hours (M3/M6 scanner)
- [x] State machine lifecycle + idempotent completion (M6)
- [x] Usage ledger authoritative; duplicates collapse (M6)
- [x] Exactly five user-facing commands (M7)

## Billing
- [x] Razorpay webhook signature verification (forged rejected) (M8)
- [x] Duplicate webhook idempotency (M8)
- [x] Entitlement snapshots incl. grace period + downgrade-to-free (M8)
- [ ] Live test-mode purchase walkthrough

## Security
- [x] Tenant isolation rules v1 (deny-all client writes)
- [x] Session signing + revocation (M2)
- [x] Secrets gitignored; logger redaction
- [ ] Firebase security-rules emulator suite (§36.3) — pending creds
- [x] Billing audit trail (M8)

## Reliability
- [x] Lease/fencing failover proven in tests (M4)
- [x] Lease Recovery Worker (M4)
- [ ] Two-node live drill (docs/RUNBOOK.md procedure)
- [ ] Restore drill

## Accessibility / Dashboard
- [x] Keyboard-operable dashboard skeleton, labeled controls (M9)
- [ ] Full WCAG 2.2 AA audit pass before public launch
