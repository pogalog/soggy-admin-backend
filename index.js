"use strict";

const { createApiHandler } = require("./src/handlers/apiHandler");
const {
  createAdminCommissionsHandler
} = require("./src/handlers/adminCommissionsHandler");
const { createAdminAttributesHandler } = require("./src/handlers/adminAttributesHandler");
const { createAdminCategoriesHandler } = require("./src/handlers/adminCategoriesHandler");
const { createAdminOrdersHandler } = require("./src/handlers/adminOrdersHandler");
const {
  createAdminWorkQueueHandler
} = require("./src/handlers/adminWorkQueueHandler");
const {
  createAdminProductSafetyHandler
} = require("./src/handlers/adminProductSafetyHandler");
const { createAdminProductsHandler } = require("./src/handlers/adminProductsHandler");
const {
  createAdminProductImageHandler
} = require("./src/handlers/adminProductImageHandler");
const {
  createAdminProductImageVariantsHandler
} = require("./src/handlers/adminProductImageVariantsHandler");
const {
  createAdminProductTagsHandler
} = require("./src/handlers/adminProductTagsHandler");
const { createAdminMarketsHandler } = require("./src/handlers/adminMarketsHandler");
const { createAdminSiteContentHandler } = require("./src/handlers/adminSiteContentHandler");
const { getPool } = require("./src/db/pool");

const adminCommissionsHandler = createAdminCommissionsHandler({ getPool });
const adminAttributesHandler = createAdminAttributesHandler({ getPool });
const adminCategoriesHandler = createAdminCategoriesHandler({ getPool });
const adminMarketsHandler = createAdminMarketsHandler({ getPool });
const adminSiteContentHandler = createAdminSiteContentHandler({ getPool });
const adminOrdersHandler = createAdminOrdersHandler({ getPool });
const adminWorkQueueHandler = createAdminWorkQueueHandler({ getPool });
const adminProductSafetyHandler = createAdminProductSafetyHandler({ getPool });
const adminProductsHandler = createAdminProductsHandler({ getPool });
const adminProductImageHandler = createAdminProductImageHandler({ getPool });
const adminProductImageVariantsHandler = createAdminProductImageVariantsHandler({ getPool });
const adminProductTagsHandler = createAdminProductTagsHandler({ getPool });
const api = createApiHandler({
  adminAttributesHandler,
  adminCategoriesHandler,
  adminCommissionsHandler,
  adminMarketsHandler,
  adminOrdersHandler,
  adminProductSafetyHandler,
  adminProductsHandler,
  adminProductImageHandler,
  adminProductImageVariantsHandler,
  adminProductTagsHandler,
  adminWorkQueueHandler,
  adminSiteContentHandler
});

module.exports = {
  api,
  adminProductsImage: api
};
