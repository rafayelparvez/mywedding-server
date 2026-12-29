/**
 * Test bootstrap: starts an isolated in-memory MongoDB, points the app at it,
 * and boots the Express app on an ephemeral port.
 *
 * Every test file runs in its own process (node --test), so each gets its own
 * database — tests can never touch the real `mywedding` Atlas cluster.
 *
 * Usage (top-level await, AFTER any process.env overrides):
 *   const ctx = await bootstrap();
 *   ...
 *   await ctx.close();
 */
import { randomUUID } from "node:crypto";
import { ObjectId } from "mongodb";
import { MongoMemoryServer } from "mongodb-memory-server";

// Pin the downloaded mongod: newer builds (8.3.x) fail to launch on machines
// without the latest VC++/UCRT forwarders (exit 0xC0000135), while 7.0.x
// runs fine. Must be set before the first MongoMemoryServer.create().
process.env.MONGOMS_VERSION ??= "7.0.16";

export async function bootstrap() {
  const mongod = await MongoMemoryServer.create();
  // Set BEFORE importing any src module — env.js/db.js snapshot it at import.
  process.env.MONGODB_URI = mongod.getUri();

  const { createApp } = await import("../../src/app.js");
  const dbmod = await import("../../src/config/db.js");
  const colmod = await import("../../src/db/collections.js");
  const { auth } = await import("../../src/auth/index.js");

  await dbmod.connect();
  await colmod.ensureCollections();
  await colmod.ensureIndexes();

  const app = createApp();
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  async function close() {
    await new Promise((resolve) => server.close(resolve));
    await dbmod.close().catch(() => {});
    await mongod.stop().catch(() => {});
  }

  /**
   * Inserts a Better Auth user document directly (test-only), shaped exactly
   * like the mongo adapter's real storage: the identity IS `_id` (ObjectId) —
   * there is no separate `id` column (the adapter maps `id` <-> `_id` and
   * coerces lookups to ObjectId). Returns the doc with `id` set to the
   * `_id` hex string, which is what Better Auth puts in JWT `sub`.
   */
  async function createUser(overrides = {}) {
    const { id: _ignored, _id: _ignoredId, ...rest } = overrides;
    const role = rest.role ?? "user";
    const doc = {
      name: `Test ${role}`,
      email: undefined,
      emailVerified: true,
      role,
      isBlocked: false,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...rest,
    };
    if (!doc.email) doc.email = `${role}-${randomUUID()}@example.test`;
    const { _id, ...withoutId } = doc;
    const inserted = { _id: _id instanceof ObjectId ? _id : new ObjectId(), ...withoutId };
    await dbmod.db.collection("user").insertOne(inserted);
    return { ...inserted, id: inserted._id.toString() };
  }

  /**
   * Signs a Better Auth JWT for a user id through the server's own auth
   * instance — the exact verification path `authenticate` uses.
   */
  async function signToken(userId, { expiresInSeconds } = {}) {
    const payload = { sub: userId };
    if (expiresInSeconds !== undefined) {
      payload.exp = Math.floor(Date.now() / 1000) + expiresInSeconds;
    }
    const { token } = await auth.api.signJWT({ body: { payload } });
    return token;
  }

  return {
    app,
    server,
    baseUrl,
    db: dbmod.db,
    collections: colmod,
    auth,
    createUser,
    signToken,
    close,
  };
}
