"use strict";

function selectMarketColumns(alias) {
  const prefix = alias ? `${alias}.` : "";
  return `
    ${prefix}market_id,
    ${prefix}street_address,
    ${prefix}city,
    ${prefix}state,
    ${prefix}start_time,
    ${prefix}end_time,
    ${prefix}title,
    ${prefix}description,
    ${prefix}link,
    ${prefix}created_at,
    ${prefix}updated_at
  `;
}

async function listMarkets(pool) {
  const result = await pool.query(
    `
      SELECT
        ${selectMarketColumns("m")}
      FROM markets m
      ORDER BY m.start_time ASC, m.title ASC, m.market_id ASC
    `
  );

  return result.rows;
}

async function getMarketById(pool, marketId) {
  const result = await pool.query(
    `
      SELECT
        ${selectMarketColumns("m")}
      FROM markets m
      WHERE m.market_id = $1
      LIMIT 1
    `,
    [marketId]
  );

  return result.rows[0] || null;
}

async function upsertMarket(pool, market) {
  const existingMarket = await getMarketById(pool, market.marketId);
  const result = await pool.query(
    `
      INSERT INTO markets (
        market_id,
        street_address,
        city,
        state,
        start_time,
        end_time,
        title,
        description,
        link
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      ON CONFLICT (market_id) DO UPDATE
      SET
        street_address = EXCLUDED.street_address,
        city = EXCLUDED.city,
        state = EXCLUDED.state,
        start_time = EXCLUDED.start_time,
        end_time = EXCLUDED.end_time,
        title = EXCLUDED.title,
        description = EXCLUDED.description,
        link = EXCLUDED.link
      RETURNING
        ${selectMarketColumns()}
    `,
    [
      market.marketId,
      market.streetAddress,
      market.city,
      market.state,
      market.startTime,
      market.endTime,
      market.title,
      market.description,
      market.link
    ]
  );

  return {
    action: existingMarket ? "updated" : "created",
    market: result.rows[0]
  };
}

async function deleteMarketById(pool, marketId) {
  const result = await pool.query(
    `
      DELETE FROM markets
      WHERE market_id = $1
      RETURNING
        ${selectMarketColumns()}
    `,
    [marketId]
  );

  return result.rows[0] || null;
}

module.exports = {
  deleteMarketById,
  getMarketById,
  listMarkets,
  upsertMarket
};
