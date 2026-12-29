import { authAdapter } from "../auth/index.js";
import { PREMIUM_PLANS, isPremiumVendor } from "../utils/services.js";
import { SUBSCRIPTION_PERIOD_DAYS } from "./plans.js";

/**
 * Read model for the authenticated user's subscription state.
 * Derived exclusively from trusted database fields — never from requests.
 */
export function subscriptionInfo(user) {
  const plan = typeof user?.subscriptionPlan === "string" && user.subscriptionPlan
    ? user.subscriptionPlan
    : "free";
  const premium = isPremiumVendor(user);
  const rawExpires = user?.subscriptionExpiresAt ? new Date(user.subscriptionExpiresAt) : null;
  const expiresAt = rawExpires && !Number.isNaN(rawExpires.getTime()) ? rawExpires : null;
  const isPremiumPlan = PREMIUM_PLANS.includes(plan);

  let status;
  if (premium) status = "active";
  else if (isPremiumPlan && expiresAt) status = "expired";
  else status = "free";

  return {
    plan,
    status,
    premium,
    expiresAt: expiresAt ? expiresAt.toISOString() : null,
    // Free plan cap; premium plans are unlimited.
    maxActiveServices: premium ? null : 3,
    renewsAt: premium && expiresAt ? expiresAt.toISOString() : null,
  };
}

/** True when the user currently has a valid premium plan. */
export function hasActivePremium(user) {
  return isPremiumVendor(user);
}

/**
 * Writes subscription fields on the user record through the Better Auth
 * adapter (the established pattern — `role` etc. are input:false at the API
 * level, but adapter writes are the trusted server-side path).
 */
export async function updateUserSubscription(vendorId, update) {
  const adapter = await authAdapter();
  return adapter.update({
    model: "user",
    where: [{ field: "id", value: vendorId }],
    update,
  });
}

/** Activation helper used by verified webhook events only. */
export async function activateSubscription(vendorId, planId) {
  const expiresAt = new Date(Date.now() + SUBSCRIPTION_PERIOD_DAYS * 24 * 60 * 60 * 1000);
  await updateUserSubscription(vendorId, {
    subscriptionPlan: planId,
    subscriptionExpiresAt: expiresAt,
  });
  return expiresAt;
}

/** Downgrade helper used by verified webhook events only. */
export async function deactivateSubscription(vendorId) {
  await updateUserSubscription(vendorId, {
    subscriptionPlan: "free",
    subscriptionExpiresAt: null,
  });
}
