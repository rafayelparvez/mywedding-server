import "../helpers/setEnv.js";

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  isBoundedString,
  isNonEmptyString,
  isNonNegativeNumber,
  isPremiumVendor,
  isSafeImageReference,
  toObjectId,
  vendorNameFromUser,
} from "../../src/utils/services.js";

test("toObjectId accepts 24-hex ids and rejects everything else", () => {
  const valid = "65f1c0ffee65f1c0ffee65f1";
  assert.ok(toObjectId(valid) !== null);
  assert.equal(toObjectId("not-an-id"), null);
  assert.equal(toObjectId(""), null);
  assert.equal(toObjectId(null), null);
  assert.equal(toObjectId(123), null);
  assert.equal(toObjectId("65f1c0ffee65f1c0ffee65f"), null); // 23 chars
  assert.equal(toObjectId("zzf1c0ffee65f1c0ffee65f1"), null); // non-hex
});

test("string bounds helpers", () => {
  assert.equal(isNonEmptyString("  a  "), true);
  assert.equal(isNonEmptyString("   "), false);
  assert.equal(isNonEmptyString(7), false);
  assert.equal(isBoundedString("abc", 3), true);
  assert.equal(isBoundedString("abcd", 3), false);
  assert.equal(isBoundedString("  ", 3), false);
  // Raw length is bounded (stored untrimmed; Mongo validator counts raw chars).
  assert.equal(isBoundedString("  a  ", 3), false);
  assert.equal(isNonNegativeNumber(0), true);
  assert.equal(isNonNegativeNumber(-1), false);
  assert.equal(isNonNegativeNumber("5"), false);
  assert.equal(isNonNegativeNumber(NaN), false);
});

test("isSafeImageReference blocks executable payloads", () => {
  assert.equal(isSafeImageReference("https://example.com/a.png"), true);
  assert.equal(isSafeImageReference("http://example.com/a.png"), true);
  assert.equal(isSafeImageReference("/images/a.png"), true);
  assert.equal(isSafeImageReference("//evil.com/a.png"), false);
  assert.equal(isSafeImageReference("/\\evil.com/a.png"), false);
  assert.equal(isSafeImageReference("/images/\na.png"), false);
  assert.equal(isSafeImageReference("javascript:alert(1)"), false);
  assert.equal(isSafeImageReference("data:text/html,<script>"), false);
  assert.equal(isSafeImageReference("data:image/svg+xml;base64,PHN2Zz4="), false);
  assert.equal(isSafeImageReference("data:image/png;base64,iVBORw0KGgo="), true);
  assert.equal(isSafeImageReference(""), false);
  assert.equal(isSafeImageReference(null), false);
  assert.equal(isSafeImageReference("x".repeat(2_100_000)), false);
});

test("vendorNameFromUser never exposes the account email", () => {
  assert.equal(vendorNameFromUser({ name: " Alice ", email: "alice@example.test" }), "Alice");
  assert.equal(vendorNameFromUser({ name: "", email: "secret@example.test" }), "Vendor");
  assert.equal(vendorNameFromUser({ email: "secret@example.test" }), "Vendor");
  assert.equal(vendorNameFromUser(null), "Vendor");
});

test("isPremiumVendor requires a premium plan and a future expiry", () => {
  const now = Date.now();
  const future = new Date(now + 60_000);
  const past = new Date(now - 60_000);

  assert.equal(isPremiumVendor({ subscriptionPlan: "premium", subscriptionExpiresAt: future }), true);
  assert.equal(isPremiumVendor({ subscriptionPlan: "business", subscriptionExpiresAt: future }), true);
  assert.equal(isPremiumVendor({ subscriptionPlan: "premium", subscriptionExpiresAt: past }), false);
  // No expiry is NEVER premium — signup accepts subscriptionPlan as input, so
  // an expiry-less premium row must not bypass the paid cap.
  assert.equal(isPremiumVendor({ subscriptionPlan: "premium" }), false);
  assert.equal(isPremiumVendor({ subscriptionPlan: "premium", subscriptionExpiresAt: "garbage" }), false);
  assert.equal(isPremiumVendor({ subscriptionPlan: "premium", subscriptionExpiresAt: null }), false);
  assert.equal(isPremiumVendor({ subscriptionPlan: "free", subscriptionExpiresAt: future }), false);
  assert.equal(isPremiumVendor({}), false);
  assert.equal(isPremiumVendor(null), false);
});
