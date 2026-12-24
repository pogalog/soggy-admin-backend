"use strict";

const { randomUUID } = require("node:crypto");
const { env } = require("../config/env");
const { ensureSafetySchema } = require("./safetyModel");
const { ensureProductImageSchema } = require("./productImageModel");

const schemaStateByPool = new WeakMap();

const PRODUCT_STATUS_OPTIONS = new Set(["draft", "active", "archived", "sold_out"]);
const PRODUCT_KIND_OPTIONS = new Set([
  "one_of_a_kind",
  "repeatable",
  "made_to_order",
  "commission_template",
  "digital"
]);
const AVAILABILITY_MODE_OPTIONS = new Set([
  "ready_to_ship",
  "made_to_order",
  "preorder",
  "market_only",
  "instant_download"
]);
const INVENTORY_TRACKING_MODE_OPTIONS = new Set(["none", "per_product", "per_variant"]);
const ATTRIBUTE_DATA_TYPE_OPTIONS = new Set(["text", "number", "boolean", "enum"]);
const PRODUCT_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function withStatusError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function trimString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function normalizeSlugPart(value, separator) {
  const normalized = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, separator)
    .replace(new RegExp(`\\${separator}{2,}`, "g"), separator)
    .replace(new RegExp(`^\\${separator}+|\\${separator}+$`, "g"), "");

  return normalized || "item";
}

function slugify(value) {
  return normalizeSlugPart(value, "-");
}

function identifierify(value) {
  return normalizeSlugPart(value, "_");
}

