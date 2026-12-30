import "../helpers/setEnv.js";

import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { api } from "../helpers/api.js";
import { bootstrap } from "../helpers/bootstrap.js";

let ctx;
let user;
let userToken;

before(async () => {
  ctx = await bootstrap();
  user = await ctx.createUser({ role: "user", name: "Alice" });
  userToken = await ctx.signToken(user.id);
});

after(async () => {
  await ctx.close();
});

test("rejects requests without a JWT", async () => {
  const res = await api(ctx.baseUrl, "/api/me");
  assert.equal(res.status, 401);
  assert.deepEqual(res.data, { error: { status: 401, message: "Unauthorized" } });
});

test("rejects malformed Authorization headers", async () => {
  const res = await api(ctx.baseUrl, "/api/me", { headers: { Authorization: "Token abc" } });
  assert.equal(res.status, 401);
});

test("rejects a garbage token", async () => {
  const res = await api(ctx.baseUrl, "/api/me", { token: "not.a.jwt" });
  assert.equal(res.status, 401);
});

test("rejects a token signed with a different secret", async () => {
  const { SignJWT } = await import("jose");
  const key = new TextEncoder().encode("some-other-secretentirely-32b");
  const token = await new SignJWT({ sub: user.id })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("http://localhost:3000")
    .setAudience("http://localhost:3000")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(key);
  const res = await api(ctx.baseUrl, "/api/me", { token });
  assert.equal(res.status, 401);
});

test("rejects an expired token", async () => {
  const expired = await ctx.signToken(user.id, { expiresInSeconds: -60 });
  const res = await api(ctx.baseUrl, "/api/me", { token: expired });
  assert.equal(res.status, 401);
});

test("rejects a token for a user that no longer exists", async () => {
  const ghostToken = await ctx.signToken("00000000-0000-4000-8000-000000000000");
  const res = await api(ctx.baseUrl, "/api/me", { token: ghostToken });
  assert.equal(res.status, 401);
});

test("rejects blocked users", async () => {
  const blocked = await ctx.createUser({ role: "user", isBlocked: true });
  const token = await ctx.signToken(blocked.id);
  const res = await api(ctx.baseUrl, "/api/me", { token });
  assert.equal(res.status, 401);
  assert.equal(res.data.error.message, "User account is blocked");
});

test("accepts a valid JWT and returns identity", async () => {
  const res = await api(ctx.baseUrl, "/api/me", { token: userToken });
  assert.equal(res.status, 200);
  assert.equal(res.data.id, user.id);
  assert.equal(res.data.email, user.email);
  assert.equal(res.data.name, "Alice");
  assert.equal(res.data.role, "user");
});

test("GET /api/profile returns the trusted user record", async () => {
  const res = await api(ctx.baseUrl, "/api/profile", { token: userToken });
  assert.equal(res.status, 200);
  assert.equal(res.data.id, user.id);
  assert.equal(res.data.role, "user");
});

test("profile updates accept only the name field", async () => {
  const ok = await api(ctx.baseUrl, "/api/profile", {
    method: "PATCH",
    token: userToken,
    body: { name: "Alice Updated" },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.name, "Alice Updated");

  // Mass-assignment attempts on protected fields are rejected.
  for (const attempt of [
    { role: "admin" },
    { isBlocked: false },
    { subscriptionPlan: "premium" },
    { subscriptionExpiresAt: new Date().toISOString() },
    { email: "attacker@example.test" },
    { name: "x", role: "admin" },
  ]) {
    const res = await api(ctx.baseUrl, "/api/profile", {
      method: "PATCH",
      token: userToken,
      body: attempt,
    });
    assert.equal(res.status, 400, JSON.stringify(attempt));
  }

  // Profile names are bounded (avoids unbounded stored text / oversized payloads).
  const tooLong = await api(ctx.baseUrl, "/api/profile", {
    method: "PATCH",
    token: userToken,
    body: { name: "x".repeat(101) },
  });
  assert.equal(tooLong.status, 400);
  const record = await ctx.db.collection("user").findOne({ _id: user._id });
  assert.equal(record.name, "Alice Updated");

  // Nothing above changed the stored role/plan.
  assert.equal(record.role, "user");
  assert.notEqual(record.subscriptionPlan, "premium");

  // Restore name for other tests.
  await api(ctx.baseUrl, "/api/profile", {
    method: "PATCH",
    token: userToken,
    body: { name: "Alice" },
  });
});

test("profile image updates require auth, a valid file and configured ImgBB", async () => {
  const anon = await api(ctx.baseUrl, "/api/profile/image", { method: "PATCH", body: new FormData() });
  assert.equal(anon.status, 401);

  const noFile = await api(ctx.baseUrl, "/api/profile/image", {
    method: "PATCH",
    token: userToken,
    body: new FormData(),
  });
  assert.equal(noFile.status, 400);
  assert.equal(noFile.data.error.message, "No image file provided");

  // The declared MIME type is validated by multer before any upload attempt.
  const badType = new FormData();
  badType.append("image", new Blob(["<html>"], { type: "text/html" }), "evil.html");
  const rejected = await api(ctx.baseUrl, "/api/profile/image", {
    method: "PATCH",
    token: userToken,
    body: badType,
  });
  assert.equal(rejected.status, 400);

  // ImgBB is unconfigured in tests → controlled 503, no network call, and
  // the stored image is untouched.
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(64, 1),
  ]);
  const form = new FormData();
  form.append("image", new Blob([png], { type: "image/png" }), "avatar.png");
  const upload = await api(ctx.baseUrl, "/api/profile/image", {
    method: "PATCH",
    token: userToken,
    body: form,
  });
  assert.equal(upload.status, 503);
  assert.equal(upload.data.error.message, "Image uploads are not configured on the server");

  const record = await ctx.db.collection("user").findOne({ _id: user._id });
  assert.equal(record.image, undefined, "a failed upload must not modify the stored image");
});
