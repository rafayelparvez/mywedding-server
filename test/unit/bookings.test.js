import "../helpers/setEnv.js";

import { test } from "node:test";
import assert from "node:assert/strict";

import { BOOKING_STATUSES, isBookingStatus, statusFilter } from "../../src/utils/bookings.js";

test("canonical booking statuses match the validator", () => {
  assert.deepEqual([...BOOKING_STATUSES].sort(), ["accepted", "cancelled", "pending", "rejected"]);
});

test("isBookingStatus is case-insensitive (legacy capitalized rows)", () => {
  assert.equal(isBookingStatus("pending", "pending"), true);
  assert.equal(isBookingStatus("Pending", "pending"), true);
  assert.equal(isBookingStatus("PENDING", "pending"), true);
  assert.equal(isBookingStatus("accepted", "pending"), false);
  assert.equal(isBookingStatus(undefined, "pending"), false);
  assert.equal(isBookingStatus(7, "pending"), false);
});

test("statusFilter matches lowercase and legacy capitalized values", () => {
  assert.deepEqual(statusFilter("pending"), { $in: ["pending", "Pending"] });
  assert.deepEqual(statusFilter("accepted"), { $in: ["accepted", "Accepted"] });
  assert.deepEqual(statusFilter("cancelled"), { $in: ["cancelled", "Cancelled"] });
});
