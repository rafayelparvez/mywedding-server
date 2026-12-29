import Stripe from "stripe";

import { env } from "../config/env.js";

/**
 * Lazily-created Stripe client. Returns null when STRIPE_SECRET_KEY is not
 * configured, so routes can answer with a controlled 503 (same pattern as
 * IMGBB_API_KEY) instead of failing at boot.
 */
let stripeClient = null;

export function isStripeConfigured() {
  return Boolean(env.STRIPE_SECRET_KEY);
}

export function getStripe() {
  if (!env.STRIPE_SECRET_KEY) return null;
  if (!stripeClient) stripeClient = new Stripe(env.STRIPE_SECRET_KEY);
  return stripeClient;
}

/**
 * Verifies a webhook signature and returns the parsed event.
 *
 * Signature verification is local cryptography (no Stripe API call), so a
 * throwaway client is enough when only the webhook secret is configured —
 * this keeps the endpoint testable without a real secret key.
 *
 * @param {Buffer|string} payload - The RAW request body (never parsed JSON)
 * @param {string} signature - The `stripe-signature` header value
 * @returns {object|null} The event, or null when STRIPE_WEBHOOK_SECRET is missing
 * @throws {Error} When the signature is invalid or the payload was tampered with
 */
export function constructWebhookEvent(payload, signature) {
  if (!env.STRIPE_WEBHOOK_SECRET) return null;
  const client = getStripe() ?? new Stripe("sk_test_dummy");
  return client.webhooks.constructEvent(payload, signature, env.STRIPE_WEBHOOK_SECRET);
}
