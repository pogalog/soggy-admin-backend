"use strict";

const { env } = require("../config/env");

const schemaStateByPool = new WeakMap();

async function ensureSiteContentSchema(pool) {
  const existingPromise = schemaStateByPool.get(pool);
  if (existingPromise) return existingPromise;

  const readyPromise = env.dbIamAuth
    ? Promise.resolve()
    : (async () => {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS site_content (
        slug       text primary key,
        content    text,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      )
    `);
    await pool.query(`
      ALTER TABLE site_content
        ADD COLUMN IF NOT EXISTS previous_content text
    `);
  })();

  schemaStateByPool.set(pool, readyPromise);
  try {
    return await readyPromise;
  } catch (error) {
    schemaStateByPool.delete(pool);
    throw error;
  }
}

function mapRow(row) {
  return {
    slug: row.slug,
    content: row.content,
    previousContent: row.previous_content,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
  };
}

async function listSiteContent(pool) {
  await ensureSiteContentSchema(pool);
  const result = await pool.query(`
    SELECT slug, content, previous_content, created_at, updated_at
    FROM site_content
    ORDER BY slug ASC
  `);
  return result.rows.map(mapRow);
}

async function getSiteContentBySlug(pool, slug) {
  await ensureSiteContentSchema(pool);
  const result = await pool.query(
    `SELECT slug, content, previous_content, created_at, updated_at
     FROM site_content WHERE slug = $1`,
    [slug]
  );
  return result.rowCount > 0 ? mapRow(result.rows[0]) : null;
}

async function upsertSiteContent(pool, { slug, content }) {
  await ensureSiteContentSchema(pool);
  const existing = await getSiteContentBySlug(pool, slug);

  if (existing) {
    const result = await pool.query(
      `UPDATE site_content
       SET previous_content = content,
           content          = $2,
           updated_at       = now()
       WHERE slug = $1
       RETURNING slug, content, previous_content, created_at, updated_at`,
      [slug, content]
    );
    return { ...mapRow(result.rows[0]), inserted: false };
  }

  const result = await pool.query(
    `INSERT INTO site_content (slug, content, created_at, updated_at)
     VALUES ($1, $2, now(), now())
     RETURNING slug, content, previous_content, created_at, updated_at`,
    [slug, content]
  );
  return { ...mapRow(result.rows[0]), inserted: true };
}

module.exports = { listSiteContent, getSiteContentBySlug, upsertSiteContent };
