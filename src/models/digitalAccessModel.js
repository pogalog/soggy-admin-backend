"use strict";

const { createHash, randomBytes, randomUUID } = require("node:crypto");

function hashToken(token) {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function mapEntitlement(row) {
  return {
    id: row.id,
    orderId: row.order_id,
    orderLineId: row.order_line_id,
    assetId: row.asset_id,
    productId: row.product_id,
    productName: row.product_name,
    assetLabel: row.asset_label,
    assetVersion: Number(row.asset_version),
    originalFilename: row.original_filename,
    customerEmail: row.customer_email,
    customerName: row.customer_name,
    copyId: row.copy_id,
    status: row.status,
    downloadLimit: Number(row.download_limit),
    downloadCount: Number(row.download_count),
    expiresAt: new Date(row.expires_at).toISOString(),
    firstDownloadAt: row.first_download_at
      ? new Date(row.first_download_at).toISOString()
      : null,
    lastDownloadAt: row.last_download_at
      ? new Date(row.last_download_at).toISOString()
      : null,
    failureReason: row.failure_reason || null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    eventCount: Number(row.event_count || 0),
    latestEventAt: row.latest_event_at ? new Date(row.latest_event_at).toISOString() : null
  };
}

async function listDigitalEntitlements(pool, filters = {}) {
  const params = [];
  const predicates = [];
  const addParam = (value) => {
    params.push(value);
    return `$${params.length}`;
  };

  if (filters.orderId) {
    predicates.push(`de.order_id = ${addParam(filters.orderId)}`);
  }
  if (filters.email) {
    predicates.push(`lower(de.customer_email) = lower(${addParam(filters.email)})`);
  }
  if (filters.status) {
    predicates.push(`de.status = ${addParam(filters.status)}`);
  }
  if (filters.query) {
    const queryParam = addParam(`%${filters.query}%`);
    predicates.push(
      `(de.order_id ILIKE ${queryParam} OR de.customer_email ILIKE ${queryParam} OR de.copy_id ILIKE ${queryParam} OR oi.name ILIKE ${queryParam})`
    );
  }

  const limit = Math.min(250, Math.max(1, Number(filters.limit) || 100));
  params.push(limit);

  const result = await pool.query(
    `
      SELECT
        de.*,
        oi.product_id,
        oi.name AS product_name,
        pda.label AS asset_label,
        pda.version AS asset_version,
        pda.original_filename,
        COALESCE(events.event_count, 0) AS event_count,
        events.latest_event_at
      FROM digital_entitlements de
      JOIN order_items oi
        ON oi.order_id = de.order_id
       AND oi.line_id = de.order_line_id
      JOIN product_digital_assets pda ON pda.id = de.asset_id
      LEFT JOIN LATERAL (
        SELECT COUNT(*)::integer AS event_count, MAX(created_at) AS latest_event_at
        FROM digital_access_events dae
        WHERE dae.entitlement_id = de.id
      ) events ON TRUE
      ${predicates.length > 0 ? `WHERE ${predicates.join(" AND ")}` : ""}
      ORDER BY de.created_at DESC
      LIMIT $${params.length}
    `,
    params
  );

  return result.rows.map(mapEntitlement);
}

async function listDigitalAccessEvents(pool, entitlementId) {
  const result = await pool.query(
    `
      SELECT id, event_type, actor, ip_hash, user_agent, metadata, created_at
      FROM digital_access_events
      WHERE entitlement_id = $1
      ORDER BY created_at DESC
      LIMIT 250
    `,
    [entitlementId]
  );

  return result.rows.map((row) => ({
    id: String(row.id),
    eventType: row.event_type,
    actor: row.actor || null,
    ipHash: row.ip_hash || null,
    userAgent: row.user_agent || null,
    metadata: row.metadata || {},
    createdAt: new Date(row.created_at).toISOString()
  }));
}

async function recordAdminEvent(client, entitlementId, eventType, actor, metadata) {
  await client.query(
    `
      INSERT INTO digital_access_events (
        entitlement_id, event_type, actor, metadata, created_at
      )
      VALUES ($1, $2, $3, $4::jsonb, NOW())
    `,
    [entitlementId, eventType, actor || null, JSON.stringify(metadata || {})]
  );
}

async function updateDigitalAccess(pool, { entitlementId, action, value, actor, storefrontBaseUrl }) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const currentResult = await client.query(
      `SELECT * FROM digital_entitlements WHERE id = $1 FOR UPDATE`,
      [entitlementId]
    );
    if (currentResult.rowCount === 0) {
      const error = new Error("Digital entitlement not found");
      error.statusCode = 404;
      throw error;
    }

    const current = currentResult.rows[0];
    let accessUrl = null;

    if (action === "reset_count") {
      await client.query(
        `UPDATE digital_entitlements SET download_count = 0, updated_at = NOW() WHERE id = $1`,
        [entitlementId]
      );
      await recordAdminEvent(client, entitlementId, "admin_count_reset", actor, {
        previousCount: Number(current.download_count)
      });
    } else if (action === "set_limit") {
      const nextLimit = Number(value);
      if (!Number.isInteger(nextLimit) || nextLimit < 1 || nextLimit > 1000) {
        const error = new Error("Download limit must be a whole number from 1 to 1000");
        error.statusCode = 400;
        throw error;
      }
      await client.query(
        `UPDATE digital_entitlements SET download_limit = $2, updated_at = NOW() WHERE id = $1`,
        [entitlementId, nextLimit]
      );
      await recordAdminEvent(client, entitlementId, "admin_limit_changed", actor, {
        previousLimit: Number(current.download_limit),
        nextLimit
      });
    } else if (action === "extend") {
      const days = Number(value);
      if (!Number.isInteger(days) || days < 1 || days > 3650) {
        const error = new Error("Extension must be a whole number from 1 to 3650 days");
        error.statusCode = 400;
        throw error;
      }
      await client.query(
        `
          UPDATE digital_entitlements
          SET
            expires_at = GREATEST(expires_at, NOW()) + ($2::text || ' days')::interval,
            status = CASE WHEN status = 'revoked' THEN status ELSE 'available' END,
            updated_at = NOW()
          WHERE id = $1
        `,
        [entitlementId, days]
      );
      await recordAdminEvent(client, entitlementId, "admin_access_extended", actor, { days });
    } else if (action === "revoke") {
      await client.query(
        `UPDATE digital_entitlements SET status = 'revoked', updated_at = NOW() WHERE id = $1`,
        [entitlementId]
      );
      await client.query(
        `
          UPDATE digital_access_grants
          SET revoked_at = COALESCE(revoked_at, NOW())
          WHERE entitlement_id = $1
        `,
        [entitlementId]
      );
      await recordAdminEvent(client, entitlementId, "admin_access_revoked", actor, {});
    } else if (action === "reissue") {
      if (current.status !== "available") {
        const error = new Error("Only available downloads can receive a new access link");
        error.statusCode = 409;
        throw error;
      }
      const wasExpired = new Date(current.expires_at).getTime() <= Date.now();
      const wasExhausted =
        Number(current.download_count) >= Number(current.download_limit);
      const grantExpiresAt = wasExpired
        ? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
        : current.expires_at;
      const rawToken = randomBytes(32).toString("base64url");
      const grantId = `dgg_${randomUUID()}`;
      if (wasExpired || wasExhausted) {
        await client.query(
          `
            UPDATE digital_entitlements
            SET
              expires_at = $2,
              download_count = CASE WHEN $3 THEN 0 ELSE download_count END,
              updated_at = NOW()
            WHERE id = $1
          `,
          [entitlementId, grantExpiresAt, wasExhausted]
        );
      }
      await client.query(
        `UPDATE digital_access_grants SET revoked_at = COALESCE(revoked_at, NOW()) WHERE entitlement_id = $1`,
        [entitlementId]
      );
      await client.query(
        `
          INSERT INTO digital_access_grants (
            id, entitlement_id, token_hash, expires_at, created_at
          )
          VALUES ($1, $2, $3, $4, NOW())
        `,
        [grantId, entitlementId, hashToken(rawToken), grantExpiresAt]
      );
      await recordAdminEvent(client, entitlementId, "admin_grant_reissued", actor, {
        grantId,
        extendedExpiredAccess: wasExpired,
        resetExhaustedCount: wasExhausted
      });
      const base = String(storefrontBaseUrl || "https://www.soggystitches.com").replace(/\/+$/, "");
      accessUrl = `${base}/downloads/access#grant=${rawToken}`;
    } else {
      const error = new Error("Unsupported digital access action");
      error.statusCode = 400;
      throw error;
    }

    const updatedResult = await client.query(
      `
        SELECT
          de.*,
          oi.product_id,
          oi.name AS product_name,
          pda.label AS asset_label,
          pda.version AS asset_version,
          pda.original_filename,
          0::integer AS event_count,
          NULL::timestamptz AS latest_event_at
        FROM digital_entitlements de
        JOIN order_items oi
          ON oi.order_id = de.order_id
         AND oi.line_id = de.order_line_id
        JOIN product_digital_assets pda ON pda.id = de.asset_id
        WHERE de.id = $1
      `,
      [entitlementId]
    );

    await client.query("COMMIT");
    return {
      entitlement: mapEntitlement(updatedResult.rows[0]),
      accessUrl
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

module.exports = {
  listDigitalAccessEvents,
  listDigitalEntitlements,
  updateDigitalAccess
};
