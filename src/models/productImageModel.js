"use strict";

const { env } = require("../config/env");

const schemaStateByPool = new WeakMap();

function isProductImagesPrimaryKeyViolation(error) {
  return (
    error &&
    error.code === "23505" &&
    error.constraint === "product_images_pkey"
  );
}

async function ensureProductImageSchema(pool) {
  const existingPromise = schemaStateByPool.get(pool);
  if (existingPromise) {
    return existingPromise;
  }

  const readyPromise = env.dbIamAuth
    ? Promise.resolve()
    : (async () => {
    await pool.query(`
      ALTER TABLE product_images
        ADD COLUMN IF NOT EXISTS original_path TEXT,
        ADD COLUMN IF NOT EXISTS thumbnail_path TEXT,
        ADD COLUMN IF NOT EXISTS source_width INTEGER,
        ADD COLUMN IF NOT EXISTS source_height INTEGER,
        ADD COLUMN IF NOT EXISTS framing JSONB NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS renditions JSONB NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS framing_revision INTEGER NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS framing_updated_at TIMESTAMPTZ
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS product_image_variants (
        image_id   bigint not null references product_images(id) on delete cascade,
        variant_id text   not null references product_variants(id) on delete cascade,
        primary key (image_id, variant_id)
      )
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_product_image_variants_variant_id
        ON product_image_variants(variant_id)
    `);
  })();

  schemaStateByPool.set(pool, readyPromise);

  try {
    await readyPromise;
  } catch (error) {
    schemaStateByPool.delete(pool);
    throw error;
  }
}

async function realignProductImagesIdSequence(pool) {
  await pool.query(`
    SELECT setval(
      pg_get_serial_sequence('product_images', 'id'),
      COALESCE((SELECT MAX(id) FROM product_images), 0)
    )
  `);
}

async function reserveSortOrder(client, productId, requestedSortOrder) {
  if (requestedSortOrder === null || requestedSortOrder === undefined) {
    const nextSortOrderResult = await client.query(
      `
        SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_sort_order
        FROM product_images
        WHERE product_id = $1
      `,
      [productId]
    );

    return Number(nextSortOrderResult.rows[0].next_sort_order);
  }

  await client.query(
    `
      UPDATE product_images
      SET sort_order = sort_order + 1
      WHERE product_id = $1
        AND sort_order >= $2
    `,
    [productId, requestedSortOrder]
  );

  return requestedSortOrder;
}

async function createProductImage(pool, payload) {
  await ensureProductImageSchema(pool);
  return createProductImageWithRetry(pool, payload, 0);
}

async function createProductImageWithRetry(pool, payload, retryCount) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      payload.productId
    ]);

    const existingResult = await client.query(
      `
        SELECT id, product_id, path, original_path, thumbnail_path, alt, sort_order,
          source_width, source_height, framing, renditions, framing_revision, framing_updated_at
        FROM product_images
        WHERE product_id = $1
          AND path = $2
        LIMIT 1
      `,
      [payload.productId, payload.path]
    );

    if (existingResult.rowCount > 0) {
      await client.query("COMMIT");
      return {
        inserted: false,
        row: existingResult.rows[0]
      };
    }

    const sortOrder = await reserveSortOrder(
      client,
      payload.productId,
      payload.sortOrder
    );

    const insertResult = await client.query(
      `
        INSERT INTO product_images (
          product_id,
          path,
          original_path,
          thumbnail_path,
          alt,
          sort_order
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id, product_id, path, original_path, thumbnail_path, alt, sort_order,
          source_width, source_height, framing, renditions, framing_revision, framing_updated_at
      `,
      [
        payload.productId,
        payload.path,
        payload.originalPath,
        payload.thumbnailPath,
        payload.alt,
        sortOrder
      ]
    );

    await client.query("COMMIT");

    return {
      inserted: true,
      row: insertResult.rows[0]
    };
  } catch (error) {
    await client.query("ROLLBACK");

    if (isProductImagesPrimaryKeyViolation(error) && retryCount < 1) {
      await realignProductImagesIdSequence(pool);
      return createProductImageWithRetry(pool, payload, retryCount + 1);
    }

    throw error;
  } finally {
    client.release();
  }
}

