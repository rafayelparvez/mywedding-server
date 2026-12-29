import express from "express";

import { env } from "../config/env.js";
import { requireVendor } from "../middleware/authorize.js";
import { checkoutLimiter } from "../middleware/rateLimit.js";
import { transactions, TRANSACTION_STATUSES } from "../db/collections.js";
import { getPlan, PLAN_IDS } from "../payments/plans.js";
import { constructWebhookEvent, getStripe } from "../payments/stripe.js";
import { handleStripeEvent, markStripeEventDone, recordStripeEvent } from "../payments/webhooks.js";
import { subscriptionInfo } from "../payments/subscriptions.js";
import { badRequest } from "../utils/services.js";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

function parseListOptions(query, res) {
  if (query.status !== undefined && !TRANSACTION_STATUSES.includes(query.status)) {
    badRequest(res, `status must be one of: ${TRANSACTION_STATUSES.join(", ")}`);
    return null;
  }
  let limit = DEFAULT_LIMIT;
  if (query.limit !== undefined) {
    limit = Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
      badRequest(res, `limit must be an integer between 1 and ${MAX_LIMIT}`);
      return null;
    }
  }
  let offset = 0;
  if (query.offset !== undefined) {
    offset = Number(query.offset);
    if (!Number.isInteger(offset) || offset < 0) {
      badRequest(res, "offset must be a non-negative integer");
      return null;
    }
  }
  return { status: query.status, limit, offset };
}

/**
 * Stripe webhook — PUBLIC and registered BEFORE express.json.
 *
 * Signature verification requires the RAW request body, so this route parses
 * the body itself with express.raw(). It still runs after securityHeaders,
 * CORS and the /api rate limiter (registered first in src/app.js).
 */
export function stripeWebhookRoutes(app) {
  app.post(
    "/api/payments/webhook",
    express.raw({ type: "application/json" }),
    async (req, res) => {
      try {
        if (!env.STRIPE_WEBHOOK_SECRET) {
          return res.status(503).json({
            error: { status: 503, message: "Stripe webhooks are not configured on the server" },
          });
        }

        const signature = req.headers["stripe-signature"];
        if (typeof signature !== "string" || signature.length === 0) {
          return res.status(400).json({ error: { status: 400, message: "Missing Stripe-Signature header" } });
        }

        let event;
        try {
          event = constructWebhookEvent(req.body, signature);
        } catch {
          return res.status(400).json({ error: { status: 400, message: "Invalid webhook signature" } });
        }

        // Idempotency: Stripe retries events; already-processed ids are acked.
        const { duplicate } = await recordStripeEvent(event);
        if (duplicate) return res.status(200).json({ received: true, duplicate: true });

        await handleStripeEvent(event);
        await markStripeEventDone(event);
        return res.status(200).json({ received: true });
      } catch (err) {
        // Leave the event un-marked so Stripe's retry can process it again.
        console.error("[stripe] webhook processing failed:", err);
        return res.status(500).json({ error: { status: 500, message: "Webhook processing failed" } });
      }
    }
  );
}

/** Authenticated payment routes (registered after the /api auth mount). */
export function paymentsRoutes(app) {
  // Vendor: start a Stripe Checkout session for a premium plan.
  // Premium is NEVER activated here — only the verified webhook does that.
  app.post("/api/payments/checkout", requireVendor, checkoutLimiter, async (req, res, next) => {
    try {
      const plan = getPlan(req.body?.plan);
      if (!plan) {
        return badRequest(res, `plan must be one of: ${PLAN_IDS.join(", ")}`);
      }

      // The vendor can only buy a plan for THEMSELVES (identity = req.user.id).
      if (subscriptionInfo(req.user).premium) {
        return res.status(409).json({
          error: { status: 409, message: "You already have an active Premium subscription" },
        });
      }

      const stripe = getStripe();
      if (!stripe) {
        return res.status(503).json({
          error: { status: 503, message: "Payments are not configured on the server" },
        });
      }

      let session;
      try {
        session = await stripe.checkout.sessions.create({
          mode: "subscription",
          line_items: [
            {
              price_data: {
                currency: plan.currency,
                unit_amount: plan.amount,
                recurring: { interval: plan.interval },
                product_data: { name: `MyWedding ${plan.name} plan` },
              },
              quantity: 1,
            },
          ],
          client_reference_id: req.user.id,
          customer_email: req.user.email,
          metadata: { vendorId: req.user.id, plan: plan.id },
          subscription_data: { metadata: { vendorId: req.user.id, plan: plan.id } },
          success_url: `${env.CLIENT_URL}/vendor/subscription?checkout=success`,
          cancel_url: `${env.CLIENT_URL}/vendor/subscription?checkout=cancelled`,
        });
      } catch (err) {
        console.error("[stripe] checkout session creation failed:", err);
        return res.status(502).json({
          error: { status: 502, message: "Unable to start checkout. Please try again." },
        });
      }

      try {
        await transactions.insertOne({
          vendorId: req.user.id,
          plan: plan.id,
          amount: plan.amount,
          currency: plan.currency.toUpperCase(),
          stripeSessionId: session.id,
          // stripeSubscriptionId intentionally omitted (sparse unique index).
          status: "pending",
          createdAt: new Date(),
        });
      } catch (err) {
        if (err?.code !== 11000) throw err;
      }

      res.status(201).json({ url: session.url, sessionId: session.id });
    } catch (err) {
      next(err);
    }
  });

  // Current user's own transaction history.
  app.get("/api/payments/transactions", async (req, res, next) => {
    try {
      const options = parseListOptions(req.query, res);
      if (!options) return;

      const where = { vendorId: req.user.id };
      if (options.status) where.status = options.status;

      const [list, total] = await Promise.all([
        transactions
          .find(where)
          .sort({ createdAt: -1 })
          .skip(options.offset)
          .limit(options.limit)
          .toArray(),
        transactions.countDocuments(where),
      ]);
      res.status(200).json({ transactions: list, total });
    } catch (err) {
      next(err);
    }
  });
}
