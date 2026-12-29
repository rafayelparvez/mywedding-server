import "../helpers/setEnv.js";

import { test } from "node:test";
import assert from "node:assert/strict";

import { validateServiceFields } from "../../src/routes/vendorServices.js";
import { SERVICE_TEXT_LIMITS } from "../../src/utils/services.js";

const validBody = {
  serviceName: "Wedding Photography",
  category: "photography",
  description: "Full day coverage",
  price: 1200,
};

test("create requires all mandatory fields", () => {
  const result = validateServiceFields({ serviceName: "x" });
  assert.ok(result.error);
  assert.match(result.error, /category|description|price/);
});

test("accepts a valid create payload and passes fields through", () => {
  const result = validateServiceFields(validBody);
  assert.equal(result.error, undefined);
  assert.equal(result.serviceName, "Wedding Photography");
  assert.equal(result.price, 1200);
});

test("enforces text length bounds (would otherwise 500 at the DB validator)", () => {
  const tooLong = validateServiceFields({ ...validBody, serviceName: "x".repeat(SERVICE_TEXT_LIMITS.serviceName + 1) });
  assert.ok(tooLong.error);
  const desc = validateServiceFields({ ...validBody, description: "x".repeat(SERVICE_TEXT_LIMITS.description + 1) });
  assert.ok(desc.error);
  const cat = validateServiceFields({ ...validBody, category: "x".repeat(SERVICE_TEXT_LIMITS.category + 1) });
  assert.ok(cat.error);
  const loc = validateServiceFields({ ...validBody, location: "x".repeat(SERVICE_TEXT_LIMITS.location + 1) });
  assert.ok(loc.error);
});

test("rejects invalid price values", () => {
  assert.ok(validateServiceFields({ ...validBody, price: -5 }).error);
  assert.ok(validateServiceFields({ ...validBody, price: "1200" }).error);
  assert.ok(validateServiceFields({ ...validBody, price: NaN }).error);
});

test("rejects unsafe image references and oversized image arrays", () => {
  assert.ok(validateServiceFields({ ...validBody, images: ["javascript:alert(1)"] }).error);
  assert.ok(validateServiceFields({ ...validBody, images: ["data:text/html;base64,PHNjcmlwdD4="] }).error);
  assert.ok(validateServiceFields({ ...validBody, images: ["//evil.example/x.png"] }).error);
  const ok = validateServiceFields({ ...validBody, images: ["https://cdn.example/x.png", "/img/y.png"] });
  assert.equal(ok.error, undefined);
  const tooMany = validateServiceFields({ ...validBody, images: Array(11).fill("https://cdn.example/x.png") });
  assert.ok(tooMany.error);
});

test("update mode validates only present fields", () => {
  const result = validateServiceFields({ price: 99 }, { requireAll: false });
  assert.equal(result.error, undefined);
  assert.deepEqual(result, { price: 99 });
  assert.ok(validateServiceFields({ price: "cheap" }, { requireAll: false }).error);
  assert.deepEqual(validateServiceFields({}, { requireAll: false }), {});
});
