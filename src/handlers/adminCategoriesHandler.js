"use strict";

const {
  listCategoryDefinitions,
  upsertCategoryDefinition,
  deleteCategoryDefinition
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

function readCategoryId(req) {
  if (!req || !req.query || typeof req.query !== "object") {
    return "";
  }

  const raw =
    typeof req.query.categoryId === "string"
      ? req.query.categoryId
      : typeof req.query.id === "string"
        ? req.query.id
        : "";

  return raw.trim();
}

function methodNotAllowed(res) {
  res.set("Allow", "GET, POST, DELETE");
  return res.status(405).json({ error: "Method not allowed" });
}

function mapCategoryResponse(category) {
  return {
    id: category.id,
    slug: category.slug,
    name: category.name,
    description: category.description || null,
    parent_category_id: category.parent_category_id || null,
    parent_category_name: category.parent_category_name || null,
    sort_order: Number(category.sort_order || 0),
    is_visible: category.is_visible !== false,
    product_count: Number(category.product_count || 0),
    created_at: category.created_at,
    updated_at: category.updated_at
  };
}

function createAdminCategoriesHandler({ getPool }) {
  return async function adminCategoriesHandler(req, res) {
    try {
      if (req.method !== "GET" && req.method !== "POST" && req.method !== "DELETE") {
        return methodNotAllowed(res);
      }

      const pool = getPool();

      if (req.method === "GET") {
        const categories = await listCategoryDefinitions(pool);
        return res.status(200).json({
          categories: categories.map(mapCategoryResponse)
        });
      }

      if (req.method === "DELETE") {
        const categoryId = readCategoryId(req);
        if (!categoryId) {
          throw withStatusError("categoryId query parameter is required", 400);
        }

        const deleted = await deleteCategoryDefinition(pool, categoryId);
        if (!deleted) {
          return res.status(404).json({ error: "Category not found" });
        }

        return res.status(204).send();
      }

      ensureJsonContentType(req);
      const category = await upsertCategoryDefinition(pool, parseJsonBody(req));
      return res.status(200).json({
        category: mapCategoryResponse(category)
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
  createAdminCategoriesHandler
};
