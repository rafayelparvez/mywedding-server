import "../helpers/setEnv.js";

import { test } from "node:test";
import assert from "node:assert/strict";

import { rateLimit } from "../../src/middleware/rateLimit.js";

function fakeRes() {
  const headers = {};
  return {
    headers,
    statusCode: null,
    body: null,
    setHeader(name, value) {
      headers[name] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

function call(mw, key) {
  const req = { ip: key, user: null };
  const res = fakeRes();
  let nextCalled = false;
  mw(req, res, () => {
    nextCalled = true;
  });
  return { res, nextCalled };
}

test("allows up to max requests per window, then 429s", () => {
  const mw = rateLimit({ windowMs: 60_000, max: 3, name: "unit" });
  assert.equal(call(mw, "1.2.3.4").nextCalled, true);
  assert.equal(call(mw, "1.2.3.4").nextCalled, true);
  assert.equal(call(mw, "1.2.3.4").nextCalled, true);

  const blocked = call(mw, "1.2.3.4");
  assert.equal(blocked.nextCalled, false);
  assert.equal(blocked.res.statusCode, 429);
  assert.equal(blocked.res.body.error.status, 429);
  assert.ok(blocked.res.headers["Retry-After"]);

  // Other keys are unaffected.
  assert.equal(call(mw, "5.6.7.8").nextCalled, true);
});

test("authenticated users are keyed by user id, others by IP", () => {
  const mw = rateLimit({ windowMs: 60_000, max: 1, name: "unit-user" });
  const withUser = { ip: "1.1.1.1", user: { id: "user-a" } };
  const res1 = fakeRes();
  mw(withUser, res1, () => {});
  // Same user from a different IP still hits the same bucket.
  const res2 = fakeRes();
  let next2 = false;
  mw({ ip: "2.2.2.2", user: { id: "user-a" } }, res2, () => (next2 = true));
  assert.equal(next2, false);
  assert.equal(res2.statusCode, 429);
});

test("RateLimit headers are exposed", () => {
  const mw = rateLimit({ windowMs: 60_000, max: 10, name: "unit-headers" });
  const { res } = call(mw, "3.3.3.3");
  assert.equal(res.headers["RateLimit-Limit"], "10");
  assert.equal(res.headers["RateLimit-Remaining"], "9");
  assert.ok(Number(res.headers["RateLimit-Reset"]) >= 1);
});
