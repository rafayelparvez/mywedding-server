import { createApp } from "./app.js";
import { connect } from "./config/db.js";
import { ensureCollections, ensureIndexes } from "./db/collections.js";

// Used by the Vercel entrypoint (root index.js). A Vercel function must never
// call app.listen() or process.exit(): the platform owns the HTTP server, and
// exiting kills the instance (FUNCTION_INVOCATION_FAILED).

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

/** Connects lazily per instance; an unreachable DB answers 503 and is retried next request. */
export async function ensureReady(req, res, next) {
  try {
    // connect() is memoized and resets itself on failure.
    await connect();
  } catch (error) {
    console.error(
      "[serverless] MongoDB connection failed (check MONGODB_URI and Atlas Network Access):",
      error
    );
    return res
      .status(503)
      .set("Cache-Control", "no-store")
      .json({ error: { status: 503, message: "Service temporarily unavailable" } });
  }

  await ensureSchema();
  return next();
}
