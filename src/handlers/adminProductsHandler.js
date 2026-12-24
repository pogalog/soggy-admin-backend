"use strict";

const {
  listProducts,
  upsertProduct,
  deleteProductById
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
  function parseText(text) {
    try {
      return JSON.parse(text);
    } catch (error) {
      throw withStatusError(`Invalid JSON body: ${error.message}`, 400);
    }
  }

  if (req.body === undefined || req.body === null || req.body === "") {
    return {};
  }

  if (Buffer.isBuffer(req.body)) {
    const text = req.body.toString("utf8").trim();
    return text ? parseText(text) : {};
  }

  if (typeof req.body === "string") {
    const text = req.body.trim();
    return text ? parseText(text) : {};
  }

  if (typeof req.body === "object") {
    return req.body;
  }

  throw withStatusError("Unsupported request body format", 400);
}

function readRequiredString(value, fieldName) {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    throw withStatusError(`${fieldName} is required`, 400);
  }
  return normalized;
}

function readNonNegativeInteger(value, fieldName) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw withStatusError(`${fieldName} must be a non-negative integer`, 400);
  }
  return parsed;
}

function readNonNegativeNumber(value, fieldName) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw withStatusError(`${fieldName} must be a non-negative number`, 400);
  }
  return parsed;
}

function readOptionalPositiveInteger(value, fieldName) {
  if (value === undefined || value === null) {
    return null;
  }

  if (typeof value === "string" && value.trim() === "") {
    return null;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw withStatusError(`${fieldName} must be a positive integer`, 400);
  }

  return parsed;
}

function readOptionalNonNegativeNumber(value, fieldName) {
  if (value === undefined || value === null) {
    return null;
  }

  if (typeof value === "string" && value.trim() === "") {
    return null;
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw withStatusError(`${fieldName} must be a non-negative number`, 400);
  }

  return parsed;
}

function readOptionalProductMeasurement(body, fieldName) {
  const legacyFieldNames = {
    weight: "shipping_weight_lbs",
    length: "shipping_length_in",
    width: "shipping_width_in",
    height: "shipping_height_in"
  };
  const legacyFieldName = legacyFieldNames[fieldName];

  if (!body || typeof body !== "object") {
    return null;
  }

  function normalizeMeasurementValue(value, sourceFieldName) {
    const parsed = readOptionalNonNegativeNumber(value, sourceFieldName);
    return parsed === 0 ? null : parsed;
  }

  if (Object.prototype.hasOwnProperty.call(body, fieldName)) {
    return normalizeMeasurementValue(body[fieldName], fieldName);
  }

  if (legacyFieldName && Object.prototype.hasOwnProperty.call(body, legacyFieldName)) {
    return normalizeMeasurementValue(body[legacyFieldName], legacyFieldName);
  }

  if (body.dimensions && typeof body.dimensions === "object") {
    return normalizeMeasurementValue(body.dimensions[fieldName], fieldName);
  }

  return null;
}

