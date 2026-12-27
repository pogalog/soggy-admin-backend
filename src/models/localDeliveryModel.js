"use strict";

const COLUMNS = "enabled, max_distance_miles, flat_rate_cents, updated_at";

async function getLocalDeliverySettings(pool) {
  const result = await pool.query(
    `SELECT ${COLUMNS} FROM public.local_delivery_settings WHERE id = true`
  );
  return result.rows[0] || null;
}

async function updateLocalDeliverySettings(pool, { enabled, maxDistanceMiles, flatRateCents }) {
  const result = await pool.query(
    `INSERT INTO public.local_delivery_settings (id, enabled, max_distance_miles, flat_rate_cents)
     VALUES (true, $1, $2, $3)
     ON CONFLICT (id) DO UPDATE SET
       enabled = EXCLUDED.enabled,
       max_distance_miles = EXCLUDED.max_distance_miles,
       flat_rate_cents = EXCLUDED.flat_rate_cents,
       updated_at = now()
     RETURNING ${COLUMNS}`,
    [enabled, maxDistanceMiles, flatRateCents]
  );
  return result.rows[0];
}

module.exports = { getLocalDeliverySettings, updateLocalDeliverySettings };
