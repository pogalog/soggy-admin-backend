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
  adminAttributesHandler,
  adminCategoriesHandler,
  adminCommissionsHandler,
  adminMarketsHandler,
  adminOrdersHandler,
  adminProductSafetyHandler,
  adminProductImageHandler,
  adminProductsHandler,
  adminWorkQueueHandler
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

      if (isAdminOrdersRequest(req)) {
        return adminOrdersHandler(req, res);
      }

      if (isAdminMarketsRequest(req)) {
        return adminMarketsHandler(req, res);
      }

      if (isAdminCommissionsRequest(req)) {
        return adminCommissionsHandler(req, res);
      }

      if (isAdminWorkQueueRequest(req)) {
        return adminWorkQueueHandler(req, res);
      }

      return res.status(404).json({
        error:
          "Route not found. Use /healthz, /admin/products, /admin/categories, /admin/attributes, /admin/products/safety, /admin/products/image, /admin/orders, /admin/markets, /admin/commissions, or /admin/work-queue"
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
