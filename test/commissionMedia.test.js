"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const sharp = require("sharp");
const { createAdminCommissionMediaHandler, prepareImage } = require("../src/handlers/adminCommissionMediaHandler");
const { createApiHandler } = require("../src/handlers/apiHandler");

function response() {
  return { headers: {}, set(key, value) { this.headers[key] = value; return this; }, status(code) { this.code = code; return this; }, type(value) { this.contentType = value; return this; }, json(value) { this.body = value; return this; }, send(value) { this.body = value; return this; } };
}
function uploadRequest() {
  return { method: "POST", query: { commissionId: "cm_test" }, headers: { "content-type": "multipart/form-data; boundary=fixture" },
    rawBody: Buffer.from('--fixture\r\nContent-Disposition: form-data; name="image"; filename="test.png"\r\nContent-Type: image/png\r\n\r\nfixture-image\r\n--fixture--\r\n') };
}
function fixture({ failUpload = false, count = 0, failInsert = false, directory = "requests/test" } = {}) {
  const queries = []; const uploads = []; const deleted = [];
  let released = false;
  const client = { release() { released = true; }, async query(sql, values) {
    queries.push(sql);
    if (sql.includes("FOR UPDATE")) return { rows: [{ id: "cm_test", item_name: "Dragon", upload_directory: directory, storage_bucket: "soggy-commission-requests" }] };
    if (sql.includes("count(*)")) return { rows: [{ count }] };
    if (sql.includes("INSERT INTO")) {
      if (failInsert) throw new Error("Database write failed");
      return { rows: [{ id: values[0], alt: values[5], width: values[6], height: values[7] }] };
    }
    return { rows: [] };
  } };
  const handler = createAdminCommissionMediaHandler({ getPool: () => ({ connect: async () => client }),
    prepare: async () => ({ display: Buffer.from("display"), email: Buffer.from("email"), width: 800, height: 600 }),
    objectStorage: { async uploadBuffer(target) { uploads.push(target); if (failUpload && target.objectPath.endsWith("email.jpg")) throw new Error("Upload failed"); }, async deleteObject(target) { deleted.push(target); } }
  });
  return { handler, queries, uploads, deleted, released: () => released };
}

test("commission uploads use existing processing, strip metadata, watermark and create bounded JPEGs", async () => {
  const buffer = await sharp({ create: { width: 2100, height: 1200, channels: 3, background: "#b4a4dd" } }).png().toBuffer();
  const prepared = await prepareImage({ fieldName: "image", buffer });
  assert.equal(prepared.width, 2000);
  assert.ok(prepared.email.length < 512 * 1024);
  const metadata = await sharp(prepared.display).metadata();
  assert.equal(metadata.format, "jpeg");
  assert.equal(metadata.exif, undefined);
  assert.ok((await sharp(prepared.email).metadata()).width <= 800);
  await assert.rejects(prepareImage({ fieldName: "image", buffer: Buffer.from("not an image") }), /valid image/);
});

test("upload saves all renditions under the original commission directory in the private bucket", async () => {
  const f = fixture(); const res = response();
  await f.handler(uploadRequest(), res);
  assert.equal(res.code, 201);
  assert.equal(f.uploads.length, 3);
  for (const target of f.uploads) {
    assert.equal(target.bucketName, "soggy-commission-requests");
    assert.match(target.objectPath, /^requests\/test\/finished\/[0-9a-f-]{36}\//);
    assert.equal(target.cacheControl, "private, no-store");
  }
  assert.ok(f.queries.includes("COMMIT"));
  assert.equal(f.deleted.length, 0);
  assert.equal(f.released(), true);
  assert.deepEqual(Object.keys(res.body.image), ["id", "alt", "width", "height"]);
});

for (const failure of ["failUpload", "failInsert"]) {
  test(`${failure} rolls back metadata and cleans up every attempted object`, async () => {
    const f = fixture({ [failure]: true }); const res = response();
    await f.handler(uploadRequest(), res);
    assert.equal(res.code, 500);
    assert.ok(f.queries.includes("ROLLBACK"));
    assert.equal(f.deleted.length, 3);
    assert.equal(f.released(), true);
  });
}

test("photo cap and invalid folders reject before storage writes", async () => {
  for (const [options, status] of [[{ count: 12 }, 409], [{ directory: "../metadata" }, 422]]) {
    const f = fixture(options); const res = response();
    await f.handler(uploadRequest(), res);
    assert.equal(res.code, status);
    assert.equal(f.uploads.length, 0);
  }
});

test("legacy commissions without customer uploads get their own private folder", async () => {
  const f = fixture({ directory: null }); const res = response();
  await f.handler(uploadRequest(), res);
  assert.equal(res.code, 201);
  assert.ok(f.uploads.every((target) => target.objectPath.startsWith("commissions/cm_test/finished/")));
  assert.ok(f.queries.some((query) => query.includes("SET upload_directory")));
});

test("admin image route reaches the media handler", async () => {
  let called = false;
  await createApiHandler({ adminCommissionMediaHandler: async () => { called = true; } })({ method: "GET", path: "/api/admin/commissions/media" }, response());
  assert.equal(called, true);
});
