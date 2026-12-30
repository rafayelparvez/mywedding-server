import "../helpers/setEnv.js";

import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { api } from "../helpers/api.js";
import { bootstrap } from "../helpers/bootstrap.js";

let ctx;
let vendor;
let vendor2;
let customer;
let admin;
let blockedVendor;
let tokens = {};

const SERVICE_TEXT_LIMITS = { serviceName: 200, category: 100, description: 5000, location: 200 };

before(async () => {
  ctx = await bootstrap();
  vendor = await ctx.createUser({ role: "vendor", name: "Vendor One" });
  vendor2 = await ctx.createUser({ role: "vendor", name: "Vendor Two" });
  customer = await ctx.createUser({ role: "user", name: "Customer" });
  admin = await ctx.createUser({ role: "admin", name: "Admin" });
  blockedVendor = await ctx.createUser({ role: "vendor", isBlocked: true });

  tokens.vendor = await ctx.signToken(vendor.id);
  tokens.vendor2 = await ctx.signToken(vendor2.id);
  tokens.customer = await ctx.signToken(customer.id);
  tokens.admin = await ctx.signToken(admin.id);
  tokens.blocked = await ctx.signToken(blockedVendor.id);
});

after(async () => {
  await ctx.close();
});

let uniqueCounter = 0;
function uniqueName() {
  uniqueCounter += 1;
  return `Unique Service ${uniqueCounter} ${Date.now()}`;
}

async function createService(token, overrides = {}) {
  const body = {
    serviceName: overrides.serviceName ?? `Service ${Date.now()}-${Math.random()}`,
    category: "photography",
    description: "Full day wedding coverage",
    price: 1000,
    ...overrides,
  };
  return api(ctx.baseUrl, "/api/services", { method: "POST", token, body });
}

async function approve(serviceId) {
  const res = await api(ctx.baseUrl, `/api/admin/services/${serviceId}/approve`, {
    method: "POST",
    token: tokens.admin,
  });
  assert.equal(res.status, 200, `approve ${serviceId}`);
  return res.data;
}

test("service writes require authentication", async () => {
  const res = await api(ctx.baseUrl, "/api/services", {
    method: "POST",
    body: { serviceName: "x", category: "c", description: "d", price: 1 },
  });
  assert.equal(res.status, 401);
  assert.deepEqual(res.data, { error: { status: 401, message: "Unauthorized" } });
});

test("customers cannot use vendor routes", async () => {
  const create = await createService(tokens.customer);
  assert.equal(create.status, 403);
  assert.equal(create.data.error.message, 'Role "vendor" is required');

  const list = await api(ctx.baseUrl, "/api/vendor/services", { token: tokens.customer });
  assert.equal(list.status, 403);

  const publish = await api(ctx.baseUrl, "/api/services/000000000000000000000000/publish", {
    method: "POST",
    token: tokens.customer,
  });
  assert.equal(publish.status, 403);
});

test("blocked users are rejected with 401", async () => {
  const res = await createService(tokens.blocked);
  assert.equal(res.status, 401);
  assert.equal(res.data.error.message, "User account is blocked");
});

test("invalid service fields return 400 (never 500)", async () => {
  const cases = [
    {}, // missing everything
    { serviceName: "x" }, // missing category/description/price
    { serviceName: "x".repeat(SERVICE_TEXT_LIMITS.serviceName + 1), category: "c", description: "d", price: 1 },
    { serviceName: "x", category: "c", description: "d", price: -1 },
    { serviceName: "x", category: "c", description: "d", price: "1000" },
    { serviceName: "x", category: "c", description: "d", price: 1, location: "y".repeat(SERVICE_TEXT_LIMITS.location + 1) },
    { serviceName: "x", category: "c", description: "d", price: 1, images: ["javascript:alert(1)"] },
    { serviceName: "x", category: "c", description: "d", price: 1, images: Array(11).fill("https://cdn.example/x.png") },
  ];
  for (const body of cases) {
    const res = await api(ctx.baseUrl, "/api/services", { method: "POST", token: tokens.vendor, body });
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 120));
    assert.equal(res.data.error.status, 400);
  }
});

test("creating a service yields a pending, unapproved record invisible to the public", async () => {
  const name = uniqueName();
  const res = await createService(tokens.vendor, { serviceName: name, price: 1500, location: "Lahore" });
  assert.equal(res.status, 201);
  assert.equal(res.data.approved, false);
  assert.equal(res.data.status, "pending");
  assert.equal(res.data.vendorId, vendor.id);
  assert.equal(res.data.serviceName, name);

  // Not in the public list (not approved/active yet).
  const list = await api(ctx.baseUrl, `/api/services?search=${encodeURIComponent(name)}`);
  assert.equal(list.status, 200);
  assert.equal(list.data.total, 0);

  // Public detail hides it too.
  const detail = await api(ctx.baseUrl, `/api/services/${res.data._id}`);
  assert.equal(detail.status, 404);
});

