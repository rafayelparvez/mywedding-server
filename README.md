# mywedding-server

Express 5 + MongoDB JSON API for the MyWedding marketplace (customer / vendor / admin).

The server **only verifies** Better Auth JWTs issued by the sibling Next.js frontend (`../mywedding`). It never issues logins, sessions or passwords, and it never creates Better Auth collections — users live in the shared `mywedding` database owned by the frontend's Better Auth instance.

## Features

- **Marketplace services** — public catalog with search/filter/sort, vendor CRUD, admin approval workflow, publish/unpublish lifecycle.
- **Bookings** — customers request services, vendors accept/reject, customers cancel; duplicate pending requests return 409 (pre-check + partial unique index).
- **Stripe subscriptions** — Checkout sessions for `premium` / `business` / `enterprise` plans, signature-verified idempotent webhook processing, Premium activation and expiry tracking.
- **Role dashboards** — customer, vendor and admin stats computed from real database records.
- **Admin tooling** — user block/unblock/role management, service moderation, transaction monitoring with vendor enrichment.
- **Image uploads** — magic-byte validated, hosted on ImgBB (server-side key).
- **Security** — JWT-only identity, role hierarchy, per-route ownership checks, rate limiting, security headers, bounded bodies, safe error responses.

## Tech stack

- **Runtime**: Node.js ≥ 20.19, ESM (`"type": "module"`, relative imports need `.js`)
- **Framework**: Express 5 (async errors propagate automatically)
- **Database**: native MongoDB driver (no ODM), `$jsonSchema` validators + indexes created idempotently at boot
- **Auth**: Better Auth JWT verification (`auth.api.verifyJWT`) — issuance belongs to the frontend
- **Payments**: `stripe` (Checkout + webhooks)
- **Tests**: `node:test` + `mongodb-memory-server` (fully offline)

## Requirements

- Node.js ≥ 20.19
- A MongoDB database named `mywedding` (Atlas or local)
- The frontend's `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` (shared signing keys)

## Setup

```bash
npm install
cp .env.example .env      # then fill in real values
npm run dev               # node --watch index.js, http://localhost:8000
```

Sanity check without booting the server (catches syntax/import/env errors, no DB connection):

```bash
node -e "import('./src/app.js')"
```

Startup fails fast if MongoDB is unreachable — there is no offline mode.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Dev server with auto-reload |
| `npm start` | Production server |
| `npm test` | `node --test` suite (unit + integration, offline) |

## Testing

`npm test` runs the whole suite with `node --test`. Tests are fully offline and never touch real credentials or the real database:

- `test/helpers/setEnv.js` pins safe env defaults **before** any `src/` import, so a developer's real `.env` can never point a test run at Atlas, Stripe or ImgBB.
- `test/helpers/bootstrap.js` starts an isolated in-memory MongoDB (`mongodb-memory-server`, mongod pinned to 7.0.16), boots the real Express app on an ephemeral port, and provides `createUser`/`signToken` helpers that go through the server's own Better Auth instance — the exact verification path `authenticate` uses.
- Webhook tests generate genuine Stripe signatures **offline**: the test helper computes the `t=...,v1=HMAC-SHA256` header with `node:crypto` over the raw body, exactly the scheme `stripe.webhooks.constructEvent` verifies — no network, no live keys, no stripe CLI.

Each test file runs in its own process, so suites cannot leak state into each other.

## Authentication

1. The frontend logs the user in through Better Auth and sends `Authorization: Bearer <JWT>` to this API.
2. `src/middleware/authenticate.js` verifies the token **cryptographically** via `auth.api.verifyJWT` (JWKS/EdDSA, issuer = `BETTER_AUTH_URL`), then reloads the user from the database and rejects `isBlocked === true`.
3. `req.user` is the ONLY identity source. `customerId`, `vendorId` and `role` are never trusted from request bodies.
4. Role gates (`user < vendor < admin`) live in `src/middleware/authorize.js`: `requireUser`, `requireVendor`, `requireAdmin`. Unknown roles get level 0 (no access).

## Error handling

Every error — thrown, rejected (Express 5) or `next(err)` — ends in `src/middleware/errorHandler.js` and answers with a consistent shape:

```json
{ "error": { "status": 404, "message": "Not found" } }
```

- 4xx messages pass through; **5xx messages are masked** (`Internal server error`) unless the error sets `err.expose`.
- Malformed JSON → 400, oversized bodies → 413, unmatched routes → JSON 404.
- Route helpers `badRequest` / `notFound` / `forbidden` (`src/utils/services.js`) build the shape.

## Database

DB name `mywedding` is hardcoded in `src/config/db.js`. Collections created by `ensureCollections()` / `ensureIndexes()` at boot (idempotent):

