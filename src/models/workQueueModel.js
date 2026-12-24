"use strict";

const WORK_ITEM_STATUS_OPTIONS = Object.freeze([
  "queued",
  "scheduled",
  "in_progress",
  "completed",
  "canceled"
]);

function toDateOnlyString(value) {
  if (!value) {
    return null;
  }

  if (typeof value === "string") {
    return value.slice(0, 10);
  }

  return new Date(value).toISOString().slice(0, 10);
}

function toIsoString(value) {
  if (!value) {
    return null;
  }

  return new Date(value).toISOString();
}

function normalizeJsonArray(value) {
  return Array.isArray(value) ? value : [];
}

async function resolveCreatorId(pool, creatorId) {
  if (creatorId) {
    return creatorId;
  }

  const settingsResult = await pool.query(
    `
      SELECT default_creator_id
      FROM public.work_queue_settings
      WHERE id = true
      LIMIT 1
    `
  );

  const defaultCreatorId = settingsResult.rows[0]?.default_creator_id;
  if (defaultCreatorId) {
    return defaultCreatorId;
  }

  const creatorResult = await pool.query(
    `
      SELECT id
      FROM public.creators
      WHERE is_active = true
      ORDER BY created_at ASC, id ASC
      LIMIT 1
    `
  );

  return creatorResult.rows[0]?.id || null;
}

async function listCreators(pool, { includeInactive = false } = {}) {
  const result = await pool.query(
    `
      SELECT id, display_name, slug, is_active, created_at, updated_at
      FROM public.creators
      ${includeInactive ? "" : "WHERE is_active = true"}
      ORDER BY is_active DESC, display_name ASC, id ASC
    `
  );

  return result.rows;
}

async function upsertCreator(pool, creator) {
  const result = await pool.query(
    `
      INSERT INTO public.creators (
        id,
        display_name,
        slug,
        is_active,
        created_at,
        updated_at
      )
      VALUES (
        COALESCE($1, 'crt_' || replace(gen_random_uuid()::text, '-', '')),
        $2,
        $3,
        $4,
        NOW(),
        NOW()
      )
      ON CONFLICT (id) DO UPDATE
      SET
        display_name = EXCLUDED.display_name,
        slug = EXCLUDED.slug,
        is_active = EXCLUDED.is_active,
        updated_at = NOW()
      RETURNING id, display_name, slug, is_active, created_at, updated_at
    `,
    [
      creator.id || null,
      creator.displayName,
      creator.slug || null,
      creator.isActive
    ]
  );

  return result.rows[0];
}

async function getWorkQueueSettings(pool) {
  const result = await pool.query(
    `
      SELECT
        settings.id,
        settings.default_creator_id,
        settings.reservation_ttl_minutes,
        settings.scheduling_horizon_days,
        settings.created_at,
        settings.updated_at,
        creators.display_name AS default_creator_display_name
      FROM public.work_queue_settings settings
      LEFT JOIN public.creators creators
        ON creators.id = settings.default_creator_id
      WHERE settings.id = true
      LIMIT 1
    `
  );

  if (result.rowCount > 0) {
    return result.rows[0];
  }

  const insertResult = await pool.query(
    `
      INSERT INTO public.work_queue_settings (id)
      VALUES (true)
      ON CONFLICT (id) DO NOTHING
      RETURNING id,
        default_creator_id,
        reservation_ttl_minutes,
        scheduling_horizon_days,
        created_at,
        updated_at
    `
  );

  if (insertResult.rowCount > 0) {
    return {
      ...insertResult.rows[0],
      default_creator_display_name: null
    };
  }

  return getWorkQueueSettings(pool);
}

