"use strict";

const { env } = require("../config/env");
const { parseMultipartForm, withStatusError } = require("../lib/multipart");
const storage = require("../lib/storageClient");
const {
  loadDeliveryPhoto,
  prepareDeliveryPhoto,
  removeDeliveryPhoto,
  storeDeliveryPhoto
} = require("../lib/deliveryPhoto");

const COMPLETABLE = ["ready_to_ship", "created", "shipped"];

async function findOrder(pool, orderId) {
  const result = await pool.query(
    "SELECT id, status, shipping_method, delivery_photo_path FROM public.orders WHERE id = $1",
    [orderId]
  );
  if (!result.rows[0]) {
    throw withStatusError("Order not found", 404);
  }
  return result.rows[0];
}

// Swaps the photo only if nobody else changed it and the delivery is still open. The delivered
// email goes out once, so a photo attached afterwards would never reach the customer.
async function setPhotoPath(pool, order, objectPath) {
  const result = await pool.query(
    `UPDATE public.orders SET delivery_photo_path = $2, updated_at = now()
     WHERE id = $1
       AND shipping_method = 'local_delivery'
       AND status = ANY($3)
       AND delivery_photo_path IS NOT DISTINCT FROM $4
     RETURNING id`,
    [order.id, objectPath, COMPLETABLE, order.delivery_photo_path]
  );
  if (result.rowCount === 0) {
    throw withStatusError("The order changed while saving the photo. Refresh and try again.", 409);
  }
}

function createAdminDeliveryPhotoHandler({ getPool, objectStorage = storage }) {
  return async function adminDeliveryPhotoHandler(req, res) {
    try {
      if (!["GET", "POST", "DELETE"].includes(req.method)) {
        res.set("Allow", "GET, POST, DELETE");
        return res.status(405).json({ error: "Method not allowed" });
      }
      const orderId = typeof req.query?.order_id === "string" ? req.query.order_id.trim() : "";
      if (!orderId) {
        throw withStatusError("order_id is required", 400);
      }
      const pool = getPool();
      const order = await findOrder(pool, orderId);

      if (req.method === "GET") {
        if (!order.delivery_photo_path) {
          throw withStatusError("This order has no delivery photo", 404);
        }
        const buffer = await loadDeliveryPhoto(order.delivery_photo_path, objectStorage);
        res.set("Cache-Control", "private, no-store");
        res.set("X-Content-Type-Options", "nosniff");
        return res.status(200).type("image/jpeg").send(buffer);
      }

      if (order.shipping_method !== "local_delivery") {
        throw withStatusError("Delivery photos are only for local delivery orders", 409);
      }
      if (!COMPLETABLE.includes(order.status)) {
        throw withStatusError("The photo can only be changed before the order is marked delivered", 409);
      }

      if (req.method === "DELETE") {
        await setPhotoPath(pool, order, null);
        await removeDeliveryPhoto(order.delivery_photo_path, objectStorage);
        return res.status(200).json({ has_delivery_photo: false });
      }

      const { files } = await parseMultipartForm(req, {
        maxFileSizeBytes: env.productImageMaxUploadBytes,
        maxFiles: 1
      });
      const photo = await prepareDeliveryPhoto(files[0].buffer);
      const objectPath = await storeDeliveryPhoto({ orderId, buffer: photo, objectStorage });
      try {
        await setPhotoPath(pool, order, objectPath);
      } catch (error) {
        await removeDeliveryPhoto(objectPath, objectStorage);
        throw error;
      }
      await removeDeliveryPhoto(order.delivery_photo_path, objectStorage);
      return res.status(201).json({ has_delivery_photo: true });
    } catch (error) {
      const status = error.statusCode || (Number(error.code) === 404 ? 404 : 500);
      console.error("Delivery photo request failed", { message: error.message });
      return res.status(status).json({
        error: status === 500 ? "Unable to manage the delivery photo" : error.message
      });
    }
  };
}

module.exports = { createAdminDeliveryPhotoHandler };
