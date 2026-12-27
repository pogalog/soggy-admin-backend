"use strict";

function normalizePath(req) {
  const raw = req.path || req.url || "/";
  const pathOnly = String(raw).split("?")[0] || "/";
  return pathOnly;
}

function isAdminProductImageRequest(req) {
  const path = normalizePath(req);
  return (
    path === "/admin/products/image" ||
    path === "/admin/products/image/" ||
    path === "/api/admin/products/image" ||
    path === "/api/admin/products/image/"
  );
}

function isAdminProductImageFramingRequest(req) {
  const path = normalizePath(req);
  return (
    path === "/admin/products/image-framing" ||
    path === "/admin/products/image-framing/" ||
    path === "/api/admin/products/image-framing" ||
    path === "/api/admin/products/image-framing/"
  );
}

function isAdminDashboardRequest(req) {
  const path = normalizePath(req);
  return (
    path === "/admin/dashboard" ||
    path === "/admin/dashboard/" ||
    path === "/api/admin/dashboard" ||
    path === "/api/admin/dashboard/"
  );
}

function isAdminDigitalAssetsRequest(req) {
  const path = normalizePath(req);
  return (
    path === "/admin/digital-assets" ||
    path === "/admin/digital-assets/" ||
    path === "/api/admin/digital-assets" ||
    path === "/api/admin/digital-assets/"
  );
}

function isAdminDigitalAccessRequest(req) {
  const path = normalizePath(req);
  return (
    path === "/admin/digital-access" ||
    path === "/admin/digital-access/" ||
    path === "/api/admin/digital-access" ||
    path === "/api/admin/digital-access/"
  );
}

function isAdminProductImageVariantsRequest(req) {
  const path = normalizePath(req);
  return (
    path === "/admin/products/image-variants" ||
    path === "/admin/products/image-variants/" ||
    path === "/api/admin/products/image-variants" ||
    path === "/api/admin/products/image-variants/"
  );
}

function isAdminProductTagsRequest(req) {
  const path = normalizePath(req);
  return (
    path === "/admin/products/tags" ||
    path === "/admin/products/tags/" ||
    path === "/api/admin/products/tags" ||
    path === "/api/admin/products/tags/"
  );
}

function isAdminProductsRequest(req) {
  const path = normalizePath(req);
  return (
    path === "/admin/products" ||
    path === "/admin/products/" ||
    path === "/api/admin/products" ||
    path === "/api/admin/products/"
  );
}

function isAdminCategoriesRequest(req) {
  const path = normalizePath(req);
  return (
    path === "/admin/categories" ||
    path === "/admin/categories/" ||
    path === "/api/admin/categories" ||
    path === "/api/admin/categories/"
  );
}

function isAdminAttributesRequest(req) {
  const path = normalizePath(req);
  return (
    path === "/admin/attributes" ||
    path === "/admin/attributes/" ||
    path === "/api/admin/attributes" ||
    path === "/api/admin/attributes/"
  );
}

function isAdminProductSafetyRequest(req) {
  const path = normalizePath(req);
  return (
    path === "/admin/products/safety" ||
    path === "/admin/products/safety/" ||
    path === "/api/admin/products/safety" ||
    path === "/api/admin/products/safety/"
  );
}

function isAdminCommissionsRequest(req) {
  const path = normalizePath(req);
  return (
    path === "/admin/commissions" ||
    path === "/admin/commissions/" ||
    path === "/api/admin/commissions" ||
    path === "/api/admin/commissions/"
  );
}

function isAdminOrdersRequest(req) {
  const path = normalizePath(req);
  return (
    path === "/admin/orders" ||
    path === "/admin/orders/" ||
    path === "/api/admin/orders" ||
    path === "/api/admin/orders/"
  );
}

function isAdminMarketsRequest(req) {
  const path = normalizePath(req);
  return (
    path === "/admin/markets" ||
    path === "/admin/markets/" ||
    path === "/api/admin/markets" ||
    path === "/api/admin/markets/"
  );
}

function isAdminWorkQueueRequest(req) {
  const path = normalizePath(req);
  return (
    path === "/admin/work-queue" ||
    path === "/admin/work-queue/" ||
    path === "/api/admin/work-queue" ||
    path === "/api/admin/work-queue/"
  );
}

function isAdminSiteContentRequest(req) {
  const path = normalizePath(req);
  return (
    path === "/admin/site-content" ||
    path === "/admin/site-content/" ||
    path === "/api/admin/site-content" ||
    path === "/api/admin/site-content/"
  );
}

