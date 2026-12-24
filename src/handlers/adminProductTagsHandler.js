"use strict";

const { listProductTags } = require("../models/productModel");

function methodNotAllowed(res) {
  res.set("Allow", "GET");
  return res.status(405).json({ error: "Method not allowed" });
}

function mapProductTagResponse(tag) {
  return {
    id: tag.id,
    slug: tag.slug,
    name: tag.name,
    product_count: Number(tag.product_count || 0)
  };
}

function createAdminProductTagsHandler({ getPool }) {
  return async function adminProductTagsHandler(req, res) {
    try {
      if (req.method !== "GET") {
        return methodNotAllowed(res);
      }

      const tags = await listProductTags(getPool());
      return res.status(200).json({
        tags: tags.map(mapProductTagResponse)
      });
    } catch (error) {
      const statusCode = Number.isInteger(error.statusCode) ? error.statusCode : 500;
      return res.status(statusCode).json({
        error: statusCode === 500 ? "Internal server error" : error.message
      });
    }
  };
}

module.exports = {
  createAdminProductTagsHandler
};
