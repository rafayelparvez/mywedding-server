import { PREMIUM_PLANS } from "../utils/services.js";

/**
 * Premium subscription plans sold through Stripe Checkout.
 *
 * Amounts are in the currency's smallest unit (cents) and are defined here —
 * not as Stripe Price IDs — so Checkout works in any account/environment
 * without extra configuration (price_data is inlined per session).
 *
 * The plan ids MUST stay in sync with PREMIUM_PLANS (src/utils/services.js),
 * which decides which plans bypass the Free plan's 3-active-services cap.
 */
export const SUBSCRIPTION_PERIOD_DAYS = 30;

export const PLANS = {
  premium: {
    id: "premium",
    name: "Premium",
    amount: 2900, // $29.00
    currency: "usd",
    interval: "month",
    priceLabel: "$29.00 / month",
    maxActiveServices: null, // null = unlimited (bypasses the Free cap)
    features: ["Unlimited active services", "Renews monthly", "Cancel anytime"],
  },
  business: {
    id: "business",
    name: "Business",
    amount: 7900, // $79.00
    currency: "usd",
    interval: "month",
    priceLabel: "$79.00 / month",
    maxActiveServices: null,
    features: ["Unlimited active services", "Priority placement", "Renews monthly", "Cancel anytime"],
  },
  enterprise: {
    id: "enterprise",
    name: "Enterprise",
    amount: 14900, // $149.00
    currency: "usd",
    interval: "month",
    priceLabel: "$149.00 / month",
    maxActiveServices: null,
    features: ["Unlimited active services", "Top placement", "Renews monthly", "Cancel anytime"],
  },
};

/** Purchasable plan ids, in display order. */
export const PLAN_IDS = Object.keys(PLANS);

/** Public plan list for GET /api/plans (no internal details). */
export const PLAN_LIST = PLAN_IDS.map((id) => PLANS[id]);

/** Returns the plan definition for an id, or null. */
export function getPlan(id) {
  return typeof id === "string" && Object.hasOwn(PLANS, id) ? PLANS[id] : null;
}

/** Plan ids that count as premium (mirrors PREMIUM_PLANS — asserted by tests). */
export const PLAN_IDS_PREMIUM = PLAN_IDS.filter((id) => PREMIUM_PLANS.includes(id));
