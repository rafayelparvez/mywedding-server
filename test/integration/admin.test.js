import "../helpers/setEnv.js";

import { ObjectId } from "mongodb";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { api } from "../helpers/api.js";
import { bootstrap } from "../helpers/bootstrap.js";

let ctx;
let admin;
let vendor;
let vendor2;
let customer1;
let customer2;
let tokens = {};
let activeServiceId;
let pendingServiceId;

before(async () => {
  ctx = await bootstrap();
  admin = await ctx.createUser({ role: "admin", name: "Admin User" });
  vendor = await ctx.createUser({ role: "vendor", name: "Dash Vendor" });
  vendor2 = await ctx.createUser({ role: "vendor", name: "Second Vendor" });
  customer1 = await ctx.createUser({ role: "user", name: "Dash Customer One" });
  customer2 = await ctx.createUser({ role: "user", name: "Dash Customer Two" });

  tokens.admin = await ctx.signToken(admin.id);
  tokens.vendor = await ctx.signToken(vendor.id);
  tokens.vendor2 = await ctx.signToken(vendor2.id);
  tokens.customer1 = await ctx.signToken(customer1.id);
  tokens.customer2 = await ctx.signToken(customer2.id);

  const now = new Date();
  const svc = ctx.db.collection("services");
  const a = await svc.insertOne({
    _id: new ObjectId(),
    vendorId: vendor.id,
    serviceName: "Active Wedding Photography",
    category: "photography",
    description: "desc",
    price: 1000,
    approved: true,
    status: "active",
    createdAt: now,
    images: [],
  });
  activeServiceId = a.insertedId;
  const p = await svc.insertOne({
    _id: new ObjectId(),
    vendorId: vendor.id,
    serviceName: "Pending Wedding Photography",
    category: "photography",
    description: "desc",
    price: 500,
    approved: false,
    status: "pending",
    createdAt: now,
    images: [],
  });
  pendingServiceId = p.insertedId;

  // customer1: one pending + one accepted booking; customer2: one pending + one cancelled.
  const bk = ctx.db.collection("bookings");
  const booking = (customerId, status, createdAt) => ({
    serviceId: activeServiceId,
    vendorId: vendor.id,
    customerId,
    eventDate: new Date("2027-08-01T00:00:00.000Z"),
    eventLocation: "Karachi",
    message: "",
    status,
    createdAt,
  });
  await bk.insertMany([
    booking(customer1.id, "pending", new Date("2026-12-01T00:00:00.000Z")),
    booking(customer1.id, "accepted", new Date("2026-12-02T00:00:00.000Z")),
    booking(customer2.id, "pending", new Date("2026-12-03T00:00:00.000Z")),
    booking(customer2.id, "cancelled", new Date("2026-12-04T00:00:00.000Z")),
  ]);

  // Transactions for the admin money view.
  await ctx.db.collection("transactions").insertMany([
    {
      vendorId: vendor.id,
      plan: "premium",
      amount: 2900,
      currency: "USD",
      stripeSessionId: "cs_dash_1",
      stripeSubscriptionId: "sub_dash_1",
      status: "succeeded",
      createdAt: new Date("2026-11-01T00:00:00.000Z"),
    },
    {
      vendorId: vendor.id,
      plan: "business",
      amount: 7900,
      currency: "USD",
      stripeSessionId: "cs_dash_2",
      status: "pending",
      createdAt: new Date("2026-11-02T00:00:00.000Z"),
    },
    {
      vendorId: vendor2.id,
      plan: "premium",
      amount: 2900,
      currency: "USD",
      stripeSessionId: "cs_dash_3",
      status: "failed",
      createdAt: new Date("2026-11-03T00:00:00.000Z"),
    },
  ]);
});

after(async () => {
  await ctx.close();
});

// ---------------------------------------------------------------- dashboards