test("vendors only see their own services", async () => {
  await createService(tokens.vendor2, { serviceName: uniqueName() });

  const mine = await api(ctx.baseUrl, "/api/vendor/services", { token: tokens.vendor });
  assert.equal(mine.status, 200);
  assert.ok(mine.data.services.length > 0);
  assert.ok(mine.data.services.every((s) => s.vendorId === vendor.id));

  const theirs = await api(ctx.baseUrl, "/api/vendor/services", { token: tokens.vendor2 });
  assert.ok(theirs.data.services.every((s) => s.vendorId === vendor2.id));
});

test("admin service list requires admin and validates filters", async () => {
  const forbidden = await api(ctx.baseUrl, "/api/admin/services", { token: tokens.vendor });
  assert.equal(forbidden.status, 403);

  const list = await api(ctx.baseUrl, "/api/admin/services?approved=false", { token: tokens.admin });
  assert.equal(list.status, 200);
  assert.ok(list.data.services.every((s) => s.approved !== true));
  assert.ok(list.data.total >= list.data.services.length);

  for (const query of ["status=bogus", "approved=maybe", "sortBy=vendorId", "limit=0", "offset=-1"]) {
    const res = await api(ctx.baseUrl, `/api/admin/services?${query}`, { token: tokens.admin });
    assert.equal(res.status, 400, query);
  }
});

test("publishing requires admin approval first", async () => {
  const created = await createService(tokens.vendor, { serviceName: uniqueName() });
  assert.equal(created.status, 201);

  const res = await api(ctx.baseUrl, `/api/services/${created.data._id}/publish`, {
    method: "POST",
    token: tokens.vendor,
  });
  assert.equal(res.status, 403);
  assert.equal(res.data.error.message, "Admin approval is required before publishing");

  // Still not active.
  const list = await api(ctx.baseUrl, "/api/vendor/services", { token: tokens.vendor });
  const stored = list.data.services.find((s) => s._id === created.data._id);
  assert.equal(stored.status, "pending");
});

test("admin approval enables the vendor to publish, making the service public", async () => {
  const created = await createService(tokens.vendor, { serviceName: uniqueName() });
  const id = created.data._id;

  const published = await api(ctx.baseUrl, `/api/services/${id}/publish`, {
    method: "POST",
    token: tokens.vendor,
  });
  assert.equal(published.status, 403); // not approved yet

  await approve(id);

  const ok = await api(ctx.baseUrl, `/api/services/${id}/publish`, { method: "POST", token: tokens.vendor });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.status, "active");

  const detail = await api(ctx.baseUrl, `/api/services/${id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.data.status, "active");
});

test("PATCH guards: protected fields, ownership and malformed ids", async () => {
  const created = await createService(tokens.vendor, { serviceName: uniqueName() });
  const id = created.data._id;

  // Protected/read-only fields are rejected.
  for (const body of [{ status: "active" }, { approved: true }, { vendorId: "x" }, { createdAt: new Date().toISOString() }, {}]) {
    const res = await api(ctx.baseUrl, `/api/services/${id}`, { method: "PATCH", token: tokens.vendor, body });
    assert.equal(res.status, 400, JSON.stringify(body));
  }

  // Another vendor gets 404 (no ownership leak), even for a valid id.
  const other = await api(ctx.baseUrl, `/api/services/${id}`, {
    method: "PATCH",
    token: tokens.vendor2,
    body: { price: 5 },
  });
  assert.equal(other.status, 404);

  // Malformed id → 404, not 500.
  const malformed = await api(ctx.baseUrl, "/api/services/not-an-id", {
    method: "PATCH",
    token: tokens.vendor,
    body: { price: 5 },
  });
  assert.equal(malformed.status, 404);

  // Valid update.
  const ok = await api(ctx.baseUrl, `/api/services/${id}`, {
    method: "PATCH",
    token: tokens.vendor,
    body: { price: 2500, location: "Karachi" },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.price, 2500);
  assert.equal(ok.data.location, "Karachi");
});

test("free vendors are capped at 3 active services (vendor and admin paths)", async () => {
  // vendor already has active services from earlier tests — bring them to 3.
  const list = await api(ctx.baseUrl, "/api/vendor/services", { token: tokens.vendor });
  const active = list.data.services.filter((s) => s.status === "active");
  let activeCount = active.length;

  while (activeCount < 3) {
    const created = await createService(tokens.vendor, { serviceName: uniqueName() });
    assert.equal(created.status, 201);
    await approve(created.data._id);
    const published = await api(ctx.baseUrl, `/api/services/${created.data._id}/publish`, {
      method: "POST",
      token: tokens.vendor,
    });
    assert.equal(published.status, 200);
    activeCount += 1;
  }

  // The 4th publish must be refused.
  const fourth = await createService(tokens.vendor, { serviceName: uniqueName() });
  await approve(fourth.data._id);
  const refused = await api(ctx.baseUrl, `/api/services/${fourth.data._id}/publish`, {
    method: "POST",
    token: tokens.vendor,
  });
  assert.equal(refused.status, 403);
  assert.equal(refused.data.error.message, "Free vendors can have at most 3 active services");

  // The admin status route enforces the same cap.
  const adminRefused = await api(ctx.baseUrl, `/api/admin/services/${fourth.data._id}/status`, {
    method: "PATCH",
    token: tokens.admin,
    body: { status: "active" },
  });
  assert.equal(adminRefused.status, 403);

  // Admin status route also requires approval before activating.
  const unapproved = await createService(tokens.vendor, { serviceName: uniqueName() });
  const adminUnapproved = await api(ctx.baseUrl, `/api/admin/services/${unapproved.data._id}/status`, {
    method: "PATCH",
    token: tokens.admin,
    body: { status: "active" },
  });
  assert.equal(adminUnapproved.status, 403);
  assert.equal(adminUnapproved.data.error.message, "Approve the service before changing it to active");

  // Invalid admin status value → 400.
  const badStatus = await api(ctx.baseUrl, `/api/admin/services/${unapproved.data._id}/status`, {
    method: "PATCH",
    token: tokens.admin,
    body: { status: "archived" },
  });
  assert.equal(badStatus.status, 400);
});

test("premium vendors bypass the active-service cap", async () => {
  await ctx.db.collection("user").updateOne(
    { _id: vendor2._id },
    { $set: { subscriptionPlan: "premium", subscriptionExpiresAt: new Date(Date.now() + 30 * 86_400_000) } }
  );
  // Reload the vendor token so req.user carries the fresh DB state.
  tokens.vendor2 = await ctx.signToken(vendor2.id);

  let publishedCount = 0;
  for (let i = 0; i < 4; i += 1) {
    const created = await createService(tokens.vendor2, { serviceName: uniqueName() });
    assert.equal(created.status, 201);
    await approve(created.data._id);
    const published = await api(ctx.baseUrl, `/api/services/${created.data._id}/publish`, {
      method: "POST",
      token: tokens.vendor2,
    });
    assert.equal(published.status, 200, `premium publish #${i + 1}`);
    publishedCount += 1;
  }
  assert.equal(publishedCount, 4); // > 3 — only possible on a premium plan
});

