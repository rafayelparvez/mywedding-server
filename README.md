# MyWedding Server 💒

REST API for **MyWedding**, a wedding planning marketplace with customers, vendors and admins. It handles services, bookings, Stripe subscriptions, image uploads, dashboards and moderation.

The web app lives in [mywedding](https://github.com/rafayelparvez/mywedding). That app signs users in with Better Auth; this server **only verifies** the resulting JWTs.

## Table of contents

- [Features](#features)
- [Tech stack](#tech-stack)
- [Getting started](#getting-started)
- [Environment variables](#environment-variables)
- [Authentication and roles](#authentication-and-roles)
- [API reference](#api-reference)
- [Business rules](#business-rules)
- [Database](#database)
- [Stripe setup](#stripe-setup)
- [Security](#security)
- [Testing](#testing)
- [Project structure](#project-structure)
- [Deployment](#deployment)
- [Troubleshooting](#troubleshooting)

## Features

- Public service catalog with search, filters, sorting and pagination
- Vendor service management with an admin approval workflow
- Booking requests with accept, reject and cancel actions
- Stripe Checkout subscriptions with verified, idempotent webhooks
- Customer, vendor and admin dashboards
- User blocking, role management and transaction monitoring
- Image uploads to ImgBB with file content checks

## Tech stack

| Area | Technology |
|---|---|
| Runtime | Node.js 20.19+ (ES modules) |
| Framework | Express 5 |
| Database | MongoDB (native driver) |
| Auth | Better Auth 1.7.32 (JWT verification) |
| Payments | Stripe |
| Uploads | Multer, ImgBB |
| Security | Helmet, CORS, custom rate limiter |
| Testing | `node:test`, `mongodb-memory-server` |

## Getting started

### Prerequisites

- Node.js 20.19 or later, and npm
- MongoDB, local or Atlas
- The [frontend](https://github.com/rafayelparvez/mywedding), using the same database and `BETTER_AUTH_SECRET`

### Installation

```bash
git clone https://github.com/rafayelparvez/mywedding-server.git
cd mywedding-server
npm install
cp .env.example .env     # then fill in the values
npm run dev              # http://localhost:8000
```

Check that it is running:

```bash
curl http://localhost:8000/health
```

The server stops at startup if it cannot reach MongoDB.

### Scripts

| Command | Description |
|---|---|
| `npm run dev` | Start with auto-reload (`local.js`) |
| `npm start` | Start the server (`local.js`) |
| `npm test` | Run unit and integration tests |

## Environment variables

| Variable | Required | Description |
|---|---|---|
| `MONGODB_URI` | Yes | Connection string. The database name is always `mywedding`. |
| `BETTER_AUTH_SECRET` | Yes | Must match the frontend. |
| `BETTER_AUTH_URL` | No | JWT issuer. Default `http://localhost:3000`. |
| `CLIENT_URL` | In production | Allowed CORS origin and Stripe redirect base. Default `http://localhost:3000`. |
| `NODE_ENV` | No | Default `development`. |
| `PORT` | No | Default `8000`. |
| `TRUST_PROXY` | No | Number of reverse proxy hops, so rate limiting sees real client IPs. |
| `IMGBB_API_KEY` | No | Without it, uploads return `503`. |
| `STRIPE_SECRET_KEY` | No | Without it, checkout and cancellation return `503`. |
| `STRIPE_WEBHOOK_SECRET` | No | Without it, the webhook returns `503`. |

## Authentication and roles

Send the token issued by the frontend with every protected request:

```http
Authorization: Bearer <token>
```

The server verifies the signature, issuer and expiry, reloads the user from the database, and rejects blocked accounts. Identity always comes from the token and database, never from the request body.

Roles are hierarchical: `user` < `vendor` < `admin`. A vendor route therefore also admits admins, although ownership checks still apply.

## API reference

Base URL: `http://localhost:8000`. Errors always use this shape:

```json
{ "error": { "status": 404, "message": "Not found" } }
```

### Public

| Method | Endpoint | Description |
|---|---|---|
| GET | `/` | Service information |
| GET | `/health` | Database health check |
| GET | `/api/services` | List approved, active services |
| GET | `/api/services/:id` | Get one public service |
| GET | `/api/plans` | List subscription plans |
| POST | `/api/payments/webhook` | Stripe webhook (signature verified) |

Query parameters for `GET /api/services`:

| Parameter | Description |
|---|---|
| `search` | Matches name, category, description and location |
| `category`, `location` | Exact match |
| `sortBy` | `price` (default) or `createdAt` |
| `sortOrder` | `asc` (default) or `desc` |
| `limit` | 1 to 100 (default 50) |
| `offset` | 0 or more |

```bash
curl "http://localhost:8000/api/services?category=Venue&sortBy=price&sortOrder=asc&limit=10"
```

### Account

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/me` | Current user |
| GET, PATCH | `/api/profile` | Read profile, or update `name` |
| PATCH | `/api/profile/image` | Update profile photo |
| POST | `/api/upload/image` | Upload an image |
| GET | `/api/services/:id/images` | Get a service's images |

### Bookings (customer)

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/bookings` | Request a booking (not available to admins) |
| GET | `/api/bookings` | List own bookings |
| GET | `/api/bookings/:id` | Get one booking |
| PATCH | `/api/bookings/:id/cancel` | Cancel a pending booking |

Example request body:

```json
{
  "serviceId": "<service id>",
  "eventDate": "2027-03-15",
  "eventLocation": "Dhaka",
  "message": "We expect about 200 guests."
}
```

### Vendor

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/vendor/services` | List own services |
| POST | `/api/services` | Create a service |
| PATCH, DELETE | `/api/services/:id` | Update or delete own service |
| POST | `/api/services/:id/publish` | Publish an approved service |
| POST | `/api/services/:id/unpublish` | Unpublish |
| POST | `/api/services/:id/image` | Add a service image |
| GET | `/api/bookings/vendor` | Booking requests (`status`, default `pending`) |
| PATCH | `/api/bookings/:id/accept` | Accept a request |
| PATCH | `/api/bookings/:id/reject` | Reject a request |

Example body for creating a service (`location` and `images` are optional):

```json
{
  "serviceName": "Candid Wedding Photography",
  "category": "Photography",
  "description": "Full-day coverage with an edited album.",
  "price": 500,
  "location": "Dhaka"
}
```

### Subscriptions and payments

| Method | Endpoint | Access | Description |
|---|---|---|---|
| GET | `/api/subscription` | Any user | Subscription status |
| POST | `/api/subscription/cancel` | Vendor | Cancel at period end |
| POST | `/api/payments/checkout` | Vendor | Start Stripe Checkout |
| GET | `/api/payments/transactions` | Any user | Own transactions |

### Dashboards

| Method | Endpoint | Access |
|---|---|---|
| GET | `/api/dashboard/customer` | User and above |
| GET | `/api/dashboard/vendor` | Vendor and above |
| GET | `/api/dashboard/admin` | Admin |

### Admin

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/admin/services` | List all services |
| POST | `/api/admin/services/:id/approve` | Approve |
| POST | `/api/admin/services/:id/reject` | Reject |
| PATCH | `/api/admin/services/:id/status` | Set `active` or `inactive` |
| DELETE | `/api/admin/services/:id` | Delete |
| GET | `/api/admin/users` | List and search users |
| GET | `/api/admin/users/:userId` | User details |
| PATCH | `/api/admin/users/:userId` | Change role (not your own) |
| POST | `/api/admin/users/:userId/block` | Block |
| POST | `/api/admin/users/:userId/unblock` | Unblock |
| GET | `/api/admin/transactions` | List transactions |

## Business rules

- **Service lifecycle:** created (`pending`, unapproved) → admin approves → vendor publishes (`active`).
- **Free plan:** at most 3 active services.
- **Premium status:** requires a paid plan **and** a future expiry date.
- **Bookings:** `pending`, `accepted`, `rejected`, `cancelled`. A second pending request for the same service returns `409`. Vendors cannot book their own services.
- **Activation:** only a verified Stripe webhook activates a subscription.

### Plans

| Plan | Price (USD per month) |
|---|---|
| Premium | $29 |
| Business | $79 |
| Enterprise | $149 |

All paid plans remove the active service limit. Plans are defined in `src/payments/plans.js`.

## Database

| Collection | Purpose |
|---|---|
| `services` | Service listings |
| `bookings` | Booking requests |
| `transactions` | Stripe payments |
| `stripe_events` | Processed webhook events (30-day expiry) |

User and session collections belong to Better Auth. Running `local.js` creates the business collections, validators and indexes.

## Stripe setup

1. Put a **test** secret key (`sk_test_...`) in `STRIPE_SECRET_KEY`.
2. Forward webhooks with the Stripe CLI:

   ```bash
   stripe listen --forward-to localhost:8000/api/payments/webhook
   ```

3. Copy the printed `whsec_...` value into `STRIPE_WEBHOOK_SECRET` and restart the server.
4. Sign in as a vendor, start checkout, and pay with card `4242 4242 4242 4242`.

For a deployed webhook, subscribe to:

- `checkout.session.completed`
- `checkout.session.async_payment_failed`
- `invoice.payment_failed`
- `customer.subscription.updated`
- `customer.subscription.deleted`

## Security

- JWT verification on every protected route, plus role and ownership checks
- CORS limited to `CLIENT_URL`, with security headers from Helmet
- JSON bodies limited to 1 MB
- Images: JPEG, PNG, GIF or WebP, up to 10 MB, checked by file content
- Webhook signatures verified against the raw body
- Internal error details hidden from 5xx responses

### Rate limits

| Scope | Limit |
|---|---|
| All `/api` requests | 300 per minute |
| Booking creation | 30 per 15 minutes |
| Image uploads | 20 per 15 minutes |
| Service changes | 60 per hour |
| Checkout | 10 per 15 minutes |

Limits are stored in memory, per process. Use a shared limiter if you run multiple instances.

## Testing

```bash
npm test
```

Tests use an in-memory MongoDB and locally generated Stripe signatures, so no real accounts are needed. The first run downloads a MongoDB binary (7.0.16) and needs internet access.

## Project structure

```
local.js            startup: connect, set up collections, listen
src/
├── app.js          middleware and route wiring
├── auth/           Better Auth verification and roles
├── config/         environment and database client
├── db/             collections, validators, indexes
├── middleware/     auth, rate limits, uploads, errors, security
├── payments/       plans, Stripe, subscriptions, webhooks
├── routes/         one file per feature
└── utils/          shared helpers
test/               unit and integration tests
```

Route order in `src/app.js` matters: the Stripe webhook must come before the JSON parser, public routes before authentication, and vendor booking routes before `/api/bookings/:id`.

## Deployment

**Checklist**

- Set `NODE_ENV=production` and `CLIENT_URL`
- Use the same `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` as the frontend
- Set `TRUST_PROXY` to match your proxy setup
- Configure the production Stripe webhook and `IMGBB_API_KEY`
- Confirm `/health` returns `200`

**Long-running host** (VPS, Render, Railway and similar): run `npm start`.

**Vercel:** `src/app.js` exports the Express app, but does not create collections or indexes. Run `npm start` once against the production database first. Note that `vercel.json` currently refers to `api/index.js`, which is not in this repository; check this before deploying.

## Troubleshooting

| Problem | Cause or fix |
|---|---|
| `Missing required environment variable` | Fill in `.env` |
| Startup fails | MongoDB is unreachable |
| Every protected request returns `401` | Secret or auth URL differs from the frontend, or the token expired |
| `403` on publish | Service is not approved, or the free limit is reached |
| `503` on upload or payment | The related ImgBB or Stripe variable is missing |
| `Invalid webhook signature` | `STRIPE_WEBHOOK_SECRET` does not match the endpoint |