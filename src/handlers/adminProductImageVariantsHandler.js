"use strict";

const { getImageVariantIds, setImageVariantIds } = require("../models/productImageModel");

function withStatusError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function parseJsonBody(req) {
  function parseText(text) {
    try {
      return JSON.parse(text);
    } catch (error) {
      throw withStatusError(`Invalid JSON body: ${error.message}`, 400);
    }
  }

  if (req.body === undefined || req.body === null || req.body === "") return {};
  if (Buffer.isBuffer(req.body)) {
    const text = req.body.toString("utf8").trim();
    return text ? parseText(text) : {};
  }
  if (typeof req.body === "string") {
    const text = req.body.trim();
    return text ? parseText(text) : {};
  }
  if (typeof req.body === "object") return req.body;
  throw withStatusError("Unsupported request body format", 400);
}

function readRequiredImageId(value) {
  if (typeof value === "number") {
    if (!Number.isInteger(value) || value <= 0) {
      throw withStatusError("image_id must be a positive integer", 400);
    }
    return value;
  }
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) throw withStatusError("image_id is required", 400);
  const parsed = Number(normalized);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw withStatusError("image_id must be a positive integer", 400);
  }
  return parsed;
}

function readVariantIds(value) {
  if (!Array.isArray(value)) throw withStatusError("variant_ids must be an array", 400);
  return value
    .map((id) => (typeof id === "string" ? id.trim() : ""))
    .filter(Boolean);
}

function createAdminProductImageVariantsHandler({ getPool }) {
  return async function adminProductImageVariantsHandler(req, res) {
    try {
      if (req.method !== "GET" && req.method !== "POST") {
        res.set("Allow", "GET, POST");
        return res.status(405).json({ error: "Method not allowed" });
      }

      const pool = getPool();

      if (req.method === "GET") {
        const rawId =
          typeof req.query?.image_id === "string"
            ? req.query.image_id
            : typeof req.query?.imageId === "string"
              ? req.query.imageId
              : "";
        const imageId = readRequiredImageId(rawId);
        const variantIds = await getImageVariantIds(pool, imageId);
        return res.status(200).json({ image_id: imageId, variant_ids: variantIds });
      }

      const body = parseJsonBody(req);
      const imageId = readRequiredImageId(body.image_id ?? body.imageId);
      const variantIds = readVariantIds(body.variant_ids ?? body.variantIds ?? []);

      await setImageVariantIds(pool, imageId, variantIds);
      return res.status(200).json({ image_id: imageId, variant_ids: variantIds });
    } catch (error) {
      const statusCode = Number.isInteger(error.statusCode) ? error.statusCode : 500;
      console.error("adminProductImageVariantsHandler error", {
        message: error.message,
        statusCode,
      });
      return res.status(statusCode).json({
        error: statusCode === 500 ? "Internal server error" : error.message,
      });
    }
  };
}

module.exports = { createAdminProductImageVariantsHandler };
