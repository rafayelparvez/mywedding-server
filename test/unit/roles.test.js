import "../helpers/setEnv.js";

import { test } from "node:test";
import assert from "node:assert/strict";

import { DEFAULT_USER_ROLE, ROLE_HIERARCHY, USER_ROLES, canAccess, isRegistrationRole, roleLevel } from "../../src/auth/roles.js";

test("roles ascend user < vendor < admin", () => {
  assert.ok(ROLE_HIERARCHY.user < ROLE_HIERARCHY.vendor);
  assert.ok(ROLE_HIERARCHY.vendor < ROLE_HIERARCHY.admin);
  assert.equal(DEFAULT_USER_ROLE, "user");
  assert.deepEqual([...USER_ROLES].sort(), ["admin", "user", "vendor"]);
});

test("canAccess enforces the hierarchy", () => {
  assert.equal(canAccess("user", "user"), true);
  assert.equal(canAccess("user", "vendor"), false);
  assert.equal(canAccess("user", "admin"), false);
  assert.equal(canAccess("vendor", "user"), true);
  assert.equal(canAccess("vendor", "vendor"), true);
  assert.equal(canAccess("vendor", "admin"), false);
  assert.equal(canAccess("admin", "admin"), true);
  assert.equal(canAccess("admin", "vendor"), true);
});

test("unknown/missing roles get level 0 (no access)", () => {
  assert.equal(roleLevel(undefined), 0);
  assert.equal(roleLevel(null), 0);
  assert.equal(roleLevel("superuser"), 0);
  assert.equal(roleLevel(42), 0);
  assert.equal(canAccess(undefined, "user"), false);
  assert.equal(canAccess("hacker", "user"), false);
});

test("registration roles are only user and vendor", () => {
  assert.equal(isRegistrationRole("user"), true);
  assert.equal(isRegistrationRole("vendor"), true);
  assert.equal(isRegistrationRole("admin"), false);
  assert.equal(isRegistrationRole("root"), false);
});
