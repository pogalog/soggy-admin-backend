"use strict";

const { createApiHandler } = require("./src/handlers/apiHandler");
const {
  createAdminCommissionsHandler
} = require("./src/handlers/adminCommissionsHandler");
const { createAdminAttributesHandler } = require("./src/handlers/adminAttributesHandler");
const { createAdminCategoriesHandler } = require("./src/handlers/adminCategoriesHandler");
const { createAdminDashboardHandler } = require("./src/handlers/adminDashboardHandler");
const {
  createAdminDigitalAssetsHandler
} = require("./src/handlers/adminDigitalAssetsHandler");
const {
  createAdminDigitalAccessHandler
} = require("./src/handlers/adminDigitalAccessHandler");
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
  createAdminProductImageFramingHandler
} = require("./src/handlers/adminProductImageFramingHandler");
const {
  createAdminProductImageVariantsHandler
} = require("./src/handlers/adminProductImageVariantsHandler");
const {
  createAdminProductTagsHandler
} = require("./src/handlers/adminProductTagsHandler");
const { createAdminMarketsHandler } = require("./src/handlers/adminMarketsHandler");
const { createAdminSiteContentHandler } = require("./src/handlers/adminSiteContentHandler");
const { getPool } = require("./src/db/pool");
const { createAdminCommissionMediaHandler } = require("./src/handlers/adminCommissionMediaHandler");

const {
  createAdminLocalDeliveryHandler
} = require("./src/handlers/adminLocalDeliveryHandler");
const {
  createAdminDeliveryPhotoHandler
} = require("./src/handlers/adminDeliveryPhotoHandler");

const adminCommissionsHandler = createAdminCommissionsHandler({ getPool });
const adminAttributesHandler = createAdminAttributesHandler({ getPool });
const adminCategoriesHandler = createAdminCategoriesHandler({ getPool });
const adminDashboardHandler = createAdminDashboardHandler({ getPool });
const adminDigitalAssetsHandler = createAdminDigitalAssetsHandler({ getPool });
const adminDigitalAccessHandler = createAdminDigitalAccessHandler({ getPool });
const adminMarketsHandler = createAdminMarketsHandler({ getPool });
const adminSiteContentHandler = createAdminSiteContentHandler({ getPool });
const adminOrdersHandler = createAdminOrdersHandler({ getPool });
const adminWorkQueueHandler = createAdminWorkQueueHandler({ getPool });
const adminProductSafetyHandler = createAdminProductSafetyHandler({ getPool });
const adminProductsHandler = createAdminProductsHandler({ getPool });
const adminProductImageHandler = createAdminProductImageHandler({ getPool });
const adminProductImageFramingHandler = createAdminProductImageFramingHandler({ getPool });
const adminProductImageVariantsHandler = createAdminProductImageVariantsHandler({ getPool });
const adminProductTagsHandler = createAdminProductTagsHandler({ getPool });
const api = createApiHandler({
  adminCommissionMediaHandler: createAdminCommissionMediaHandler({ getPool }),
  adminLocalDeliveryHandler: createAdminLocalDeliveryHandler({ getPool }),
  adminDeliveryPhotoHandler: createAdminDeliveryPhotoHandler({ getPool }),
  adminAttributesHandler,
  adminCategoriesHandler,
  adminDashboardHandler,
  adminDigitalAssetsHandler,
  adminDigitalAccessHandler,
  adminCommissionsHandler,
  adminMarketsHandler,
  adminOrdersHandler,
  adminProductSafetyHandler,
  adminProductsHandler,
  adminProductImageHandler,
  adminProductImageFramingHandler,
  adminProductImageVariantsHandler,
  adminProductTagsHandler,
  adminWorkQueueHandler,
  adminSiteContentHandler
});

module.exports = {
  api,
  adminProductsImage: api
};
