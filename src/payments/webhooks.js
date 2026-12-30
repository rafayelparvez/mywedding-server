import { authAdapter } from "../auth/index.js";
import { stripeEvents, transactions } from "../db/collections.js";
import { getPlan } from "./plans.js";
import { activateSubscription, deactivateSubscription, updateUserSubscription } from "./subscriptions.js";

/**
 * Stripe webhook processing.
 *
 * Every handler runs ONLY from the signature-verified webhook route
 * (src/routes/payments.js). Handlers are idempotent: they update by unique
 * keys (stripeSessionId / stripeSubscriptionId) and never trust client input.
 *
 * No handler calls the Stripe API — they process the verified event payload
 * only, which keeps them deterministic and testable offline.
 */

/** Records the event id for dedupe. Returns { duplicate } when already done. */
export async function recordStripeEvent(event) {
  try {
    await stripeEvents.insertOne({
      _id: event.id,
      type: event.type,
      status: "processing",
      receivedAt: new Date(),
    });
    return { duplicate: false };
  } catch (err) {
    if (err?.code !== 11000) throw err;
    const existing = await stripeEvents.findOne({ _id: event.id });
    if (existing?.status === "done") return { duplicate: true };
    // A previous attempt crashed mid-processing — retry (handlers are idempotent).
    return { duplicate: false };
  }
}

/** Marks the event as fully processed so Stripe redeliveries are skipped. */
export async function markStripeEventDone(event) {
  await stripeEvents.updateOne(
    { _id: event.id },
    { $set: { status: "done", processedAt: new Date() } }
  );
}

function upsertTransactionForSession(session, { vendorId, plan, status, subscriptionId }) {
  const update = { status };
  // Never store null: the sparse unique index on stripeSubscriptionId would
  // reject a second document whose value is explicitly null.
  if (subscriptionId) update.stripeSubscriptionId = subscriptionId;
  return transactions.updateOne(
    { stripeSessionId: session.id },
    {
      $set: update,
      $setOnInsert: {
        vendorId,
        plan,
        amount: typeof session.amount_total === "number" ? session.amount_total : 0,
        currency: String(session.currency ?? "usd").toUpperCase(),
        stripeSessionId: session.id,
        createdAt: new Date(),
      },
    },
    // Without upsert this only matched existing rows — a webhook arriving for
    // a session the server never recorded (or whose insert failed) would
    // silently match nothing and the payment would be lost.
    { upsert: true }
  );
}

/** checkout.session.completed — the only event that activates Premium. */
async function handleCheckoutCompleted(session) {
  if (!session || session.mode !== "subscription") return;

  const vendorId = session.metadata?.vendorId;
  const planId = session.metadata?.plan;
  const plan = getPlan(planId);
  if (typeof vendorId !== "string" || vendorId.length === 0 || !plan) {
    console.warn(`[stripe] checkout.session.completed ${session.id}: missing/invalid metadata — ignored`);
    return;
  }

  // Defense in depth: only activate when the verified session actually paid
  // this plan's price in this plan's currency — a session with mismatched
  // metadata/amount must never grant a higher tier than was paid for.
  const amountMatches =
    typeof session.amount_total === "number" && session.amount_total === plan.amount;
  const currencyMatches =
    typeof session.currency === "string" &&
    session.currency.toLowerCase() === plan.currency.toLowerCase();
  const paid = session.payment_status === "paid" && amountMatches && currencyMatches;

  if (session.payment_status === "paid" && !paid) {
    console.warn(
      `[stripe] checkout.session.completed ${session.id}: amount/currency does not match plan ${plan.id} — not activating`
    );
  }

  const subscriptionId =
    typeof session.subscription === "string"
      ? session.subscription
      : session.subscription?.id ?? null;

  await upsertTransactionForSession(session, {
    vendorId,
    plan: plan.id,
    // Never mark unpaid/mismatched sessions as succeeded; Premium is only activated below.
    status: paid ? "succeeded" : "pending",
    subscriptionId,
  });

  if (!paid) return; // async payment still pending/failed or amount mismatch — do not activate.

  await activateSubscription(vendorId, plan.id);
}