async function updateWorkQueueSettings(pool, settings) {
  const result = await pool.query(
    `
      INSERT INTO public.work_queue_settings (
        id,
        default_creator_id,
        reservation_ttl_minutes,
        scheduling_horizon_days,
        created_at,
        updated_at
      )
      VALUES (true, $1, $2, $3, NOW(), NOW())
      ON CONFLICT (id) DO UPDATE
      SET
        default_creator_id = EXCLUDED.default_creator_id,
        reservation_ttl_minutes = EXCLUDED.reservation_ttl_minutes,
        scheduling_horizon_days = EXCLUDED.scheduling_horizon_days,
        updated_at = NOW()
      RETURNING id,
        default_creator_id,
        reservation_ttl_minutes,
        scheduling_horizon_days,
        created_at,
        updated_at
    `,
    [
      settings.defaultCreatorId || null,
      settings.reservationTtlMinutes,
      settings.schedulingHorizonDays
    ]
  );

  return result.rows[0];
}

async function listWeeklyAvailability(pool, { creatorId }) {
  const resolvedCreatorId = await resolveCreatorId(pool, creatorId);
  if (!resolvedCreatorId) {
    return {
      creatorId: null,
      availability: []
    };
  }

  const result = await pool.query(
    `
      SELECT
        days.day_of_week,
        COALESCE(availability.available_slots, 0) AS available_slots,
        availability.created_at,
        availability.updated_at
      FROM generate_series(0, 6) AS days(day_of_week)
      LEFT JOIN public.creator_weekly_availability availability
        ON availability.creator_id = $1
       AND availability.day_of_week = days.day_of_week
      ORDER BY days.day_of_week ASC
    `,
    [resolvedCreatorId]
  );

  return {
    creatorId: resolvedCreatorId,
    availability: result.rows
  };
}

async function replaceWeeklyAvailability(pool, { creatorId, availability }) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    for (const entry of availability) {
      await client.query(
        `
          INSERT INTO public.creator_weekly_availability (
            creator_id,
            day_of_week,
            available_slots,
            created_at,
            updated_at
          )
          VALUES ($1, $2, $3, NOW(), NOW())
          ON CONFLICT (creator_id, day_of_week) DO UPDATE
          SET
            available_slots = EXCLUDED.available_slots,
            updated_at = NOW()
        `,
        [creatorId, entry.dayOfWeek, entry.availableSlots]
      );
    }

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  return listWeeklyAvailability(pool, { creatorId });
}

async function listWorkdayOverrides(pool, { creatorId, startDate, endDate }) {
  const resolvedCreatorId = await resolveCreatorId(pool, creatorId);
  if (!resolvedCreatorId) {
    return {
      creatorId: null,
      overrides: []
    };
  }

  const result = await pool.query(
    `
      SELECT
        creator_id,
        work_date,
        available_slots,
        note,
        created_at,
        updated_at
      FROM public.creator_workday_overrides
      WHERE creator_id = $1
        AND work_date >= $2::date
        AND work_date <= $3::date
      ORDER BY work_date ASC
    `,
    [resolvedCreatorId, startDate, endDate]
  );

  return {
    creatorId: resolvedCreatorId,
    overrides: result.rows
  };
}

async function upsertWorkdayOverride(pool, override) {
  const result = await pool.query(
    `
      INSERT INTO public.creator_workday_overrides (
        creator_id,
        work_date,
        available_slots,
        note,
        created_at,
        updated_at
      )
      VALUES ($1, $2::date, $3, $4, NOW(), NOW())
      ON CONFLICT (creator_id, work_date) DO UPDATE
      SET
        available_slots = EXCLUDED.available_slots,
        note = EXCLUDED.note,
        updated_at = NOW()
      RETURNING creator_id, work_date, available_slots, note, created_at, updated_at
    `,
    [
      override.creatorId,
      override.workDate,
      override.availableSlots,
      override.note || null
    ]
  );

  return result.rows[0];
}

async function deleteWorkdayOverride(pool, { creatorId, workDate }) {
  const result = await pool.query(
    `
      DELETE FROM public.creator_workday_overrides
      WHERE creator_id = $1
        AND work_date = $2::date
      RETURNING creator_id, work_date
    `,
    [creatorId, workDate]
  );

  return result.rowCount > 0;
}

