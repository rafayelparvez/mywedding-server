# AGENTS.md — mywedding-server

Express 5 + MongoDB (Atlas) JSON API for the MyWedding marketplace. It **only verifies** Better Auth JWTs issued by the sibling Next.js frontend (`C:\projects\Assignments\mywedding`, which shares the `mywedding` DB and `BETTER_AUTH_SECRET`) — it never issues logins, sessions, or passwords.

## Commands

- `npm run dev` — `node --watch index.js`
- `npm start` — `node index.js`
- `npm test` — `node --experimental-test-module-mocks --test "test/**/*.test.js"` (offline: in-memory Mongo pinned to mongod 7.0.16, safe env defaults in `test/helpers/setEnv.js` before any `src/` import, Stripe signatures generated locally). No lint/format/typecheck/CI config.
- Single test file: `node --experimental-test-module-mocks --test test/integration/payments.test.js`; filter by name with `--test-name-pattern="..."` before the file.
- npm only (`package-lock.json`). ESM (`"type": "module"`): every relative import needs the `.js` extension.
- Node ≥ 20.19 (`mongodb`/`bson` declare it; `kysely` wants ≥22 — Node 18 will not do). Sanity check without booting the server: `node -e "import('./src/app.js')"` — needs `.env`, catches syntax/import/env errors, does not connect to Mongo.

## Environment

- `src/config/env.js` loads `dotenv/config` and **snapshots `process.env` at import time**; dotenv never overrides keys already set. Tests rely on this — see Testing.
- Startup fails fast if MongoDB is unreachable (`connect()` pings) — no offline/dev-without-DB mode.
- Env vars are validated in `src/config/env.js` (source of truth; `.env.example` is the annotated template): `MONGODB_URI` and `BETTER_AUTH_SECRET` required; `CLIENT_URL` required when `NODE_ENV=production` (CORS origin); `PORT` default 8000; `BETTER_AUTH_URL` default `http://localhost:3000` (JWT issuer, trailing slash trimmed); `IMGBB_API_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` optional (upload/checkout/cancel/webhook answer a controlled 503 without them); `TRUST_PROXY` = proxy hop count (`"true"` = 1) so rate limiting sees real client IPs.
- No code reads `ADMIN_EMAIL`/`ADMIN_PASSWORD` if present in `.env` — don't wire admin seeding through them.

## Testing

- Every test file starts with `import "../helpers/setEnv.js";` before any `src/` import (pins fake env + mongod 7.0.16). `node --test` runs each file in its own process, so each gets its own in-memory DB.
- Unit tests may statically import pure helpers from `src/utils/*`. Integration tests must **not** statically import DB-backed `src/` modules: `bootstrap()` sets `MONGODB_URI` after launching the memory server and dynamically imports `src/app.js`, db, collections, auth. Call `const ctx = await bootstrap()` in `before`, then `ctx.createUser(...)`, `ctx.signToken(user.id)`, `api(ctx.baseUrl, path, { method, token, body })` (`test/helpers/api.js`), `ctx.db`/`ctx.collections`, and `await ctx.close()` in `after`.
- Webhook tests compute real `t=...,v1=HMAC-SHA256` signatures locally with `WEBHOOK_SECRET = "whsec_test_dummy_secret"` (matches `setEnv.js`) — no Stripe keys/CLI needed.

## Wiring (order matters)

Boot (`index.js`): `createApp()` → `connect()` → `ensureCollections()` → `ensureIndexes()` → `listen(PORT)`. SIGINT/SIGTERM close the Mongo client.
Vercel serverless entry (`api/index.js`, `vercel.json` `maxDuration: 30`) is different: it only awaits `connect()` (cached promise in `src/config/db.js`, reset on failure) before handing off to the app — it never calls `ensureCollections()`/`ensureIndexes()`. Collections, validators (`collMod` syncs), and indexes must already exist in Atlas (created by a long-running boot); a fresh DB deployed only to Vercel will have none. Per-process state (rate limiters, `withLock`) is per serverless instance there.

Order in `src/app.js`:

