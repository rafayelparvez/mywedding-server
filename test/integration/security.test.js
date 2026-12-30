import "../helpers/setEnv.js";

import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { api } from "../helpers/api.js";
import { bootstrap } from "../helpers/bootstrap.js";

let ctx;

before(async () => {
  ctx = await bootstrap();
});

after(async () => {
  await ctx.close();
});

test("baseline security headers are set on responses", async () => {
  const res = await api(ctx.baseUrl, "/health");
  assert.equal(res.status, 200);

  const h = res.headers;
  assert.equal(h.get("x-content-type-options"), "nosniff");
  assert.equal(h.get("x-frame-options"), "DENY");
  assert.equal(h.get("referrer-policy"), "no-referrer");
  assert.ok(h.get("permissions-policy")?.includes("camera=()"));
  // helmet contributes on top of the hand-rolled headers
  assert.equal(h.get("x-download-options"), "noopen");
  assert.ok(h.get("cross-origin-resource-policy"));
  // The API never advertises the framework.
  assert.equal(h.get("x-powered-by"), null);
});

test("health endpoint answers 500-free JSON and rate limit headers exist", async () => {
  const res = await api(ctx.baseUrl, "/api/services");
  assert.equal(res.status, 200);
  assert.ok(res.headers.get("ratelimit-limit"), "apiLimiter must emit RateLimit headers");
});

test("unknown API paths return the JSON error envelope", async () => {
  // The auth mount runs before the 404 handler: anonymous probes get 401.
  const anon = await api(ctx.baseUrl, "/api/definitely-not-a-route");
  assert.equal(anon.status, 401);

  // Authenticated requests fall through to the JSON 404.
  const user = await ctx.createUser({ role: "user" });
  const token = await ctx.signToken(user.id);
  const res = await api(ctx.baseUrl, "/api/definitely-not-a-route", { token });
  assert.equal(res.status, 404);
  assert.equal(res.data.error.status, 404);
  assert.equal(typeof res.data.error.message, "string");
});

test("GET / answers with a JSON greeting", async () => {
  const res = await api(ctx.baseUrl, "/");
  assert.equal(res.status, 200);
  assert.equal(res.data.message, "Server running successfully");
});

test("CORS is pinned to CLIENT_URL (never a wildcard)", async () => {
  // `cors({ origin: CLIENT_URL })` uses a fixed origin: every response carries
  // exactly CLIENT_URL in Access-Control-Allow-Origin. The security invariant
  // is that the header NEVER becomes `*` and NEVER reflects a foreign origin
  // (a browser denies cross-origin reads unless the header matches the
  // requesting origin, so a foreign site gets no readable response).
  const allowed = await fetch(`${ctx.baseUrl}/health`, {
    headers: { Origin: "http://localhost:3000" },
  });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get("access-control-allow-origin"), "http://localhost:3000");
  assert.equal(allowed.headers.get("access-control-allow-credentials"), "true");
  await allowed.text();

  // A foreign origin never sees its own origin reflected, and no wildcard.
  const denied = await fetch(`${ctx.baseUrl}/health`, { headers: { Origin: "https://evil.example" } });
  assert.equal(denied.status, 200);
  const deniedAcao = denied.headers.get("access-control-allow-origin");
  assert.notEqual(deniedAcao, "https://evil.example", "must not reflect the foreign origin");
  assert.notEqual(deniedAcao, "*", "must never be a wildcard");
  await denied.text();

  // Preflight from a foreign origin is answered without a usable CORS grant.
  const preflight = await fetch(`${ctx.baseUrl}/api/services`, {
    method: "OPTIONS",
    headers: {
      Origin: "https://evil.example",
      "Access-Control-Request-Method": "POST",
    },
  });
  const preflightAcao = preflight.headers.get("access-control-allow-origin");
  assert.notEqual(preflightAcao, "https://evil.example");
  assert.notEqual(preflightAcao, "*");
  await preflight.text();
});