function isHealthRequest(req) {
  const path = normalizePath(req);
  return (
    path === "/healthz" ||
    path === "/healthz/" ||
    path === "/api/healthz" ||
    path === "/api/healthz/"
  );
}

function createApiHandler({
  adminCommissionMediaHandler,
  adminLocalDeliveryHandler,
  adminDeliveryPhotoHandler,
  adminAttributesHandler,
  adminCategoriesHandler,
  adminDashboardHandler,
  adminDigitalAssetsHandler,
  adminDigitalAccessHandler,
  adminCommissionsHandler,
  adminMarketsHandler,
  adminOrdersHandler,
  adminProductSafetyHandler,
  adminProductImageHandler,
  adminProductImageFramingHandler,
  adminProductImageVariantsHandler,
  adminProductTagsHandler,
  adminProductsHandler,
  adminWorkQueueHandler,
  adminSiteContentHandler
}) {
  return async function api(req, res) {
    try {
      if (isHealthRequest(req)) {
        if (req.method === "HEAD") {
          return res.status(204).send();
        }

        if (!req.method || req.method === "GET") {
          return res.status(200).json({
            ok: true,
            service: "soggy-admin-backend"
          });
        }

        return res.status(405).json({ error: "Method not allowed" });
      }

      if (isAdminProductImageRequest(req)) {
        return adminProductImageHandler(req, res);
      }

      if (adminProductImageFramingHandler && isAdminProductImageFramingRequest(req)) {
        return adminProductImageFramingHandler(req, res);
      }

      if (adminDashboardHandler && isAdminDashboardRequest(req)) {
        return adminDashboardHandler(req, res);
      }

      if (adminDigitalAssetsHandler && isAdminDigitalAssetsRequest(req)) {
        return adminDigitalAssetsHandler(req, res);
      }

      if (adminDigitalAccessHandler && isAdminDigitalAccessRequest(req)) {
        return adminDigitalAccessHandler(req, res);
      }

      if (adminProductImageVariantsHandler && isAdminProductImageVariantsRequest(req)) {
        return adminProductImageVariantsHandler(req, res);
      }

      if (adminProductTagsHandler && isAdminProductTagsRequest(req)) {
        return adminProductTagsHandler(req, res);
      }

      if (isAdminCategoriesRequest(req)) {
        return adminCategoriesHandler(req, res);
      }

      if (isAdminAttributesRequest(req)) {
        return adminAttributesHandler(req, res);
      }

      if (isAdminProductSafetyRequest(req)) {
        return adminProductSafetyHandler(req, res);
      }

      if (isAdminProductsRequest(req)) {
        return adminProductsHandler(req, res);
      }

      if (
        adminDeliveryPhotoHandler &&
        /^\/(api\/)?admin\/orders\/delivery-photo\/?$/.test(normalizePath(req))
      ) {
        return adminDeliveryPhotoHandler(req, res);
      }

      if (
        adminLocalDeliveryHandler &&
        /^\/(api\/)?admin\/local-delivery\/?$/.test(normalizePath(req))
      ) {
        return adminLocalDeliveryHandler(req, res);
      }

      if (isAdminOrdersRequest(req)) {
        return adminOrdersHandler(req, res);
      }

      if (isAdminMarketsRequest(req)) {
        return adminMarketsHandler(req, res);
      }

      if (adminCommissionMediaHandler && /^\/(api\/)?admin\/commissions\/media\/?$/.test(normalizePath(req))) {
        return adminCommissionMediaHandler(req, res);
      }

      if (isAdminCommissionsRequest(req)) {
        return adminCommissionsHandler(req, res);
      }

      if (isAdminWorkQueueRequest(req)) {
        return adminWorkQueueHandler(req, res);
      }

      if (adminSiteContentHandler && isAdminSiteContentRequest(req)) {
        return adminSiteContentHandler(req, res);
      }

      return res.status(404).json({
        error:
          "Route not found. Use /healthz, /admin/dashboard, /admin/products, /admin/digital-assets, /admin/digital-access, /admin/products/tags, /admin/categories, /admin/attributes, /admin/products/safety, /admin/products/image, /admin/products/image-framing, /admin/orders, /admin/orders/delivery-photo, /admin/local-delivery, /admin/markets, /admin/commissions, or /admin/work-queue"
      });
    } catch (error) {
      console.error("Unhandled API routing error", {
        method: req.method,
        path: req.path || req.url,
        message: error.message
      });
      return res.status(500).json({ error: "Internal server error" });
    }
  };
}

module.exports = {
  createApiHandler
};
