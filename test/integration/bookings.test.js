import "../helpers/setEnv.js";

import { ObjectId } from "mongodb";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { api } from "../helpers/api.js";
import { bootstrap } from "../helpers/bootstrap.js";

let ctx;
let vendor;
let vendor2;
let customer1;
let customer2;
let admin;
let tokens = {};
let serviceId; // approved + active, owned by `vendor`
let unapprovedId; // pending, owned by `vendor`
let inactiveId; // approved but inactive

before(async () => {
  ctx = await bootstrap();
  vendor = await ctx.createUser({ role: "vendor", name: "Book Vendor" });
  vendor2 = await ctx.createUser({ role: "vendor", name: "Other Vendor" });
  customer1 = await ctx.createUser({ role: "user", name: "Customer One" });
  customer2 = await ctx.createUser({ role: "user", name: "Customer Two" });
  admin = await ctx.createUser({ role: "admin", name: "Admin" });

  tokens.vendor = await ctx.signToken(vendor.id);
  tokens.vendor2 = await ctx.signToken(vendor2.id);
  tokens.customer1 = await ctx.signToken(customer1.id);
  tokens.customer2 = await ctx.signToken(customer2.id);
  tokens.admin = await ctx.signToken(admin.id);

  const now = new Date();
  const base = {
    category: "photography",
    description: "desc",
    price: 100,
    approved: true,
    status: "active",
    createdAt: now,
    images: [],
  };
  const s1 = await ctx.db.collection("services").insertOne({ ...base, _id: new ObjectId(), vendorId: vendor.id, serviceName: "Active Service" });
  serviceId = s1.insertedId.toString();
  const s2 = await ctx.db
    .collection("services")
    .insertOne({ ...base, _id: new ObjectId(), vendorId: vendor.id, approved: false, status: "pending", serviceName: "Pending Service" });
  unapprovedId = s2.insertedId.toString();
  const s3 = await ctx.db
    .collection("services")
    .insertOne({ ...base, _id: new ObjectId(), vendorId: vendor.id, status: "inactive", serviceName: "Inactive Service" });
  inactiveId = s3.insertedId.toString();
});

after(async () => {
  await ctx.close();
});

function bookingBody(overrides = {}) {
  return {
    serviceId,
    eventDate: "2027-06-15T10:00:00.000Z",
    eventLocation: "Karachi",
    message: "Please cover the full event",
    ...overrides,
  };
}

async function createBooking(token, overrides = {}) {
  return api(ctx.baseUrl, "/api/bookings", { method: "POST", token, body: bookingBody(overrides) });
}

test("creating a booking requires authentication", async () => {
  const res = await api(ctx.baseUrl, "/api/bookings", { method: "POST", body: bookingBody() });
  assert.equal(res.status, 401);
});

test("booking input validation returns 400 (never 500)", async () => {
  const cases = [
    {},
    { serviceId: "not-an-object-id" },
    { serviceId: "000000000000000000000000" }, // valid shape, unknown service
    { ...bookingBody(), eventDate: "" },
    { ...bookingBody(), eventDate: "not a date" },
    { ...bookingBody(), eventLocation: "x".repeat(301) },
    { ...bookingBody(), message: 42 },
    { ...bookingBody(), message: "x".repeat(3001) },
  ];
  for (const body of cases) {
    const res = await api(ctx.baseUrl, "/api/bookings", { method: "POST", token: tokens.customer1, body });
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 120));
    assert.equal(res.data.error.status, 400);
  }
});

test("only approved and active services can be booked", async () => {
  const pending = await createBooking(tokens.customer1, { serviceId: unapprovedId });
  assert.equal(pending.status, 400);
  assert.equal(pending.data.error.message, "Service must be approved and active to be booked");

  const inactive = await createBooking(tokens.customer1, { serviceId: inactiveId });
  assert.equal(inactive.status, 400);
});

test("vendors cannot book their own services; admins cannot book at all", async () => {
  const own = await createBooking(tokens.vendor, bookingBody());
  assert.equal(own.status, 400);
  assert.equal(own.data.error.message, "Vendors cannot book their own services");

  const asAdmin = await createBooking(tokens.admin, bookingBody());
  assert.equal(asAdmin.status, 403);
  assert.equal(asAdmin.data.error.message, "Admins cannot create customer bookings");
});

test("a customer can create a booking and sees it in their list", async () => {
  const res = await createBooking(tokens.customer1);
  assert.equal(res.status, 201);
  assert.equal(res.data.status, "pending");
  assert.equal(res.data.customerId, customer1.id);
  assert.equal(res.data.vendorId, vendor.id);
  assert.equal(res.data.serviceId, serviceId);

  const list = await api(ctx.baseUrl, "/api/bookings", { token: tokens.customer1 });
  assert.equal(list.status, 200);
  assert.ok(list.data.bookings.some((b) => b._id === res.data._id));
  assert.ok(list.data.bookings.every((b) => b.customerId === customer1.id));

  // Another customer's list does not contain it.
  const other = await api(ctx.baseUrl, "/api/bookings", { token: tokens.customer2 });
  assert.ok(!other.data.bookings.some((b) => b._id === res.data._id));
});