function normalizeCreateProductRequest(body) {
  if (!body || typeof body !== "object") {
    throw withStatusError("Request body must be a JSON object", 400);
  }

  function readOptionalString(value) {
    return typeof value === "string" && value.trim() ? value.trim() : null;
  }

  function readOptionalBoolean(value, defaultValue) {
    if (typeof value === "boolean") {
      return value;
    }
    if (value === "true") {
      return true;
    }
    if (value === "false") {
      return false;
    }
    return defaultValue;
  }

  function readOptionalArray(value, fieldName) {
    if (value === undefined || value === null) {
      return [];
    }
    if (!Array.isArray(value)) {
      throw withStatusError(`${fieldName} must be an array`, 400);
    }
    return value;
  }

  return {
    id: readRequiredString(body.id, "id"),
    slug: readOptionalString(body.slug),
    title: readRequiredString(body.title, "title"),
    subtitle: readOptionalString(body.subtitle),
    description: readRequiredString(body.description, "description"),
    status: readOptionalString(body.status),
    product_kind: readOptionalString(body.product_kind),
    availability_mode: readOptionalString(body.availability_mode),
    sell_price_cents: body.sell_price_cents,
    base_price_cents:
      body.base_price_cents !== undefined ? body.base_price_cents : body.sell_price_cents,
    compare_at_price_cents:
      body.compare_at_price_cents !== undefined ? body.compare_at_price_cents : null,
    currency: readOptionalString(body.currency),
    days_to_create: body.days_to_create,
    lead_time_days_min:
      body.lead_time_days_min !== undefined ? body.lead_time_days_min : body.days_to_create,
    lead_time_days_max:
      body.lead_time_days_max !== undefined ? body.lead_time_days_max : body.days_to_create,
    safety_id: readOptionalPositiveInteger(body.safety_id, "safety_id"),
    is_featured: readOptionalBoolean(body.is_featured, false),
    is_visible: readOptionalBoolean(body.is_visible, true),
    inventory_tracking_mode: readOptionalString(body.inventory_tracking_mode),
    inventory_qty:
      body.inventory_qty === undefined || body.inventory_qty === null || body.inventory_qty === ""
        ? null
        : readNonNegativeInteger(body.inventory_qty, "inventory_qty"),
    weight:
      body.weight_oz !== undefined ? readOptionalNonNegativeNumber(body.weight_oz, "weight_oz") : null,
    weight_oz:
      body.weight_oz !== undefined
        ? readOptionalNonNegativeNumber(body.weight_oz, "weight_oz")
        : (() => {
            const legacyWeight = readOptionalProductMeasurement(body, "weight");
            return legacyWeight === null ? null : Math.round(legacyWeight * 16 * 100) / 100;
          })(),
    length: readOptionalProductMeasurement(body, "length"),
    length_in:
      body.length_in !== undefined
        ? readOptionalNonNegativeNumber(body.length_in, "length_in")
        : readOptionalProductMeasurement(body, "length"),
    width: readOptionalProductMeasurement(body, "width"),
    width_in:
      body.width_in !== undefined
        ? readOptionalNonNegativeNumber(body.width_in, "width_in")
        : readOptionalProductMeasurement(body, "width"),
    height: readOptionalProductMeasurement(body, "height"),
    height_in:
      body.height_in !== undefined
        ? readOptionalNonNegativeNumber(body.height_in, "height_in")
        : readOptionalProductMeasurement(body, "height"),
    stripe_product_id: readOptionalString(body.stripe_product_id),
    stripe_tax_code: readOptionalString(body.stripe_tax_code),
    categories: readOptionalArray(body.categories, "categories"),
    tags: readOptionalArray(body.tags, "tags"),
    attributes: readOptionalArray(body.attributes, "attributes"),
    options: readOptionalArray(body.options, "options"),
    variants: readOptionalArray(body.variants, "variants")
  };
}

function methodNotAllowed(res) {
  res.set("Allow", "GET, POST, DELETE");
  return res.status(405).json({ error: "Method not allowed" });
}