test("customer dashboard requires auth and reports real booking stats", async () => {
  const anon = await api(ctx.baseUrl, "/api/dashboard/customer");
  assert.equal(anon.status, 401);

  const res = await api(ctx.baseUrl, "/api/dashboard/customer", { token: tokens.customer1 });
  assert.equal(res.status, 200);
  assert.equal(res.data.stats.totalBookings, 2);
  assert.equal(res.data.stats.pendingBookings, 1);
  assert.equal(res.data.stats.acceptedBookings, 1);
  assert.equal(res.data.stats.rejectedBookings, 0);
  assert.equal(res.data.stats.cancelledBookings, 0);
  assert.equal(res.data.recentBookings.length, 2);
  assert.ok(res.data.recentBookings.every((b) => b.customerId === customer1.id));

  const other = await api(ctx.baseUrl, "/api/dashboard/customer", { token: tokens.customer2 });
  assert.equal(other.data.stats.totalBookings, 2);
  assert.equal(other.data.stats.cancelledBookings, 1);
  assert.ok(other.data.recentBookings.every((b) => b.customerId === customer2.id));
});

test("vendor dashboard requires the vendor role and reports real stats", async () => {
  const asCustomer = await api(ctx.baseUrl, "/api/dashboard/vendor", { token: tokens.customer1 });
  assert.equal(asCustomer.status, 403);
  assert.equal(asCustomer.data.error.message, 'Role "vendor" is required');

  const anon = await api(ctx.baseUrl, "/api/dashboard/vendor");
  assert.equal(anon.status, 401);

  const res = await api(ctx.baseUrl, "/api/dashboard/vendor", { token: tokens.vendor });
  assert.equal(res.status, 200);
  assert.equal(res.data.stats.totalServices, 2);
  assert.equal(res.data.stats.activeServices, 1);
  assert.equal(res.data.stats.pendingApprovalServices, 1);
  assert.equal(res.data.stats.totalBookings, 4);
  assert.equal(res.data.stats.pendingBookings, 2);
  assert.equal(res.data.stats.acceptedBookings, 1);
  assert.equal(res.data.stats.cancelledBookings, 1);
  assert.equal(res.data.subscription.plan, "free");
  assert.equal(res.data.subscription.premium, false);
  assert.equal(res.data.subscription.maxActiveServices, 3);
  assert.ok(res.data.recentBookings.every((b) => b.vendorId === vendor.id));
});

test("admin dashboard requires admin and reports platform-wide stats", async () => {
  for (const token of [tokens.customer1, tokens.vendor]) {
    const res = await api(ctx.baseUrl, "/api/dashboard/admin", { token });
    assert.equal(res.status, 403);
    assert.equal(res.data.error.message, 'Role "admin" is required');
  }

  const anon = await api(ctx.baseUrl, "/api/dashboard/admin");
  assert.equal(anon.status, 401);

  const res = await api(ctx.baseUrl, "/api/dashboard/admin", { token: tokens.admin });
  assert.equal(res.status, 200);
  const stats = res.data.stats;

  // Numbers must match the database exactly (real data, nothing hardcoded).
  const dbUsers = await ctx.db.collection("user").countDocuments({});
  const dbServices = await ctx.db.collection("services").countDocuments({});
  const dbBookings = await ctx.db.collection("bookings").countDocuments({});
  assert.equal(stats.totalUsers, dbUsers);
  assert.equal(stats.totalServices, dbServices);
  assert.equal(stats.totalBookings, dbBookings);
  assert.equal(stats.totalVendors, 2);
  assert.equal(stats.totalCustomers, 2);
  assert.equal(stats.pendingServiceApprovals, 1);
  assert.equal(stats.activeServices, 1);
  assert.equal(stats.pendingBookings, 2);
  assert.equal(stats.acceptedBookings, 1);
  assert.equal(stats.cancelledBookings, 1);
  assert.equal(stats.totalTransactions, 3);
  assert.deepEqual(stats.transactionStats, { pending: 1, succeeded: 1, failed: 1, refunded: 0 });
  assert.equal(stats.succeededTransactionAmount, 2900);
  assert.equal(stats.currency, "USD");

  for (const key of ["users", "services", "bookings", "transactions"]) {
    assert.ok(Array.isArray(res.data.recent[key]), `recent.${key} must be an array`);
    assert.ok(res.data.recent[key].length <= 5, `recent.${key} capped at 5`);
  }
});

