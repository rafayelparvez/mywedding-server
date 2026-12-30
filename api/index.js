// Vercel serverless entry point.
//
// Everything from src/ is imported lazily INSIDE the handler, on purpose:
// src/config/env.js throws at import time when a required variable is
// missing (e.g. CLIENT_URL is not set in the Vercel dashboard), and
// src/config/db.js constructs a MongoClient at import time. With static
// top-level imports those failures crash the function while it is loading,
// before any handler code can run — Vercel then answers with its opaque
// platform page ("500 FUNCTION_INVOCATION_FAILED") instead of JSON.
// Lazy imports let the catch below turn any init failure into a JSON 500
// that names the problem, and a failed init is retried on the next request.

let appPromise;

async function getApp() {
  if (!appPromise) {
    appPromise = (async () => {
      const [{ createApp }, { connect }] = await Promise.all([
        import("../src/app.js"),
        import("../src/config/db.js"),
      ]);
      await connect(); // cached in src/config/db.js; reset on failure there
      return createApp();
    })().catch((error) => {
      appPromise = undefined; // next request retries instead of caching the failure
      throw error;
    });
  }
  return appPromise;
}

export default async function handler(req, res) {
  try {
    const app = await getApp();
    return app(req, res);
  } catch (error) {
    console.error("Backend initialization failed:", error);

    if (res.headersSent) return;
    // Plain Node response APIs, not Express's res.status().json(): Express
    // has not run yet on this path, so its helpers may not exist on res.
    // Env-var names / DB reachability are safe to surface here: they state
    // what is misconfigured, never the secret values themselves.
    res.writeHead(500, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        error: {
          status: 500,
          message: `Server failed to initialize: ${error.message}`,
        },
      })
    );
  }
}
