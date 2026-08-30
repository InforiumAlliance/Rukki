# Deploying on 2 Render instances (whole system each)

Both instances run **everything** (API + bot worker + dashboard + admin) behind one port.

## One-time build (per service)

```
Build command:
  npm ci --include=dev && npm run build:sites

Start command:
  npm run start:all
```

`build:sites` exports the dashboards as static sites (`apps/web/out`, `apps/admin/out`),
which the API then serves itself — so a single `$PORT` exposes the whole product.

## Environment per instance

| Variable | Node A | Node B |
|----------|--------|--------|
| `NODE_ROLE` | `all` | `all` |
| `PORT` | Render default | Render default |
| Discord/Razorpay/Firebase/Session vars | same values both | same values both |

## What you get

| URL path | Served by |
|----------|-----------|
| `/` and `/dashboard` | Customer dashboard |
| `/admin` | Admin portal |
| `/api/*`, `/auth/*`, `/webhooks/*` | Fastify API |

## Failover reality with NODE_ROLE=all on both

- Background jobs: full automatic failover (leases + fencing, ~30 s takeover)
- Bot gateway: both nodes connect; duplicate events are neutralized by job idempotency
- HTTP: each node serves its own URL. If Node A sleeps, traffic pointed at A's URL waits for wake-up — point your custom domain at whichever node you consider primary

## Local development

```
npm run dev:all        # api :8080 + bot + web :3000 + admin :3100
```