async function listCalendarDays(pool, { creatorId, startDate, endDate }) {
  const resolvedCreatorId = await resolveCreatorId(pool, creatorId);
  if (!resolvedCreatorId) {
    return {
      creatorId: null,
      days: []
    };
  }

  const daysResult = await pool.query(
    `
      SELECT
        series.work_date,
        COALESCE(overrides.available_slots, weekly.available_slots, 0) AS available_slots,
        overrides.note AS override_note,
        overrides.available_slots IS NOT NULL AS has_override
      FROM generate_series($2::date, $3::date, INTERVAL '1 day') AS series(work_date)
      LEFT JOIN public.creator_weekly_availability weekly
        ON weekly.creator_id = $1
       AND weekly.day_of_week = EXTRACT(DOW FROM series.work_date)::smallint
      LEFT JOIN public.creator_workday_overrides overrides
        ON overrides.creator_id = $1
       AND overrides.work_date = series.work_date::date
      ORDER BY series.work_date ASC
    `,
    [resolvedCreatorId, startDate, endDate]
  );

  const committedResult = await pool.query(
    `
      SELECT
        allocations.id,
        allocations.work_item_id,
        allocations.creator_id,
        allocations.work_date,
        allocations.slot_count,
        allocations.display_order,
        work_items.order_id,
        work_items.line_id,
        work_items.status AS work_item_status,
        work_items.scheduled_start_date,
        work_items.scheduled_end_date,
        work_items.completed_at,
        orders.status AS order_status,
        orders.ship_by_date,
        order_items.product_id,
        order_items.variant_id,
        order_items.variant_label,
        order_items.option_summary,
        order_items.sku,
        order_items.name,
        order_items.quantity,
        order_items.stripe_thumb_url
      FROM public.work_item_allocations allocations
      JOIN public.order_work_items work_items
        ON work_items.id = allocations.work_item_id
      JOIN public.orders orders
        ON orders.id = work_items.order_id
      JOIN public.order_items order_items
        ON order_items.order_id = work_items.order_id
       AND order_items.line_id = work_items.line_id
      WHERE allocations.creator_id = $1
        AND allocations.work_date >= $2::date
        AND allocations.work_date <= $3::date
      ORDER BY allocations.work_date ASC,
        allocations.display_order ASC,
        allocations.created_at ASC
    `,
    [resolvedCreatorId, startDate, endDate]
  );

  const heldResult = await pool.query(
    `
      SELECT
        allocations.id,
        allocations.reservation_id,
        allocations.creator_id,
        allocations.work_date,
        allocations.slot_count,
        allocations.display_order,
        reservations.cart_session_id,
        reservations.order_id,
        reservations.stripe_checkout_session_id,
        reservations.total_work_units,
        reservations.ship_by_date,
        reservations.items_snapshot,
        reservations.reserved_at,
        reservations.expires_at
      FROM public.work_reservation_allocations allocations
      JOIN public.work_reservations reservations
        ON reservations.id = allocations.reservation_id
      WHERE allocations.creator_id = $1
        AND allocations.work_date >= $2::date
        AND allocations.work_date <= $3::date
        AND reservations.status = 'held'
        AND reservations.expires_at > NOW()
      ORDER BY allocations.work_date ASC,
        allocations.display_order ASC,
        allocations.created_at ASC
    `,
    [resolvedCreatorId, startDate, endDate]
  );

  const days = new Map();
  for (const row of daysResult.rows) {
    const workDate = toDateOnlyString(row.work_date);
    days.set(workDate, {
      work_date: workDate,
      creator_id: resolvedCreatorId,
      available_slots: Number(row.available_slots),
      committed_slots: 0,
      held_slots: 0,
      remaining_slots: Number(row.available_slots),
      has_override: row.has_override === true,
      override_note: row.override_note || null,
      allocations: [],
      reservations: []
    });
  }

  for (const row of committedResult.rows) {
    const workDate = toDateOnlyString(row.work_date);
    const day = days.get(workDate);
    if (!day) continue;

    const slotCount = Number(row.slot_count);
    day.committed_slots += slotCount;
    day.allocations.push(row);
  }

  for (const row of heldResult.rows) {
    const workDate = toDateOnlyString(row.work_date);
    const day = days.get(workDate);
    if (!day) continue;

    const slotCount = Number(row.slot_count);
    day.held_slots += slotCount;
    day.reservations.push(row);
  }

  for (const day of days.values()) {
    day.remaining_slots = Math.max(
      0,
      day.available_slots - day.committed_slots - day.held_slots
    );
  }

  return {
    creatorId: resolvedCreatorId,
    days: Array.from(days.values())
  };
}

