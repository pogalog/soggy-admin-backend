"use strict";

const ORDER_STATUS_OPTIONS = Object.freeze([
  "pending_payment",
  "checkout_cancelled",
  "paid",
  "scheduled",
  "in_production",
  "ready_to_ship",
  "shipped",
  "delivered",
  "created",
  "canceled"
]);

const ORDER_SORT_FIELDS = Object.freeze({
  date: "o.created_at",
  subtotal: "o.subtotal_amount"
});

function buildOrderSelectClause() {
  return `
    SELECT
      o.id,
      o.currency,
      o.status,
      o.subtotal_amount,
      o.tax_amount,
      o.total_amount,
      o.shipping_method,
      o.shipping_amount,
      o.shipping_details,
      o.shipping_quote,
      o.ship_by_date,
      o.work_scheduled_at,
      o.work_completed_at,
      o.customer_email,
      o.fulfillment_carrier,
      o.tracking_number,
      o.tracking_url,
      o.fulfillment_notes,
      o.delivery_photo_path,
      o.shipped_at,
      o.carrier_status_type,
      o.carrier_status_code,
      o.carrier_status_description,
      o.carrier_status_at,
      o.carrier_status_location,
      o.estimated_delivery_date,
      o.last_tracking_event_at,
      o.delivered_at,
      o.tracking_subscription_status,
      o.tracking_subscribed_at,
      o.tracking_subscription_error,
      o.created_at,
      o.updated_at,
      items.items,
      digital_access.entitlements AS digital_entitlements,
      tracking_events.events AS tracking_events,
      notifications.notifications
    FROM orders o
    LEFT JOIN LATERAL (
      SELECT COALESCE(
        json_agg(
          json_build_object(
            'product_id', oi.product_id,
            'line_id', oi.line_id,
            'variant_label', oi.variant_label,
            'option_summary', oi.option_summary,
            'name', oi.name,
            'unit_amount', oi.unit_amount,
            'quantity', oi.quantity,
            'product_kind', oi.product_kind
          )
          ORDER BY oi.created_at ASC, oi.product_id ASC
        ),
        '[]'::json
      ) AS items
      FROM order_items oi
      WHERE oi.order_id = o.id
    ) items ON TRUE
    LEFT JOIN LATERAL (
      SELECT COALESCE(
        json_agg(
          json_build_object(
            'id', de.id,
            'order_line_id', de.order_line_id,
            'product_name', oi.name,
            'asset_label', pda.label,
            'copy_id', de.copy_id,
            'status', de.status,
            'download_count', de.download_count,
            'download_limit', de.download_limit,
            'expires_at', de.expires_at,
            'first_download_at', de.first_download_at,
            'last_download_at', de.last_download_at,
            'failure_reason', de.failure_reason
          )
          ORDER BY oi.created_at, pda.label
        ),
        '[]'::json
      ) AS entitlements
      FROM digital_entitlements de
      JOIN order_items oi
        ON oi.order_id = de.order_id
       AND oi.line_id = de.order_line_id
      JOIN product_digital_assets pda ON pda.id = de.asset_id
      WHERE de.order_id = o.id
    ) digital_access ON TRUE
    LEFT JOIN LATERAL (
      SELECT COALESCE(
        json_agg(
          json_build_object(
            'id', event_rows.id,
            'status_type', event_rows.status_type,
            'status_code', event_rows.status_code,
            'status_description', event_rows.status_description,
            'occurred_at', event_rows.occurred_at,
            'received_at', event_rows.received_at,
            'location', event_rows.payload -> 'activityLocation'
          )
          ORDER BY event_rows.occurred_at DESC NULLS LAST, event_rows.received_at DESC
        ),
        '[]'::json
      ) AS events
      FROM (
        SELECT id, status_type, status_code, status_description, occurred_at, received_at, payload
        FROM public.integration_events
        WHERE tracking_number IS NOT NULL
          AND o.tracking_number IS NOT NULL
          AND upper(tracking_number) = upper(o.tracking_number)
        ORDER BY occurred_at DESC NULLS LAST, received_at DESC
        LIMIT 20
      ) event_rows
    ) tracking_events ON TRUE
    LEFT JOIN LATERAL (
      SELECT COALESCE(
        json_object_agg(
          notification_type,
          json_build_object(
            'status', status,
            'attempt_count', attempt_count,
            'sent_at', sent_at,
            'last_error', last_error,
            'updated_at', updated_at
          )
        ),
        '{}'::json
      ) AS notifications
      FROM public.order_notifications
      WHERE order_id = o.id
    ) notifications ON TRUE
  `;
}

