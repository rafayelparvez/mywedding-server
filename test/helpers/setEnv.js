/**
 * Synchronous environment defaults for tests.
 *
 * MUST be imported (or executed) BEFORE any `src/` module: `src/config/env.js`
 * snapshots process.env at import time. Values are set unconditionally so a
 * developer's real `.env` (loaded later by dotenv, which never overrides
 * existing keys) can never point a test run at the real database, Stripe or
 * ImgBB.
 */

process.env.NODE_ENV = "test";
process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/never-connected-placeholder";
process.env.BETTER_AUTH_SECRET = "test-better-auth-secret-not-a-real-secret";
process.env.BETTER_AUTH_URL = "http://localhost:3000";
process.env.CLIENT_URL = "http://localhost:3000";
process.env.IMGBB_API_KEY = ""; // unconfigured → uploads answer 503
process.env.STRIPE_SECRET_KEY = ""; // unconfigured → checkout answers 503
process.env.STRIPE_WEBHOOK_SECRET = "whsec_test_dummy_secret";
process.env.TRUST_PROXY = "";

// mongodb-memory-server: the default 8.3 binary crashes on this machine
// (0xC0000005); 7.0.16 is verified to run. Pinned for reproducible test runs.
process.env.MONGOMS_VERSION = "7.0.16";