async function listQueueItems(
  pool,
  { creatorId, status, includeCompleted = false, workItemId = null, orderId = null }
) {
  const values = [];
  let parameterIndex = 1;
  const conditions = [];

  if (creatorId) {
    conditions.push(`work_items.creator_id = $${parameterIndex}`);
    values.push(creatorId);
    parameterIndex += 1;
  }

  if (workItemId) {
    conditions.push(`work_items.id = $${parameterIndex}`);
    values.push(workItemId);
    parameterIndex += 1;
  }

  if (orderId) {
    conditions.push(`work_items.order_id = $${parameterIndex}`);
    values.push(orderId);
    parameterIndex += 1;
  }

  if (status) {
    conditions.push(`work_items.status = $${parameterIndex}`);
    values.push(status);
    parameterIndex += 1;
  } else if (!includeCompleted) {
    conditions.push("work_items.status <> 'completed'");
  }

  const whereClause = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  const result = await pool.query(
    `
      SELECT
        work_items.id,
        work_items.order_id,
        work_items.line_id,
        work_items.creator_id,
        creators.display_name AS creator_display_name,
        work_items.work_units,
        work_items.status,
        work_items.scheduled_start_date,
        work_items.scheduled_end_date,
        work_items.completed_at,
        work_items.notes,
        work_items.sort_order,
        work_items.source_reservation_id,
        work_items.created_at,
        work_items.updated_at,
        orders.status AS order_status,
        orders.ship_by_date,
        orders.shipping_method,
        orders.created_at AS order_created_at,
        order_items.product_id,
        order_items.variant_id,
        order_items.variant_label,
        order_items.option_summary,
        order_items.sku,
        order_items.name,
        order_items.unit_amount,
        order_items.quantity,
        order_items.stripe_thumb_url,
        COALESCE(allocations.allocations, '[]'::json) AS allocations
      FROM public.order_work_items work_items
      LEFT JOIN public.creators creators
        ON creators.id = work_items.creator_id
      JOIN public.orders orders
        ON orders.id = work_items.order_id
      JOIN public.order_items order_items
        ON order_items.order_id = work_items.order_id
       AND order_items.line_id = work_items.line_id
      LEFT JOIN LATERAL (
        SELECT json_agg(
          json_build_object(
            'id', allocations.id,
            'work_date', allocations.work_date,
            'slot_count', allocations.slot_count,
            'display_order', allocations.display_order
          )
          ORDER BY allocations.work_date ASC, allocations.display_order ASC
        ) AS allocations
        FROM public.work_item_allocations allocations
        WHERE allocations.work_item_id = work_items.id
      ) allocations ON TRUE
      ${whereClause}
      ORDER BY
        work_items.scheduled_start_date ASC NULLS LAST,
        work_items.sort_order ASC,
        work_items.created_at ASC,
        work_items.id ASC
    `,
    values
  );

  return result.rows;
}

async function getQueueItemById(pool, workItemId) {
  const items = await listQueueItems(pool, {
    creatorId: null,
    status: null,
    includeCompleted: true,
    workItemId
  });

  return items[0] || null;
}

