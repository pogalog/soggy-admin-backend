"use strict";

const {
  listAttributeDefinitions,
  upsertAttributeDefinitionRecord,
  deleteAttributeDefinition
} = require("../models/productModel");

function withStatusError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function ensureJsonContentType(req) {
  const contentType = (req.headers && req.headers["content-type"]) || "";
  const isJson =
    (typeof req.is === "function" && req.is("application/json")) ||
    String(contentType).toLowerCase().includes("application/json");

  if (!isJson) {
    throw withStatusError("Content-Type must be application/json", 415);
  }
}

function parseJsonBody(req) {
  if (req.body === undefined || req.body === null || req.body === "") {
    return {};
  }

  if (typeof req.body === "object") {
    return req.body;
  }

  if (Buffer.isBuffer(req.body) || typeof req.body === "string") {
    const text = Buffer.isBuffer(req.body) ? req.body.toString("utf8").trim() : req.body.trim();
    if (!text) {
      return {};
    }

    try {
      return JSON.parse(text);
    } catch (error) {
      throw withStatusError(`Invalid JSON body: ${error.message}`, 400);
    }
  }

  throw withStatusError("Unsupported request body format", 400);
}

function readAttributeId(req) {
  if (!req || !req.query || typeof req.query !== "object") {
    return "";
  }

  const raw =
    typeof req.query.attributeId === "string"
      ? req.query.attributeId
      : typeof req.query.id === "string"
        ? req.query.id
        : "";

  return raw.trim();
}

function methodNotAllowed(res) {
  res.set("Allow", "GET, POST, DELETE");
  return res.status(405).json({ error: "Method not allowed" });
}

function mapEnumValueResponse(enumValue) {
  return {
    id: enumValue.id,
    value_text: enumValue.value_text,
    sort_order: Number(enumValue.sort_order || 0),
    product_count: Number(enumValue.product_count || 0)
  };
}

function mapAttributeResponse(attribute) {
  return {
    id: attribute.id,
    code: attribute.code,
    name: attribute.name,
    data_type: attribute.data_type,
    is_filterable: attribute.is_filterable === true,
    is_visible: attribute.is_visible !== false,
    sort_order: Number(attribute.sort_order || 0),
    product_count: Number(attribute.product_count || 0),
    enum_values: Array.isArray(attribute.enum_values)
      ? attribute.enum_values.map(mapEnumValueResponse)
      : [],
    created_at: attribute.created_at,
    updated_at: attribute.updated_at
  };
}

function createAdminAttributesHandler({ getPool }) {
  return async function adminAttributesHandler(req, res) {
    try {
      if (req.method !== "GET" && req.method !== "POST" && req.method !== "DELETE") {
        return methodNotAllowed(res);
      }

      const pool = getPool();

      if (req.method === "GET") {
        const attributes = await listAttributeDefinitions(pool);
        return res.status(200).json({
          attributes: attributes.map(mapAttributeResponse)
        });
      }

      if (req.method === "DELETE") {
        const attributeId = readAttributeId(req);
        if (!attributeId) {
          throw withStatusError("attributeId query parameter is required", 400);
        }

        const deleted = await deleteAttributeDefinition(pool, attributeId);
        if (!deleted) {
          return res.status(404).json({ error: "Attribute not found" });
        }

        return res.status(204).send();
      }

      ensureJsonContentType(req);
      const attribute = await upsertAttributeDefinitionRecord(pool, parseJsonBody(req));
      return res.status(200).json({
        attribute: mapAttributeResponse(attribute)
      });
    } catch (error) {
      const uniqueViolation = error && error.code === "23505";
      const statusCode = uniqueViolation
        ? 409
        : Number.isInteger(error.statusCode)
          ? error.statusCode
          : 500;

      return res.status(statusCode).json({
        error: statusCode === 500 ? "Internal server error" : error.message
      });
    }
  };
}

module.exports = {
  createAdminAttributesHandler
};
