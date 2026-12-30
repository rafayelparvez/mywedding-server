import "../helpers/setEnv.js";

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { after, before, test } from "node:test";

import { api } from "../helpers/api.js";
import { bootstrap } from "../helpers/bootstrap.js";

const root = new URL("../../", import.meta.url);

let ctx;
let server;
let baseUrl;

before(async () => {
  ctx = await bootstrap();
  // The exact default export Vercel's Express preset serves.
  const { default: entry } = await import("../../index.js");
  server = entry.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server?.close(resolve));
  await ctx?.close();
});

test("Vercel detects root index.js as the Express entry (it imports express)", () => {
  const source = readFileSync(new URL("index.js", root), "utf8");
  assert.match(source, /^import\s+express\s+from\s+["']express["'];?$/m);
});

test("no api/ directory functions shadow the Express app's /api routes", () => {
  assert.equal(existsSync(new URL("api", root)), false);
});

test("entry serves public routes outside /api", async () => {
  const home = await api(baseUrl, "/");
  assert.equal(home.status, 200);

  const health = await api(baseUrl, "/health");
  assert.equal(health.status, 200);
  assert.equal(health.data.ok, true);
});

test("entry serves nested /api routes", async () => {
  const plans = await api(baseUrl, "/api/plans");
  assert.equal(plans.status, 200);

  const services = await api(baseUrl, "/api/services");
  assert.equal(services.status, 200);
});

test("entry keeps auth and JSON errors for protected and unknown routes", async () => {
  const me = await api(baseUrl, "/api/me");
  assert.equal(me.status, 401);
  assert.equal(me.data.error.status, 401);

  const missing = await api(baseUrl, "/api/does-not-exist");
  assert.equal(missing.status, 401);

  const user = await ctx.createUser();
  const token = await ctx.signToken(user.id);
  const authed = await api(baseUrl, "/api/me", { token });
  assert.equal(authed.status, 200);
});