async function getProductImageById(pool, id) {
  await ensureProductImageSchema(pool);

  const result = await pool.query(
    `
      SELECT id, product_id, path, original_path, thumbnail_path, alt, sort_order,
        source_width, source_height, framing, renditions, framing_revision, framing_updated_at
      FROM product_images
      WHERE id = $1
      LIMIT 1
    `,
    [id]
  );

  return result.rows[0] || null;
}

async function deleteProductImageById(pool, id) {
  await ensureProductImageSchema(pool);

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const productImageResult = await client.query(
      `
        SELECT id, product_id, path, original_path, thumbnail_path, alt, sort_order,
          source_width, source_height, framing, renditions, framing_revision, framing_updated_at
        FROM product_images
        WHERE id = $1
      `,
      [id]
    );

    if (productImageResult.rowCount === 0) {
      await client.query("ROLLBACK");
      return null;
    }

    const productImage = productImageResult.rows[0];

    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      productImage.product_id
    ]);

    const deleteResult = await client.query(
      `
        DELETE FROM product_images
        WHERE id = $1
        RETURNING id, product_id, path, original_path, thumbnail_path, alt, sort_order,
          source_width, source_height, framing, renditions, framing_revision, framing_updated_at
      `,
      [id]
    );

    if (deleteResult.rowCount === 0) {
      await client.query("ROLLBACK");
      return null;
    }

    const deletedProductImage = deleteResult.rows[0];
    await client.query(
      `
        UPDATE product_images
        SET sort_order = sort_order - 1
        WHERE product_id = $1
          AND sort_order > $2
      `,
      [deletedProductImage.product_id, deletedProductImage.sort_order]
    );

    await client.query("COMMIT");
    return deletedProductImage;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function getImageVariantIds(pool, imageId) {
  await ensureProductImageSchema(pool);
  const result = await pool.query(
    `SELECT variant_id FROM product_image_variants WHERE image_id = $1 ORDER BY variant_id`,
    [imageId]
  );
  return result.rows.map((row) => row.variant_id);
}

async function setImageVariantIds(pool, imageId, variantIds) {
  await ensureProductImageSchema(pool);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`DELETE FROM product_image_variants WHERE image_id = $1`, [imageId]);
    for (const variantId of variantIds) {
      await client.query(
        `INSERT INTO product_image_variants (image_id, variant_id) VALUES ($1, $2)`,
        [imageId, variantId]
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function updateProductImageSourceDimensions(pool, imageId, { width, height }) {
  await ensureProductImageSchema(pool);
  const result = await pool.query(
    `
      UPDATE product_images
      SET source_width = $2, source_height = $3
      WHERE id = $1
      RETURNING id, product_id, path, original_path, thumbnail_path, alt, sort_order,
        source_width, source_height, framing, renditions, framing_revision, framing_updated_at
    `,
    [imageId, width, height]
  );
  return result.rows[0] || null;
}

async function backfillProductImageOriginalPath(pool, imageId, originalPath) {
  await ensureProductImageSchema(pool);
  const result = await pool.query(
    `
      UPDATE product_images
      SET original_path = $2
      WHERE id = $1
        AND original_path IS NULL
      RETURNING original_path
    `,
    [imageId, originalPath]
  );
  return result.rows[0]?.original_path || null;
}

async function updateProductImageFraming(
  pool,
  { imageId, expectedRevision, framing, renditions, thumbnailPath, sourceWidth, sourceHeight }
) {
  await ensureProductImageSchema(pool);
  const result = await pool.query(
    `
      UPDATE product_images
      SET
        framing = $3::jsonb,
        renditions = $4::jsonb,
        thumbnail_path = $5,
        source_width = $6,
        source_height = $7,
        framing_revision = framing_revision + 1,
        framing_updated_at = NOW()
      WHERE id = $1
        AND framing_revision = $2
      RETURNING id, product_id, path, original_path, thumbnail_path, alt, sort_order,
        source_width, source_height, framing, renditions, framing_revision, framing_updated_at
    `,
    [
      imageId,
      expectedRevision,
      JSON.stringify(framing),
      JSON.stringify(renditions),
      thumbnailPath,
      sourceWidth,
      sourceHeight
    ]
  );
  return result.rows[0] || null;
}

module.exports = {
  createProductImage,
  ensureProductImageSchema,
  getProductImageById,
  deleteProductImageById,
  getImageVariantIds,
  setImageVariantIds,
  backfillProductImageOriginalPath,
  updateProductImageFraming,
  updateProductImageSourceDimensions
};
