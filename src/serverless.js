import { createApp } from "./app.js";
import { connect } from "./config/db.js";
import { ensureCollections, ensureIndexes } from "./db/collections.js";

// Shared by the Vercel entrypoints (root index.js and api/index.js). A Vercel
// function must never call app.listen() or process.exit(): the platform owns
// the HTTP server, and exiting kills the instance (FUNCTION_INVOCATION_FAILED).

export const app = createApp();

let schemaPromise;

// Collections/indexes are idempotent and only needed once per instance. A
// failure is logged and retried on a later request instead of taking the API
// down — the data itself stays reachable without them.
function ensureSchema() {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      await ensureCollections();
      await ensureIndexes();
    })().catch((error) => {
      console.error("[serverless] ensuring collections/indexes failed:", error);
      schemaPromise = undefined;
    });
  }
  return schemaPromise;
}

export default async function handler(req, res) {
  try {
    // connect() is memoized and resets itself on failure, so a cold start
    // that cannot reach MongoDB retries on the next request.
    await connect();
  } catch (error) {
    console.error(
      "[serverless] MongoDB connection failed (check MONGODB_URI and Atlas Network Access):",
      error
    );
    // Plain Node response API: Express helpers (res.status/res.json) are only
    // attached once the request passes through the Express app.
    res.statusCode = 503;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    return res.end(
      JSON.stringify({ error: { status: 503, message: "Service temporarily unavailable" } })
    );
  }

  await ensureSchema();

  return app(req, res);
}
