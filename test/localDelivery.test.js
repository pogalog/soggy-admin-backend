"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const sharp = require("sharp");
const { env } = require("../src/config/env");
const { createAdminLocalDeliveryHandler } = require("../src/handlers/adminLocalDeliveryHandler");
const { createAdminDeliveryPhotoHandler } = require("../src/handlers/adminDeliveryPhotoHandler");
const { prepareDeliveryPhoto } = require("../src/lib/deliveryPhoto");
const { syncOrderFulfillment } = require("../src/lib/integrationsClient");

function response() {
  return {
    headers: {},
    set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.code = code; return this; },
    type(value) { this.contentType = value; return this; },
    json(body) { this.body = body; return this; },
    send(body) { this.body = body; return this; }
  };
}

async function call(handler, req) {
  const res = response();
  await handler({ headers: {}, query: {}, ...req }, res);
  return res;
}

test("saves valid settings and rejects unusable ones", async () => {
  const saved = [];
  const pool = {
    query: async (_sql, values) => {
      saved.push(values);
      const [enabled, max_distance_miles, flat_rate_cents] = values;
      return { rows: [{ enabled, max_distance_miles: String(max_distance_miles), flat_rate_cents }] };
    }
  };
  const handler = createAdminLocalDeliveryHandler({ getPool: () => pool });
  const valid = { enabled: true, max_distance_miles: 12.5, flat_rate_cents: 750 };

  const ok = await call(handler, { method: "POST", body: valid });
  assert.equal(ok.code, 200);
  assert.equal(ok.body.settings.max_distance_miles, 12.5);

  for (const change of [
    { enabled: "yes" },
    { max_distance_miles: 0 },
    { max_distance_miles: null },
    { flat_rate_cents: -1 },
    { flat_rate_cents: 5.5 }
  ]) {
    const bad = await call(handler, { method: "POST", body: { ...valid, ...change } });
    assert.equal(bad.code, 400);
  }
  assert.equal(saved.length, 1);
});

function photoFixture(overrides = {}) {
  const order = {
    id: "o1",
    status: "ready_to_ship",
    shipping_method: "local_delivery",
    delivery_photo_path: null,
    ...overrides
  };
  const objects = new Map();
  const pool = {
    query: async (sql, values) => {
      if (sql.startsWith("SELECT")) return { rows: values[0] === order.id ? [{ ...order }] : [] };
      if (order.conflict) return { rows: [], rowCount: 0 };
      order.delivery_photo_path = values[1];
      return { rows: [{}], rowCount: 1 };
    }
  };
  const objectStorage = {
    uploadBuffer: async ({ bucketName, objectPath, buffer }) => {
      assert.equal(bucketName, env.productsPrivateBucket);
      objects.set(objectPath, buffer);
    },
    downloadBuffer: async ({ objectPath }) => ({ buffer: objects.get(objectPath) }),
    deleteObject: async ({ objectPath }) => objects.delete(objectPath)
  };
  return {
    order,
    objects,
    handler: createAdminDeliveryPhotoHandler({ getPool: () => pool, objectStorage })
  };
}

async function upload(handler, contents) {
  const boundary = "x-boundary";
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="p.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`
    ),
    contents,
    Buffer.from(`\r\n--${boundary}--\r\n`)
  ]);
  return call(handler, {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    query: { order_id: "o1" },
    rawBody: body
  });
}

const image = () =>
  sharp({ create: { width: 3000, height: 2000, channels: 3, background: "#884422" } })
    .withExif({ IFD0: { ImageDescription: "secret location" } })
    .jpeg()
    .toBuffer();

test("stores, replaces, shows and removes a delivery photo", async () => {
  const { handler, objects, order } = photoFixture();
  const photo = await image();

  assert.equal((await upload(handler, photo)).code, 201);
  const firstPath = order.delivery_photo_path;
  assert.equal((await upload(handler, photo)).code, 201);
  assert.notEqual(order.delivery_photo_path, firstPath);
  assert.deepEqual([...objects.keys()], [order.delivery_photo_path]);

  const shown = await call(handler, { method: "GET", query: { order_id: "o1" } });
  assert.equal(shown.contentType, "image/jpeg");
  assert.equal(shown.headers["Cache-Control"], "private, no-store");

  assert.equal((await call(handler, { method: "DELETE", query: { order_id: "o1" } })).code, 200);
  assert.equal(order.delivery_photo_path, null);
  assert.equal(objects.size, 0);
});

test("refuses photos on delivered orders, other methods, and invalid files", async () => {
  const photo = await image();
  assert.equal((await upload(photoFixture({ status: "delivered" }).handler, photo)).code, 409);
  assert.equal((await upload(photoFixture({ shipping_method: "market" }).handler, photo)).code, 409);
  assert.equal((await upload(photoFixture().handler, Buffer.from("not an image"))).code, 400);
});

test("cleans up the upload when the order is completed at the same moment", async () => {
  const { handler, objects } = photoFixture({ conflict: true });
  assert.equal((await upload(handler, await image())).code, 409);
  assert.equal(objects.size, 0);
});

test("shrinks photos for email and drops their metadata", async () => {
  const output = await prepareDeliveryPhoto(await image());
  const metadata = await sharp(output).metadata();
  assert.equal(metadata.width, 1400);
  assert.equal(metadata.exif, undefined);

  const noise = await sharp({
    create: { width: 4000, height: 3000, channels: 3, noise: { type: "gaussian", mean: 128, sigma: 60 } }
  }).jpeg({ quality: 95 }).toBuffer();
  assert.ok((await prepareDeliveryPhoto(noise)).length <= 1024 * 1024);
});

test("sends the stored photo along with the fulfillment request", async (t) => {
  const originalFetch = global.fetch;
  const originalSecret = env.integrationsInternalSecret;
  t.after(() => {
    global.fetch = originalFetch;
    env.integrationsInternalSecret = originalSecret;
  });
  env.integrationsInternalSecret = "secret";
  const bodies = [];
  global.fetch = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return new Response("{}");
  };
  const loadPhoto = async (path) => Buffer.from(path);
  await syncOrderFulfillment({ id: "o1", delivery_photo_path: "p" }, { loadPhoto });
  await syncOrderFulfillment({ id: "o2", delivery_photo_path: null }, { loadPhoto });
  assert.deepEqual(bodies, [
    { order_id: "o1", delivery_photo_base64: Buffer.from("p").toString("base64") },
    { order_id: "o2" }
  ]);
});
