"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  deriveOriginalPathCandidates,
  parseWatermarkedObjectPath,
  resolveProductImageOriginal
} = require("../src/lib/productImageObjectPaths");

test("parses a watermarked object path", () => {
  assert.deepEqual(
    parseWatermarkedObjectPath("leggy_frog/leggy-pan-watermarked.jpg"),
    {
      stemPath: "leggy_frog/leggy-pan",
      processedExt: "jpg"
    }
  );
});

test("does not derive a legacy original for an unwatermarked path", () => {
  assert.deepEqual(
    deriveOriginalPathCandidates({ path: "moon_bunny/1.jpg", original_path: null }),
    []
  );
});

test("keeps an explicit original first and de-duplicates derived candidates", () => {
  const candidates = deriveOriginalPathCandidates({
    path: "new_thing/photo-watermarked.jpg",
    original_path: "new_thing/photo.jpeg"
  });

  assert.equal(candidates[0], "new_thing/photo.jpeg");
  assert.equal(candidates.filter((value) => value === "new_thing/photo.jpeg").length, 1);
  assert.ok(candidates.includes("new_thing/photo.jpg"));
});

test("resolves a legacy original when its extension differs from the public image", async () => {
  const attempted = [];
  const result = await resolveProductImageOriginal({
    productImage: {
      path: "new_thing/photo-watermarked.jpg",
      original_path: null
    },
    downloadCandidate: async (objectPath) => {
      attempted.push(objectPath);
      if (objectPath !== "new_thing/photo.jpeg") {
        const error = new Error("missing");
        error.code = 404;
        throw error;
      }
      return { buffer: Buffer.from("original"), contentType: "image/jpeg" };
    }
  });

  assert.equal(result.objectPath, "new_thing/photo.jpeg");
  assert.deepEqual(attempted, ["new_thing/photo.jpg", "new_thing/photo.jpeg"]);
  assert.equal(result.original.contentType, "image/jpeg");
});

test("does not hide permission or storage failures", async () => {
  await assert.rejects(
    resolveProductImageOriginal({
      productImage: { path: "product/photo-watermarked.png", original_path: null },
      downloadCandidate: async () => {
        const error = new Error("forbidden");
        error.code = 403;
        throw error;
      }
    }),
    /forbidden/
  );
});
