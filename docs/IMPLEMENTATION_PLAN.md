# Rukki Bot — Technical Implementation Plan

**Source document:** Rukki Bot PRD v1.0 (August 2026)
**Status:** Draft for implementation planning
**Architecture target:** TypeScript · Next.js · NestJS/Fastify · Discord · Firebase (Firestore authoritative) · Razorpay · LLM abstraction layer
**Deployment model:** Two application/bot nodes, lease + fencing coordination, Cloudflare edge

---

## 0. Non-Negotiable Invariants

Every milestone below is subordinate to these rules (PRD §6.3, §31):

| # | Invariant | Verified by |
|---|-----------|-------------|
| I-1 | A retry may repeat an **attempt**, never a **business outcome** (no duplicate completed partnerships, no duplicate quota consumption). | Failover tests (§36.7), usage tests (§36.6) |
| I-2 | `guildId` is always derived from trusted server-side authorization context, never from client input. | Security-rules tests (§36.3) |
| I-3 | `usageLedger` is the single source of truth for quota; aggregates are rebuildable caches. | Usage Reconciler job |
| I-4 | Critical writes (quota, entitlements, partnership state, billing, delivery results, admin ops, audit) happen only in trusted backend services inside transactions. | Code review + rules tests |
| I-5 | Every privileged action produces an append-only audit record: actor/target/action/reason/before/after/requestId. | ADM-003 |
| I-6 | Schedules use IANA timezone IDs; storage in UTC; display in server timezone. | Scheduler tests (§36.5) |
| I-7 | Exactly five user-facing slash commands in MVP: `/rukki schedule`, `/rukki rules`, `/rukki ad`, `/rukki usage`, `/rukki upgrade`. | PM-015 |
| I-8 | Raw message content minimized; DMs never ingested; excluded channels never analyzed. | AI gating/deletion tests |

**Definition of Done for every feature** (PRD §49): behavior + authorization + failure states + idempotency + audit + telemetry + tests + accessibility check + security review + docs.

---

## 1. Repository Layout (Monorepo)

```
rukki/
├── apps/
│   ├── web/                 # Next.js customer dashboard (app.rukki.example)
│   ├── admin/               # Next.js admin portal (admin.rukki.example) — separate deploy
│   ├── api/                 # NestJS/Fastify REST API
│   └── bot/                 # Discord bot worker (gateway + interactions + jobs)
├── packages/
│   ├── core/                # Domain: matching, quota, state machine, entitlements
│   ├── discord-adapter/     # API/Gateway wrapper, rate-limit handling, mentions safety
│   ├── razorpay-adapter/    # Checkout/Subscriptions/Plans + webhook verification
│   ├── llm/                 # LLMService + OpenAI/Anthropic/future adapters (§15.12)
│   ├── firestore/           # Schema types, DAOs, transactions, indexes, rules source
│   ├── jobs/                # Job contracts, lease/fencing client, scheduler utilities
│   └── shared/              # Zod schemas, enums, event catalog, error codes
├── infra/                   # IaC, deploy configs, Cloudflare setup, secret templates
├── tooling/                 # eslint, tsconfig, vitest config, seed scripts, eval corpus
└── docs/                    # PRD, ADRs, runbooks, this plan
```

Rules:

* Business logic lives in `packages/core` and must not import provider SDKs directly.
* Every cross-boundary payload is validated with Zod schemas in `packages/shared`.
* `apps/admin` is a distinct deployment with its own auth boundary (§16).

## 2. Phase 0 — Validation & Architecture Spikes

**Goal:** de-risk before mass build (PRD §45 Phase 0).