async function listOrders(pool, filters) {
  const conditions = [];
  const values = [];
  let parameterIndex = 1;

  if (filters.id) {
    conditions.push(`o.id = $${parameterIndex}`);
    values.push(filters.id);
    parameterIndex += 1;
  }

  if (filters.productId) {
    conditions.push(`
      EXISTS (
        SELECT 1
        FROM order_items filter_oi
        WHERE filter_oi.order_id = o.id
          AND filter_oi.product_id = $${parameterIndex}
      )
    `);
    values.push(filters.productId);
    parameterIndex += 1;
  }

  if (filters.status) {
    conditions.push(`o.status = $${parameterIndex}`);
    values.push(filters.status);
    parameterIndex += 1;
  }

  if (filters.startDate) {
    conditions.push(`o.created_at >= $${parameterIndex}::date`);
    values.push(filters.startDate);
    parameterIndex += 1;
  }

  if (filters.endDate) {
    conditions.push(`o.created_at < ($${parameterIndex}::date + INTERVAL '1 day')`);
    values.push(filters.endDate);
    parameterIndex += 1;
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const sortField = ORDER_SORT_FIELDS[filters.sortBy] || ORDER_SORT_FIELDS.date;
  const sortOrder = filters.sortOrder === "asc" ? "ASC" : "DESC";
  const tieBreakers =
    filters.sortBy === "subtotal"
      ? `, o.created_at DESC, o.id ASC`
      : `, o.id ASC`;

  const result = await pool.query(
    `
      ${buildOrderSelectClause()}
      ${whereClause}
      ORDER BY ${sortField} ${sortOrder}${tieBreakers}
    `,
    values
  );

  return result.rows;
}

async function getOrderById(pool, orderId) {
  const orders = await listOrders(pool, {
    id: orderId,
    productId: null,
    status: null,
    startDate: null,
    endDate: null,
    sortBy: "date",
    sortOrder: "desc"
  });

  return orders[0] || null;
}

async function listOrderStatusCounts(pool) {
  const result = await pool.query(
    `
      SELECT status, COUNT(*)::integer AS count
      FROM orders
      GROUP BY status
    `
  );

  return Object.fromEntries(
    result.rows.map((row) => [row.status, Number(row.count || 0)])
  );
}

async function updateOrderStatusById(pool, { orderId, status }) {
  const existingOrder = await getOrderById(pool, orderId);
  if (!existingOrder) {
    return null;
  }

  if (existingOrder.status === status) {
    return {
      changed: false,
      order: existingOrder
    };
  }

  await pool.query(
    `
      UPDATE orders
      SET
        status = $2,
        updated_at = NOW()
      WHERE id = $1
    `,
    [orderId, status]
  );

  return {
    changed: true,
    order: await getOrderById(pool, orderId)
  };
}

async function cancelOrderById(pool, { orderId }) {
  return updateOrderStatusById(pool, {
    orderId,
    status: "canceled"
  });
}

async function markOrderShipped(pool, {
  orderId,
  carrier,
  trackingNumber,
  trackingUrl,
  notes,
  completeDelivery = false
}) {
  const result = await pool.query(
    `
      UPDATE orders
      SET
        status = CASE WHEN $6 THEN 'delivered' ELSE 'shipped' END,
        fulfillment_carrier = $2,
        tracking_number = $3::text,
        tracking_url = $4,
        fulfillment_notes = $5,
        shipped_at = COALESCE(shipped_at, NOW()),
        delivered_at = CASE WHEN $6 THEN COALESCE(delivered_at, NOW()) ELSE delivered_at END,
        tracking_subscription_status = CASE
          WHEN lower($2) = 'ups' AND $3::text IS NOT NULL THEN
            CASE
              WHEN tracking_number IS DISTINCT FROM $3::text THEN 'pending'
              ELSE COALESCE(tracking_subscription_status, 'pending')
            END
          ELSE 'not_applicable'
        END,
        tracking_subscribed_at = CASE
          WHEN lower($2) = 'ups' AND tracking_number IS NOT DISTINCT FROM $3::text
            THEN tracking_subscribed_at
          ELSE NULL
        END,
        tracking_subscription_error = CASE
          WHEN lower($2) = 'ups' AND tracking_number IS NOT DISTINCT FROM $3::text
            THEN tracking_subscription_error
          ELSE NULL
        END,
        updated_at = NOW()
      WHERE id = $1
        AND status IN ('ready_to_ship', 'created', 'shipped')
      RETURNING id
    `,
    [orderId, carrier, trackingNumber, trackingUrl, notes || null, completeDelivery]
  );

  if (result.rowCount > 0) {
    return {
      changed: true,
      order: await getOrderById(pool, orderId)
    };
  }

  const order = await getOrderById(pool, orderId);
  if (!order) {
    return null;
  }

  const error = new Error(
    `Order must be ready to ship before fulfillment. Current status: ${order.status}`
  );
  error.statusCode = 409;
  throw error;
}

async function markOrderDelivered(pool, { orderId }) {
  const result = await pool.query(
    `UPDATE public.orders
     SET status = 'delivered',
         delivered_at = COALESCE(delivered_at, NOW()),
         carrier_status_description = COALESCE(carrier_status_description, 'Delivered'),
         carrier_status_at = COALESCE(carrier_status_at, NOW()),
         updated_at = NOW()
     WHERE id = $1
       AND status IN ('shipped', 'delivered')
     RETURNING id`,
    [orderId]
  );
  if (result.rowCount > 0) {
    return { changed: true, order: await getOrderById(pool, orderId) };
  }
  const order = await getOrderById(pool, orderId);
  if (!order) return null;
  const error = new Error(`Order must be shipped before delivery. Current status: ${order.status}`);
  error.statusCode = 409;
  throw error;
}

async function updateOrderCustomerEmail(pool, { orderId, customerEmail }) {
  const result = await pool.query(
    `UPDATE public.orders
     SET customer_email = $2,
         updated_at = NOW()
     WHERE id = $1
     RETURNING id`,
    [orderId, customerEmail]
  );

  if (result.rowCount === 0) {
    return null;
  }

  return { changed: true, order: await getOrderById(pool, orderId) };
}

module.exports = {
  ORDER_STATUS_OPTIONS,
  cancelOrderById,
  getOrderById,
  listOrders,
  listOrderStatusCounts,
  markOrderDelivered,
  markOrderShipped,
  updateOrderCustomerEmail,
  updateOrderStatusById
};
