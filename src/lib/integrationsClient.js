"use strict";

const { env } = require("../config/env");

async function syncOrderFulfillment(orderId) {
  if (!env.integrationsInternalSecret) {
    throw new Error("INTEGRATIONS_INTERNAL_SECRET is not configured");
  }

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
        body: JSON.stringify({ order_id: orderId }),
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