| # | Spike / Task | Output | Blocks |
|---|--------------|--------|--------|
| P0-1 | Discord policy review for partnership automation; prohibited categories; moderation/appeal process (founder decisions #5–8) | Compliance memo | Ads, matching |
| P0-2 | Message Content intent strategy: apply early; design partial-data mode (§27.10); founder decisions #9–12 | Intent decision record | Phase 1.1 |
| P0-3 | Install prototype: OAuth2 → guild list → bot add → permission read-back; prove PM-002 server-side authority validation | Working prototype | M2 |
| P0-4 | Firestore lease/fencing spike: transactional acquire/renew/expire + stale-token rejection (§18.4–18.7) | Spike code | M4 |
| P0-5 | Data model review: all §19 collections with `schemaVersion`; index plan from query sketches (§21) | Schema doc + rules v1 | M1 |
| P0-6 | Billing model validation: Razorpay Checkout/Subscriptions test-mode run + webhook replay + signature-forgery test | Sandbox demo | M8 |
| P0-7 | UX prototype: onboarding J-001, dashboard IA (§14), five command flows | Clickable prototype | M3/M9 |
| P0-8 | Threat model (§27.1) mapped to concrete controls | Security doc | Continuous |
| P0-9 | Founder decision sweep (§50 items 1–20); adopt §48 defaults where unanswered | Decision log | Per-milestone |

**Exit criteria:** architecture approved · primary risks documented · test strategy accepted · Discord install prototype validated.

---

## 3. MVP Build — Milestones

Dependencies flow top-to-bottom; week ranges assume the §44 team and are relative sizing only.

### M1 — Foundation (≈ wk 1–3)

* Monorepo scaffolding, TS strict mode, lint/typecheck/test pipelines, GitHub Actions CI/CD.
* Environments: local emulators, staging, production with isolation (§35).
* Secret management — no tokens in Git or logs (SEC-002/005); redaction middleware on all loggers.
* Firestore schema v1 for every §19 collection, `schemaVersion: 1` throughout.
* Security rules v1 enforcing tenant isolation by construction (SEC-001).
* Structured logging/tracing skeleton with correlation IDs (NFR-008).
* Event catalog constants (§24) + transactional event-writer helper.

**Exit:** CI green end-to-end; rules deny cross-guild reads in emulator tests.

### M2 — Identity, Tenancy & Installation (≈ wk 3–5)

* Discord OAuth2 (PM-001): state validation + PKCE, minimal scopes, HttpOnly/Secure/SameSite cookies, session rotation & revocation (§27.2–27.3), CSRF on mutations.
* `GET /auth/discord`, `GET /auth/discord/callback`.
* Server-side guild authority validation (PM-002): re-fetch permissions from Discord; client claims never trusted.
* `GET /api/guilds`; `guildMembers` delegation records (Phase 2 role expansion ready).
* Bot installation flow (PM-003): official authorize URL, install verification, `botInstallations` snapshot + `lastValidatedAt`.
* `POST /api/guilds/:guildId/recheck` + Permission Revalidator background job.
* Installation status states: `ready | warning | blocked | unknown | recheck required` (§14.3).

**Exit:** Journey J-001 steps 1–9 pass; unauthorized guilds unselectable and un-queryable.

### M3 — Configuration Core (≈ wk 5–8)

* `guildConfigurations`: channel validated at save **and** execution time (PM-004); ping default **none**, mass mentions gated by explicit config + Discord permission + message-level allowed-mentions + pre-delivery validation (PM-005).
* Advertisement system (§12.2): full field set, immutable `adVersions` (queued runs store `adVersionId` — PM-006), moderation status enum, sanitizer pipeline: Markdown subset, mention stripping, invite normalization, image validation with SSRF guards (§27.5), char/attachment limits.
* Matching-rules persistence (§19.8) incl. blocked guilds + cooldown hours.
* Schedule persistence (§19.9): IANA tz, days, local time, quiet hours, paused, computed `nextRunAt`.
* REST endpoints for config/ads/rules/schedule incl. non-billable `POST /ads/preview`.
* Audit events: `GUILD_CONFIG_UPDATED`, `AD_VERSION_CREATED`, `MATCH_RULES_UPDATED`, `SCHEDULE_UPDATED`.

**Exit:** invalid channels/pings/timezones rejected with remediation copy (§28 copy); PM-006 immutability unit test green; sanitizer blocks malicious payloads (§36.1).

### M4 — Job Infrastructure (≈ wk 7–10, overlaps M3)

The reliability keystone — build **before** any real delivery exists.

* `jobQueue` + `jobLeases` collections; job model exactly per §18.5.
* Lease manager: acquire/renew/expire; monotonic `fencingToken`; worker executes only when `nodeId` + `fencingToken` + `expiresAt > now` all hold (§18.4).
* Fencing enforcement helper: every completion write carries the token; Firestore transaction rejects stale owners (`oldToken < currentToken`) — split-brain protection (§18.7).
* Heartbeat Worker (`nodeHeartbeats`) + Lease Recovery Worker for expired jobs (§25).
* Retry/backoff primitives honoring Discord-provided rate-limit metadata and `retry_after` (§12.10, §27.8); max 5 attempts at 0s/15s/1m/5m/15m defaults.
* Idempotency-Key store for critical POSTs (§23): operation + actor + requestHash + result; conflict on hash mismatch on replay.
* Deterministic record IDs keyed by `partnershipId + guildId (+ attempt)` so replays collapse into one outcome (§12.9).
* Chaos harness hooks covering §36.7: crash-before-claim, crash-after-claim, crash-mid-post, expired lease, stale fencing token.

**Exit:** simulated Node A crash mid-delivery → Node B recovers with **zero duplicate side effects**; stale leader cannot finalize a job.

### M5 — Matching Engine (≈ wk 9–11)

* Hard-filter chain implementing every §12.3 condition (opt-in, suspension, NSFW compat, install, channel validity, permissions, quota availability, owner-network conflict, cooldown, schedule overlap, blocklist, ad eligibility, moderation approval).
* Soft scorer with exact PRD weights (category .25 / tags .15 / language .15 / timezone .10 / member fit .10 / activity fit .10 / schedule .05 / trust .05 / fairness .05); configurable threshold, default 55.
* Fairness mechanisms (§12.4): recent-match penalty, exposure counter, bounded randomness among near-equal candidates, max pairing frequency, starvation boost for repeatedly-eligible servers.
* Match-reason generator for owner-facing explainability (§12.5) — never exposes other-server confidential data.
* Tests (§36.4): deterministic unit tests, property-based tests, fairness distribution tests, adversarial profiles. Acceptance: no candidate class systematically starved.

**Exit:** matching pseudocode (§12.6) fully covered by tests; fairness distribution within defined bounds over synthetic workloads.

### M6 — Partnership Engine: State Machine, Quota, Delivery (≈ wk 10–14)

The core business loop.

* **State machine** (§12.7): `draft → eligible → queued → matched → reserved → delivering → completed` plus `paused | skipped | retrying | partially_delivered | failed | compensated | cancelled | moderation_hold`. Transitions implemented as a pure function in `packages/core` with exhaustive unit tests.
* **Quota lifecycle** (§12.8): reserve only after valid match (no charge) → deliver both sides → consume only after both succeed (`deliveryA == SUCCESS && deliveryB == SUCCESS`) → release/compensate on permanent failure. Ledger types: `RESERVATION | CONSUMPTION | RELEASE | ADMIN_CREDIT | ADMIN_DEBIT | COMPENSATION`.
* One partnership = one usage unit, charged to the ordering server only (guild A / the seeker whose manager scheduled it) — partner servers (guild B) are never reserved, consumed, or released.
* **Delivery engine**: renders the stored immutable ad version; allowed-mentions enforcement at message level; execution-time channel/permission revalidation; per-guild concurrency limits; Discord rate-limit header processing.
* **Retry & compensation** (§12.9–12.10): transient → `retrying` with backoff; budget exhausted on one side → `partially_delivered` → Compensation Worker releases reservation → `compensated`. No quota charge may ever be written twice for the same `partnershipId + guildId`.
* **Scheduler** (§12.11): Schedule Scanner finds due schedules by timezone; quiet-hour suppression; no long-window catch-up — missed runs re-evaluate eligibility inside a defined recovery window else `skipped`; entitlement revalidated at execution time.
* Background jobs wired from §25 table: Match Creator, Delivery Worker, Retry Worker, Compensation Worker, Invite Validator, Usage Reconciler.
* Usage aggregates cache rebuilt from ledger; `GET /usage` + `GET /usage/ledger` endpoints showing `used / allowance`, reservations, reset date.

**Exit:** full §36.6 usage test matrix green:

```
1 reservation / 0 consumption
1 success pair  / 1 consumption
A success + B failure / 0 consumption after compensation
duplicate completion event / still 1 consumption
duplicate Razorpay webhook / still 1 entitlement update
```

### M7 — Slash Commands (≈ wk 12–13)

Exactly five commands (I-7), all interactions acknowledged within Discord's 3-second deadline via defer/ephemeral patterns (§27.9):

| Command | Notes |
|---------|-------|
| `/rukki schedule` | channel/days/time/tz/ping/pause; validation set per §13.1; ephemeral; audit `SCHEDULE_UPDATED` |
| `/rukki rules` | categories/tags/language/member range/region/NSFW/exclusions/blocked/cooldown; dashboard deep link; audit `MATCH_RULES_UPDATED` |
| `/rukki ad` | create/edit/preview/save; previews never bill or deliver; audits `AD_CREATED/UPDATED/PREVIEWED` |
| `/rukki usage` | plan, used/allowance, remaining, reset, automation status, next run, dashboard link; always ephemeral |
| `/rukki upgrade` | plan list + secure checkout link; never collects payment data in Discord |

**Exit:** command integration tests against staging bot; unauthorized invocations rejected server-side.

### M8 — Billing & Entitlements (≈ wk 13–16)

* Razorpay Checkout + Subscriptions + Plans integration (BILL-001); plans seeded per §11 (Free 5 / Basic 15 / Pro 30 / Max 50; AI = Pro/Max only); monthly and annual plan variants per billing interval.
* Webhook receiver `POST /webhooks/razorpay`: HMAC-SHA256 signature verification against `x-razorpay-signature` using the webhook secret (SEC-004), invalid-signature rejection, store raw event in `billingEvents`. Idempotency key: Razorpay `event_id` when present, otherwise deterministic hash of (`event` type + entity id + entity timestamp) so replays collapse (§27.6). Transactional application + reconciliation diagnostics.
* Entitlement flow: verified payment/subscription state only → update `subscriptions` → write immutable `entitlementSnapshots`.
* Lifecycle rules (§11): upgrade on verified payment; downgrade honors paid period unless explicit immediate; cancellation disables renewal only (cancel via Subscriptions API at cycle end); `past_due` grace period (default 3 days, founder-confirmed) mapped to Razorpay halted/expired subscription states; refunds via Razorpay Refunds API.
* Billing Reconciler job: periodic Razorpay↔Firestore comparison with drift report.
* Checkout/management endpoints: `POST /billing/checkout` (creates order/subscription, returns checkout parameters — card data never touches Rukki servers), `POST /billing/portal` (subscription management/cancel link).

**Exit:** §36.6 duplicate-webhook test green; forged-signature webhook rejected by test; reconciler reports zero drift in test mode; entitlement snapshot history auditable.

### M9 — Customer Dashboard (≈ wk 14–18, overlaps M7–M8)

Next.js app implementing the §14 IA:

1. Login (Discord button, error states per §14.1).
2. Server selector — never exposes unauthorized servers (SEC-001).
3. Installation/permissions page with status states.
4. Overview cards: automation toggle, next partnership, usage, queue, AI gate, warnings.
5. Partnership Maker tabs: Overview / Rules / Advertisement / Schedule / Queue / History.
6. Ad editor with live Discord-like preview + validation + mention warning.
7. Queue view with all statuses from §14.9.
8. Usage page (ledger-backed) per §14.10.
9. Billing page: Razorpay Checkout modal, subscription management links, invoice/payment history, cancel/renew.
10. AI Analyzer page — **gate** for Free/Basic with honest copy ("available with Pro and Max", no fake previews); full surface stubbed for Phase 1.1.
11. Privacy controls page (channel exclusions, collection toggle, export/delete) — controls functional for MVP where applicable.
12. Accessibility to WCAG 2.2 AA (NFR-007): keyboard nav, focus visibility, semantic controls, contrast, non-color status, reduced motion.

**Exit:** axe + manual keyboard/screen-reader passes; DASH-001/002/003 acceptance green.

### M10 — Admin Portal (≈ wk 17–20)

Separate deployment (`admin.rukki.example`, §16):

* RBAC exactly per §16.1 matrix (Super Admin / Ops / Support / Billing / Trust-Safety / Analyst), MFA required (ADM-002), short sessions, revocation, device/IP visibility, step-up auth for destructive actions.
* Global metrics dashboard (§16.3): installs, plan mix, MRR/ARR, partnership volume/completion/failure, queue depth, infra health.
* Server search (§16.4) by guild ID/name/customer/plan/status/install state.
* Controlled operational actions (§16.5) as validated business operations — **no direct Firestore editing ever** (ADM-004, §16.6). Every action writes the full audit tuple before returning.
* Emergency stops (§40): global deliveries halt, matching halt, AI halt, per-server/ad/plan/node kill switches — all audited.

**Exit:** ADM-001–004 verified by tests; impersonation is read-only and time-limited.

### M11 — Observability, HA Hardening & Release Gate (≈ wk 19–22)

* Full telemetry on critical flows: requestId/correlationId/guildId/partnershipId/jobId/nodeId/fencingToken/attempt/duration/result/errorCode (§41).
* Alerts: queue depth, failure rate, lease recoveries, webhook lag, rate-limit saturation.
* Two-node deployment drill (HA-001..005): failover, fencing, recovery, duplicate prevention under fault injection.
* DR: Firestore scheduled backups, one restore drill validating guild config/subscriptions/ledger/partnership state recovery; RPO ≤ 15 min, RTO ≤ 15 min (NFR-005/006).
* Load test toward 10k installed servers model (NFR-004); Firestore hot-document review.
* Runbooks: incident levels SEV-1/2/3 (§39).
* Release-blocking checklist (§36.10) executed verbatim — any hit blocks launch.

**Exit:** MVP acceptance checklist §47 (Product/Billing/Security/Reliability sections) fully checked.

## 4. Phase 1.1 — AI Analyzer (≈ wk 22–30)

Prerequisite: Message Content intent decision from P0-2 resolved; Pro/Max gate already shipped in M9.

### 4.1 Data pipeline (privacy-first, §15.3/15.6)

```
Discord → permitted events → aggregation pipeline → sanitized aggregate metrics
        → analysis dataset → deterministic analytics → LLM explanation layer
```

* Ingest only permitted channels; **never DMs**; excluded/staff-channel rules enforced at collector level.
* `activityAggregates` per §19.19 with pseudonymous participant IDs + `dataCompleteness` flag.
* Raw content retained only when operationally necessary and short-lived (founder decision #9); aggregates outlive raw content.
* Intent-state machine: unavailable / pending / approved / partial-data mode (§27.10).

### 4.2 Deterministic metrics & baselines (§15.8–15.10)

* Metrics: active participants, messages/active participant, replies/message, reactions/message, active channels, hour-of-day and weekday distributions, week-over-week change, event-period lift, retention proxy.
* Explicit baseline selection: previous comparable period / rolling average / selected event window.
* Health signal tree (Participation · Conversation · Retention · Consistency · Event response) exposing inputs, window, baseline, sufficiency, confidence — never a single mysterious number.

### 4.3 LLM layer

* `LLMService` over provider adapters (§15.12); business code depends on the service only.
* Prompt-injection defense exactly per §15.11 (instructions isolated, content-as-data, structured output validation, refusal path).
* Recommendation object per §15.2: Action / Rationale / date range / signals / evidence strength / limitations / management-decision reminder.
* Minimum-data gate default 14 usable days + volume floor, configurable (§15.7).
* Cost controls (§15.13): daily scheduled analysis, rate-limited on-demand refresh, cached reports until material change, token budgets, batch summarization.

### 4.4 Analyzer states & UX (§15.14)

Implement full state set (`upgrade_required … bot_removed`) surfaced in dashboard + notifications copy from §28.

### 4.5 Evaluation & exit criteria

* Offline eval corpus (§36.8): representative patterns, sparse data, conflicting signals, prompt injections, unsupported-claim probes. Score grounding, usefulness, evidence completeness, unsupported-inference rate, unsafe-recommendation rate.
* Exit: minimum-data gate works; injection tests pass; deletion workflow verified end-to-end; unsupported-claim rate below agreed threshold.

---

## 5. Phase 2 — Optimization (post-MVP backlog order)

1. Improved matching (learning from completion outcomes) + stronger event detection.
2. Team access / delegated management roles (P1 founder decisions #17) across dashboard + commands.
3. Richer AI reporting + feedback-loop tuning.
4. Localization (decision #19).
5. Moderation workflows expansion + experiments framework.
6. Advanced sharding for Discord gateway scale.
7. CSV export (decision #18) if approved.

Future candidates (not planned): reputation networks, API access, benchmarking, campaign orchestration (§9).

## 6. Cross-Cutting Tracks (run continuously from M1)

| Track | Cadence | Key artifacts |
|-------|---------|---------------|
| Security | Review each milestone; threat model living doc | §27 controls mapped to tests |
| QA automation | Suite grows per milestone; §36.1–36.7 mapped | CI gates per area |
| Accessibility | Every dashboard/portal PR | axe + manual audits |
| Observability | New flows instrumented on merge | dashboards + alerts |
| Compliance/legal | Founder decisions #1–20 tracked in decision log | privacy disclosures, ToS |
| Cost control | Weekly review of Firebase/Discord/AI spend vs §34 levers | budget alerts |

### Release-blocking criteria (§36.10 — verbatim gate)

Duplicate completed partnership · duplicate quota consumption · cross-server access · unauthorized ping behavior · forged Razorpay entitlement · AI access to excluded channels · incomplete deletion · stale-leader completion · unaudited critical admin action.

---

## 7. Rollout Sequence (§37)

| Stage | Scope | Gate |
|-------|-------|------|
| 0 Internal | test Discord app, staging, synthetic servers, Razorpay test mode, fake candidates, AI corpus | all suites green |
| 1 Controlled beta | capped installs/frequency/AI/support | duplicate-prevention + failover evidence |
| 2 Production | commercial plans on | quota reliability + billing reconciliation validated |
| 3 Expansion | gradual server growth with §37 watch list | cost/incident thresholds |

---

## 8. Requirement Traceability

| PRD requirement group | Where built | Verified by |
|-----------------------|-------------|-------------|
| PM-001…015 | M2–M7 | unit/integration suites |
| DASH-001…003 | M9 | dashboard E2E |
| AI-001…005 | M9 gate + Phase 1.1 | eval corpus + rules tests |
| ADM-001…004 | M10 | RBAC + audit tests |
| BILL-001…003 | M8 | webhook replay + reconciler |
| SEC-001…005 | M1–M8 | security-rules + pen checklist |
| HA-001…005 | M4 + M11 | chaos drills |
| NFR-001…008 | continuous | SLO dashboards + load tests |

---

## 9. Timeline Summary (relative, single team)

```
wk 1–3    Phase 0 spikes ‖ M1 foundation
wk 3–5    M2 auth/tenancy/install
wk 5–8    M3 configuration core
wk 7–10   M4 job infrastructure        ← keystone
wk 9–11   M5 matching engine
wk 10–14  M6 state machine/quota/delivery
wk 12–13  M7 slash commands
wk 13–16  M8 billing
wk 14–18  M9 dashboard
wk 17–20  M10 admin portal
wk 19–22  M11 hardening → MVP release gate
wk 22–30  Phase 1.1 AI Analyzer
```

Critical path: **M4 job infrastructure → M6 delivery/quota → M11 failover verification.** Any slip in M4 moves the MVP date one-for-one; staff it with the strongest engineers.

---

## 10. Immediate Next Actions

1. Resolve founder decisions §50 items 1–16 or ratify §48 defaults (owner: product).
2. Kick off Discord app creation + Message Content intent application now (long lead time).
3. Create Razorpay Plans (monthly + annual × Basic/Pro/Max) in test mode; founder decision: display currency — PRD prices are USD while Razorpay settlement is INR-first, so confirm INR pricing or international-currency setup.
4. Stand up monorepo skeleton + CI (M1) — can start immediately.
5. Schedule P0-4 lease/fencing spike — result determines Firestore transaction design.