// ---------------------------------------------------------------- admin transactions

test("admin transaction listing requires admin and validates filters", async () => {
  for (const token of [tokens.customer1, tokens.vendor]) {
    const res = await api(ctx.baseUrl, "/api/admin/transactions", { token });
    assert.equal(res.status, 403);
  }

  const list = await api(ctx.baseUrl, "/api/admin/transactions", { token: tokens.admin });
  assert.equal(list.status, 200);
  assert.equal(list.data.total, 3);
  assert.equal(list.data.transactions.length, 3);

  // Rows are enriched with vendor identity (id/name/email only).
  const enriched = list.data.transactions.find((t) => t.stripeSessionId === "cs_dash_1");
  assert.ok(enriched.vendor, "vendor enrichment missing");
  assert.equal(enriched.vendor.id, vendor.id);
  assert.equal(enriched.vendor.email, vendor.email);
  assert.equal(enriched.vendor.name, "Dash Vendor");
  // No auth material may leak.
  assert.equal(enriched.vendor.password, undefined);
  assert.equal(enriched.user, undefined);

  const failed = await api(ctx.baseUrl, "/api/admin/transactions?status=failed", { token: tokens.admin });
  assert.equal(failed.data.total, 1);
  assert.equal(failed.data.transactions[0].stripeSessionId, "cs_dash_3");

  const byVendor = await api(ctx.baseUrl, `/api/admin/transactions?vendorId=${vendor2.id}`, {
    token: tokens.admin,
  });
  assert.equal(byVendor.data.total, 1);
  assert.ok(byVendor.data.transactions.every((t) => t.vendorId === vendor2.id));

  const paged = await api(ctx.baseUrl, "/api/admin/transactions?limit=1&offset=1&sortBy=amount&sortOrder=asc", {
    token: tokens.admin,
  });
  assert.equal(paged.data.transactions.length, 1);
  assert.equal(paged.data.total, 3);

  for (const query of ["status=bogus", "limit=0", "limit=101", "offset=-1", "sortBy=id", "sortOrder=up"]) {
    const res = await api(ctx.baseUrl, `/api/admin/transactions?${query}`, { token: tokens.admin });
    assert.equal(res.status, 400, query);
  }
});

// ---------------------------------------------------------------- admin users

test("admin user listing requires admin and validates filters", async () => {
  for (const token of [tokens.customer1, tokens.vendor]) {
    const res = await api(ctx.baseUrl, "/api/admin/users", { token });
    assert.equal(res.status, 403);
  }

  const list = await api(ctx.baseUrl, "/api/admin/users", { token: tokens.admin });
  assert.equal(list.status, 200);
  assert.equal(list.data.total, 5);
  assert.equal(list.data.users.length, 5);
  // Auth material must never be exposed.
  for (const user of list.data.users) {
    assert.equal(user.password, undefined);
    assert.equal(user.hashedPassword, undefined);
    assert.equal(user._id, undefined, "raw _id should not leak (adapter maps to id)");
    assert.ok(user.id);
  }

  const vendorsOnly = await api(ctx.baseUrl, "/api/admin/users?role=vendor", { token: tokens.admin });
  assert.equal(vendorsOnly.data.total, 2);
  assert.ok(vendorsOnly.data.users.every((u) => u.role === "vendor"));

  const search = await api(ctx.baseUrl, "/api/admin/users?search=Dash+Customer", { token: tokens.admin });
  assert.equal(search.data.total, 2);

  for (const query of ["role=bogus", "limit=0", "offset=-1", "sortBy=password", "sortOrder=up"]) {
    const res = await api(ctx.baseUrl, `/api/admin/users?${query}`, { token: tokens.admin });
    assert.equal(res.status, 400, query);
  }
});

