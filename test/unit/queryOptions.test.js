import "../helpers/setEnv.js";

import { test } from "node:test";
import assert from "node:assert/strict";

import { parsePublicOptions } from "../../src/routes/publicServices.js";
import { parseAdminOptions } from "../../src/routes/adminServices.js";

test("public options default to approved+active with price asc", () => {
  const options = parsePublicOptions({});
  assert.equal(options.error, undefined);
  assert.deepEqual(options.where, { approved: true, status: "active" });
  assert.equal(options.limit, 50);
  assert.equal(options.offset, 0);
  assert.equal(options.sortBy, "price");
  assert.equal(options.sortOrder, "asc");
});

test("public search builds an escaped regex across text fields", () => {
  const options = parsePublicOptions({ search: "wed (2024)" });
  assert.equal(options.error, undefined);
  const re = options.where.$or[0].serviceName.$regex;
  assert.ok(re instanceof RegExp);
  assert.equal(re.source, "wed \\(2024\\)"); // metacharacters escaped
});

test("public options reject invalid pagination/sort/filter input", () => {
  assert.ok(parsePublicOptions({ limit: "0" }).error);
  assert.ok(parsePublicOptions({ limit: "101" }).error);
  assert.ok(parsePublicOptions({ limit: "1.5" }).error);
  assert.ok(parsePublicOptions({ offset: "-1" }).error);
  assert.ok(parsePublicOptions({ sortBy: "vendorId" }).error); // allowlist
  assert.ok(parsePublicOptions({ sortOrder: "up" }).error);
  assert.ok(parsePublicOptions({ category: "" }).error);
  // Injection attempts arrive as objects/arrays, not strings.
  assert.ok(parsePublicOptions({ category: { $ne: null } }).error);
  assert.ok(parsePublicOptions({ limit: { $gt: 0 } }).error);
});

test("admin options build filters and allowlists", () => {
  const options = parseAdminOptions({ status: "pending", approved: "false", sortBy: "price", sortOrder: "desc" });
  assert.equal(options.error, undefined);
  assert.equal(options.where.status, "pending");
  assert.equal(options.where.approved, false);
  assert.equal(options.sortBy, "price");

  assert.ok(parseAdminOptions({ status: "bogus" }).error);
  assert.ok(parseAdminOptions({ approved: "yes" }).error);
  assert.ok(parseAdminOptions({ sortBy: "vendorId" }).error);
  assert.ok(parseAdminOptions({ search: { $regex: ".*" } }).error);
});
