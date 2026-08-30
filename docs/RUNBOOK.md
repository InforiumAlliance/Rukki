# Rukki Runbook

## Incident levels (PRD §39)

| Level | Examples | First actions |
|-------|----------|---------------|
| SEV-1 | Duplicate billing at scale · cross-server leakage · mass unintended posting · admin compromise | Global emergency stop (below) → preserve audit logs → page founder → postmortem |
| SEV-2 | Widespread delivery failure · webhook sync delays · AI outage | Check queue depth + Razorpay reconciler; pause affected guild |
| SEV-3 | Single guild failure, isolated report failure | Guild-level pause; normal ticket flow |

## Emergency stops

Per-guild automation halt:
```
POST /api/admin/guilds/{guildId}/pause     (header: x-admin-token)
POST /api/admin/guilds/{guildId}/resume
```
All admin actions are audited (`ADMIN_ACTION_EXECUTED`).

Global stop (nuclear): set env `NODE_ROLE=worker` on both nodes and restart — gateway off, workers drain queue; or scale the bot deployment to 0.

## Two-node failover drill (HA-001..005)

1. Deploy Node A (`NODE_ROLE=api`) and Node B (`NODE_ROLE=worker`) against Firestore `jobQueue`.
2. Seed a due MATCH_CREATOR/DELIVERY job for a test guild.
3. Kill Node A mid-execution (process kill).
4. Within lease TTL (default 30 s) Node B's recovery worker resets the expired-lease job to `retrying` and claims it.
5. Assert: job completes exactly once; no duplicate Discord post; ledger shows one consumption max.
6. Restart Node A; attempt stale finalize is rejected by fencing check (unit-tested in packages/jobs).

Automated equivalents: `packages/jobs/test/failover.test.ts`, `packages/jobs/test/m4.test.ts`.

## Restore drill (RPO ≤ 15 min / RTO ≤ 15 min)

1. Restore latest Firestore backup into scratch project.
2. Point staging API at it via `FIREBASE_PROJECT_ID`.
3. Verify: guild configs, subscriptions, usage ledger totals, partnership states.
4. Record drill date + gaps in this file.

Drill log: _(none yet)_

## Key dashboards/alerts to wire (M11 completion)

- Queue depth > 100 for 5 min → alert
- Delivery failure rate > 10% over 15 min → alert
- Webhook processing lag > 2 min → alert
- Firestore spend vs daily budget → 80% warning