test("admin user detail, block and unblock", async () => {
  const detail = await api(ctx.baseUrl, `/api/admin/users/${customer1.id}`, { token: tokens.admin });
  assert.equal(detail.status, 200);
  assert.equal(detail.data.id, customer1.id);

  const unknown = await api(ctx.baseUrl, "/api/admin/users/000000000000000000000000", { token: tokens.admin });
  assert.equal(unknown.status, 404);

  const malformed = await api(ctx.baseUrl, "/api/admin/users/not-a-valid-id", { token: tokens.admin });
  assert.equal(malformed.status, 404);

  const blocked = await api(ctx.baseUrl, `/api/admin/users/${customer1.id}/block`, {
    method: "POST",
    token: tokens.admin,
  });
  assert.equal(blocked.status, 200);
  assert.equal(blocked.data.isBlocked, true);

  // The blocked user's existing token is now rejected.
  const rejected = await api(ctx.baseUrl, "/api/me", { token: tokens.customer1 });
  assert.equal(rejected.status, 401);
  assert.equal(rejected.data.error.message, "User account is blocked");

  const unblocked = await api(ctx.baseUrl, `/api/admin/users/${customer1.id}/unblock`, {
    method: "POST",
    token: tokens.admin,
  });
  assert.equal(unblocked.data.isBlocked, false);

  const restored = await api(ctx.baseUrl, "/api/me", { token: tokens.customer1 });
  assert.equal(restored.status, 200);
});

test("admin role updates are validated and cannot be self-applied", async () => {
  // Self-lockout prevention.
  const self = await api(ctx.baseUrl, `/api/admin/users/${admin.id}`, {
    method: "PATCH",
    token: tokens.admin,
    body: { role: "user" },
  });
  assert.equal(self.status, 403);
  assert.equal(self.data.error.message, "You cannot change your own role");

  // Only the role field may be updated.
  const extra = await api(ctx.baseUrl, `/api/admin/users/${customer2.id}`, {
    method: "PATCH",
    token: tokens.admin,
    body: { role: "vendor", isBlocked: true },
  });
  assert.equal(extra.status, 400);

  const empty = await api(ctx.baseUrl, `/api/admin/users/${customer2.id}`, {
    method: "PATCH",
    token: tokens.admin,
    body: {},
  });
  assert.equal(empty.status, 400);

  const badRole = await api(ctx.baseUrl, `/api/admin/users/${customer2.id}`, {
    method: "PATCH",
    token: tokens.admin,
    body: { role: "superuser" },
  });
  assert.equal(badRole.status, 400);

  const unknown = await api(ctx.baseUrl, "/api/admin/users/000000000000000000000000", {
    method: "PATCH",
    token: tokens.admin,
    body: { role: "vendor" },
  });
  assert.equal(unknown.status, 404);

  // Promotion works and takes effect for subsequent requests.
  const promote = await api(ctx.baseUrl, `/api/admin/users/${customer2.id}`, {
    method: "PATCH",
    token: tokens.admin,
    body: { role: "vendor" },
  });
  assert.equal(promote.status, 200);
  assert.equal(promote.data.role, "vendor");

  const asVendor = await api(ctx.baseUrl, "/api/vendor/services", { token: tokens.customer2 });
  assert.equal(asVendor.status, 200); // role change is live (read from DB per request)

  // Demote back so later tests see the original role.
  const demote = await api(ctx.baseUrl, `/api/admin/users/${customer2.id}`, {
    method: "PATCH",
    token: tokens.admin,
    body: { role: "user" },
  });
  assert.equal(demote.data.role, "user");
});

