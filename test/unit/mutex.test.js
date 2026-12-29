import "../helpers/setEnv.js";

import { test } from "node:test";
import assert from "node:assert/strict";

import { withLock } from "../../src/utils/mutex.js";

test("serializes critical sections for the same key", async () => {
  const order = [];
  let releaseFirst;
  const firstGate = new Promise((resolve) => (releaseFirst = resolve));

  const first = withLock("vendor-1", async () => {
    order.push("first-start");
    await firstGate;
    order.push("first-end");
    return "first-result";
  });

  const second = withLock("vendor-1", async () => {
    order.push("second-start");
    return "second-result";
  });

  // Give the microtask queue a turn: second must NOT have started yet.
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(order, ["first-start"]);

  releaseFirst();
  assert.equal(await first, "first-result");
  assert.equal(await second, "second-result");
  assert.deepEqual(order, ["first-start", "first-end", "second-start"]);
});

test("different keys run concurrently", async () => {
  const order = [];
  const a = withLock("a", async () => {
    order.push("a-start");
    await new Promise((resolve) => setTimeout(resolve, 20));
    order.push("a-end");
  });
  const b = withLock("b", async () => {
    order.push("b-start");
    order.push("b-end");
  });
  await Promise.all([a, b]);
  assert.deepEqual(order, ["a-start", "b-start", "b-end", "a-end"]);
});

test("a rejection does not break the queue", async () => {
  const failing = withLock("k", async () => {
    throw new Error("boom");
  });
  await assert.rejects(failing, /boom/);

  const next = await withLock("k", async () => "recovered");
  assert.equal(next, "recovered");
});
