# AGENTS.md — mywedding-server

Express 5 + MongoDB (Atlas) JSON API for the MyWedding marketplace. It **only verifies** Better Auth JWTs issued by the sibling Next.js frontend (`C:\projects\Assignments\mywedding`, which shares the `mywedding` DB and `BETTER_AUTH_SECRET`) — it never issues logins, sessions, or passwords.

## Commands

- `npm run dev` — `node --watch index.js`
- `npm start` — `node index.js`
- `npm test` — `node --experimental-test-module-mocks --test "test/**/*.test.js"` (offline: in-memory Mongo pinned to mongod 7.0.16, safe env defaults in `test/helpers/setEnv.js` before any `src/` import, Stripe signatures generated locally). No lint/format/typecheck/CI config.
- npm only (`package-lock.json`). ESM (`"type": "module"`): every relative import needs the `.js` extension.
- Node ≥ 20.19 (`mongodb`/`bson` declare it; `kysely` wants ≥22 — Node 18 will not do). Sanity check without booting the server: `node -e "import('./src/app.js')"` — needs `.env`, catches syntax/import/env errors, does not connect to Mongo.

## Environment

- Startup fails fast if MongoDB is unreachable (`connect()` pings) — no offline/dev-without-DB mode.
- Env vars are validated in `src/config/env.js` (source of truth; `.env.example` is the annotated template): `MONGODB_URI` and `BETTER_AUTH_SECRET` required; `CLIENT_URL` required when `NODE_ENV=production` (CORS origin); `PORT` default 8000; `IMGBB_API_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` optional (upload/checkout/webhook answer a controlled 503 without them); `TRUST_PROXY` = proxy hop count so rate limiting sees real client IPs.
- `.env` also contains `ADMIN_EMAIL`/`ADMIN_PASSWORD`; no code reads them.

## Wiring (order matters)

Boot (`index.js`): `createApp()` → `connect()` → `ensureCollections()` → `ensureIndexes()` → `listen(PORT)`. SIGINT/SIGTERM close the Mongo client.

Order in `src/app.js`:

1. `securityHeaders` → `cors(origin: CLIENT_URL, credentials: true)` → `apiLimiter` on `/api` → **`stripeWebhookRoutes` (raw body, BEFORE `express.json`)** → `express.json({ limit: '1mb' })`.
2. **Public** routes (`healthRoutes`, `publicServicesRoutes`, `planRoutes`) — public *because they register before* the auth mount. New public endpoints must go here.
3. `app.use('/api', authenticate)` — everything else under `/api` requires a valid JWT. Do not re-add auth in handlers.
4. Route modules → JSON 404 → `errorHandler` (last).
5. **`vendorBookingsRoutes` must stay registered before `bookingsRoutes`**, otherwise `GET /api/bookings/:id` captures `/api/bookings/vendor` and treats `"vendor"` as an id.

The webhook route (`POST /api/payments/webhook`) needs the RAW body for signature verification, so it must stay before `express.json` but after `apiLimiter`.

`src/app.js` owns wiring; keep route logic in `src/routes/*` and `index.js` thin.

## Auth & identity

- `authenticate` (`src/middleware/authenticate.js`) verifies `Bearer <token>` via `auth.api.verifyJWT(..., issuer: env.BETTER_AUTH_URL)`, reloads the user from the DB, rejects `isBlocked === true`, sets `req.user`.
- `src/middleware/authorize.js` exports `requireAuth` (alias of `authenticate`), `requireUser`/`requireVendor`/`requireAdmin`/`requireRole`, `isOwner`, `requireOwn` — but **not** `authenticate`; import that from `src/middleware/authenticate.js`.
- Hierarchy `user < vendor < admin`; unknown/missing role = level 0 (`src/auth/roles.js`).
- Derive identity only from `req.user.id`. Never accept `customerId`, `vendorId`, or `role` from a request body.
- `role` is declared `input: false` in Better Auth; admin block/unblock and profile updates call `adapter.update` directly. `PATCH /api/profile` accepts only `name` (any other field → 400).

## Data model