test("a duplicate pending booking is rejected with 409", async () => {
  const res = await createBooking(tokens.customer1);
  assert.equal(res.status, 409);
  assert.equal(res.data.error.status, 409);
  assert.match(res.data.error.message, /pending booking/i);
});

test("the list supports a validated status filter", async () => {
  const bad = await api(ctx.baseUrl, "/api/bookings?status=bogus", { token: tokens.customer1 });
  assert.equal(bad.status, 400);

  const badType = await api(ctx.baseUrl, "/api/bookings?status[]=pending", { token: tokens.customer1 });
  // Express 5's simple query parser treats `status[]` as an unknown parameter
  // and ignores it — it is never injected into the Mongo query, so the list
  // still contains only valid bookings.
  assert.equal(badType.status, 200);
  assert.ok(badType.data.bookings.every((b) => ["pending", "accepted", "rejected", "cancelled"].includes(b.status)));

  const ok = await api(ctx.baseUrl, "/api/bookings?status=pending", { token: tokens.customer1 });
  assert.equal(ok.status, 200);
  assert.ok(ok.data.bookings.length > 0);
  assert.ok(ok.data.bookings.every((b) => b.status === "pending"));
});

test("booking details are visible to the customer, owning vendor and admin only", async () => {
  const mine = await api(ctx.baseUrl, "/api/bookings", { token: tokens.customer1 });
  const bookingId = mine.data.bookings[0]._id;

  assert.equal((await api(ctx.baseUrl, `/api/bookings/${bookingId}`, { token: tokens.customer1 })).status, 200);
  assert.equal((await api(ctx.baseUrl, `/api/bookings/${bookingId}`, { token: tokens.vendor })).status, 200);
  assert.equal((await api(ctx.baseUrl, `/api/bookings/${bookingId}`, { token: tokens.admin })).status, 200);

  const stranger = await api(ctx.baseUrl, `/api/bookings/${bookingId}`, { token: tokens.customer2 });
  assert.equal(stranger.status, 403);
  assert.equal(stranger.data.error.message, "You do not have access to this booking");

  const foreignVendor = await api(ctx.baseUrl, `/api/bookings/${bookingId}`, { token: tokens.vendor2 });
  assert.equal(foreignVendor.status, 403);

  assert.equal((await api(ctx.baseUrl, "/api/bookings/not-an-id", { token: tokens.customer1 })).status, 404);
  assert.equal(
    (await api(ctx.baseUrl, "/api/bookings/000000000000000000000000", { token: tokens.customer1 })).status,
    404
  );
});

test("the owning vendor can accept a pending booking; transitions are guarded", async () => {
  const mine = await api(ctx.baseUrl, "/api/bookings", { token: tokens.customer1 });
  const booking = mine.data.bookings.find((b) => b.status === "pending");
  assert.ok(booking, "expected a pending booking");

  // A different vendor cannot act on it.
  const foreign = await api(ctx.baseUrl, `/api/bookings/${booking._id}/accept`, {
    method: "PATCH",
    token: tokens.vendor2,
  });
  assert.equal(foreign.status, 403);

  const accept = await api(ctx.baseUrl, `/api/bookings/${booking._id}/accept`, {
    method: "PATCH",
    token: tokens.vendor,
  });
  assert.equal(accept.status, 200);
  assert.equal(accept.data.status, "accepted");
  assert.ok(accept.data.respondedAt);

  // Only pending bookings can transition again.
  const again = await api(ctx.baseUrl, `/api/bookings/${booking._id}/accept`, {
    method: "PATCH",
    token: tokens.vendor,
  });
  assert.equal(again.status, 400);
  assert.equal(again.data.error.message, "Only pending requests can be accepted or rejected");

  // The customer cannot cancel an accepted booking.
  const cancel = await api(ctx.baseUrl, `/api/bookings/${booking._id}/cancel`, {
    method: "PATCH",
    token: tokens.customer1,
  });
  assert.equal(cancel.status, 400);
  assert.equal(cancel.data.error.message, "Only pending bookings can be cancelled");
});

test("customers can cancel their own pending booking", async () => {
  const created = await createBooking(tokens.customer2);
  assert.equal(created.status, 201);

  // A stranger cannot cancel it.
  const stranger = await api(ctx.baseUrl, `/api/bookings/${created.data._id}/cancel`, {
    method: "PATCH",
    token: tokens.customer1,
  });
  assert.equal(stranger.status, 403);

  const cancelled = await api(ctx.baseUrl, `/api/bookings/${created.data._id}/cancel`, {
    method: "PATCH",
    token: tokens.customer2,
  });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.status, "cancelled");

  // Cancelling twice is refused (not pending anymore).
  const again = await api(ctx.baseUrl, `/api/bookings/${created.data._id}/cancel`, {
    method: "PATCH",
    token: tokens.customer2,
  });
  assert.equal(again.status, 400);
});

test("after cancellation the customer can request the same service again", async () => {
  // customer2's booking for `serviceId` was cancelled above — a new pending
  // request must now be allowed (the unique index only guards pending rows).
  const res = await createBooking(tokens.customer2);
  assert.equal(res.status, 201);
  assert.equal(res.data.status, "pending");
});

