import "../helpers/setEnv.js";

import { test } from "node:test";
import assert from "node:assert/strict";

import { PLAN_IDS, PLAN_LIST, PLANS, SUBSCRIPTION_PERIOD_DAYS, getPlan } from "../../src/payments/plans.js";
import { PREMIUM_PLANS } from "../../src/utils/services.js";
import { subscriptionInfo } from "../../src/payments/subscriptions.js";

test("plan ids match PREMIUM_PLANS (the free-cap bypass list)", () => {
  assert.deepEqual([...PLAN_IDS].sort(), [...PREMIUM_PLANS].sort());
  assert.equal(PLAN_LIST.length, PLAN_IDS.length);
});

test("plan amounts are integer cents with a monthly USD price", () => {
  for (const id of PLAN_IDS) {
    const plan = PLANS[id];
    assert.equal(plan.id, id);
    assert.ok(Number.isInteger(plan.amount) && plan.amount > 0, `${id} amount`);
    assert.equal(plan.currency, "usd");
    assert.equal(plan.interval, "month");
    assert.equal(plan.maxActiveServices, null); // premium plans are unlimited
    assert.ok(Array.isArray(plan.features) && plan.features.length > 0);
  }
  // Prices ascend across tiers.
  assert.ok(PLANS.premium.amount < PLANS.business.amount);
  assert.ok(PLANS.business.amount < PLANS.enterprise.amount);
});

test("getPlan only returns known plans", () => {
  assert.equal(getPlan("premium")?.name, "Premium");
  assert.equal(getPlan("free"), null);
  assert.equal(getPlan("../../../etc"), null);
  assert.equal(getPlan(undefined), null);
  assert.equal(getPlan(42), null);
});

test("subscription period is 30 days", () => {
  assert.equal(SUBSCRIPTION_PERIOD_DAYS, 30);
});

test("subscriptionInfo reflects trusted DB state", () => {
  const free = subscriptionInfo({});
  assert.equal(free.plan, "free");
  assert.equal(free.status, "free");
  assert.equal(free.premium, false);
  assert.equal(free.maxActiveServices, 3);

  const active = subscriptionInfo({
    subscriptionPlan: "premium",
    subscriptionExpiresAt: new Date(Date.now() + 86_400_000),
  });
  assert.equal(active.status, "active");
  assert.equal(active.premium, true);
  assert.equal(active.maxActiveServices, null);

  const expired = subscriptionInfo({
    subscriptionPlan: "premium",
    subscriptionExpiresAt: new Date(Date.now() - 86_400_000),
  });
  assert.equal(expired.status, "expired");
  assert.equal(expired.premium, false);
  assert.equal(expired.maxActiveServices, 3);
});