- DB name `mywedding` is hardcoded in `src/config/db.js`. Business collections `services`, `bookings`, `transactions`, `stripe_events` are created with `$jsonSchema` validators + indexes by `ensureCollections()`/`ensureIndexes()` (idempotent, run every boot). Users/sessions/accounts belong to Better Auth — never create auth collections.
- **Validators only apply when a collection is first created.** `ensureCollections()` therefore also runs `collMod` on `transactions` (schema changes, e.g. the `failed` status) — new schema fields need the same treatment, and `collMod` never re-validates existing documents.
- **Mixed id types**: `services.vendorId`, `bookings.vendorId`, `bookings.customerId` are Better Auth *string* ids; `services._id`, `bookings.serviceId` are BSON *ObjectId* (`toObjectId()` in `src/utils/services.js` returns null on bad input — return 400/404, don't throw).
- Booking statuses are lowercase `pending|accepted|rejected|cancelled`. Legacy rows may be capitalized — query with `statusFilter()` and compare with `isBookingStatus()` from `src/utils/bookings.js`.
- Service lifecycle: created `{ approved: false, status: "pending" }` → admin approves → vendor publishes (`status: "active"`). `PATCH /api/services/:id` rejects `status`/`approved` changes. Free vendors capped at 3 active services (`PREMIUM_PLANS` bypass). A partial unique index enforces one `pending` booking per service + customer.

## Routes

- Public: `GET /`, `GET /health` (DB ping → 200/503), `GET /api/services` (default limit 50, max 100, only `approved + active`), `GET /api/services/:id`.
- Authenticated, under `/api`: `/api/me`, `/api/profile` (+ image), `/api/vendor/services`, vendor service CRUD/publish + `POST /api/services/:id/image`, `GET /api/services/:id/images` (any auth), `/api/bookings` (+ `/vendor`, accept/reject/cancel), `/api/admin/services`, `/api/admin/users`, `/api/upload/image`.
- Role gates: vendor → `requireVendor` on `/api/vendor/*`, service writes, `POST /api/services/:id/image`, checkout/cancel; admin → `requireAdmin` on `/api/admin/*` and `/api/dashboard/admin`.
- Duplicate pending booking → **409** (pre-checked, plus `err.code === 11000` from the partial unique index — keep both paths).

### Payments & dashboards

- `src/payments/*`: `plans.js` (plan catalog, ids must match `PREMIUM_PLANS`), `stripe.js` (lazy client + offline signature verification), `subscriptions.js` (read model + trusted adapter writes), `webhooks.js` (event handlers, no Stripe API calls).
- `POST /api/payments/checkout` (vendor) creates a Stripe Checkout session and a `pending` transaction row; it **never** activates premium — only the verified webhook does (`checkout.session.completed` + `payment_status === "paid"`).
- Webhook idempotency: event ids live in `stripe_events` (`_id` = event id, 30-day TTL). Duplicates are acked with `{ received: true, duplicate: true }`. A crashed attempt (`status: "processing"`) is retried because handlers are idempotent.
- `upsertTransactionForSession` uses `{ upsert: true }` — without it a webhook for an unrecorded session silently matches nothing and the payment is lost.
- `isPremiumVendor` (`src/utils/services.js`) requires a premium plan **and** a valid future `subscriptionExpiresAt`. A missing/garbage/past expiry is never premium — the frontend signup accepts `subscriptionPlan` as input, so expiry-less premium rows must not bypass the free cap.
- Dashboards: `/api/dashboard/{customer,vendor,admin}` — every number computed from real DB records (`src/routes/dashboards.js`).
- Admin transaction listing: `GET /api/admin/transactions`; vendor's own rows: `GET /api/payments/transactions`.

## Conventions

- Errors are always `{ error: { status, message } }`; 5xx messages are masked unless `err.expose`. Use `badRequest`/`notFound`/`forbidden` from `src/utils/services.js`; wrap handlers in try/catch and pass unexpected failures to `next(err)`.
- Uploads: multer memory storage, single file field **`image`**, 10 MB, magic-byte validated in `src/utils/imgbb.js`, hosted on ImgBB (key from `env.IMGBB_API_KEY`).
- Rate limiters (`src/middleware/rateLimit.js`) are in-memory per process and reset on restart: `/api` 300/min, booking create 30/15min, image upload 20/15min, service write 60/hour (applied to all vendor service writes), checkout 10/15min.
- Ownership checks are inline (`resource.vendorId !== req.user.id`); `requireOwn`/`isOwner` are exported but no route uses them — don't assume they're the established pattern.
- `express.json` caps bodies at 1 MB, but `services.images` allows data URLs up to 2 MB each — inline base64 images can't round-trip. Upload → hosted ImgBB URL is the working flow.
- `transactions` is written by checkout + webhook handlers and read by `/api/payments/transactions`, `/api/admin/transactions` and the dashboards. Statuses: `pending|succeeded|failed|refunded`.
- Better Auth's mongo adapter maps `id` ↔ `_id`: stored user docs have **no** `id` field, lookups by `id` are coerced to `ObjectId`. Test helpers must insert users the same way (`test/helpers/bootstrap.js#createUser`).