function mapProductResponse(product) {
  function mapOptionalNumber(value) {
    return value === null || value === undefined ? null : Number(value);
  }

  function mapAttribute(attribute) {
    const dataType = attribute.data_type;
    const value =
      dataType === "enum"
        ? attribute.enum_value_text || attribute.value_text || null
        : dataType === "number"
          ? mapOptionalNumber(attribute.value_number)
          : dataType === "boolean"
            ? typeof attribute.value_boolean === "boolean"
              ? attribute.value_boolean
              : attribute.value_boolean === null || attribute.value_boolean === undefined
                ? null
                : Boolean(attribute.value_boolean)
            : attribute.value_text || null;

    return {
      ...attribute,
      value
    };
  }

  function mapProductImage(productImage) {
    return {
      id:
        productImage.id === null || productImage.id === undefined
          ? null
          : String(productImage.id),
      product_id: productImage.product_id,
      path: productImage.path,
      original_path: productImage.original_path || null,
      thumbnail_path: productImage.thumbnail_path || null,
      source_width:
        productImage.source_width === null || productImage.source_width === undefined
          ? null
          : Number(productImage.source_width),
      source_height:
        productImage.source_height === null || productImage.source_height === undefined
          ? null
          : Number(productImage.source_height),
      framing:
        productImage.framing && typeof productImage.framing === "object"
          ? productImage.framing
          : {},
      renditions:
        productImage.renditions && typeof productImage.renditions === "object"
          ? productImage.renditions
          : {},
      framing_revision: Number(productImage.framing_revision || 0),
      framing_updated_at: productImage.framing_updated_at || null,
      alt: productImage.alt || null,
      sort_order:
        productImage.sort_order === null || productImage.sort_order === undefined
          ? null
          : Number(productImage.sort_order),
      variant_ids: Array.isArray(productImage.variant_ids)
        ? productImage.variant_ids.filter(
            (variantId) => typeof variantId === "string" && variantId.trim()
          )
        : []
    };
  }

  return {
    id: product.id,
    slug: product.slug || null,
    title: product.title,
    subtitle: product.subtitle || null,
    description: product.description,
    sell_price_cents: product.sell_price_cents,
    base_price_cents: product.base_price_cents,
    compare_at_price_cents:
      product.compare_at_price_cents === null || product.compare_at_price_cents === undefined
        ? null
        : Number(product.compare_at_price_cents),
    currency: product.currency || "USD",
    status: product.status,
    product_kind: product.product_kind,
    availability_mode: product.availability_mode,
    days_to_create: Number(product.days_to_create),
    lead_time_days_min:
      product.lead_time_days_min === null || product.lead_time_days_min === undefined
        ? null
        : Number(product.lead_time_days_min),
    lead_time_days_max:
      product.lead_time_days_max === null || product.lead_time_days_max === undefined
        ? null
        : Number(product.lead_time_days_max),
    safety_id: product.safety_id === null || product.safety_id === undefined ? null : String(product.safety_id),
    safety_name: product.safety_name || null,
    is_featured: product.is_featured === true,
    is_visible: product.is_visible !== false,
    inventory_tracking_mode: product.inventory_tracking_mode || "none",
    inventory_qty:
      product.inventory_qty === null || product.inventory_qty === undefined
        ? null
        : Number(product.inventory_qty),
    weight: mapOptionalNumber(product.shipping_weight_lbs),
    weight_oz: mapOptionalNumber(product.weight_oz),
    length: mapOptionalNumber(product.shipping_length_in),
    length_in: mapOptionalNumber(product.length_in),
    width: mapOptionalNumber(product.shipping_width_in),
    width_in: mapOptionalNumber(product.width_in),
    height: mapOptionalNumber(product.shipping_height_in),
    height_in: mapOptionalNumber(product.height_in),
    stripe_product_id: product.stripe_product_id || null,
    stripe_tax_code: product.stripe_tax_code || null,
    image_urls: Array.isArray(product.image_urls) ? product.image_urls : [],
    product_images: Array.isArray(product.product_images)
      ? product.product_images.map(mapProductImage)
      : [],
    categories: Array.isArray(product.categories) ? product.categories : [],
    tags: Array.isArray(product.tags) ? product.tags : [],
    attributes: Array.isArray(product.attributes) ? product.attributes.map(mapAttribute) : [],
    options: Array.isArray(product.options) ? product.options : [],
    variants: Array.isArray(product.variants) ? product.variants : [],
    created_at: product.created_at,
    updated_at: product.updated_at
  };
}

function readOptionalProductId(req) {
  if (!req || !req.query || typeof req.query !== "object") {
    return null;
  }

  const raw =
    typeof req.query.productId === "string"
      ? req.query.productId
      : typeof req.query.id === "string"
        ? req.query.id
        : "";

  const normalized = raw.trim();
  return normalized || null;
}

function readRequiredProductId(req) {
  const productId = readOptionalProductId(req);
  if (!productId) {
    throw withStatusError("productId query parameter is required", 400);
  }

  return productId;
}

function createAdminProductsHandler({ getPool }) {
  return async function adminProductsHandler(req, res) {
    try {
      if (req.method !== "GET" && req.method !== "POST" && req.method !== "DELETE") {
        return methodNotAllowed(res);
      }

      const pool = getPool();

      if (req.method === "GET") {
        const productId = readOptionalProductId(req);
        const products = await listProducts(pool, { productId });
        return res.status(200).json({
          products: products.map(mapProductResponse)
        });
      }

      if (req.method === "DELETE") {
        const productId = readRequiredProductId(req);
        const deleted = await deleteProductById(pool, productId);

        if (!deleted) {
          return res.status(404).json({
            error: "Product not found"
          });
        }

        return res.status(204).send();
      }

      ensureJsonContentType(req);
      const body = parseJsonBody(req);
      const request = normalizeCreateProductRequest(body);
      const product = await upsertProduct(pool, request);
      return res
        .status(product.inserted ? 201 : 200)
        .json({ product: mapProductResponse(product) });
    } catch (error) {
      const invalidSafetyReference = error && error.code === "23503";
      const uniqueViolation = error && error.code === "23505";
      const statusCode = invalidSafetyReference
        ? 400
        : uniqueViolation
          ? 409
        : Number.isInteger(error.statusCode)
          ? error.statusCode
          : 500;
      const message = invalidSafetyReference
        ? "Invalid safety_id"
        : uniqueViolation
          ? error.message || "Unique constraint violation"
          : error.message;
      console.error("adminProductsHandler error", {
        message,
        statusCode
      });

      return res.status(statusCode).json({
        error: statusCode === 500 ? "Internal server error" : message
      });
    }
  };
}

module.exports = {
  createAdminProductsHandler
};
