"use strict";

const {
  listDigitalAccessEvents,
  listDigitalEntitlements,
  updateDigitalAccess
} = require("../models/digitalAccessModel");
const { env } = require("../config/env");

function withStatusError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function parseJsonBody(req) {
  if (req.body === undefined || req.body === null || req.body === "") return {};
  if (Buffer.isBuffer(req.body)) {
    const text = req.body.toString("utf8").trim();
    return text ? JSON.parse(text) : {};
  }
  if (typeof req.body === "string") {
    const text = req.body.trim();
    return text ? JSON.parse(text) : {};
  }
  if (typeof req.body === "object") return req.body;
  throw withStatusError("Unsupported request body", 400);
}

function readQuery(req, key) {
  const value = req.query && req.query[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function createAdminDigitalAccessHandler({ getPool }) {
  return async function adminDigitalAccessHandler(req, res) {
    try {
      const pool = getPool();
      if (req.method === "GET") {
        const entitlementId = readQuery(req, "entitlementId");
        const view = readQuery(req, "view");
        if (view === "events") {
          if (!entitlementId) {
            throw withStatusError("entitlementId is required", 400);
          }
          return res.status(200).json({
            events: await listDigitalAccessEvents(pool, entitlementId)
          });
        }

        const entitlements = await listDigitalEntitlements(pool, {
          orderId: readQuery(req, "orderId"),
          email: readQuery(req, "email"),
          status: readQuery(req, "status"),
          query: readQuery(req, "query"),
          limit: readQuery(req, "limit")
        });
        return res.status(200).json({ entitlements });
      }

      if (req.method === "POST") {
        const body = parseJsonBody(req);
        const entitlementId =
          typeof body.entitlementId === "string" ? body.entitlementId.trim() : "";
        const action = typeof body.action === "string" ? body.action.trim() : "";
        if (!entitlementId || !action) {
          throw withStatusError("entitlementId and action are required", 400);
        }
        const actorHeader = req.headers && req.headers["x-soggy-admin-user"];
        const actor =
          typeof actorHeader === "string" && actorHeader.trim()
            ? actorHeader.trim()
            : "authenticated admin";
        const result = await updateDigitalAccess(pool, {
          entitlementId,
          action,
          value: body.value,
          actor,
          storefrontBaseUrl: env.storefrontBaseUrl
        });
        return res.status(200).json(result);
      }

      res.set("Allow", "GET, POST");
      return res.status(405).json({ error: "Method not allowed" });
    } catch (error) {
      const statusCode = typeof error.statusCode === "number" ? error.statusCode : 500;
      console.error("Digital access admin request failed", {
        method: req.method,
        message: error.message
      });
      return res
        .status(statusCode)
        .json({ error: statusCode >= 500 ? "Internal server error" : error.message });
    }
  };
}

module.exports = {
  createAdminDigitalAccessHandler
};