test("vendor booking list defaults to pending and supports validated filters", async () => {
  const customerRole = await api(ctx.baseUrl, "/api/bookings/vendor", { token: tokens.customer1 });
  assert.equal(customerRole.status, 403);

  const pendingList = await api(ctx.baseUrl, "/api/bookings/vendor", { token: tokens.vendor });
  assert.equal(pendingList.status, 200);
  assert.ok(pendingList.data.bookings.every((b) => b.status === "pending"));

  const all = await api(ctx.baseUrl, "/api/bookings/vendor?status=all", { token: tokens.vendor });
  assert.equal(all.status, 200);
  assert.ok(all.data.bookings.some((b) => b.status === "accepted"));
  assert.ok(all.data.bookings.some((b) => b.status === "pending"));

  const accepted = await api(ctx.baseUrl, "/api/bookings/vendor?status=accepted", { token: tokens.vendor });
  assert.ok(accepted.data.bookings.every((b) => b.status === "accepted"));

  const bad = await api(ctx.baseUrl, "/api/bookings/vendor?status=bogus", { token: tokens.vendor });
  assert.equal(bad.status, 400);

  // Another vendor sees only their own bookings.
  const foreign = await api(ctx.baseUrl, "/api/bookings/vendor?status=all", { token: tokens.vendor2 });
  assert.ok(foreign.data.bookings.every((b) => b.vendorId === vendor2.id));
});

test("legacy capitalized statuses are matched by the status filter", async () => {
  // Simulate a pre-validator row: temporarily disable validation, insert a
  // capitalized status, then restore strict validation.
  await ctx.db.command({ collMod: "bookings", validationLevel: "off" });
  try {
    await ctx.db.collection("bookings").insertOne({
      serviceId: new ObjectId(),
      vendorId: vendor2.id,
      customerId: customer1.id,
      eventDate: new Date("2027-01-01T00:00:00.000Z"),
      eventLocation: "",
      message: "",
      status: "Pending",
      createdAt: new Date("2020-01-01T00:00:00.000Z"),
    });
  } finally {
    await ctx.db.command({ collMod: "bookings", validationLevel: "strict" });
  }

  const filtered = await api(ctx.baseUrl, "/api/bookings?status=pending", { token: tokens.customer1 });
  assert.equal(filtered.status, 200);
  assert.ok(
    filtered.data.bookings.some((b) => b.status === "Pending"),
    "legacy capitalized row must be matched by ?status=pending"
  );

  const vendorAll = await api(ctx.baseUrl, "/api/bookings/vendor?status=all", { token: tokens.vendor2 });
  assert.ok(vendorAll.data.bookings.some((b) => b.status === "Pending"));
});

test("the owning vendor can reject a pending booking; transitions are guarded", async () => {
  // Fresh pending booking (the earlier one was accepted above).
  const created = await createBooking(tokens.customer1);
  assert.equal(created.status, 201);
  const id = created.data._id;

  // Anonymous, foreign and malformed-id attempts never reach the transition.
  assert.equal(
    (await api(ctx.baseUrl, `/api/bookings/${id}/reject`, { method: "PATCH" })).status,
    401
  );
  const foreign = await api(ctx.baseUrl, `/api/bookings/${id}/reject`, {
    method: "PATCH",
    token: tokens.vendor2,
  });
  assert.equal(foreign.status, 403);
  const malformed = await api(ctx.baseUrl, "/api/bookings/not-an-id/reject", {
    method: "PATCH",
    token: tokens.vendor,
  });
  assert.equal(malformed.status, 404);
  const unknown = await api(ctx.baseUrl, "/api/bookings/000000000000000000000000/reject", {
    method: "PATCH",
    token: tokens.vendor,
  });
  assert.equal(unknown.status, 404);

  const reject = await api(ctx.baseUrl, `/api/bookings/${id}/reject`, {
    method: "PATCH",
    token: tokens.vendor,
  });
  assert.equal(reject.status, 200);
  assert.equal(reject.data.status, "rejected");
  assert.ok(reject.data.respondedAt);

  // A rejected booking cannot be re-decided nor cancelled by the customer.
  const again = await api(ctx.baseUrl, `/api/bookings/${id}/reject`, {
    method: "PATCH",
    token: tokens.vendor,
  });
  assert.equal(again.status, 400);
  assert.equal(again.data.error.message, "Only pending requests can be accepted or rejected");

  const cancel = await api(ctx.baseUrl, `/api/bookings/${id}/cancel`, {
    method: "PATCH",
    token: tokens.customer1,
  });
  assert.equal(cancel.status, 400);

  // It appears in the vendor's rejected view, not in the default pending view.
  const rejectedList = await api(ctx.baseUrl, "/api/bookings/vendor?status=rejected", {
    token: tokens.vendor,
  });
  assert.ok(rejectedList.data.bookings.some((b) => b._id === id));
  const pendingList = await api(ctx.baseUrl, "/api/bookings/vendor", { token: tokens.vendor });
  assert.ok(!pendingList.data.bookings.some((b) => b._id === id));
});
