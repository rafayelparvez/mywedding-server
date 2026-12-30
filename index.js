import { pathToFileURL } from "node:url";

import express from "express";

import { app, ensureReady } from "./src/serverless.js";
import { close, connect } from "./src/config/db.js";
import { ensureCollections, ensureIndexes } from "./src/db/collections.js";
import { env } from "./src/config/env.js";

// Vercel's Express preset serves the default export of the FIRST candidate
// file that imports `express` (index.js is checked before src/app.js). This
// file must keep importing express, or Vercel falls through to src/app.js,
// which has no default export, and every request fails.
const server = express();
server.disable("x-powered-by");
server.use(ensureReady, app);

export default server;

async function startLocalServer() {
  let server;

  async function shutdown(signal) {
    console.log(`Received ${signal} - shutting down gracefully...`);
    if (server) {
      server.close(); // Stop accepting new connections; wait for in-flight requests.
    }
    await close();
    process.exit(0);
  }

  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));

  try {
    await connect(); // Fail fast if the database is unreachable.

    // Business collections (services, bookings, transactions) — idempotent.
    // Users are owned by Better Auth (src/auth) — no auth collections created here.
    await ensureCollections();
    await ensureIndexes();

    server = app.listen(env.PORT, () => {
      console.log(`My Wedding running on port ${env.PORT}`);
    });
  } catch (err) {
    console.error("Failed to start the server:", err);
    await close().catch(() => {});
    process.exit(1);
  }
}

// Only `npm start` / `npm run dev` (node index.js) listen on a port. On Vercel
// the module is imported by the runtime, so it never listens or exits.
const isDirectRun =
  !process.env.VERCEL &&
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  await startLocalServer();
}