/** checkout.session.async_payment_failed — keep the transaction non-success. */
async function handleCheckoutAsyncFailed(session) {
  if (!session) return;
  await transactions.updateOne(
    { stripeSessionId: session.id, status: "pending" },
    { $set: { status: "failed" } }
  );
}

/** Extracts a subscription id from event objects across Stripe API versions. */
function extractSubscriptionId(obj) {
  if (!obj) return null;
  if (typeof obj.subscription === "string") return obj.subscription;
  if (typeof obj.subscription?.id === "string") return obj.subscription.id;
  const parentSub = obj.parent?.subscription_details?.subscription;
  if (typeof parentSub === "string") return parentSub;
  if (typeof parentSub?.id === "string") return parentSub.id;
  const ref = obj.parent?.subscription?.reference_id;
  if (typeof ref === "string") return ref;
  return null;
}

/** Reads the period end across Stripe API versions (top-level or item-level). */
function extractPeriodEnd(subscription) {
  const candidate =
    subscription?.current_period_end ?? subscription?.items?.data?.[0]?.current_period_end;
  return typeof candidate === "number" ? new Date(candidate * 1000) : null;
}

/** invoice.payment_failed — a still-pending first payment becomes failed. */
async function handleInvoicePaymentFailed(invoice) {
  const subscriptionId = extractSubscriptionId(invoice);
  if (!subscriptionId) return;
  await transactions.updateOne(
    { stripeSubscriptionId: subscriptionId, status: "pending" },
    { $set: { status: "failed" } }
  );
}

/**
 * customer.subscription.updated — keeps subscriptionExpiresAt in sync with
 * Stripe (renewals extend it, period-end cancels keep it). Only ever extends
 * the expiry: a stale subscription event can never shorten a newer one.
 */
async function handleSubscriptionUpdated(subscription) {
  if (!subscription?.id) return;
  if (subscription.status === "canceled") {
    await handleSubscriptionDeleted(subscription);
    return;
  }

  const transaction = await transactions.findOne(
    { stripeSubscriptionId: subscription.id, status: "succeeded" },
    { sort: { createdAt: -1 } }
  );
  if (!transaction) return; // not a subscription we activated (e.g. not paid yet)

  const periodEnd = extractPeriodEnd(subscription);
  if (!periodEnd) return;

  const adapter = await authAdapter();
  const user = await adapter.findOne({
    model: "user",
    where: [{ field: "id", value: transaction.vendorId }],
  });
  if (!user) return;

  const current = user.subscriptionExpiresAt ? new Date(user.subscriptionExpiresAt) : null;
  if (current && !Number.isNaN(current.getTime()) && periodEnd < current) return; // never shorten

  await updateUserSubscription(transaction.vendorId, {
    subscriptionPlan: transaction.plan,
    subscriptionExpiresAt: periodEnd,
  });
}

/**
 * customer.subscription.deleted — downgrade to Free, but only when the
 * deleted subscription is the vendor's current one: a stale event must not
 * cancel a newer subscription purchased afterwards.
 */
async function handleSubscriptionDeleted(subscription) {
  const subscriptionId = subscription?.id;
  if (!subscriptionId) return;

  const transaction = await transactions.findOne(
    { stripeSubscriptionId: subscriptionId, status: "succeeded" },
    { sort: { createdAt: -1 } }
  );
  if (!transaction) return;

  const latest = await transactions.findOne(
    { vendorId: transaction.vendorId, status: "succeeded", stripeSubscriptionId: { $ne: null } },
    { sort: { createdAt: -1 } }
  );
  if (latest && latest.stripeSubscriptionId !== subscriptionId) return; // stale event

  await deactivateSubscription(transaction.vendorId);
}

/** Dispatches a verified Stripe event to its handler (no-op for unknown types). */
export async function handleStripeEvent(event) {
  const object = event?.data?.object;
  switch (event?.type) {
    case "checkout.session.completed":
      return handleCheckoutCompleted(object);
    case "checkout.session.async_payment_failed":
      return handleCheckoutAsyncFailed(object);
    case "invoice.payment_failed":
      return handleInvoicePaymentFailed(object);
    case "customer.subscription.updated":
      return handleSubscriptionUpdated(object);
    case "customer.subscription.deleted":
      return handleSubscriptionDeleted(object);
    default:
      return undefined; // unhandled types are acknowledged, not errors
  }
}
