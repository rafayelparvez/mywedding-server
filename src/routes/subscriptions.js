import { badRequest, isPremiumVendor } from "../utils/services.js";
import { PLAN_IDS, PLAN_LIST } from "../payments/plans.js";
import { subscriptionInfo } from "../payments/subscriptions.js";
import { getStripe } from "../payments/stripe.js";
import { requireVendor } from "../middleware/authorize.js";
import { transactions } from "../db/collections.js";

/**
 * Subscription endpoints.
 * - planRoutes: PUBLIC — registered before the /api authenticate mount.
 * - subscriptionRoutes: authenticated — registered after the mount.
 */

export function planRoutes(app) {
  // Public: purchasable plan catalog (static config, no user data).
  app.get("/api/plans", (req, res) => {
    res.status(200).json({ plans: PLAN_LIST });
  });
}

export function subscriptionRoutes(app) {
  // Current subscription state of the authenticated user (trusted DB fields).
  app.get("/api/subscription", (req, res) => {
    res.status(200).json({ subscription: subscriptionInfo(req.user) });
  });

  // Vendor: cancel the active Stripe subscription at the period end.
  // The actual downgrade happens when Stripe delivers
  // `customer.subscription.deleted` to /api/payments/webhook.
  app.post("/api/subscription/cancel", requireVendor, async (req, res, next) => {
    try {
      if (!isPremiumVendor(req.user)) {
        return res.status(409).json({
          error: { status: 409, message: "You do not have an active Premium subscription" },
        });
      }

      const stripe = getStripe();
      if (!stripe) {
        return res.status(503).json({
          error: { status: 503, message: "Payments are not configured on the server" },
        });
      }

      const latest = await transactions.findOne(
        { vendorId: req.user.id, status: "succeeded", stripeSubscriptionId: { $ne: null } },
        { sort: { createdAt: -1 } }
      );
      if (!latest?.stripeSubscriptionId) {
        return res.status(409).json({
          error: { status: 409, message: "No cancellable Stripe subscription found" },
        });
      }

      try {
        await stripe.subscriptions.update(latest.stripeSubscriptionId, {
          cancel_at_period_end: true,
        });
      } catch (err) {
        console.error("[stripe] cancel subscription failed:", err);
        return res.status(502).json({
          error: { status: 502, message: "Unable to cancel the subscription. Please try again." },
        });
      }

      res.status(200).json({
        ok: true,
        cancelAtPeriodEnd: true,
        subscription: subscriptionInfo(req.user),
      });
    } catch (err) {
      next(err);
    }
  });
}
