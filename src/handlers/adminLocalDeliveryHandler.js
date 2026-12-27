"use strict";

const {
  getLocalDeliverySettings,
  updateLocalDeliverySettings
} = require("../models/localDeliveryModel");
const { withStatusError } = require("../lib/multipart");

const MAX_MILES = 500;
const MAX_RATE_CENTS = 100000;

function readSettings(body) {
  const raw = body && typeof body === "object" ? body : {};
  if (typeof raw.enabled !== "boolean") {
    throw withStatusError("enabled must be true or false", 400);
  }
  const miles = raw.max_distance_miles;
  if (typeof miles !== "number" || !(miles >= 0.01 && miles <= MAX_MILES)) {
    throw withStatusError(`Maximum distance must be between 0.01 and ${MAX_MILES} miles`, 400);
  }
  const cents = raw.flat_rate_cents;
  if (!Number.isInteger(cents) || cents < 0 || cents > MAX_RATE_CENTS) {
    throw withStatusError(`Flat rate must be between $0 and $${MAX_RATE_CENTS / 100}`, 400);
  }
  return { enabled: raw.enabled, maxDistanceMiles: miles, flatRateCents: cents };
}

function toResponse(row) {
  return {
    settings: row && {
      enabled: row.enabled,
      max_distance_miles: Number(row.max_distance_miles),
      flat_rate_cents: Number(row.flat_rate_cents),
      updated_at: row.updated_at
    }
  };
}

function createAdminLocalDeliveryHandler({ getPool }) {
  return async function adminLocalDeliveryHandler(req, res) {
    try {
      if (req.method === "GET") {
        return res.status(200).json(toResponse(await getLocalDeliverySettings(getPool())));
      }
      if (req.method === "POST") {
        const settings = readSettings(req.body);
        return res.status(200).json(toResponse(await updateLocalDeliverySettings(getPool(), settings)));
      }
      res.set("Allow", "GET, POST");
      return res.status(405).json({ error: "Method not allowed" });
    } catch (error) {
      const status = error.statusCode || 500;
      console.error("Local delivery settings request failed", { message: error.message });
      return res.status(status).json({ error: status === 500 ? "Internal server error" : error.message });
    }
  };
}

module.exports = { createAdminLocalDeliveryHandler };