| Collection | Purpose |
|---|---|
| `services` | listings; `vendorId` is a Better Auth string id, `_id` is an ObjectId |
| `bookings` | requests; `serviceId` ObjectId, `customerId`/`vendorId` strings; partial unique index = one `pending` row per service + customer |
| `transactions` | Stripe payments (`pending|succeeded|failed|refunded`), unique `stripeSessionId`, sparse-unique `stripeSubscriptionId` |
| `stripe_events` | webhook event ids for idempotency (30-day TTL on `receivedAt`) |

Users/sessions/accounts belong to Better Auth and are never created or modified by this server's schema code. **Validators only apply when a collection is first created** — schema changes are re-applied with `collMod` (never `drop`), which never re-validates existing documents.

## Rate limiting

In-memory fixed windows in `src/middleware/rateLimit.js` (per process — put a shared limiter in front for multi-instance deployments):

| Bucket | Limit |
|---|---|
| all `/api` traffic | 300/min per IP (or per user when authenticated) |
| booking create | 30 / 15 min |
| image upload | 20 / 15 min |
| service writes | 60 / hour |
| checkout | 10 / 15 min |

Responses carry `RateLimit-*` headers and `Retry-After` on 429.

## Security notes

- Identity comes only from verified JWTs + database state; blocked users are rejected per request.
- `role` is `input: false` in Better Auth — profile updates accept only `name`, admin role changes go through direct adapter writes with a no-self-change guard.
- Premium requires a premium plan **and** a valid future `subscriptionExpiresAt` (the frontend signup accepts `subscriptionPlan` as input, so expiry-less premium rows never bypass the free cap).
- Input validation is explicit per route (bounds, allowlists, escaped regex search) — invalid input is a 400, never a DB validator 500.
- Uploads are magic-byte validated (declared MIME is never trusted); webhook signatures are verified on the raw body before parsing.
- CORS is pinned to `CLIENT_URL` (never `*`); `x-powered-by` disabled; custom security headers in `src/middleware/security.js`.
- Known advisory: `better-auth@1.7.15` (phone-number field parsing) does not apply — this server never parses phone numbers, and the frontend pins the same version.

## Environment variables

Source of truth: `src/config/env.js`. See `.env.example` for the annotated list.

| Variable | Required | Notes |
|---|---|---|
| `MONGODB_URI` | yes | DB name is hardcoded to `mywedding` |
| `BETTER_AUTH_SECRET` | yes | must match the frontend |
| `BETTER_AUTH_URL` | no (default `http://localhost:3000`) | JWT issuer |
| `CLIENT_URL` | in production | CORS origin, required when `NODE_ENV=production` |
| `PORT` | no (default 8000) | |
| `TRUST_PROXY` | no | proxy hops so rate limiting sees real client IPs |
| `IMGBB_API_KEY` | no | uploads answer 503 without it |
| `STRIPE_SECRET_KEY` | no | checkout/cancel answer 503 without it |
| `STRIPE_WEBHOOK_SECRET` | no | webhook answers 503 without it |

## API overview

All routes return JSON. Errors are always `{ "error": { "status": <int>, "message": "<string>" } }`.

### Public (no token)

| Method | Path | Notes |
|---|---|---|
| GET | `/` | service metadata |
| GET | `/health` | DB ping → 200 / 503 |
| GET | `/api/services` | approved + active only; `search`, `category`, `location`, `sort`, `limit` (max 100), `offset` |
| GET | `/api/services/:id` | approved + active only |
| GET | `/api/plans` | purchasable Stripe plan catalog |
| POST | `/api/payments/webhook` | Stripe webhook — signature-verified, raw body |

### Authenticated (Bearer JWT from the frontend)

| Method | Path | Role |
|---|---|---|
| GET | `/api/me` | any |
| GET/PATCH | `/api/profile` | any (PATCH accepts `name` only) |
| PATCH | `/api/profile/image` | any |
| POST | `/api/upload/image` | any |
| GET/POST | `/api/services`, `/api/services/:id` (PATCH/DELETE) | vendor (own services) |
| POST | `/api/services/:id/publish`, `/unpublish` | vendor, requires `approved: true` |
| POST | `/api/services/:id/image` | vendor (own service) |
| GET | `/api/services/:id/images` | any authenticated user |
| GET | `/api/vendor/services` | vendor |
| GET/POST | `/api/bookings` | customer (own bookings) |
| GET | `/api/bookings/:id`, PATCH `/api/bookings/:id/cancel` | customer (own) |
| GET | `/api/bookings/vendor` | vendor |
| PATCH | `/api/bookings/:id/accept`, `/reject` | vendor (own service) |
| GET | `/api/subscription` | any |
| POST | `/api/subscription/cancel` | vendor with active premium |
| POST | `/api/payments/checkout` | vendor |
| GET | `/api/payments/transactions` | any (own rows) |
| GET | `/api/dashboard/customer` | user+ |
| GET | `/api/dashboard/vendor` | vendor+ |
| GET | `/api/dashboard/admin` | admin |
| GET | `/api/admin/services`, POST `/:id/approve`, `/:id/reject`, PATCH `/:id/status`, DELETE `/:id` | admin |
| GET | `/api/admin/users`, GET `/:userId`, POST `/:userId/block`, `/:userId/unblock`, PATCH `/:userId` | admin |
| GET | `/api/admin/transactions` | admin |

