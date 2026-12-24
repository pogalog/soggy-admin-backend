"use strict";

const {
  listSiteContent,
  getSiteContentBySlug,
  upsertSiteContent,
} = require("../models/siteContentModel");

const VALID_SLUG = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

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
  if (!isJson) throw withStatusError("Content-Type must be application/json", 415);
}

function parseJsonBody(req) {
  function parseText(text) {
    try {
      return JSON.parse(text);
    } catch (error) {
      throw withStatusError(`Invalid JSON body: ${error.message}`, 400);
    }
  }

  if (req.body === undefined || req.body === null || req.body === "") return {};
  if (Buffer.isBuffer(req.body)) {
    const text = req.body.toString("utf8").trim();
    return text ? parseText(text) : {};
  }
  if (typeof req.body === "string") {
    const text = req.body.trim();
    return text ? parseText(text) : {};
  }
  if (typeof req.body === "object") return req.body;
  throw withStatusError("Unsupported request body format", 400);
}

function readSlugFromQuery(req) {
  if (!req || !req.query || typeof req.query !== "object") return "";
  const raw = typeof req.query.slug === "string" ? req.query.slug : "";
  return raw.trim();
}

function normalizeUpsertRequest(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw withStatusError("Request body must be a JSON object", 400);
  }

  const rawSlug = typeof body.slug === "string" ? body.slug.trim() : "";
  if (!rawSlug) throw withStatusError("slug is required", 400);
  if (!VALID_SLUG.test(rawSlug)) {
    throw withStatusError(
      "slug must be lowercase alphanumeric and may contain hyphens (e.g. about, our-story)",
      400
    );
  }

  const content =
    body.content === null || body.content === undefined
      ? null
      : typeof body.content === "string"
        ? body.content
        : null;

  return { slug: rawSlug, content };
}

function mapResponse(item) {
  return {
    slug: item.slug,
    content: item.content,
    previous_content: item.previousContent,
    created_at: item.createdAt,
    updated_at: item.updatedAt,
  };
}

function createAdminSiteContentHandler({ getPool }) {
  return async function adminSiteContentHandler(req, res) {
    try {
      if (req.method !== "GET" && req.method !== "POST") {
        res.set("Allow", "GET, POST");
        return res.status(405).json({ error: "Method not allowed" });
      }

      const pool = getPool();

      if (req.method === "GET") {
        const slug = readSlugFromQuery(req);
        if (slug) {
          const item = await getSiteContentBySlug(pool, slug);
          if (!item) return res.status(404).json({ error: "Section not found" });
          return res.status(200).json({ section: mapResponse(item) });
        }
        const items = await listSiteContent(pool);
        return res.status(200).json({ sections: items.map(mapResponse) });
      }

      ensureJsonContentType(req);
      const body = parseJsonBody(req);
      const request = normalizeUpsertRequest(body);
      const result = await upsertSiteContent(pool, request);

      return res.status(result.inserted ? 201 : 200).json({
        section: mapResponse(result),
      });
    } catch (error) {
      const statusCode = Number.isInteger(error.statusCode) ? error.statusCode : 500;
      console.error("adminSiteContentHandler error", {
        message: error.message,
        statusCode,
      });
      return res.status(statusCode).json({
        error: statusCode === 500 ? "Internal server error" : error.message,
      });
    }
  };
}

module.exports = { createAdminSiteContentHandler };