test("unpublish and delete flows", async () => {
  const created = await createService(tokens.vendor2, { serviceName: uniqueName() });
  await approve(created.data._id);
  const id = created.data._id;

  await api(ctx.baseUrl, `/api/services/${id}/publish`, { method: "POST", token: tokens.vendor2 });
  const unpublished = await api(ctx.baseUrl, `/api/services/${id}/unpublish`, {
    method: "POST",
    token: tokens.vendor2,
  });
  assert.equal(unpublished.status, 200);
  assert.equal(unpublished.data.status, "inactive");

  // Another vendor cannot delete it (404), the owner can (200).
  const foreign = await api(ctx.baseUrl, `/api/services/${id}`, { method: "DELETE", token: tokens.vendor });
  assert.equal(foreign.status, 404);
  const deleted = await api(ctx.baseUrl, `/api/services/${id}`, { method: "DELETE", token: tokens.vendor2 });
  assert.equal(deleted.status, 200);
  assert.equal(deleted.data.ok, true);

  const gone = await api(ctx.baseUrl, `/api/services/${id}`, { token: tokens.vendor2 });
  assert.equal(gone.status, 404);
});

test("service image endpoints enforce auth, ownership and configuration", async () => {
  const created = await createService(tokens.vendor, { serviceName: uniqueName() });
  const id = created.data._id;

  // GET images requires authentication (public detail route does not).
  const anon = await api(ctx.baseUrl, `/api/services/${id}/images`);
  assert.equal(anon.status, 401);

  // The service is still pending: ordinary customers must not be able to read
  // hidden service images, while the owning vendor and admins can.
  const asCustomer = await api(ctx.baseUrl, `/api/services/${id}/images`, { token: tokens.customer });
  assert.equal(asCustomer.status, 404);

  const asOwner = await api(ctx.baseUrl, `/api/services/${id}/images`, { token: tokens.vendor });
  assert.equal(asOwner.status, 200);
  assert.deepEqual(asOwner.data, { images: [] });

  const asAdmin = await api(ctx.baseUrl, `/api/services/${id}/images`, { token: tokens.admin });
  assert.equal(asAdmin.status, 200);

  // Public (approved + active) service images are readable by any auth user.
  const publicSvc = await ctx.db.collection("services").insertOne({
    vendorId: vendor.id,
    serviceName: uniqueName(),
    category: "photography",
    description: "public",
    price: 100,
    approved: true,
    status: "active",
    images: ["https://cdn.example/public.png"],
    createdAt: new Date(),
  });
  const publicImages = await api(ctx.baseUrl, `/api/services/${publicSvc.insertedId}/images`, {
    token: tokens.customer,
  });
  assert.equal(publicImages.status, 200);
  assert.deepEqual(publicImages.data, { images: ["https://cdn.example/public.png"] });

  // Upload: role check runs before multipart parsing.
  const wrongRole = await api(ctx.baseUrl, `/api/services/${id}/image`, {
    method: "POST",
    token: tokens.customer,
    body: new FormData(),
  });
  assert.equal(wrongRole.status, 403);

  // Missing file → 400.
  const noFile = await api(ctx.baseUrl, `/api/services/${id}/image`, {
    method: "POST",
    token: tokens.vendor,
    body: new FormData(),
  });
  assert.equal(noFile.status, 400);

  // Unsupported declared type → 400 (multer fileFilter).
  const badType = new FormData();
  badType.append("image", new Blob(["<html>"], { type: "text/html" }), "evil.html");
  const rejected = await api(ctx.baseUrl, `/api/services/${id}/image`, {
    method: "POST",
    token: tokens.vendor,
    body: badType,
  });
  assert.equal(rejected.status, 400);

  // Valid PNG bytes but ImgBB is unconfigured in tests → controlled 503.
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(64, 1),
  ]);
  const form = new FormData();
  form.append("image", new Blob([png], { type: "image/png" }), "test.png");
  const upload = await api(ctx.baseUrl, `/api/services/${id}/image`, {
    method: "POST",
    token: tokens.vendor,
    body: form,
  });
  assert.equal(upload.status, 503);
  assert.equal(upload.data.error.message, "Image uploads are not configured on the server");

  // Ownership: a foreign vendor cannot upload either.
  const foreign = await api(ctx.baseUrl, `/api/services/${id}/image`, {
    method: "POST",
    token: tokens.vendor2,
    body: form,
  });
  assert.equal(foreign.status, 403);
});