async function updateWorkItem(pool, { workItemId, status, notes }) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const existingResult = await client.query(
      `
        SELECT id, order_id, status
        FROM public.order_work_items
        WHERE id = $1
        FOR UPDATE
      `,
      [workItemId]
    );

    if (existingResult.rowCount === 0) {
      await client.query("ROLLBACK");
      return null;
    }

    const existing = existingResult.rows[0];
    const assignments = ["updated_at = NOW()"];
    const values = [workItemId];
    let parameterIndex = 2;

    if (status !== undefined) {
      assignments.push(`status = $${parameterIndex}`);
      values.push(status);
      parameterIndex += 1;
      assignments.push(
        status === "completed"
          ? "completed_at = COALESCE(completed_at, NOW())"
          : "completed_at = NULL"
      );
    }

    if (notes !== undefined) {
      assignments.push(`notes = $${parameterIndex}`);
      values.push(notes || null);
      parameterIndex += 1;
    }

    await client.query(
      `
        UPDATE public.order_work_items
        SET ${assignments.join(", ")}
        WHERE id = $1
      `,
      values
    );

    await rollUpOrderWorkStatus(client, existing.order_id);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  return getQueueItemById(pool, workItemId);
}

async function rollUpOrderWorkStatus(client, orderId) {
  const countsResult = await client.query(
    `
      SELECT
        COUNT(*) FILTER (WHERE status <> 'canceled')::integer AS active_count,
        COUNT(*) FILTER (WHERE status = 'completed')::integer AS completed_count,
        COUNT(*) FILTER (WHERE status = 'scheduled')::integer AS scheduled_count,
        COUNT(*) FILTER (WHERE status = 'in_progress')::integer AS in_progress_count
      FROM public.order_work_items
      WHERE order_id = $1
    `,
    [orderId]
  );

  const counts = countsResult.rows[0] || {};
  const activeCount = Number(counts.active_count || 0);
  const completedCount = Number(counts.completed_count || 0);
  const nextStatus = deriveOrderStatusFromWorkCounts({
    activeCount,
    completedCount,
    scheduledCount: Number(counts.scheduled_count || 0),
    inProgressCount: Number(counts.in_progress_count || 0)
  });

  if (nextStatus === "ready_to_ship") {
    await client.query(
      `
        UPDATE public.orders
        SET
          status = 'ready_to_ship',
          work_completed_at = COALESCE(work_completed_at, NOW()),
          updated_at = NOW()
        WHERE id = $1
          AND status IN ('paid', 'scheduled', 'in_production', 'ready_to_ship', 'created')
      `,
      [orderId]
    );
    return;
  }

  if (!nextStatus) {
    return;
  }

  await client.query(
    `
      UPDATE public.orders
      SET
        status = $2,
        work_completed_at = NULL,
        updated_at = NOW()
      WHERE id = $1
        AND status IN ('paid', 'scheduled', 'in_production', 'ready_to_ship', 'created')
    `,
    [orderId, nextStatus]
  );
}

function deriveOrderStatusFromWorkCounts({
  activeCount,
  completedCount,
  scheduledCount,
  inProgressCount
}) {
  if (activeCount <= 0) {
    return null;
  }

  if (completedCount === activeCount) {
    return "ready_to_ship";
  }

  if (inProgressCount > 0 || completedCount > 0) {
    return "in_production";
  }

  if (scheduledCount === activeCount) {
    return "scheduled";
  }

  return "paid";
}

function mapCreator(row) {
  return {
    id: row.id,
    display_name: row.display_name,
    slug: row.slug || null,
    is_active: row.is_active === true,
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at)
  };
}

function mapSettings(row) {
  return {
    default_creator_id: row.default_creator_id || null,
    default_creator_display_name: row.default_creator_display_name || null,
    reservation_ttl_minutes: Number(row.reservation_ttl_minutes),
    scheduling_horizon_days: Number(row.scheduling_horizon_days),
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at)
  };
}

function mapWeeklyAvailability(row) {
  return {
    day_of_week: Number(row.day_of_week),
    available_slots: Number(row.available_slots),
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at)
  };
}

function mapWorkdayOverride(row) {
  return {
    creator_id: row.creator_id,
    work_date: toDateOnlyString(row.work_date),
    available_slots: Number(row.available_slots),
    note: row.note || null,
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at)
  };
}

