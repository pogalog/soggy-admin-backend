"use strict";

const { env } = require("../config/env");
const { loadDeliveryPhoto } = require("./deliveryPhoto");

// Takes the order row so every path (complete, retry, repaired email) includes the photo.
async function syncOrderFulfillment(order, { loadPhoto = loadDeliveryPhoto } = {}) {
  if (!env.integrationsInternalSecret) {
    throw new Error("INTEGRATIONS_INTERNAL_SECRET is not configured");
  }

  const photo = order.delivery_photo_path ? await loadPhoto(order.delivery_photo_path) : null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), env.integrationsTimeoutMs);
  try {
    const response = await fetch(
      `${String(env.integrationsBaseUrl).replace(/\/+$/, "")}/internal/orders/shipped`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.integrationsInternalSecret}`,
          Accept: "application/json",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          order_id: order.id,
          ...(photo ? { delivery_photo_base64: photo.toString("base64") } : {})
        }),
        signal: controller.signal
      }
    );
    const text = await response.text();
    let payload = null;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = null;
      }
    }
    if (!response.ok) {
      throw new Error(
        payload && typeof payload.error === "string"
          ? payload.error
          : `Integrations service returned ${response.status}`
      );
    }
    return payload;
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = {
  syncOrderFulfillment
};