### Behaviour notes

- Booking statuses are lowercase `pending|accepted|rejected|cancelled`; legacy capitalized rows are still matched (`statusFilter`/`isBookingStatus` in `src/utils/bookings.js`).
- A second pending booking for the same service + customer returns **409** (pre-check plus a partial unique index — both paths are intentional).
- Free vendors are capped at 3 active services; `premium|business|enterprise` plans bypass the cap **only with a valid future `subscriptionExpiresAt`** — a premium plan name without an expiry is never premium.
- Service lifecycle: created `{ approved: false, status: "pending" }` → admin approves → vendor publishes (`status: "active"`).
- Premium is activated **only** by the verified Stripe webhook (`checkout.session.completed`, paid) — never by the checkout request itself.

## Stripe setup (test mode)

1. Put your test `STRIPE_SECRET_KEY` and the webhook endpoint secret `STRIPE_WEBHOOK_SECRET` in `.env`.
2. Point a webhook at `POST http://localhost:8000/api/payments/webhook` with events: `checkout.session.completed`, `checkout.session.async_payment_failed`, `invoice.payment_failed`, `customer.subscription.updated`, `customer.subscription.deleted`.
3. For local development use the Stripe CLI: `stripe listen --forward-to localhost:8000/api/payments/webhook`.

Webhook processing is idempotent: event ids are recorded in `stripe_events` (30-day TTL), duplicate deliveries are acked without reprocessing, and handlers update by unique keys (`stripeSessionId`, sparse-unique `stripeSubscriptionId`).

### Testing payments without live credentials

The automated suite already exercises the full webhook lifecycle offline (`test/integration/payments.test.js`): signatures are computed locally, and activation / renewal / downgrade / idempotency / signature-rejection are asserted against an in-memory database — no Stripe account needed.

To verify the real Stripe flow end-to-end:

1. Create a Stripe account → Developers → API keys → copy a **test** secret key (`sk_test_...`) into `.env`.
2. `stripe listen --forward-to localhost:8000/api/payments/webhook` (Stripe CLI) and copy the printed `whsec_...` into `STRIPE_WEBHOOK_SECRET`.
3. `npm run dev`, sign in on the frontend as a vendor, and start checkout with card `4242 4242 4242 4242`, any future expiry, any CVC.
4. After the redirect, confirm: `GET /api/subscription` reports `premium: true`, a `succeeded` row exists in `/api/payments/transactions`, and the free-plan 3-service cap is lifted.
5. Cancel from the Stripe dashboard (test mode) → the `customer.subscription.deleted` webhook downgrades the vendor back to `free`.

Never use live keys (`sk_live_...`) outside a real deployment, and never commit `.env`.

## Project layout

```
index.js                 boot: createApp → connect → ensureCollections/Indexes → listen
src/app.js               middleware + route wiring (order matters, see AGENTS.md)
src/config/              env validation, Mongo client
src/auth/                Better Auth instance (verification only), roles
src/db/                  $jsonSchema validators + indexes (collMod-synced on boot)
src/middleware/          authenticate, authorize, rate limits, security headers, errors
src/payments/            plans, Stripe client, subscription state, webhook handlers
src/routes/              one file per feature area
src/utils/               shared helpers (services, bookings, imgbb)
test/                    node:test suite (unit + integration, offline)
```

## Deployment checklist

1. `NODE_ENV=production` and a real `CLIENT_URL` (startup fails without it).
2. `TRUST_PROXY` set to the number of proxy hops in front of the app.
3. Real `MONGODB_URI`, matching `BETTER_AUTH_SECRET`/`BETTER_AUTH_URL`.
4. Stripe keys + live webhook endpoint (verify signature secret matches).
5. `IMGBB_API_KEY` for uploads.
6. `npm test` passes; `npm start` boots and `/health` returns 200.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `Missing required environment variable: ...` at boot | Fill in `.env` (copy from `.env.example`) |
| Startup hangs then fails | MongoDB unreachable — `connect()` pings and fails fast; there is no offline mode |
| 401 on every request | `BETTER_AUTH_SECRET`/`BETTER_AUTH_URL` don't match the frontend's, or the token expired |
| 503 on upload/checkout/webhook | `IMGBB_API_KEY` / `STRIPE_*` not configured — intentional controlled failure |
| 429 responses in development | In-memory rate limits reset on restart; raise `TRUST_PROXY` behind a proxy so buckets key on real IPs |
| Webhook returns 400 `Invalid webhook signature` | `STRIPE_WEBHOOK_SECRET` differs from the endpoint secret Stripe signs with |
| Tests fail launching mongod | `mongodb-memory-server` pins mongod 7.0.16 (`test/helpers/setEnv.js`); some newer binaries crash without latest VC++ redistributables |

## License

UNLICENSED — private project.
