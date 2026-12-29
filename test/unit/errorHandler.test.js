import "../helpers/setEnv.js";

import { test } from "node:test";
import assert from "node:assert/strict";

import { errorHandler } from "../../src/middleware/errorHandler.js";

function run(err) {
  const res = {
    headersSent: false,
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
    end() {},
  };
  errorHandler(err, { method: "GET", url: "/x" }, res, () => {});
  return res;
}

test("5xx messages are masked without err.expose", () => {
  const res = run(new Error("MongoServerError: secret details"));
  assert.equal(res.statusCode, 500);
  assert.deepEqual(res.body, { error: { status: 500, message: "Internal server error" } });
});

test("5xx messages are shown when explicitly exposed", () => {
  const err = new Error("boom");
  err.expose = true;
  const res = run(err);
  assert.equal(res.statusCode, 500);
  assert.equal(res.body.error.message, "boom");
});

test("4xx messages pass through", () => {
  const err = new Error("nope");
  err.status = 404;
  const res = run(err);
  assert.equal(res.statusCode, 404);
  assert.equal(res.body.error.message, "nope");
  assert.deepEqual(Object.keys(res.body), ["error"]);
});

test("malformed JSON becomes a 400 with a safe message", () => {
  const err = new SyntaxError("Unexpected token < in JSON");
  err.type = "entity.parse.failed";
  const res = run(err);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.message, "Invalid JSON body");
});

test("oversized payloads become 413", () => {
  const err = new Error("too big");
  err.type = "entity.too.large";
  const res = run(err);
  assert.equal(res.statusCode, 413);
});

test("invalid status falls back to 500", () => {
  const err = new Error("weird");
  err.status = 999;
  const res = run(err);
  assert.equal(res.statusCode, 500);
  assert.equal(res.body.error.message, "Internal server error");
});