function titleizeSlug(value) {
  return String(value || "")
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function toIntegerOrNull(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : null;
}

function toNumberOrNull(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function toBooleanOrDefault(value, defaultValue) {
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

function toJsonArray(value) {
  return Array.isArray(value) ? value : [];
}

function normalizeTextId(value, fallbackPrefix) {
  const normalized = trimString(value);
  return normalized || `${fallbackPrefix}_${randomUUID().replace(/-/g, "")}`;
}

function normalizeProductMeasurement(value) {
  const parsed = toNumberOrNull(value);
  if (parsed === null || parsed <= 0) {
    return null;
  }

  return Math.round(parsed * 100) / 100;
}

function readAttributeTypedValue(rawAttribute, dataType) {
  if (!rawAttribute || typeof rawAttribute !== "object") {
    return null;
  }

  if (dataType === "enum") {
    return (
      trimString(rawAttribute.enum_value_text) ||
      trimString(rawAttribute.value_text) ||
      trimString(rawAttribute.display_value) ||
      trimString(rawAttribute.value)
    );
  }

  if (dataType === "number") {
    if (rawAttribute.value_number !== undefined) {
      return toNumberOrNull(rawAttribute.value_number);
    }
    return toNumberOrNull(rawAttribute.value);
  }

  if (dataType === "boolean") {
    if (
      typeof rawAttribute.value_boolean === "boolean" ||
      rawAttribute.value_boolean === "true" ||
      rawAttribute.value_boolean === "false"
    ) {
      return toBooleanOrDefault(rawAttribute.value_boolean, false);
    }
    if (
      typeof rawAttribute.value === "boolean" ||
      rawAttribute.value === "true" ||
      rawAttribute.value === "false"
    ) {
      return toBooleanOrDefault(rawAttribute.value, false);
    }
    return null;
  }

  return trimString(rawAttribute.value_text) || trimString(rawAttribute.display_value) || trimString(rawAttribute.value);
}

async function ensureProductSchema(pool) {
  const existingPromise = schemaStateByPool.get(pool);
  if (existingPromise) {
    return existingPromise;
  }

  const readyPromise = (async () => {
    await ensureSafetySchema(pool);
    await ensureProductImageSchema(pool);

    if (!env.dbIamAuth) {
      await pool.query(`
        ALTER TABLE products
          ADD COLUMN IF NOT EXISTS shipping_weight_lbs NUMERIC(8,2) CHECK (shipping_weight_lbs > 0),
          ADD COLUMN IF NOT EXISTS shipping_length_in NUMERIC(8,2) CHECK (shipping_length_in > 0),
          ADD COLUMN IF NOT EXISTS shipping_width_in NUMERIC(8,2) CHECK (shipping_width_in > 0),
          ADD COLUMN IF NOT EXISTS shipping_height_in NUMERIC(8,2) CHECK (shipping_height_in > 0)
      `);
    }

    const [columnResult, tableResult] = await Promise.all([
      pool.query(
        `
          SELECT column_name
          FROM information_schema.columns
          WHERE table_schema = current_schema()
            AND table_name = 'products'
            AND column_name = ANY($1::text[])
        `,
        [[
          "slug",
          "subtitle",
          "status",
          "product_kind",
          "availability_mode",
          "base_price_cents",
          "compare_at_price_cents",
          "currency",
          "is_featured",
          "is_visible",
          "inventory_tracking_mode",
          "inventory_qty",
          "weight_oz",
          "length_in",
          "width_in",
          "height_in",
          "lead_time_days_min",
          "lead_time_days_max",
          "stripe_product_id",
          "stripe_tax_code",
          "sell_price_cents",
          "days_to_create",
          "safety_id",
          "shipping_weight_lbs",
          "shipping_length_in",
          "shipping_width_in",
          "shipping_height_in"
        ]]
      ),
      pool.query(
        `
          SELECT table_name
          FROM information_schema.tables
          WHERE table_schema = current_schema()
            AND table_name = ANY($1::text[])
        `,
        [[
          "product_images",
          "categories",
          "product_categories",
          "tags",
          "product_tags",
          "product_options",
          "product_option_values",
          "product_variants",
          "variant_option_values",
          "attributes",
          "attribute_values",
          "product_attribute_values"
        ]]
      )
    ]);

    const columns = new Set(columnResult.rows.map((row) => row.column_name));
    const tables = new Set(tableResult.rows.map((row) => row.table_name));

    const missingColumns = [
      "slug",
      "subtitle",
      "status",
      "product_kind",
      "availability_mode",
      "base_price_cents",
      "compare_at_price_cents",
      "currency",
      "is_featured",
      "is_visible",
      "inventory_tracking_mode",
      "inventory_qty",
      "weight_oz",
      "length_in",
      "width_in",
      "height_in",
      "lead_time_days_min",
      "lead_time_days_max",
      "stripe_product_id",
      "stripe_tax_code"
    ].filter((columnName) => !columns.has(columnName));

    const missingTables = [
      "categories",
      "product_categories",
      "tags",
      "product_tags",
      "product_options",
      "product_option_values",
      "product_variants",
      "variant_option_values",
      "attributes",
      "attribute_values",
      "product_attribute_values"
    ].filter((tableName) => !tables.has(tableName));

    if (missingColumns.length > 0 || missingTables.length > 0) {
      throw withStatusError(
        "Catalog schema migration is not applied. Run sql-util/catalog-schema-migration.sql before using the admin product editor.",
        500
      );
    }

    const flatResult = await pool.query(
      `
        SELECT column_name
        FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'products'
          AND column_name IN ('weight', 'length', 'width', 'height')
      `
    );
    const flatColumns = new Set(flatResult.rows.map((row) => row.column_name));

    return {
      hasFlatColumns:
        flatColumns.has("weight") &&
        flatColumns.has("length") &&
        flatColumns.has("width") &&
        flatColumns.has("height")
    };
  })();

  schemaStateByPool.set(pool, readyPromise);

  try {
    return await readyPromise;
  } catch (error) {
    schemaStateByPool.delete(pool);
    throw error;
  }
}

function buildProductSelectClause() {
  return `
    SELECT
      p.id,
      p.slug,
      p.title,
      p.subtitle,
      p.description,
      p.status,
      p.product_kind,
      p.availability_mode,
      p.base_price_cents,
      p.compare_at_price_cents,
      p.currency,
      p.is_featured,
      p.is_visible,
      p.inventory_tracking_mode,
      p.inventory_qty,
      p.weight_oz,
      p.length_in,
      p.width_in,
      p.height_in,
      p.lead_time_days_min,
      p.lead_time_days_max,
      p.stripe_product_id,
      p.stripe_tax_code,
      p.sell_price_cents,
      p.days_to_create,
      p.shipping_weight_lbs,
      p.shipping_length_in,
      p.shipping_width_in,
      p.shipping_height_in,
      p.safety_id,
      s.name AS safety_name,
      images.image_urls,
      images.product_images,
      cat.categories,
      tag.tags,
      attr.attributes,
      opt.options,
      var.variants,
      p.created_at,
      p.updated_at
    FROM products p
    LEFT JOIN safety s
      ON s.id = p.safety_id
    LEFT JOIN LATERAL (
      SELECT
        COALESCE(
          array_agg(pi.path ORDER BY pi.sort_order ASC, pi.id ASC),
          ARRAY[]::TEXT[]
        ) AS image_urls,
        COALESCE(
          json_agg(
            json_build_object(
              'id', pi.id,
              'product_id', pi.product_id,
              'path', pi.path,
              'original_path', pi.original_path,
              'thumbnail_path', pi.thumbnail_path,
              'source_width', pi.source_width,
              'source_height', pi.source_height,
              'framing', pi.framing,
              'renditions', pi.renditions,
              'framing_revision', pi.framing_revision,
              'framing_updated_at', pi.framing_updated_at,
              'alt', pi.alt,
              'sort_order', pi.sort_order,
              'variant_ids', (
                SELECT COALESCE(
                  json_agg(piv.variant_id ORDER BY piv.variant_id),
                  '[]'::json
                )
                FROM product_image_variants piv
                WHERE piv.image_id = pi.id
              )
            )
            ORDER BY pi.sort_order ASC, pi.id ASC
          ),
          '[]'::json
        ) AS product_images
      FROM product_images pi
      WHERE pi.product_id = p.id
    ) images ON TRUE
    LEFT JOIN LATERAL (
      SELECT COALESCE(
        json_agg(
          json_build_object(
            'id', c.id,
            'slug', c.slug,
            'name', c.name,
            'description', c.description,
            'sort_order', pc.sort_order,
            'is_primary', pc.is_primary,
            'is_visible', c.is_visible
          )
          ORDER BY pc.is_primary DESC, pc.sort_order ASC, c.sort_order ASC, c.name ASC
        ),
        '[]'::json
      ) AS categories
      FROM product_categories pc
      JOIN categories c
        ON c.id = pc.category_id
      WHERE pc.product_id = p.id
    ) cat ON TRUE
    LEFT JOIN LATERAL (
      SELECT COALESCE(
        json_agg(
          json_build_object(
            'id', t.id,
            'slug', t.slug,
            'name', t.name
          )
          ORDER BY t.name ASC
        ),
        '[]'::json
      ) AS tags
      FROM product_tags pt
      JOIN tags t
        ON t.id = pt.tag_id
      WHERE pt.product_id = p.id
    ) tag ON TRUE
    LEFT JOIN LATERAL (
      SELECT COALESCE(
        json_agg(
          json_build_object(
            'id', a.id,
            'code', a.code,
            'name', a.name,
            'data_type', a.data_type,
            'is_filterable', a.is_filterable,
            'is_visible', a.is_visible,
            'sort_order', a.sort_order,
            'attribute_value_id', pav.attribute_value_id,
            'value_text', pav.value_text,
            'value_number', pav.value_number,
            'value_boolean', pav.value_boolean,
            'enum_value_text', av.value_text,
            'enum_values',
              CASE
                WHEN a.data_type = 'enum' THEN (
                  SELECT COALESCE(
                    json_agg(
                      json_build_object(
                        'id', av2.id,
                        'value_text', av2.value_text,
                        'sort_order', av2.sort_order
                      )
                      ORDER BY av2.sort_order ASC, av2.value_text ASC
                    ),
                    '[]'::json
                  )
                  FROM attribute_values av2
                  WHERE av2.attribute_id = a.id
                )
                ELSE '[]'::json
              END
          )
          ORDER BY a.sort_order ASC, a.name ASC
        ),
        '[]'::json
      ) AS attributes
      FROM product_attribute_values pav
      JOIN attributes a
        ON a.id = pav.attribute_id
      LEFT JOIN attribute_values av
        ON av.id = pav.attribute_value_id
      WHERE pav.product_id = p.id
    ) attr ON TRUE
    LEFT JOIN LATERAL (
      SELECT COALESCE(
        json_agg(
          json_build_object(
            'id', po.id,
            'name', po.name,
            'sort_order', po.sort_order,
            'values', (
              SELECT COALESCE(
                json_agg(
                  json_build_object(
                    'id', pov.id,
                    'value', pov.value,
                    'sort_order', pov.sort_order
                  )
                  ORDER BY pov.sort_order ASC, pov.value ASC
                ),
                '[]'::json
              )
              FROM product_option_values pov
              WHERE pov.option_id = po.id
            )
          )
          ORDER BY po.sort_order ASC, po.name ASC
        ),
        '[]'::json
      ) AS options
      FROM product_options po
      WHERE po.product_id = p.id
    ) opt ON TRUE
    LEFT JOIN LATERAL (
      SELECT COALESCE(
        json_agg(
          json_build_object(
            'id', pv.id,
            'sku', pv.sku,
            'title', pv.title,
            'price_delta_cents', pv.price_delta_cents,
            'inventory_qty', pv.inventory_qty,
            'weight_oz', pv.weight_oz,
            'length_in', pv.length_in,
            'width_in', pv.width_in,
            'height_in', pv.height_in,
            'sort_order', pv.sort_order,
            'is_default', pv.is_default,
            'is_visible', pv.is_visible,
            'stripe_price_id', pv.stripe_price_id,
            'created_at', pv.created_at,
            'updated_at', pv.updated_at,
            'option_values', (
              SELECT COALESCE(
                json_agg(
                  json_build_object(
                    'option_id', po.id,
                    'option_name', po.name,
                    'option_value_id', pov.id,
                    'value', pov.value
                  )
                  ORDER BY po.sort_order ASC, pov.sort_order ASC, pov.value ASC
                ),
                '[]'::json
              )
              FROM variant_option_values vov
              JOIN product_options po
                ON po.id = vov.option_id
              JOIN product_option_values pov
                ON pov.id = vov.option_value_id
              WHERE vov.variant_id = pv.id
            )
          )
          ORDER BY pv.sort_order ASC, pv.created_at ASC, pv.id ASC
        ),
        '[]'::json
      ) AS variants
      FROM product_variants pv
      WHERE pv.product_id = p.id
    ) var ON TRUE
  `;
}

async function getProductById(client, productId) {
  const result = await client.query(
    `
      ${buildProductSelectClause()}
      WHERE p.id = $1
      LIMIT 1
    `,
    [productId]
  );

  return result.rows[0] || null;
}

async function listProducts(pool, options) {
  await ensureProductSchema(pool);

  const productId = options && options.productId ? String(options.productId) : "";
  if (productId) {
    const product = await getProductById(pool, productId);
    return product ? [product] : [];
  }

  const result = await pool.query(
    `
      ${buildProductSelectClause()}
      ORDER BY p.created_at DESC, p.id ASC
    `
  );
  return result.rows;
}

function normalizeProductInput(input) {
  const id = trimString(input.id);
  const title = trimString(input.title);
  const description = trimString(input.description);

  if (!id) {
    throw withStatusError("id is required", 400);
  }
  if (!title) {
    throw withStatusError("title is required", 400);
  }
  if (!description) {
    throw withStatusError("description is required", 400);
  }

  const slug = trimString(input.slug) || slugify(title);
  const status = trimString(input.status) || "active";
  const productKind = trimString(input.product_kind) || "repeatable";
  const explicitAvailabilityMode = trimString(input.availability_mode);
  const inferredHasLeadTime =
    (toNumberOrNull(input.lead_time_days_max) ?? toNumberOrNull(input.days_to_create) ?? 0) > 0;
  const availabilityMode = explicitAvailabilityMode || (inferredHasLeadTime ? "made_to_order" : "ready_to_ship");

  if (!PRODUCT_SLUG_PATTERN.test(slug)) {
    throw withStatusError(
      "slug may only use lowercase letters, numbers, and single hyphens between words",
      400
    );
  }

  if (!PRODUCT_STATUS_OPTIONS.has(status)) {
    throw withStatusError("status is invalid", 400);
  }
  if (!PRODUCT_KIND_OPTIONS.has(productKind)) {
    throw withStatusError("product_kind is invalid", 400);
  }
  if (!AVAILABILITY_MODE_OPTIONS.has(availabilityMode)) {
    throw withStatusError("availability_mode is invalid", 400);
  }
  if (productKind === "digital" && availabilityMode !== "instant_download") {
    throw withStatusError("Digital products must use instant_download availability", 400);
  }

  const basePriceCents =
    toIntegerOrNull(input.base_price_cents) ?? toIntegerOrNull(input.sell_price_cents);
  if (basePriceCents === null || basePriceCents < 0) {
    throw withStatusError("base_price_cents must be a non-negative integer", 400);
  }

  const compareAtPriceCents = toIntegerOrNull(input.compare_at_price_cents);
  if (compareAtPriceCents !== null && compareAtPriceCents < basePriceCents) {
    throw withStatusError("compare_at_price_cents must be greater than or equal to base_price_cents", 400);
  }

  const inventoryTrackingMode =
    trimString(input.inventory_tracking_mode) || "none";
  if (!INVENTORY_TRACKING_MODE_OPTIONS.has(inventoryTrackingMode)) {
    throw withStatusError("inventory_tracking_mode is invalid", 400);
  }

  const inventoryQty = toIntegerOrNull(input.inventory_qty);
  if (inventoryQty !== null && inventoryQty < 0) {
    throw withStatusError("inventory_qty must be a non-negative integer", 400);
  }
  if (inventoryTrackingMode === "per_product" && inventoryQty === null) {
    throw withStatusError("inventory_qty is required when inventory_tracking_mode is per_product", 400);
  }

  const leadTimeMin =
    toNumberOrNull(input.lead_time_days_min) ?? toNumberOrNull(input.days_to_create) ?? 0;
  const leadTimeMax =
    toNumberOrNull(input.lead_time_days_max) ?? toNumberOrNull(input.days_to_create) ?? leadTimeMin;
  if (leadTimeMin < 0 || leadTimeMax < 0 || leadTimeMin > leadTimeMax) {
    throw withStatusError("lead_time_days_min and lead_time_days_max are invalid", 400);
  }
  if (productKind === "digital" && (leadTimeMin !== 0 || leadTimeMax !== 0)) {
    throw withStatusError("Digital products cannot have production lead time", 400);
  }

  const weightOz = normalizeProductMeasurement(input.weight_oz);
  const lengthIn = normalizeProductMeasurement(input.length_in ?? input.length);
  const widthIn = normalizeProductMeasurement(input.width_in ?? input.width);
  const heightIn = normalizeProductMeasurement(input.height_in ?? input.height);
  if (
    productKind === "digital" &&
    (inventoryTrackingMode !== "none" ||
      inventoryQty !== null ||
      weightOz !== null ||
      lengthIn !== null ||
      widthIn !== null ||
      heightIn !== null)
  ) {
    throw withStatusError(
      "Digital products cannot use inventory tracking or shipping measurements",
      400
    );
  }

  const currency = trimString(input.currency) || "USD";
  const safetyId = toIntegerOrNull(input.safety_id);

  return {
    id,
    slug,
    title,
    subtitle: trimString(input.subtitle) || null,
    description,
    status,
    productKind,
    availabilityMode,
    basePriceCents,
    compareAtPriceCents,
    currency,
    isFeatured: toBooleanOrDefault(input.is_featured, false),
    isVisible: toBooleanOrDefault(input.is_visible, true),
    inventoryTrackingMode,
    inventoryQty,
    weightOz,
    lengthIn,
    widthIn,
    heightIn,
    leadTimeMin,
    leadTimeMax,
    stripeProductId: trimString(input.stripe_product_id) || null,
    stripeTaxCode: trimString(input.stripe_tax_code) || null,
    safetyId,
    categories: toJsonArray(input.categories),
    tags: toJsonArray(input.tags),
    attributes: toJsonArray(input.attributes),
    options: toJsonArray(input.options),
    variants: toJsonArray(input.variants)
  };
}

async function syncFlatColumnsForProduct(client, productId, normalizedProduct, hasFlatColumns) {
  if (!hasFlatColumns) {
    return;
  }

  const weightLbs =
    normalizedProduct.weightOz === null ? null : Math.round((normalizedProduct.weightOz / 16) * 10000) / 10000;

  await client.query(
    `
      UPDATE products
      SET
        weight = $2,
        length = $3,
        width = $4,
        height = $5
      WHERE id = $1
    `,
    [productId, weightLbs, normalizedProduct.lengthIn, normalizedProduct.widthIn, normalizedProduct.heightIn]
  );
}

async function replaceProductCategories(client, productId, categories) {
  await client.query(`DELETE FROM product_categories WHERE product_id = $1`, [productId]);

  const normalizedCategories = [];
  const seenSlugs = new Set();
  for (const [index, rawCategory] of categories.entries()) {
    if (!rawCategory || typeof rawCategory !== "object") {
      continue;
    }

    const slug = trimString(rawCategory.slug) || slugify(rawCategory.name || rawCategory.id || `category-${index + 1}`);
    if (seenSlugs.has(slug)) {
      continue;
    }
    seenSlugs.add(slug);

    normalizedCategories.push({
      id: trimString(rawCategory.id) || `cat_${identifierify(slug)}`,
      slug,
      name: trimString(rawCategory.name) || titleizeSlug(slug),
      description: trimString(rawCategory.description) || null,
      sortOrder: toIntegerOrNull(rawCategory.sort_order) ?? index,
      isPrimary: rawCategory.is_primary === true
    });
  }

  let primaryAssigned = false;
  for (const category of normalizedCategories) {
    const categoryResult = await client.query(
      `
        INSERT INTO categories (
          id,
          slug,
          name,
          description,
          sort_order,
          is_visible
        )
        VALUES ($1, $2, $3, $4, $5, true)
        ON CONFLICT (slug) DO UPDATE
        SET
          name = EXCLUDED.name,
          description = EXCLUDED.description,
          sort_order = EXCLUDED.sort_order,
          updated_at = NOW()
        RETURNING id
      `,
      [category.id, category.slug, category.name, category.description, category.sortOrder]
    );

    const categoryId = categoryResult.rows[0].id;
    const isPrimary = category.isPrimary === true && !primaryAssigned;
    if (isPrimary) {
      primaryAssigned = true;
    }

    await client.query(
      `
        INSERT INTO product_categories (
          product_id,
          category_id,
          sort_order,
          is_primary
        )
        VALUES ($1, $2, $3, $4)
      `,
      [productId, categoryId, category.sortOrder, isPrimary]
    );
  }
}

async function replaceProductTags(client, productId, tags) {
  await client.query(`DELETE FROM product_tags WHERE product_id = $1`, [productId]);

  const normalizedTags = [];
  const seenSlugs = new Set();
  for (const [index, rawTag] of tags.entries()) {
    if (!rawTag || typeof rawTag !== "object") {
      continue;
    }

    const slug = trimString(rawTag.slug) || slugify(rawTag.name || rawTag.id || `tag-${index + 1}`);
    if (seenSlugs.has(slug)) {
      continue;
    }
    seenSlugs.add(slug);

    normalizedTags.push({
      id: trimString(rawTag.id) || `tag_${identifierify(slug)}`,
      slug,
      name: trimString(rawTag.name) || titleizeSlug(slug)
    });
  }

  for (const tag of normalizedTags) {
    const tagResult = await client.query(
      `
        INSERT INTO tags (id, slug, name)
        VALUES ($1, $2, $3)
        ON CONFLICT (slug) DO UPDATE
        SET
          name = EXCLUDED.name,
          updated_at = NOW()
        RETURNING id
      `,
      [tag.id, tag.slug, tag.name]
    );

    await client.query(
      `
        INSERT INTO product_tags (product_id, tag_id)
        VALUES ($1, $2)
      `,
      [productId, tagResult.rows[0].id]
    );
  }
}

async function upsertAttributeDefinition(client, rawAttribute, index) {
  const code = trimString(rawAttribute.code) || identifierify(rawAttribute.name || `attribute_${index + 1}`);
  const name = trimString(rawAttribute.name) || titleizeSlug(code);
  const dataType = trimString(rawAttribute.data_type) || "text";
  if (!ATTRIBUTE_DATA_TYPE_OPTIONS.has(dataType)) {
    throw withStatusError(`attributes[${index}].data_type is invalid`, 400);
  }

  const result = await client.query(
    `
      INSERT INTO attributes (
        id,
        code,
        name,
        data_type,
        is_filterable,
        is_visible,
        sort_order
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (code) DO UPDATE
      SET
        name = EXCLUDED.name,
        data_type = EXCLUDED.data_type,
        is_filterable = EXCLUDED.is_filterable,
        is_visible = EXCLUDED.is_visible,
        sort_order = EXCLUDED.sort_order,
        updated_at = NOW()
      RETURNING id, code, data_type
    `,
    [
      trimString(rawAttribute.id) || `attr_${identifierify(code)}`,
      code,
      name,
      dataType,
      toBooleanOrDefault(rawAttribute.is_filterable, false),
      toBooleanOrDefault(rawAttribute.is_visible, true),
      toIntegerOrNull(rawAttribute.sort_order) ?? index
    ]
  );

  return result.rows[0];
}

async function ensureAttributeEnumValues(client, attributeId, rawAttribute, code) {
  const inputValues = [];
  const seen = new Set();

  for (const [index, rawEnumValue] of toJsonArray(rawAttribute.enum_values).entries()) {
    let valueText = "";
    let sortOrder = index;
    let id = "";

    if (typeof rawEnumValue === "string") {
      valueText = trimString(rawEnumValue);
    } else if (rawEnumValue && typeof rawEnumValue === "object") {
      valueText =
        trimString(rawEnumValue.value_text) ||
        trimString(rawEnumValue.value) ||
        trimString(rawEnumValue.label);
      sortOrder = toIntegerOrNull(rawEnumValue.sort_order) ?? index;
      id = trimString(rawEnumValue.id);
    }

    if (!valueText || seen.has(valueText.toLowerCase())) {
      continue;
    }

    seen.add(valueText.toLowerCase());
    inputValues.push({
      id: id || `attrv_${identifierify(code)}_${identifierify(valueText)}`,
      valueText,
      sortOrder
    });
  }

  for (const enumValue of inputValues) {
    await client.query(
      `
        INSERT INTO attribute_values (
          id,
          attribute_id,
          value_text,
          sort_order
        )
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (attribute_id, value_text) DO UPDATE
        SET
          sort_order = EXCLUDED.sort_order,
          updated_at = NOW()
      `,
      [enumValue.id, attributeId, enumValue.valueText, enumValue.sortOrder]
    );
  }
}

async function replaceProductAttributes(client, productId, attributes) {
  await client.query(`DELETE FROM product_attribute_values WHERE product_id = $1`, [productId]);

  for (const [index, rawAttribute] of attributes.entries()) {
    if (!rawAttribute || typeof rawAttribute !== "object") {
      continue;
    }

    const attribute = await upsertAttributeDefinition(client, rawAttribute, index);

    if (attribute.data_type === "enum") {
      await ensureAttributeEnumValues(client, attribute.id, rawAttribute, attribute.code);

      const selectedEnumValueText = readAttributeTypedValue(rawAttribute, "enum");
      if (!selectedEnumValueText) {
        continue;
      }

      const enumResult = await client.query(
        `
          INSERT INTO attribute_values (
            id,
            attribute_id,
            value_text,
            sort_order
          )
          VALUES ($1, $2, $3, $4)
          ON CONFLICT (attribute_id, value_text) DO UPDATE
          SET updated_at = NOW()
          RETURNING id
        `,
        [
          trimString(rawAttribute.attribute_value_id) ||
            `attrv_${identifierify(attribute.code)}_${identifierify(selectedEnumValueText)}`,
          attribute.id,
          selectedEnumValueText,
          0
        ]
      );

      await client.query(
        `
          INSERT INTO product_attribute_values (
            product_id,
            attribute_id,
            attribute_value_id
          )
          VALUES ($1, $2, $3)
        `,
        [productId, attribute.id, enumResult.rows[0].id]
      );
      continue;
    }

    if (attribute.data_type === "number") {
      const valueNumber = readAttributeTypedValue(rawAttribute, "number");
      if (valueNumber === null) {
        continue;
      }

      await client.query(
        `
          INSERT INTO product_attribute_values (
            product_id,
            attribute_id,
            value_number
          )
          VALUES ($1, $2, $3)
        `,
        [productId, attribute.id, valueNumber]
      );
      continue;
    }

    if (attribute.data_type === "boolean") {
      const valueBoolean = readAttributeTypedValue(rawAttribute, "boolean");
      if (valueBoolean === null) {
        continue;
      }

      await client.query(
        `
          INSERT INTO product_attribute_values (
            product_id,
            attribute_id,
            value_boolean
          )
          VALUES ($1, $2, $3)
        `,
        [productId, attribute.id, valueBoolean]
      );
      continue;
    }

    const valueText = readAttributeTypedValue(rawAttribute, "text");
    if (!valueText) {
      continue;
    }

    await client.query(
      `
        INSERT INTO product_attribute_values (
          product_id,
          attribute_id,
          value_text
        )
        VALUES ($1, $2, $3)
      `,
      [productId, attribute.id, valueText]
    );
  }
}

async function replaceProductOptionsAndVariants(client, productId, options, variants) {
  await client.query(`DELETE FROM product_variants WHERE product_id = $1`, [productId]);
  await client.query(`DELETE FROM product_options WHERE product_id = $1`, [productId]);

  const optionMapById = new Map();
  const optionMapByName = new Map();
  const optionValueMapById = new Map();
  const optionValueMapByPair = new Map();

  for (const [optionIndex, rawOption] of options.entries()) {
    if (!rawOption || typeof rawOption !== "object") {
      continue;
    }

    const optionName = trimString(rawOption.name);
    if (!optionName) {
      continue;
    }

    const optionId =
      trimString(rawOption.id) ||
      `opt_${identifierify(productId)}_${identifierify(optionName)}`;
    const sortOrder = toIntegerOrNull(rawOption.sort_order) ?? optionIndex;

    await client.query(
      `
        INSERT INTO product_options (
          id,
          product_id,
          name,
          sort_order
        )
        VALUES ($1, $2, $3, $4)
      `,
      [optionId, productId, optionName, sortOrder]
    );

    const optionRecord = {
      id: optionId,
      name: optionName
    };
    optionMapById.set(optionId, optionRecord);
    optionMapByName.set(optionName.toLowerCase(), optionRecord);

    for (const [valueIndex, rawValue] of toJsonArray(rawOption.values).entries()) {
      if (!rawValue || typeof rawValue !== "object") {
        continue;
      }

      const valueText = trimString(rawValue.value);
      if (!valueText) {
        continue;
      }

      const optionValueId =
        trimString(rawValue.id) ||
        `optv_${identifierify(productId)}_${identifierify(optionName)}_${identifierify(valueText)}`;
      const optionValueSortOrder = toIntegerOrNull(rawValue.sort_order) ?? valueIndex;

      await client.query(
        `
          INSERT INTO product_option_values (
            id,
            option_id,
            value,
            sort_order
          )
          VALUES ($1, $2, $3, $4)
        `,
        [optionValueId, optionId, valueText, optionValueSortOrder]
      );

      const optionValueRecord = {
        id: optionValueId,
        optionId,
        optionName,
        value: valueText
      };
      optionValueMapById.set(optionValueId, optionValueRecord);
      optionValueMapByPair.set(
        `${optionName.toLowerCase()}::${valueText.toLowerCase()}`,
        optionValueRecord
      );
    }
  }

  let defaultAssigned = false;
  for (const [variantIndex, rawVariant] of variants.entries()) {
    if (!rawVariant || typeof rawVariant !== "object") {
      continue;
    }

    const sku = trimString(rawVariant.sku) || null;
    const title = trimString(rawVariant.title) || null;
    const variantId =
      trimString(rawVariant.id) ||
      (sku ? `var_${identifierify(sku)}` : `var_${identifierify(productId)}_${identifierify(title || `variant_${variantIndex + 1}`)}`);
    const isDefault = rawVariant.is_default === true && !defaultAssigned;
    if (isDefault) {
      defaultAssigned = true;
    }

    await client.query(
      `
        INSERT INTO product_variants (
          id,
          product_id,
          sku,
          title,
          price_delta_cents,
          inventory_qty,
          weight_oz,
          length_in,
          width_in,
          height_in,
          sort_order,
          is_default,
          is_visible,
          stripe_price_id
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
      `,
      [
        variantId,
        productId,
        sku,
        title,
        toIntegerOrNull(rawVariant.price_delta_cents) || 0,
        toIntegerOrNull(rawVariant.inventory_qty),
        normalizeProductMeasurement(rawVariant.weight_oz),
        normalizeProductMeasurement(rawVariant.length_in),
        normalizeProductMeasurement(rawVariant.width_in),
        normalizeProductMeasurement(rawVariant.height_in),
        toIntegerOrNull(rawVariant.sort_order) ?? variantIndex,
        isDefault,
        toBooleanOrDefault(rawVariant.is_visible, true),
        trimString(rawVariant.stripe_price_id) || null
      ]
    );

    const normalizedSelections = [];
    const seenOptionIds = new Set();
    for (const rawSelection of toJsonArray(rawVariant.option_values)) {
      if (!rawSelection || typeof rawSelection !== "object") {
        continue;
      }

      let resolvedOptionValue = null;
      const optionValueId = trimString(rawSelection.option_value_id);
      if (optionValueId && optionValueMapById.has(optionValueId)) {
        resolvedOptionValue = optionValueMapById.get(optionValueId);
      } else {
        const optionName = trimString(rawSelection.option_name);
        const valueText =
          trimString(rawSelection.value) || trimString(rawSelection.value_text);
        const lookupKey = `${optionName.toLowerCase()}::${valueText.toLowerCase()}`;
        if (optionName && valueText && optionValueMapByPair.has(lookupKey)) {
          resolvedOptionValue = optionValueMapByPair.get(lookupKey);
        } else {
          const fallbackOptionId = trimString(rawSelection.option_id);
          const fallbackValueId = trimString(rawSelection.option_value_id);
          if (fallbackOptionId && fallbackValueId && optionValueMapById.has(fallbackValueId)) {
            resolvedOptionValue = optionValueMapById.get(fallbackValueId);
          }
        }
      }

      if (!resolvedOptionValue || seenOptionIds.has(resolvedOptionValue.optionId)) {
        continue;
      }

      seenOptionIds.add(resolvedOptionValue.optionId);
      normalizedSelections.push(resolvedOptionValue);
    }

    for (const selection of normalizedSelections) {
      await client.query(
        `
          INSERT INTO variant_option_values (
            product_id,
            variant_id,
            option_id,
            option_value_id
          )
          VALUES ($1, $2, $3, $4)
        `,
        [productId, variantId, selection.optionId, selection.id]
      );
    }
  }
}

async function upsertProduct(pool, rawProduct) {
  const schemaState = await ensureProductSchema(pool);
  const product = normalizeProductInput(rawProduct);
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    if (product.productKind === "digital" && product.status === "active") {
      const assetResult = await client.query(
        `
          SELECT 1
          FROM product_digital_assets
          WHERE product_id = $1
            AND status = 'active'
          LIMIT 1
        `,
        [product.id]
      );
      if (assetResult.rowCount === 0) {
        throw withStatusError(
          "Upload at least one active PDF before publishing a digital product",
          409
        );
      }
    }

    const shippingWeightLbs =
      product.weightOz === null ? null : Math.round((product.weightOz / 16) * 10000) / 10000;

    const productResult = await client.query(
      `
        INSERT INTO products (
          id,
          slug,
          title,
          subtitle,
          description,
          status,
          product_kind,
          availability_mode,
          base_price_cents,
          compare_at_price_cents,
          currency,
          is_featured,
          is_visible,
          inventory_tracking_mode,
          inventory_qty,
          weight_oz,
          length_in,
          width_in,
          height_in,
          lead_time_days_min,
          lead_time_days_max,
          stripe_product_id,
          stripe_tax_code,
          safety_id,
          sell_price_cents,
          days_to_create,
          shipping_weight_lbs,
          shipping_length_in,
          shipping_width_in,
          shipping_height_in,
          created_at,
          updated_at
        )
        VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
          $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
          $21, $22, $23, $24, $25, $26, $27, $28, $29, $30,
          NOW(), NOW()
        )
        ON CONFLICT (id) DO UPDATE
        SET
          slug = EXCLUDED.slug,
          title = EXCLUDED.title,
          subtitle = EXCLUDED.subtitle,
          description = EXCLUDED.description,
          status = EXCLUDED.status,
          product_kind = EXCLUDED.product_kind,
          availability_mode = EXCLUDED.availability_mode,
          base_price_cents = EXCLUDED.base_price_cents,
          compare_at_price_cents = EXCLUDED.compare_at_price_cents,
          currency = EXCLUDED.currency,
          is_featured = EXCLUDED.is_featured,
          is_visible = EXCLUDED.is_visible,
          inventory_tracking_mode = EXCLUDED.inventory_tracking_mode,
          inventory_qty = EXCLUDED.inventory_qty,
          weight_oz = EXCLUDED.weight_oz,
          length_in = EXCLUDED.length_in,
          width_in = EXCLUDED.width_in,
          height_in = EXCLUDED.height_in,
          lead_time_days_min = EXCLUDED.lead_time_days_min,
          lead_time_days_max = EXCLUDED.lead_time_days_max,
          stripe_product_id = EXCLUDED.stripe_product_id,
          stripe_tax_code = EXCLUDED.stripe_tax_code,
          safety_id = EXCLUDED.safety_id,
          sell_price_cents = EXCLUDED.sell_price_cents,
          days_to_create = EXCLUDED.days_to_create,
          shipping_weight_lbs = EXCLUDED.shipping_weight_lbs,
          shipping_length_in = EXCLUDED.shipping_length_in,
          shipping_width_in = EXCLUDED.shipping_width_in,
          shipping_height_in = EXCLUDED.shipping_height_in,
          updated_at = NOW()
        RETURNING (xmax = 0) AS inserted
      `,
      [
        product.id,
        product.slug,
        product.title,
        product.subtitle,
        product.description,
        product.status,
        product.productKind,
        product.availabilityMode,
        product.basePriceCents,
        product.compareAtPriceCents,
        product.currency,
        product.isFeatured,
        product.isVisible,
        product.inventoryTrackingMode,
        product.inventoryQty,
        product.weightOz,
        product.lengthIn,
        product.widthIn,
        product.heightIn,
        product.leadTimeMin,
        product.leadTimeMax,
        product.stripeProductId,
        product.stripeTaxCode,
        product.safetyId,
        product.basePriceCents,
        product.leadTimeMax,
        shippingWeightLbs,
        product.lengthIn,
        product.widthIn,
        product.heightIn
      ]
    );

    await replaceProductCategories(client, product.id, product.categories);
    await replaceProductTags(client, product.id, product.tags);
    await replaceProductAttributes(client, product.id, product.attributes);
    await replaceProductOptionsAndVariants(client, product.id, product.options, product.variants);
    await syncFlatColumnsForProduct(client, product.id, product, schemaState.hasFlatColumns);

    await client.query("COMMIT");

    const savedProduct = await getProductById(pool, product.id);
    return {
      ...savedProduct,
      inserted: productResult.rows[0] ? productResult.rows[0].inserted === true : false
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function deleteProductById(pool, productId) {
  await ensureProductSchema(pool);
  const result = await pool.query(
    `
      DELETE FROM products
      WHERE id = $1
    `,
    [productId]
  );

  return result.rowCount > 0;
}

async function listProductTags(pool) {
  await ensureProductSchema(pool);

  const result = await pool.query(
    `
      SELECT
        t.id,
        t.slug,
        t.name,
        COUNT(DISTINCT pt.product_id) AS product_count
      FROM tags t
      LEFT JOIN product_tags pt
        ON pt.tag_id = t.id
      GROUP BY
        t.id,
        t.slug,
        t.name
      ORDER BY t.name ASC, t.slug ASC, t.id ASC
    `
  );

  return result.rows;
}

async function listCategoryDefinitions(pool) {
  await ensureProductSchema(pool);

  const result = await pool.query(
    `
      SELECT
        c.id,
        c.slug,
        c.name,
        c.description,
        c.parent_category_id,
        parent.name AS parent_category_name,
        c.sort_order,
        c.is_visible,
        COUNT(DISTINCT pc.product_id) AS product_count,
        c.created_at,
        c.updated_at
      FROM categories c
      LEFT JOIN categories parent
        ON parent.id = c.parent_category_id
      LEFT JOIN product_categories pc
        ON pc.category_id = c.id
      GROUP BY
        c.id,
        c.slug,
        c.name,
        c.description,
        c.parent_category_id,
        parent.name,
        c.sort_order,
        c.is_visible,
        c.created_at,
        c.updated_at
      ORDER BY c.sort_order ASC, c.name ASC, c.id ASC
    `
  );

  return result.rows;
}

function normalizeCategoryDefinitionInput(rawCategory) {
  if (!rawCategory || typeof rawCategory !== "object") {
    throw withStatusError("Request body must be a JSON object", 400);
  }

  const providedId = trimString(rawCategory.id);
  const slug = trimString(rawCategory.slug) || slugify(rawCategory.name || providedId);
  const name = trimString(rawCategory.name) || titleizeSlug(slug);
  if (!slug) {
    throw withStatusError("slug is required", 400);
  }
  if (!name) {
    throw withStatusError("name is required", 400);
  }

  const id = providedId || `cat_${identifierify(slug)}`;
  const parentCategoryId = trimString(rawCategory.parent_category_id) || null;
  if (parentCategoryId && parentCategoryId === id) {
    throw withStatusError("parent_category_id cannot match id", 400);
  }

  return {
    id,
    slug,
    name,
    description: trimString(rawCategory.description) || null,
    parentCategoryId,
    sortOrder: toIntegerOrNull(rawCategory.sort_order) ?? 0,
    isVisible: toBooleanOrDefault(rawCategory.is_visible, true)
  };
}

async function upsertCategoryDefinition(pool, rawCategory) {
  await ensureProductSchema(pool);
  const category = normalizeCategoryDefinitionInput(rawCategory);

  const result = await pool.query(
    `
      INSERT INTO categories (
        id,
        slug,
        name,
        description,
        parent_category_id,
        sort_order,
        is_visible,
        created_at,
        updated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NOW())
      ON CONFLICT (id) DO UPDATE
      SET
        slug = EXCLUDED.slug,
        name = EXCLUDED.name,
        description = EXCLUDED.description,
        parent_category_id = EXCLUDED.parent_category_id,
        sort_order = EXCLUDED.sort_order,
        is_visible = EXCLUDED.is_visible,
        updated_at = NOW()
      RETURNING id
    `,
    [
      category.id,
      category.slug,
      category.name,
      category.description,
      category.parentCategoryId,
      category.sortOrder,
      category.isVisible
    ]
  );

  const savedCategories = await listCategoryDefinitions(pool);
  return savedCategories.find((savedCategory) => savedCategory.id === result.rows[0].id) || null;
}

async function deleteCategoryDefinition(pool, categoryId) {
  await ensureProductSchema(pool);

  const usageResult = await pool.query(
    `
      SELECT COUNT(*) AS product_count
      FROM product_categories
      WHERE category_id = $1
    `,
    [categoryId]
  );

  if (Number(usageResult.rows[0] && usageResult.rows[0].product_count) > 0) {
    throw withStatusError("Category is in use by one or more products", 409);
  }

  const result = await pool.query(
    `
      DELETE FROM categories
      WHERE id = $1
    `,
    [categoryId]
  );

  return result.rowCount > 0;
}

async function listAttributeDefinitions(pool) {
  await ensureProductSchema(pool);

  const result = await pool.query(
    `
      SELECT
        a.id,
        a.code,
        a.name,
        a.data_type,
        a.is_filterable,
        a.is_visible,
        a.sort_order,
        COUNT(DISTINCT pav.product_id) AS product_count,
        COALESCE(
          json_agg(
            DISTINCT jsonb_build_object(
              'id', av.id,
              'value_text', av.value_text,
              'sort_order', av.sort_order,
              'product_count', (
                SELECT COUNT(*)
                FROM product_attribute_values pav2
                WHERE pav2.attribute_value_id = av.id
              )
            )
          ) FILTER (WHERE av.id IS NOT NULL),
          '[]'::json
        ) AS enum_values,
        a.created_at,
        a.updated_at
      FROM attributes a
      LEFT JOIN attribute_values av
        ON av.attribute_id = a.id
      LEFT JOIN product_attribute_values pav
        ON pav.attribute_id = a.id
      GROUP BY
        a.id,
        a.code,
        a.name,
        a.data_type,
        a.is_filterable,
        a.is_visible,
        a.sort_order,
        a.created_at,
        a.updated_at
      ORDER BY a.sort_order ASC, a.name ASC, a.id ASC
    `
  );

  return result.rows;
}

function normalizeManagedEnumValues(enumValues, code) {
  const normalizedValues = [];
  const seenIds = new Set();
  const seenTexts = new Set();

  for (const [index, rawEnumValue] of toJsonArray(enumValues).entries()) {
    let id = "";
    let valueText = "";
    let sortOrder = index;

    if (typeof rawEnumValue === "string") {
      valueText = trimString(rawEnumValue);
    } else if (rawEnumValue && typeof rawEnumValue === "object") {
      id = trimString(rawEnumValue.id);
      valueText =
        trimString(rawEnumValue.value_text) ||
        trimString(rawEnumValue.value) ||
        trimString(rawEnumValue.label);
      sortOrder = toIntegerOrNull(rawEnumValue.sort_order) ?? index;
    }

    const lowerValueText = valueText.toLowerCase();
    if (!valueText || seenTexts.has(lowerValueText) || (id && seenIds.has(id))) {
      continue;
    }

    if (id) {
      seenIds.add(id);
    }
    seenTexts.add(lowerValueText);
    normalizedValues.push({
      id: id || `attrv_${identifierify(code)}_${identifierify(valueText)}`,
      valueText,
      sortOrder
    });
  }

  return normalizedValues;
}

async function syncManagedAttributeEnumValues(client, attributeId, code, enumValues) {
  const normalizedValues = normalizeManagedEnumValues(enumValues, code);
  const keepIds = new Set();

  for (const [index, enumValue] of normalizedValues.entries()) {
    if (trimString(enumValue.id)) {
      const updateResult = await client.query(
        `
          UPDATE attribute_values
          SET
            value_text = $3,
            sort_order = $4
          WHERE id = $1
            AND attribute_id = $2
          RETURNING id
        `,
        [enumValue.id, attributeId, enumValue.valueText, enumValue.sortOrder ?? index]
      );

      if (updateResult.rowCount > 0) {
        keepIds.add(updateResult.rows[0].id);
        continue;
      }
    }

    const upsertResult = await client.query(
      `
        INSERT INTO attribute_values (
          id,
          attribute_id,
          value_text,
          sort_order
        )
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (attribute_id, value_text) DO UPDATE
        SET
          sort_order = EXCLUDED.sort_order,
          updated_at = NOW()
        RETURNING id
      `,
      [enumValue.id, attributeId, enumValue.valueText, enumValue.sortOrder ?? index]
    );

    keepIds.add(upsertResult.rows[0].id);
  }

  const existingValues = await client.query(
    `
      SELECT
        av.id,
        (
          SELECT COUNT(*)
          FROM product_attribute_values pav
          WHERE pav.attribute_value_id = av.id
        ) AS product_count
      FROM attribute_values av
      WHERE av.attribute_id = $1
    `,
    [attributeId]
  );

  for (const row of existingValues.rows) {
    if (keepIds.has(row.id)) {
      continue;
    }

    if (Number(row.product_count) > 0) {
      throw withStatusError("Cannot remove an enum value that is assigned to products", 409);
    }

    await client.query(`DELETE FROM attribute_values WHERE id = $1`, [row.id]);
  }
}

function normalizeAttributeDefinitionInput(rawAttribute) {
  if (!rawAttribute || typeof rawAttribute !== "object") {
    throw withStatusError("Request body must be a JSON object", 400);
  }

  const providedId = trimString(rawAttribute.id);
  const code = trimString(rawAttribute.code) || identifierify(rawAttribute.name || providedId);
  const name = trimString(rawAttribute.name) || titleizeSlug(code);
  const dataType = trimString(rawAttribute.data_type) || "text";

  if (!code) {
    throw withStatusError("code is required", 400);
  }

  if (!name) {
    throw withStatusError("name is required", 400);
  }

  if (!ATTRIBUTE_DATA_TYPE_OPTIONS.has(dataType)) {
    throw withStatusError("data_type is invalid", 400);
  }

  return {
    id: providedId || `attr_${identifierify(code)}`,
    code,
    name,
    dataType,
    isFilterable: toBooleanOrDefault(rawAttribute.is_filterable, false),
    isVisible: toBooleanOrDefault(rawAttribute.is_visible, true),
    sortOrder: toIntegerOrNull(rawAttribute.sort_order) ?? 0,
    enumValues: toJsonArray(rawAttribute.enum_values)
  };
}

async function upsertAttributeDefinitionRecord(pool, rawAttribute) {
  await ensureProductSchema(pool);
  const attribute = normalizeAttributeDefinitionInput(rawAttribute);
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const existingResult = await client.query(
      `
        SELECT
          a.id,
          a.data_type,
          (
            SELECT COUNT(*)
            FROM product_attribute_values pav
            WHERE pav.attribute_id = a.id
          ) AS product_count
        FROM attributes a
        WHERE a.id = $1 OR a.code = $2
        LIMIT 1
      `,
      [attribute.id, attribute.code]
    );

    const existing = existingResult.rows[0] || null;
    if (
      existing &&
      existing.data_type !== attribute.dataType &&
      Number(existing.product_count) > 0
    ) {
      throw withStatusError("Cannot change data_type for an attribute that is assigned to products", 409);
    }

    const upsertResult = await client.query(
      `
        INSERT INTO attributes (
          id,
          code,
          name,
          data_type,
          is_filterable,
          is_visible,
          sort_order,
          created_at,
          updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NOW())
        ON CONFLICT (id) DO UPDATE
        SET
          code = EXCLUDED.code,
          name = EXCLUDED.name,
          data_type = EXCLUDED.data_type,
          is_filterable = EXCLUDED.is_filterable,
          is_visible = EXCLUDED.is_visible,
          sort_order = EXCLUDED.sort_order,
          updated_at = NOW()
        RETURNING id, code, data_type
      `,
      [
        attribute.id,
        attribute.code,
        attribute.name,
        attribute.dataType,
        attribute.isFilterable,
        attribute.isVisible,
        attribute.sortOrder
      ]
    );

    const savedAttribute = upsertResult.rows[0];

    if (savedAttribute.data_type === "enum") {
      await syncManagedAttributeEnumValues(
        client,
        savedAttribute.id,
        savedAttribute.code,
        attribute.enumValues
      );
    } else {
      const enumUsageResult = await client.query(
        `
          SELECT COUNT(*) AS product_count
          FROM product_attribute_values
          WHERE attribute_id = $1
            AND attribute_value_id IS NOT NULL
        `,
        [savedAttribute.id]
      );

      if (Number(enumUsageResult.rows[0] && enumUsageResult.rows[0].product_count) > 0) {
        throw withStatusError("Cannot switch away from enum while enum values are assigned to products", 409);
      }

      await client.query(`DELETE FROM attribute_values WHERE attribute_id = $1`, [savedAttribute.id]);
    }

    await client.query("COMMIT");

    const attributes = await listAttributeDefinitions(pool);
    return attributes.find((saved) => saved.id === savedAttribute.id) || null;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function deleteAttributeDefinition(pool, attributeId) {
  await ensureProductSchema(pool);

  const usageResult = await pool.query(
    `
      SELECT COUNT(*) AS product_count
      FROM product_attribute_values
      WHERE attribute_id = $1
    `,
    [attributeId]
  );

  if (Number(usageResult.rows[0] && usageResult.rows[0].product_count) > 0) {
    throw withStatusError("Attribute is in use by one or more products", 409);
  }

  const result = await pool.query(
    `
      DELETE FROM attributes
      WHERE id = $1
    `,
    [attributeId]
  );

  return result.rowCount > 0;
}

module.exports = {
  listProducts,
  upsertProduct,
  deleteProductById,
  listProductTags,
  listCategoryDefinitions,
  upsertCategoryDefinition,
  deleteCategoryDefinition,
  listAttributeDefinitions,
  upsertAttributeDefinitionRecord,
  deleteAttributeDefinition
};