test("generic upload endpoint answers 503 without ImgBB configured", async () => {
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(64, 1),
  ]);
  const form = new FormData();
  form.append("image", new Blob([png], { type: "image/png" }), "avatar.png");

  const anon = await api(ctx.baseUrl, "/api/upload/image", { method: "POST", body: form });
  assert.equal(anon.status, 401);

  const res = await api(ctx.baseUrl, "/api/upload/image", { method: "POST", token: tokens.customer, body: form });
  assert.equal(res.status, 503);
  assert.equal(res.data.error.status, 503);
});

test("public services list validates query parameters (400, never 500)", async () => {
  // Wires parsePublicOptions' { error } result to the HTTP 400 response.
  for (const query of ["limit=0", "limit=101", "offset=-1", "sortBy=vendorId", "sortOrder=up", "category="]) {
    const res = await api(ctx.baseUrl, `/api/services?${query}`);
    assert.equal(res.status, 400, query);
    assert.equal(res.data.error.status, 400, query);
  }

  // Malformed ids on the public detail route are 404, not 500.
  const malformed = await api(ctx.baseUrl, "/api/services/not-an-id");
  assert.equal(malformed.status, 404);

  // A valid query still works after the rejections above.
  const ok = await api(ctx.baseUrl, "/api/services?limit=1");
  assert.equal(ok.status, 200);
  assert.ok(ok.data.services.length <= 1);
});

test("an expired premium plan falls back to the free active-service cap", async () => {
  // vendor2 published 4 active services while premium (earlier test) — the
  // cap must kick back in the moment the expiry is in the past.
  await ctx.db
    .collection("user")
    .updateOne({ _id: vendor2._id }, { $set: { subscriptionExpiresAt: new Date(Date.now() - 60_000) } });
  tokens.vendor2 = await ctx.signToken(vendor2.id);

  const created = await createService(tokens.vendor2, { serviceName: uniqueName() });
  assert.equal(created.status, 201);
  await approve(created.data._id);

  const refused = await api(ctx.baseUrl, `/api/services/${created.data._id}/publish`, {
    method: "POST",
    token: tokens.vendor2,
  });
  assert.equal(refused.status, 403);
  assert.equal(refused.data.error.message, "Free vendors can have at most 3 active services");

  // The admin activation path enforces the same cap for the expired vendor.
  const adminRefused = await api(ctx.baseUrl, `/api/admin/services/${created.data._id}/status`, {
    method: "PATCH",
    token: tokens.admin,
    body: { status: "active" },
  });
  assert.equal(adminRefused.status, 403);
  assert.equal(adminRefused.data.error.message, "Free vendors can have at most 3 active services");
});