1. `x-powered-by` disabled, optional `trust proxy`, `helmet` (CSP off, `crossOriginResourcePolicy` off, HSTS prod-only) → `securityHeaders` → `cors(origin: CLIENT_URL, credentials: true)` → `apiLimiter` on `/api` → **`stripeWebhookRoutes` (raw body, BEFORE `express.json`)** → `express.json({ limit: '1mb' })`.
2. **Public** routes (`healthRoutes` — registers `/` and `/health` outside `/api`; `publicServicesRoutes`; `planRoutes`) — public *because they register before* the auth mount. New public endpoints must go here.
3. `app.use('/api', authenticate)` → `app.use('/api', privateNoStore)` (authenticated responses get `Cache-Control: no-store`; public ones don't).
4. Route modules → JSON 404 → `errorHandler` (last).
5. **`vendorBookingsRoutes` must stay registered before `bookingsRoutes`**, otherwise `GET /api/bookings/:id` captures `/api/bookings/vendor` and treats `"vendor"` as an id.

The webhook route (`POST /api/payments/webhook`) needs the RAW body for signature verification, so it must stay before `express.json` but after `apiLimiter`.

`src/app.js` owns wiring; keep route logic in `src/routes/*` and `index.js`/`api/index.js` thin.

## Auth & identity

- `authenticate` (`src/middleware/authenticate.js`) verifies `Bearer <token>` via `auth.api.verifyJWT(..., issuer: env.BETTER_AUTH_URL)`, reloads the user from the DB, rejects `isBlocked === true`, sets `req.user`.
- `src/auth/index.js` configures Better Auth with `emailAndPassword: { enabled: false }`, the `jwt` plugin, and `isBlocked`/`businessName`/`subscriptionPlan`/`subscriptionExpiresAt`/`role` additional fields. `role` is `input: false`, so admin role changes, profile updates, and block/unblock call `adapter.update` directly (get the adapter with `authAdapter()`).
- `src/middleware/authorize.js` exports `requireAuth` (alias of `authenticate`), `requireUser`/`requireVendor`/`requireAdmin`/`requireRole`, `isOwner`, `requireOwn` — but **not** `authenticate`; import that from `src/middleware/authenticate.js`.
- Hierarchy `user < vendor < admin`; unknown/missing role = level 0 (`src/auth/roles.js`). `requireVendor` therefore also admits admins.
- Derive identity only from `req.user.id`. Never accept `customerId`, `vendorId`, or `role` from a request body.
- `PATCH /api/profile` accepts only `name` (any other field → 400). `PATCH /api/admin/users/:userId` accepts only `role` and forbids self-role changes (403).

## Data model

- DB name `mywedding` is hardcoded in `src/config/db.js` (URI database is ignored). Business collections `services`, `bookings`, `transactions`, `stripe_events` are created with `$jsonSchema` validators + indexes by `ensureCollections()`/`ensureIndexes()` (idempotent, run every `index.js` boot — not on Vercel, see Wiring). Users/sessions/accounts belong to Better Auth — never create auth collections.
- **Validators only apply when a collection is first created.** `ensureCollections()` therefore also runs `collMod` via `syncValidator()` on `transactions` and `bookings` only (schema changes, e.g. the `failed` status, `respondedAt`) — a changed `services`/`stripe_events` schema does nothing to an existing DB until added there, and `collMod` never re-validates existing documents.
- **Mixed id types**: `services.vendorId`, `bookings.vendorId`, `bookings.customerId`, `transactions.vendorId` are Better Auth *string* ids; `services._id`, `bookings._id`, `bookings.serviceId` are BSON *ObjectId* (`toObjectId()` in `src/utils/services.js` returns null on bad input — return 400/404, don't throw).
- Booking statuses are lowercase `pending|accepted|rejected|cancelled`. Legacy rows may be capitalized — query with `statusFilter()` and compare with `isBookingStatus()` from `src/utils/bookings.js`.
- `GET /api/bookings/vendor` defaults to `status=pending`, accepts `status=all` or a single status.
- Service lifecycle: created `{ approved: false, status: "pending" }` → admin approves → vendor publishes (`status: "active"`). `PATCH /api/services/:id` rejects `status`/`approved`/`vendorId`/`createdAt` changes. Free vendors capped at 3 active services (`PREMIUM_PLANS` bypass). A partial unique index enforces one `pending` booking per service + customer.
- The 3-active-services cap is count-then-write, guarded by `withLock('services:<vendorId>')` (`src/utils/mutex.js`) in both vendor publish and admin status→active. The lock is **in-memory per process**, like the rate limiters.
- `transactions` has unique `stripeSessionId` and sparse unique `stripeSubscriptionId`: **never write `stripeSubscriptionId: null`** (a second null violates the sparse unique index) — omit the field until Stripe provides an id.

## Routes

- Public: `GET /`, `GET /health` (DB ping → 200/503), `GET /api/services` (default limit 50, max 100, only `approved + active`), `GET /api/services/:id`, `GET /api/plans`, `POST /api/payments/webhook`.
- Authenticated, under `/api`: `/api/me`, `/api/profile` (+ `/image`), `/api/subscription` (+ `POST /api/subscription/cancel`), `/api/payments/checkout`, `/api/payments/transactions`, `/api/vendor/services`, vendor service CRUD/publish/unpublish + `POST /api/services/:id/image`, `GET /api/services/:id/images` (any auth for public services; hidden ones 404 unless owner/admin), `/api/bookings` (+ `/vendor`, accept/reject/cancel), `/api/dashboard/{customer,vendor,admin}`, `/api/admin/services`, `/api/admin/users`, `/api/admin/transactions`, `/api/upload/image`.
- Role gates: vendor → `requireVendor` on `/api/vendor/*`, service writes, `POST /api/services/:id/image`, checkout/cancel; admin → `requireAdmin` on `/api/admin/*` and `/api/dashboard/admin`.
- Duplicate pending booking → **409** (pre-checked, plus `err.code === 11000` from the partial unique index — keep both paths).

### Payments & dashboards

- `src/payments/*`: `plans.js` (plan catalog, ids must match `PREMIUM_PLANS`; `PLAN_LIST` is the public `/api/plans` payload), `stripe.js` (lazy client + offline signature verification), `subscriptions.js` (read model + trusted adapter writes), `webhooks.js` (event handlers, no Stripe API calls).
- `getStripe()` returns null without `STRIPE_SECRET_KEY` (→ 503); `constructWebhookEvent` works with only `STRIPE_WEBHOOK_SECRET` by using a throwaway Stripe client for local signature checking.
- `POST /api/payments/checkout` (vendor) creates a Stripe Checkout session and a `pending` transaction row; it **never** activates premium — only the verified webhook does (`checkout.session.completed` with `mode: "subscription"`, `payment_status === "paid"`, **and** `amount_total`/currency matching the plan in `src/payments/plans.js`; a paid-but-mismatched session stays `pending` and is not activated). Checkout answers 409 if already premium. `POST /api/subscription/cancel` only sets `cancel_at_period_end` on the latest succeeded subscription; the downgrade happens when Stripe sends `customer.subscription.deleted`.
- Webhook idempotency: event ids live in `stripe_events` (`_id` = event id, 30-day TTL, `status: processing|done`). Duplicates are acked with `{ received: true, duplicate: true }`. A crashed attempt (`status: "processing"`) is retried because handlers are idempotent.
- `upsertTransactionForSession` uses `{ upsert: true }` — without it a webhook for an unrecorded session silently matches nothing and the payment is lost.
- `customer.subscription.updated` only extends `subscriptionExpiresAt` (never shortens on stale events); `customer.subscription.deleted` only downgrades if the deleted subscription is the vendor's latest succeeded one (stale events ignored).
- `isPremiumVendor` (`src/utils/services.js`) requires a premium plan **and** a valid future `subscriptionExpiresAt`. A missing/garbage/past expiry is never premium — the frontend signup accepts `subscriptionPlan` as input, so expiry-less premium rows must not bypass the free cap.
- Dashboards: `/api/dashboard/{customer,vendor,admin}` — every number computed from real DB records (`src/routes/dashboards.js`).
- Admin transaction listing: `GET /api/admin/transactions`; vendor's own rows: `GET /api/payments/transactions`.

## Conventions

- Errors are always `{ error: { status, message } }`; 5xx messages are masked unless `err.expose`. Use `badRequest`/`notFound`/`forbidden` from `src/utils/services.js`; wrap handlers in try/catch and pass unexpected failures to `next(err)`. `errorHandler` maps malformed JSON → 400, oversized payloads / `LIMIT_FILE_SIZE` → 413, Multer errors → 400/413.
- Uploads: multer memory storage, single file field **`image`**, 10 MB, supported types jpeg/png/gif/webp, magic-byte validated in `src/utils/imgbb.js`, hosted on ImgBB (key from `env.IMGBB_API_KEY`). Rolled into `uploadSingleImage` (`src/middleware/upload.js`); `ImageUploadError` carries `status` + `expose`.
- Rate limiters (`src/middleware/rateLimit.js`) are in-memory per process and reset on restart: `/api` 300/min (keyed by user id when authenticated, else IP), booking create 30/15min, image upload 20/15min, service write 60/hour (applied to all vendor service writes), checkout 10/15min. Responses include `RateLimit-*` headers.
- Ownership checks are inline (`resource.vendorId !== req.user.id`); `requireOwn`/`isOwner` are exported but no route uses them — don't assume they're the established pattern.
- Public `vendorName` is enriched on read (`withVendorNames()` in `src/utils/services.js`) from the vendor's current account `name`, falling back to `"Vendor"` — never fall back to email (PII leak on public listings); profile renames need no service rewrites.
- `express.json` caps bodies at 1 MB, but `services.images` allows data URLs up to 2 MB each — inline base64 images can't round-trip. Upload → hosted ImgBB URL is the working flow. Service image append also guards `images.10` atomically (max 10 images).
- `transactions` is written by checkout + webhook handlers and read by `/api/payments/transactions`, `/api/admin/transactions` and the dashboards. Statuses: `pending|succeeded|failed|refunded`.
- Better Auth's mongo adapter maps `id` ↔ `_id`: stored user docs have **no** `id` field, lookups by `id` are coerced to `ObjectId`. Test helpers must insert users the same way (`test/helpers/bootstrap.js#createUser`). Raw queries against `user` (e.g. `adminTransactions.js`) must coerce string ids with `toObjectId()`.