// ---------------------------------------------------------------- admin service moderation

test("admin service moderation: approve, status change and delete", async () => {
  const list = await api(ctx.baseUrl, "/api/admin/services", { token: tokens.admin });
  assert.equal(list.status, 200);
  assert.equal(list.data.total, 2);

  // Activating an unapproved service is refused.
  const early = await api(ctx.baseUrl, `/api/admin/services/${pendingServiceId}/status`, {
    method: "PATCH",
    token: tokens.admin,
    body: { status: "active" },
  });
  assert.equal(early.status, 403);

  const approve = await api(ctx.baseUrl, `/api/admin/services/${pendingServiceId}/approve`, {
    method: "POST",
    token: tokens.admin,
  });
  assert.equal(approve.status, 200);
  assert.equal(approve.data.approved, true);

  // Now the admin can activate it (1 active < cap of 3 for the free vendor).
  const activate = await api(ctx.baseUrl, `/api/admin/services/${pendingServiceId}/status`, {
    method: "PATCH",
    token: tokens.admin,
    body: { status: "active" },
  });
  assert.equal(activate.status, 200);
  assert.equal(activate.data.status, "active");

  const deactivate = await api(ctx.baseUrl, `/api/admin/services/${pendingServiceId}/status`, {
    method: "PATCH",
    token: tokens.admin,
    body: { status: "inactive" },
  });
  assert.equal(deactivate.data.status, "inactive");

  const badStatus = await api(ctx.baseUrl, `/api/admin/services/${pendingServiceId}/status`, {
    method: "PATCH",
    token: tokens.admin,
    body: { status: "published" },
  });
  assert.equal(badStatus.status, 400);

  const deleteRes = await api(ctx.baseUrl, `/api/admin/services/${pendingServiceId}`, {
    method: "DELETE",
    token: tokens.admin,
  });
  assert.equal(deleteRes.status, 200);

  const gone = await ctx.db.collection("services").findOne({ _id: pendingServiceId });
  assert.equal(gone, null);

  // The active service (booked by customers) is untouched.
  const stillThere = await ctx.db.collection("services").findOne({ _id: activeServiceId });
  assert.ok(stillThere);
});

test("admin service rejection flips approval and gates publishing", async () => {
  const created = await ctx.db.collection("services").insertOne({
    _id: new ObjectId(),
    vendorId: vendor.id,
    serviceName: "Rejectable Wedding Service",
    category: "photography",
    description: "desc",
    price: 700,
    approved: false,
    status: "pending",
    createdAt: new Date(),
    images: [],
  });
  const id = created.insertedId;

  const asCustomer = await api(ctx.baseUrl, `/api/admin/services/${id}/reject`, {
    method: "POST",
    token: tokens.customer1,
  });
  assert.equal(asCustomer.status, 403);

  const unknown = await api(ctx.baseUrl, "/api/admin/services/000000000000000000000000/reject", {
    method: "POST",
    token: tokens.admin,
  });
  assert.equal(unknown.status, 404);

  const rejected = await api(ctx.baseUrl, `/api/admin/services/${id}/reject`, {
    method: "POST",
    token: tokens.admin,
  });
  assert.equal(rejected.status, 200);
  assert.equal(rejected.data.approved, false);

  // A rejected (unapproved) service can never be published by its vendor.
  const publish = await api(ctx.baseUrl, `/api/services/${id}/publish`, {
    method: "POST",
    token: tokens.vendor,
  });
  assert.equal(publish.status, 403);
  assert.equal(publish.data.error.message, "Admin approval is required before publishing");

  // Re-approval restores the publish flow.
  const approve = await api(ctx.baseUrl, `/api/admin/services/${id}/approve`, {
    method: "POST",
    token: tokens.admin,
  });
  assert.equal(approve.status, 200);
  assert.equal(approve.data.approved, true);
});
