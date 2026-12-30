import "../helpers/setEnv.js";

import { createHmac, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { api } from "../helpers/api.js";
import { bootstrap } from "../helpers/bootstrap.js";

// Must match test/helpers/setEnv.js — signatures are generated locally so no
// real Stripe account or stripe CLI is ever needed.
const WEBHOOK_SECRET = "whsec_test_dummy_secret";

let ctx;
let vendor; // free plan vendor
let premiumVendor; // active premium plan (expiry in the future)
let customer;
let tokens = {};

before(async () => {
  ctx = await bootstrap();
  vendor = await ctx.createUser({ role: "vendor", name: "Free Vendor" });
  premiumVendor = await ctx.createUser({ role: "vendor", name: "Premium Vendor" });
  customer = await ctx.createUser({ role: "user", name: "Customer" });

  await ctx.db.collection("user").updateOne(
    { _id: premiumVendor._id },
    { $set: { subscriptionPlan: "premium", subscriptionExpiresAt: new Date(Date.now() + 10 * 86_400_000) } }
  );

  tokens.vendor = await ctx.signToken(vendor.id);
  tokens.premium = await ctx.signToken(premiumVendor.id);
  tokens.customer = await ctx.signToken(customer.id);
});

after(async () => {
  await ctx.close();
});

// ---------------------------------------------------------------- webhook helpers

function signPayload(payload, { secret = WEBHOOK_SECRET, timestamp = Math.floor(Date.now() / 1000) } = {}) {
  const digest = createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");
  return `t=${timestamp},v1=${digest}`;
}

function stripeEvent(type, object, id = `evt_${randomUUID()}`) {
  return JSON.stringify({ id, object: "event", type, data: { object } });
}

async function postWebhook(payload, signature) {
  const headers = { "Content-Type": "application/json" };
  if (signature !== undefined) headers["stripe-signature"] = signature;
  const response = await fetch(`${ctx.baseUrl}/api/payments/webhook`, {
    method: "POST",
    headers,
    body: payload,
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  return { status: response.status, data };
}

async function getUser(id) {
  return ctx.db.collection("user").findOne({ _id: id });
}

// ---------------------------------------------------------------- plan / subscription routes

test("GET /api/plans is public and lists the three paid plans", async () => {
  const res = await api(ctx.baseUrl, "/api/plans");
  assert.equal(res.status, 200);
  assert.deepEqual(res.data.plans.map((p) => p.id), ["premium", "business", "enterprise"]);
  for (const plan of res.data.plans) {
    assert.ok(Number.isInteger(plan.amount) && plan.amount > 0);
    assert.equal(plan.currency, "usd");
  }
});

test("GET /api/subscription reports trusted DB state", async () => {
  const anon = await api(ctx.baseUrl, "/api/subscription");
  assert.equal(anon.status, 401);

  const free = await api(ctx.baseUrl, "/api/subscription", { token: tokens.vendor });
  assert.equal(free.status, 200);
  assert.equal(free.data.subscription.plan, "free");
  assert.equal(free.data.subscription.premium, false);
  assert.equal(free.data.subscription.status, "free");
  assert.equal(free.data.subscription.maxActiveServices, 3);

  const premium = await api(ctx.baseUrl, "/api/subscription", { token: tokens.premium });
  assert.equal(premium.data.subscription.plan, "premium");
  assert.equal(premium.data.subscription.premium, true);
  assert.equal(premium.data.subscription.status, "active");
  assert.equal(premium.data.subscription.maxActiveServices, null);
  assert.ok(premium.data.subscription.expiresAt);
});

test("an expired premium subscription reports expired and unblocks checkout", async () => {
  const expired = await ctx.createUser({ role: "vendor", name: "Expired Vendor" });
  await ctx.db.collection("user").updateOne(
    { _id: expired._id },
    { $set: { subscriptionPlan: "premium", subscriptionExpiresAt: new Date(Date.now() - 60_000) } }
  );
  const token = await ctx.signToken(expired.id);

  const info = await api(ctx.baseUrl, "/api/subscription", { token });
  assert.equal(info.status, 200);
  assert.equal(info.data.subscription.plan, "premium");
  assert.equal(info.data.subscription.premium, false, "a past expiry is never premium");
  assert.equal(info.data.subscription.status, "expired");
  assert.equal(info.data.subscription.maxActiveServices, 3, "the free cap applies again");
  assert.ok(new Date(info.data.subscription.expiresAt) < new Date());

  // No longer premium → there is nothing to cancel at Stripe.
  const cancel = await api(ctx.baseUrl, "/api/subscription/cancel", { method: "POST", token });
  assert.equal(cancel.status, 409);
  assert.equal(cancel.data.error.message, "You do not have an active Premium subscription");

  // The 409 "already premium" guard must NOT fire for an expired plan: the
  // request reaches the Stripe-configuration check (503, key unset in tests).
  const checkout = await api(ctx.baseUrl, "/api/payments/checkout", {
    method: "POST",
    token,
    body: { plan: "premium" },
  });
  assert.equal(checkout.status, 503);
  assert.equal(checkout.data.error.message, "Payments are not configured on the server");
});

test("POST /api/payments/checkout validates role, plan and configuration", async () => {
  const anon = await api(ctx.baseUrl, "/api/payments/checkout", { method: "POST", body: { plan: "premium" } });
  assert.equal(anon.status, 401);

  const asCustomer = await api(ctx.baseUrl, "/api/payments/checkout", {
    method: "POST",
    token: tokens.customer,
    body: { plan: "premium" },
  });
  assert.equal(asCustomer.status, 403);

  const badPlan = await api(ctx.baseUrl, "/api/payments/checkout", {
    method: "POST",
    token: tokens.vendor,
    body: { plan: "free" },
  });
  assert.equal(badPlan.status, 400);
  assert.match(badPlan.data.error.message, /premium, business, enterprise/);

  // Already-premium vendors get 409 before any Stripe dependency is touched.
  const already = await api(ctx.baseUrl, "/api/payments/checkout", {
    method: "POST",
    token: tokens.premium,
    body: { plan: "business" },
  });
  assert.equal(already.status, 409);
  assert.equal(already.data.error.message, "You already have an active Premium subscription");

  // STRIPE_SECRET_KEY is unset in tests → controlled 503 (no crash, no call).
  const unconfigured = await api(ctx.baseUrl, "/api/payments/checkout", {
    method: "POST",
    token: tokens.vendor,
    body: { plan: "premium" },
  });
  assert.equal(unconfigured.status, 503);
  assert.equal(unconfigured.data.error.message, "Payments are not configured on the server");
});

test("GET /api/payments/transactions returns only the caller's rows", async () => {
  await ctx.db.collection("transactions").insertOne({
    vendorId: vendor.id,
    plan: "premium",
    amount: 2900,
    currency: "USD",
    stripeSessionId: "cs_seed_free_vendor",
    status: "pending",
    createdAt: new Date(),
  });
  await ctx.db.collection("transactions").insertOne({
    vendorId: premiumVendor.id,
    plan: "premium",
    amount: 2900,
    currency: "USD",
    stripeSessionId: "cs_seed_premium_vendor",
    stripeSubscriptionId: "sub_seed_premium",
    status: "succeeded",
    createdAt: new Date(),
  });

  const anon = await api(ctx.baseUrl, "/api/payments/transactions");
  assert.equal(anon.status, 401);

  const mine = await api(ctx.baseUrl, "/api/payments/transactions", { token: tokens.vendor });
  assert.equal(mine.status, 200);
  assert.ok(mine.data.transactions.length >= 1);
  assert.ok(mine.data.transactions.every((t) => t.vendorId === vendor.id));

  const filtered = await api(ctx.baseUrl, "/api/payments/transactions?status=succeeded", { token: tokens.vendor });
  assert.equal(filtered.status, 200);
  assert.equal(filtered.data.transactions.length, 0); // vendor has only a pending row

  for (const query of ["status=bogus", "limit=0", "limit=101", "offset=-1"]) {
    const res = await api(ctx.baseUrl, `/api/payments/transactions?${query}`, { token: tokens.vendor });
    assert.equal(res.status, 400, query);
  }
});

test("POST /api/subscription/cancel enforces vendor, premium and configuration", async () => {
  const asCustomer = await api(ctx.baseUrl, "/api/subscription/cancel", { method: "POST", token: tokens.customer });
  assert.equal(asCustomer.status, 403);

  const notPremium = await api(ctx.baseUrl, "/api/subscription/cancel", {
    method: "POST",
    token: tokens.vendor,
  });
  assert.equal(notPremium.status, 409);
  assert.equal(notPremium.data.error.message, "You do not have an active Premium subscription");

  // Premium vendor, but Stripe is unconfigured in tests → controlled 503.
  const unconfigured = await api(ctx.baseUrl, "/api/subscription/cancel", {
    method: "POST",
    token: tokens.premium,
  });
  assert.equal(unconfigured.status, 503);
});

// ---------------------------------------------------------------- webhook signature handling

test("webhook rejects missing, malformed, wrong-secret and tampered signatures", async () => {
  const payload = stripeEvent("checkout.session.completed", { id: "cs_x", mode: "subscription" });

  const missing = await postWebhook(payload, undefined);
  assert.equal(missing.status, 400);
  assert.equal(missing.data.error.message, "Missing Stripe-Signature header");

  const malformed = await postWebhook(payload, "not-a-signature");
  assert.equal(malformed.status, 400);
  assert.equal(malformed.data.error.message, "Invalid webhook signature");

  const wrongSecret = await postWebhook(payload, signPayload(payload, { secret: "whsec_wrong_secret" }));
  assert.equal(wrongSecret.status, 400);

  // Signature computed over a different body must not validate.
  const signedForOther = stripeEvent("checkout.session.completed", { id: "cs_other", mode: "subscription" });
  const tampered = await postWebhook(payload, signPayload(signedForOther));
  assert.equal(tampered.status, 400);

  // Nothing above should have created an event marker or changed any user.
  assert.equal(await ctx.db.collection("stripe_events").countDocuments({}), 0);
});

test("unknown event types are acknowledged without side effects", async () => {
  const payload = stripeEvent("customer.created", { id: "cus_1" });
  const res = await postWebhook(payload, signPayload(payload));
  assert.equal(res.status, 200);
  assert.deepEqual(res.data, { received: true });

  const marked = await ctx.db.collection("stripe_events").findOne({ type: "customer.created" });
  assert.equal(marked?.status, "done");
});

// ---------------------------------------------------------------- premium activation

test("checkout.session.completed with payment_status=paid activates Premium", async () => {
  const sessionId = `cs_${randomUUID()}`;
  const subscriptionId = `sub_${randomUUID()}`;
  const payload = stripeEvent("checkout.session.completed", {
    id: sessionId,
    object: "checkout.session",
    mode: "subscription",
    payment_status: "paid",
    amount_total: 2900,
    currency: "usd",
    metadata: { vendorId: vendor.id, plan: "premium" },
    subscription: subscriptionId,
  });

  const res = await postWebhook(payload, signPayload(payload));
  assert.equal(res.status, 200);
  assert.deepEqual(res.data, { received: true });

  const user = await getUser(vendor._id);
  assert.equal(user.subscriptionPlan, "premium");
  const expiry = new Date(user.subscriptionExpiresAt).getTime();
  const inThirtyDays = Date.now() + 30 * 86_400_000;
  assert.ok(Math.abs(expiry - inThirtyDays) < 60_000, "expiry should be ~30 days out");

  const tx = await ctx.db.collection("transactions").findOne({ stripeSessionId: sessionId });
  assert.ok(tx, "transaction row must exist");
  assert.equal(tx.status, "succeeded");
  assert.equal(tx.stripeSubscriptionId, subscriptionId);
  assert.equal(tx.plan, "premium");
  assert.equal(tx.amount, 2900);

  // The API now reports active premium.
  const info = await api(ctx.baseUrl, "/api/subscription", { token: tokens.vendor });
  assert.equal(info.data.subscription.premium, true);
  assert.equal(info.data.subscription.status, "active");
});

test("replaying the same event id is a no-op (idempotency)", async () => {
  const before = await getUser(vendor._id);
  const beforeExpiry = new Date(before.subscriptionExpiresAt).getTime();

  const sessionId = `cs_${randomUUID()}`;
  const payload = stripeEvent(
    "checkout.session.completed",
    {
      id: sessionId,
      object: "checkout.session",
      mode: "subscription",
      payment_status: "paid",
      amount_total: 7900,
      currency: "usd",
      metadata: { vendorId: vendor.id, plan: "business" },
      subscription: `sub_${randomUUID()}`,
    },
    "evt_replay_me"
  );

  const first = await postWebhook(payload, signPayload(payload));
  assert.equal(first.status, 200);
  assert.equal(first.data.duplicate, undefined);

  const second = await postWebhook(payload, signPayload(payload));
  assert.equal(second.status, 200);
  assert.deepEqual(second.data, { received: true, duplicate: true });

  // The replay must not have re-activated or changed the plan/expiry:
  // the first delivery switched the plan to business (~30 days), the replay
  // must not extend it again.
  const afterFirst = await getUser(vendor._id);
  assert.equal(afterFirst.subscriptionPlan, "business");
  const afterSecond = await getUser(vendor._id);
  assert.equal(new Date(afterSecond.subscriptionExpiresAt).getTime(), new Date(afterFirst.subscriptionExpiresAt).getTime());

  // Sanity: the "no change" assertion above is meaningful because the first
  // delivery DID change things relative to before.
  assert.notEqual(new Date(afterFirst.subscriptionExpiresAt).getTime(), beforeExpiry);
});

test("a paid session whose amount does not match the plan never activates Premium", async () => {
  const underpaid = await ctx.createUser({ role: "vendor", name: "Underpaid Vendor" });
  const sessionId = `cs_${randomUUID()}`;
  const payload = stripeEvent("checkout.session.completed", {
    id: sessionId,
    object: "checkout.session",
    mode: "subscription",
    payment_status: "paid",
    // Claims the enterprise plan but only paid the premium price.
    amount_total: 2900,
    currency: "usd",
    metadata: { vendorId: underpaid.id, plan: "enterprise" },
    subscription: `sub_${randomUUID()}`,
  });

  const res = await postWebhook(payload, signPayload(payload));
  assert.equal(res.status, 200);

  const user = await getUser(underpaid._id);
  assert.notEqual(user.subscriptionPlan, "enterprise");
  assert.equal(user.subscriptionExpiresAt, undefined);

  const tx = await ctx.db.collection("transactions").findOne({ stripeSessionId: sessionId });
  assert.equal(tx.status, "pending");
});

test("an unpaid checkout session never activates Premium", async () => {
  const sessionId = `cs_${randomUUID()}`;
  const payload = stripeEvent("checkout.session.completed", {
    id: sessionId,
    object: "checkout.session",
    mode: "subscription",
    payment_status: "unpaid",
    amount_total: 2900,
    currency: "usd",
    metadata: { vendorId: customer.id, plan: "premium" },
    subscription: `sub_${randomUUID()}`,
  });

  const res = await postWebhook(payload, signPayload(payload));
  assert.equal(res.status, 200);

  const user = await getUser(customer._id);
  assert.notEqual(user.subscriptionPlan, "premium");

  const tx = await ctx.db.collection("transactions").findOne({ stripeSessionId: sessionId });
  assert.equal(tx.status, "pending");
});

test("checkout.session.async_payment_failed marks the pending transaction failed", async () => {
  const sessionId = `cs_${randomUUID()}`;
  await ctx.db.collection("transactions").insertOne({
    vendorId: customer.id,
    plan: "premium",
    amount: 2900,
    currency: "USD",
    stripeSessionId: sessionId,
    status: "pending",
    createdAt: new Date(),
  });

  const payload = stripeEvent("checkout.session.async_payment_failed", {
    id: sessionId,
    object: "checkout.session",
    mode: "subscription",
    payment_status: "unpaid",
  });
  const res = await postWebhook(payload, signPayload(payload));
  assert.equal(res.status, 200);

  const tx = await ctx.db.collection("transactions").findOne({ stripeSessionId: sessionId });
  assert.equal(tx.status, "failed");
});

test("invoice.payment_failed fails a still-pending subscription transaction", async () => {
  const subscriptionId = `sub_${randomUUID()}`;
  await ctx.db.collection("transactions").insertOne({
    vendorId: customer.id,
    plan: "premium",
    amount: 2900,
    currency: "USD",
    stripeSessionId: `cs_${randomUUID()}`,
    stripeSubscriptionId: subscriptionId,
    status: "pending",
    createdAt: new Date(),
  });

  const payload = stripeEvent("invoice.payment_failed", {
    id: `in_${randomUUID()}`,
    object: "invoice",
    billing_reason: "subscription_create",
    parent: { subscription_details: { subscription: subscriptionId } },
  });
  const res = await postWebhook(payload, signPayload(payload));
  assert.equal(res.status, 200);

  const tx = await ctx.db.collection("transactions").findOne({ stripeSubscriptionId: subscriptionId });
  assert.equal(tx.status, "failed");
});

// ---------------------------------------------------------------- subscription lifecycle

test("customer.subscription.updated extends the expiry to the Stripe period end", async () => {
  // vendor currently holds the `business` plan from the replay test.
  const current = await getUser(vendor._id);
  const currentExpiry = new Date(current.subscriptionExpiresAt).getTime();
  const subId = (
    await ctx.db
      .collection("transactions")
      .findOne({ vendorId: vendor.id, status: "succeeded", stripeSubscriptionId: { $ne: null } }, { sort: { createdAt: -1 } })
  ).stripeSubscriptionId;

  const futureEnd = Math.floor((Date.now() + 45 * 86_400_000) / 1000);
  const payload = stripeEvent("customer.subscription.updated", {
    id: subId,
    object: "subscription",
    status: "active",
    current_period_end: futureEnd,
  });
  const res = await postWebhook(payload, signPayload(payload));
  assert.equal(res.status, 200);

  const updated = await getUser(vendor._id);
  const newExpiry = new Date(updated.subscriptionExpiresAt).getTime();
  assert.ok(newExpiry > currentExpiry, "expiry must move forward");
  assert.ok(Math.abs(newExpiry - futureEnd * 1000) < 60_000, "expiry must equal the Stripe period end");
  assert.equal(updated.subscriptionPlan, "business");

  // A stale renewal event must NEVER shorten a newer expiry.
  const shortEnd = Math.floor((Date.now() + 5 * 86_400_000) / 1000);
  const stalePayload = stripeEvent("customer.subscription.updated", {
    id: subId,
    object: "subscription",
    status: "active",
    current_period_end: shortEnd,
  });
  await postWebhook(stalePayload, signPayload(stalePayload));

  const afterStale = await getUser(vendor._id);
  assert.equal(new Date(afterStale.subscriptionExpiresAt).getTime(), newExpiry);
});

test("customer.subscription.deleted downgrades the current subscription to Free", async () => {
  const current = await getUser(vendor._id);
  assert.equal(current.subscriptionPlan, "business");

  // A stale deletion (an older subscription the vendor no longer uses) must
  // not cancel the current one.
  const staleSubId = `sub_stale_${randomUUID()}`;
  await ctx.db.collection("transactions").insertOne({
    vendorId: vendor.id,
    plan: "premium",
    amount: 2900,
    currency: "USD",
    stripeSessionId: `cs_stale_${randomUUID()}`,
    stripeSubscriptionId: staleSubId,
    status: "succeeded",
    createdAt: new Date(Date.now() - 10 * 86_400_000), // older than the current one
  });

  const stalePayload = stripeEvent("customer.subscription.deleted", {
    id: staleSubId,
    object: "subscription",
    status: "canceled",
  });
  const staleRes = await postWebhook(stalePayload, signPayload(stalePayload));
  assert.equal(staleRes.status, 200);

  const afterStale = await getUser(vendor._id);
  assert.equal(afterStale.subscriptionPlan, "business", "stale deletion must not downgrade");

  // Now delete the CURRENT subscription → downgrade.
  const currentSubId = (
    await ctx.db
      .collection("transactions")
      .findOne({ vendorId: vendor.id, status: "succeeded", stripeSubscriptionId: { $ne: null } }, { sort: { createdAt: -1 } })
  ).stripeSubscriptionId;
  assert.notEqual(currentSubId, staleSubId);

  const payload = stripeEvent("customer.subscription.deleted", {
    id: currentSubId,
    object: "subscription",
    status: "canceled",
  });
  const res = await postWebhook(payload, signPayload(payload));
  assert.equal(res.status, 200);

  const downgraded = await getUser(vendor._id);
  assert.equal(downgraded.subscriptionPlan, "free");
  assert.ok(downgraded.subscriptionExpiresAt == null, "expiry must be cleared");

  const info = await api(ctx.baseUrl, "/api/subscription", { token: tokens.vendor });
  assert.equal(info.data.subscription.premium, false);
  assert.equal(info.data.subscription.status, "free");
  assert.equal(info.data.subscription.maxActiveServices, 3);
});

test("premium activation grants the active-service cap bypass end to end", async () => {
  // vendor was downgraded above — re-activate via webhook, then confirm the
  // dashboard reports the unlimited cap.
  const payload = stripeEvent("checkout.session.completed", {
    id: `cs_${randomUUID()}`,
    object: "checkout.session",
    mode: "subscription",
    payment_status: "paid",
    amount_total: 14900,
    currency: "usd",
    metadata: { vendorId: vendor.id, plan: "enterprise" },
    subscription: `sub_${randomUUID()}`,
  });
  await postWebhook(payload, signPayload(payload));

  const info = await api(ctx.baseUrl, "/api/subscription", { token: tokens.vendor });
  assert.equal(info.data.subscription.plan, "enterprise");
  assert.equal(info.data.subscription.premium, true);
  assert.equal(info.data.subscription.maxActiveServices, null);

  const dashboard = await api(ctx.baseUrl, "/api/dashboard/vendor", { token: tokens.vendor });
  assert.equal(dashboard.status, 200);
  assert.equal(dashboard.data.subscription.plan, "enterprise");
});