function mapCalendarAllocation(row) {
  return {
    id: row.id,
    work_item_id: row.work_item_id,
    creator_id: row.creator_id,
    work_date: toDateOnlyString(row.work_date),
    slot_count: Number(row.slot_count),
    display_order: Number(row.display_order || 0),
    order_id: row.order_id,
    line_id: row.line_id,
    work_item_status: row.work_item_status,
    scheduled_start_date: toDateOnlyString(row.scheduled_start_date),
    scheduled_end_date: toDateOnlyString(row.scheduled_end_date),
    completed_at: toIsoString(row.completed_at),
    order_status: row.order_status,
    ship_by_date: toDateOnlyString(row.ship_by_date),
    product_id: row.product_id,
    variant_id: row.variant_id || null,
    variant_label: row.variant_label || null,
    option_summary: row.option_summary || null,
    sku: row.sku,
    name: row.name,
    quantity: Number(row.quantity),
    stripe_thumb_url: row.stripe_thumb_url || null
  };
}

function mapCalendarReservation(row) {
  return {
    id: row.id,
    reservation_id: row.reservation_id,
    creator_id: row.creator_id,
    work_date: toDateOnlyString(row.work_date),
    slot_count: Number(row.slot_count),
    display_order: Number(row.display_order || 0),
    cart_session_id: row.cart_session_id,
    order_id: row.order_id || null,
    stripe_checkout_session_id: row.stripe_checkout_session_id || null,
    total_work_units: Number(row.total_work_units),
    ship_by_date: toDateOnlyString(row.ship_by_date),
    items_snapshot: normalizeJsonArray(row.items_snapshot),
    reserved_at: toIsoString(row.reserved_at),
    expires_at: toIsoString(row.expires_at)
  };
}

function mapCalendarDay(day) {
  return {
    work_date: day.work_date,
    creator_id: day.creator_id,
    available_slots: Number(day.available_slots),
    committed_slots: Number(day.committed_slots),
    held_slots: Number(day.held_slots),
    remaining_slots: Number(day.remaining_slots),
    has_override: day.has_override === true,
    override_note: day.override_note || null,
    allocations: day.allocations.map(mapCalendarAllocation),
    reservations: day.reservations.map(mapCalendarReservation)
  };
}

function mapQueueItem(row) {
  return {
    id: row.id,
    order_id: row.order_id,
    line_id: row.line_id,
    creator_id: row.creator_id || null,
    creator_display_name: row.creator_display_name || null,
    work_units: Number(row.work_units),
    status: row.status,
    scheduled_start_date: toDateOnlyString(row.scheduled_start_date),
    scheduled_end_date: toDateOnlyString(row.scheduled_end_date),
    completed_at: toIsoString(row.completed_at),
    notes: row.notes || null,
    sort_order: Number(row.sort_order || 0),
    source_reservation_id: row.source_reservation_id || null,
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at),
    order: {
      id: row.order_id,
      status: row.order_status,
      ship_by_date: toDateOnlyString(row.ship_by_date),
      shipping_method: row.shipping_method || null,
      created_at: toIsoString(row.order_created_at)
    },
    item: {
      product_id: row.product_id,
      variant_id: row.variant_id || null,
      variant_label: row.variant_label || null,
      option_summary: row.option_summary || null,
      sku: row.sku,
      name: row.name,
      unit_amount: Number(row.unit_amount),
      quantity: Number(row.quantity),
      stripe_thumb_url: row.stripe_thumb_url || null
    },
    allocations: normalizeJsonArray(row.allocations).map((allocation) => ({
      id: allocation.id,
      work_date: toDateOnlyString(allocation.work_date),
      slot_count: Number(allocation.slot_count),
      display_order: Number(allocation.display_order || 0)
    }))
  };
}

module.exports = {
  WORK_ITEM_STATUS_OPTIONS,
  deleteWorkdayOverride,
  deriveOrderStatusFromWorkCounts,
  getWorkQueueSettings,
  listCalendarDays,
  listCreators,
  listQueueItems,
  listWeeklyAvailability,
  listWorkdayOverrides,
  mapCalendarDay,
  mapCreator,
  mapQueueItem,
  mapSettings,
  mapWeeklyAvailability,
  mapWorkdayOverride,
  replaceWeeklyAvailability,
  updateWorkItem,
  updateWorkQueueSettings,
  upsertCreator,
  upsertWorkdayOverride
};
