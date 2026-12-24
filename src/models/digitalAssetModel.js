"use strict";

const { randomUUID } = require("node:crypto");

function mapAsset(row) {
  return {
    id: row.id,
    productId: row.product_id,
    productTitle: row.product_title || null,
    label: row.label,
    version: Number(row.version),
    status: row.status,
    storageBucket: row.storage_bucket,
    objectPath: row.object_path,
    originalFilename: row.original_filename,
    contentType: row.content_type,
    byteSize: Number(row.byte_size),
    sha256: row.sha256,
    pageCount: row.page_count === null ? null : Number(row.page_count),
    personalizationConfig: row.personalization_config || {},
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString()
  };
}

async function listProductDigitalAssets(pool, productId) {
  const result = await pool.query(
    `
      SELECT
        pda.*,
        p.title AS product_title
      FROM product_digital_assets pda
      JOIN products p ON p.id = pda.product_id
      WHERE pda.product_id = $1
      ORDER BY pda.label, pda.version DESC, pda.created_at DESC
    `,
    [productId]
  );

  return result.rows.map(mapAsset);
}

async function createProductDigitalAsset(
  pool,
  {
    productId,
    label,
    storageBucket,
    objectPath,
    originalFilename,
    contentType,
    byteSize,
    sha256,
    pageCount,
    personalizationConfig
  }
) {
  const client = await pool.connect();
  const assetId = `dga_${randomUUID()}`;

  try {
    await client.query("BEGIN");
    const productResult = await client.query(
      `SELECT id, product_kind FROM products WHERE id = $1 FOR UPDATE`,
      [productId]
    );
    if (productResult.rowCount === 0) {
      const error = new Error("Product not found");
      error.statusCode = 404;
      throw error;
    }
    if (productResult.rows[0].product_kind !== "digital") {
      const error = new Error("Digital files can only be attached to digital products");
      error.statusCode = 422;
      throw error;
    }

    const versionResult = await client.query(
      `
        SELECT COALESCE(MAX(version), 0) + 1 AS next_version
        FROM product_digital_assets
        WHERE product_id = $1
          AND label = $2
      `,
      [productId, label]
    );
    const version = Number(versionResult.rows[0].next_version);

    await client.query(
      `
        UPDATE product_digital_assets
        SET status = 'archived', updated_at = NOW()
        WHERE product_id = $1
          AND label = $2
          AND status = 'active'
      `,
      [productId, label]
    );

    const result = await client.query(
      `
        INSERT INTO product_digital_assets (
          id,
          product_id,
          label,
          version,
          status,
          storage_bucket,
          object_path,
          original_filename,
          content_type,
          byte_size,
          sha256,
          page_count,
          personalization_config,
          created_at,
          updated_at
        )
        VALUES (
          $1, $2, $3, $4, 'active', $5, $6, $7, $8, $9, $10, $11, $12::jsonb,
          NOW(), NOW()
        )
        RETURNING *
      `,
      [
        assetId,
        productId,
        label,
        version,
        storageBucket,
        objectPath,
        originalFilename,
        contentType,
        byteSize,
        sha256,
        pageCount,
        JSON.stringify(personalizationConfig)
      ]
    );

    await client.query("COMMIT");
    return mapAsset(result.rows[0]);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function archiveProductDigitalAsset(pool, assetId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const currentResult = await client.query(
      `
        SELECT pda.*, p.status AS product_status
        FROM product_digital_assets pda
        JOIN products p ON p.id = pda.product_id
        WHERE pda.id = $1
        FOR UPDATE OF pda, p
      `,
      [assetId]
    );
    if (currentResult.rowCount === 0) {
      await client.query("ROLLBACK");
      return null;
    }

    const current = currentResult.rows[0];
    if (current.status === "active" && current.product_status === "active") {
      const remainingResult = await client.query(
        `
          SELECT COUNT(*)::integer AS count
          FROM product_digital_assets
          WHERE product_id = $1
            AND status = 'active'
            AND id <> $2
        `,
        [current.product_id, assetId]
      );
      if (Number(remainingResult.rows[0].count) === 0) {
        const error = new Error(
          "Archive the product or upload a replacement before removing its last active PDF"
        );
        error.statusCode = 409;
        throw error;
      }
    }

    const result = await client.query(
      `
        UPDATE product_digital_assets
        SET status = 'archived', updated_at = NOW()
        WHERE id = $1
        RETURNING *
      `,
      [assetId]
    );
    await client.query("COMMIT");
    return mapAsset(result.rows[0]);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

module.exports = {
  archiveProductDigitalAsset,
  createProductDigitalAsset,
  listProductDigitalAssets
};
