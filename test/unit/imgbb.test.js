import "../helpers/setEnv.js";

import { test } from "node:test";
import assert from "node:assert/strict";

import { ImageUploadError, MAX_FILE_SIZE, uploadImage } from "../../src/utils/imgbb.js";

// 12+ bytes starting with the PNG magic number.
const pngBytes = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(16, 1),
]);

test("rejects empty buffers", async () => {
  await assert.rejects(() => uploadImage(Buffer.alloc(0), "image/png"), ImageUploadError);
});

test("rejects unsupported declared types", async () => {
  await assert.rejects(() => uploadImage(pngBytes, "text/html"), (err) => {
    assert.equal(err.status, 400);
    return true;
  });
});

test("rejects oversized files", async () => {
  const huge = Buffer.alloc(MAX_FILE_SIZE + 1, 1);
  await assert.rejects(() => uploadImage(huge, "image/png"), (err) => {
    assert.equal(err.status, 413);
    return true;
  });
});

test("rejects content that does not match the declared type (magic bytes)", async () => {
  const notPng = Buffer.from("definitely not a png payload", "utf8");
  await assert.rejects(() => uploadImage(notPng, "image/png"), (err) => {
    assert.equal(err.status, 400);
    assert.match(err.message, /does not match/);
    return true;
  });
});

test("answers 503 when ImgBB is not configured (no network call)", async () => {
  // setEnv.js clears IMGBB_API_KEY for every test run.
  await assert.rejects(() => uploadImage(pngBytes, "image/png"), (err) => {
    assert.equal(err.status, 503);
    assert.match(err.message, /not configured/);
    return true;
  });
});
