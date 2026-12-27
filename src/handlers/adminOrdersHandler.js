"use strict";

const {
  ORDER_STATUS_OPTIONS,
  cancelOrderById,
  getOrderById,
  listOrders,
  listOrderStatusCounts,
  markOrderDelivered,
  markOrderShipped,
  updateOrderCustomerEmail,
  updateOrderStatusById
} = require("../models/orderModel");
const { syncOrderFulfillment } = require("../lib/integrationsClient");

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

  if (!isJson) {
    throw withStatusError("Content-Type must be application/json", 415);
  }
}

function parseJsonBody(req) {
  function parseText(text) {
    try {
      return JSON.parse(text);
    } catch (error) {
      throw withStatusError(`Invalid JSON body: ${error.message}`, 400);
    }
  }

  if (req.body === undefined || req.body === null || req.body === "") {
    return {};
  }

  if (Buffer.isBuffer(req.body)) {
    const text = req.body.toString("utf8").trim();
    return text ? parseText(text) : {};
  }

  if (typeof req.body === "string") {
    const text = req.body.trim();
    return text ? parseText(text) : {};
  }

  if (typeof req.body === "object") {
    return req.body;
  }

  throw withStatusError("Unsupported request body format", 400);
}

function methodNotAllowed(res) {
  res.set("Allow", "GET, POST");
  return res.status(405).json({ error: "Method not allowed" });
}

function readRequiredString(value, fieldName) {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    throw withStatusError(`${fieldName} is required`, 400);
  }

  return normalized;
}

function readOptionalFilterString(value) {
  if (typeof value !== "string") {
    return null;
  }

  const normalized = value.trim();
  return normalized || null;
}

function isValidDateOnly(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }

  const [yearText, monthText, dayText] = value.split("-");
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const date = new Date(Date.UTC(year, month - 1, day));

  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function readOptionalDateOnly(value, fieldName) {
  if (value === undefined || value === null || value === "") {
    return null;
  }

  if (typeof value !== "string" || !isValidDateOnly(value)) {
    throw withStatusError(`${fieldName} must be a valid YYYY-MM-DD date`, 400);
  }

  return value;
}

function readOptionalStatus(value) {
  const status = readOptionalFilterString(value);
  if (!status) {
    return null;
  }

  if (!ORDER_STATUS_OPTIONS.includes(status)) {
    throw withStatusError(`Unsupported status: ${status}`, 400);
  }

  return status;
}

function readSortBy(value) {
  if (value === undefined || value === null || value === "") {
    return "date";
  }

  if (value !== "date" && value !== "subtotal") {
    throw withStatusError("sort_by must be either date or subtotal", 400);
  }

  return value;
}

function readSortOrder(value) {
  if (value === undefined || value === null || value === "") {
    return "desc";
  }

  if (value !== "asc" && value !== "desc") {
    throw withStatusError("sort_order must be either asc or desc", 400);
  }

  return value;
}

function normalizeListOrderFilters(query) {
  const source = query && typeof query === "object" ? query : {};
  const allowedKeys = new Set([
    "id",
    "product_id",
    "status",
    "start_date",
    "end_date",
    "sort_by",
    "sort_order"
  ]);

  for (const key of Object.keys(source)) {
    if (!allowedKeys.has(key)) {
      throw withStatusError(`Unsupported query parameter: ${key}`, 400);
    }
  }

  const startDate = readOptionalDateOnly(source.start_date, "start_date");
  const endDate = readOptionalDateOnly(source.end_date, "end_date");
  if (startDate && endDate && startDate > endDate) {
    throw withStatusError("start_date must be on or before end_date", 400);
  }

  return {
    id: readOptionalFilterString(source.id),
    productId: readOptionalFilterString(source.product_id),
    status: readOptionalStatus(source.status),
    startDate,
    endDate,
    sortBy: readSortBy(source.sort_by),
    sortOrder: readSortOrder(source.sort_order)
  };
}

function readOptionalBoolean(value, fieldName) {
  if (value === undefined) {
    return false;
  }

  if (typeof value !== "boolean") {
    throw withStatusError(`${fieldName} must be a boolean`, 400);
  }

  return value;
}

function deriveShippingSelection(order) {
  const method = typeof order?.shipping_method === "string" ? order.shipping_method.trim() : "";
  const normalizedMethod = method.toLowerCase().replace(/[\s-]+/g, "_");
  const quote = order?.shipping_quote && typeof order.shipping_quote === "object"
    ? order.shipping_quote
    : {};
  const quoteCarrier = typeof quote.carrier === "string" ? quote.carrier.trim().toUpperCase() : "";
  let carrier = quoteCarrier === "UPS" || quoteCarrier === "USPS" ? quoteCarrier : null;

  if (!carrier && /\bUPS\b/i.test(method)) {
    carrier = "UPS";
  } else if (
    !carrier &&
    /(\bUSPS\b|parcel select|priority mail|ground advantage|retail ground|media mail|library mail)/i.test(method)
  ) {
    carrier = "USPS";
  }

  const handoff = normalizedMethod === "market" || normalizedMethod === "local_delivery";
  const service =
    typeof quote.serviceName === "string" && quote.serviceName.trim()
      ? quote.serviceName.trim()
      : method || (handoff ? (normalizedMethod === "market" ? "Market pickup" : "Local delivery") : null);

  return {
    carrier,
    service,
    trackingExpected: !handoff && (carrier === "UPS" || carrier === "USPS"),
    handoff
  };
}

function formatShippingSelection(selection) {
  const carrier = selection.carrier || "";
  const service = selection.service || "shipping";
  if (carrier && service.toUpperCase().startsWith(`${carrier} `)) {
    return service;
  }
  return [carrier, service].filter(Boolean).join(" ");
}

function readRequiredEmail(value, fieldName) {
  const email = readRequiredString(value, fieldName).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw withStatusError(`${fieldName} must be a valid email address`, 400);
  }
  return email;
}

function normalizeOrderActionRequest(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw withStatusError("Request body must be a JSON object", 400);
  }

  const action = readRequiredString(body.action, "action").toLowerCase();
  const id = readRequiredString(body.id, "id");

  if (action === "update_status") {
    return {
      action,
      id,
      status: readRequiredString(body.status, "status")
    };
  }

  if (action === "cancel") {
    return {
      action,
      id,
      refund: readOptionalBoolean(body.refund, "refund")
    };
  }

  if (action === "mark_shipped") {
    const carrier = readRequiredString(body.carrier, "carrier");
    const withoutTracking = readOptionalBoolean(body.without_tracking, "without_tracking");
    const trackingNumber = readOptionalFilterString(body.tracking_number);
    if (!withoutTracking && !trackingNumber) {
      throw withStatusError("tracking_number is required unless without_tracking is true", 400);
    }
    const explicitTrackingUrl = withoutTracking
      ? null
      : readOptionalFilterString(body.tracking_url);

    return {
      action,
      id,
      carrier,
      withoutTracking,
      trackingExceptionConfirmed: readOptionalBoolean(
        body.tracking_exception_confirmed,
        "tracking_exception_confirmed"
      ),
      trackingNumber: withoutTracking ? null : trackingNumber,
      trackingUrl:
        explicitTrackingUrl ||
        (trackingNumber ? buildTrackingUrl(carrier, trackingNumber) : null),
      notes: readOptionalFilterString(body.notes)
    };
  }

  if (action === "mark_delivered" || action === "retry_fulfillment_integrations") {
    return { action, id };
  }

  if (action === "update_customer_email") {
    return {
      action,
      id,
      customerEmail: readRequiredEmail(body.customer_email, "customer_email")
    };
  }

  throw withStatusError(`Unsupported action: ${action}`, 400);
}

function buildTrackingUrl(carrier, trackingNumber) {
  const normalizedCarrier = carrier.trim().toLowerCase();
  const encodedTrackingNumber = encodeURIComponent(trackingNumber.trim());

  if (normalizedCarrier === "ups") {
    return `https://www.ups.com/track?loc=en_US&tracknum=${encodedTrackingNumber}`;
  }

  if (normalizedCarrier === "usps") {
    return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${encodedTrackingNumber}`;
  }

  return null;
}

function toIsoString(value) {
  if (!value) {
    return null;
  }

  return new Date(value).toISOString();
}

function mapOrderItemResponse(item) {
  return {
    line_id: item.line_id,
    product_id: item.product_id,
    variant_label: item.variant_label || null,
    option_summary: item.option_summary || null,
    name: item.name,
    unit_amount: Number(item.unit_amount),
    quantity: Number(item.quantity),
    product_kind: item.product_kind || "repeatable"
  };
}

function mapDigitalEntitlementResponse(entitlement) {
  return {
    id: entitlement.id,
    order_line_id: entitlement.order_line_id,
    product_name: entitlement.product_name,
    asset_label: entitlement.asset_label,
    copy_id: entitlement.copy_id,
    status: entitlement.status,
    download_count: Number(entitlement.download_count || 0),
    download_limit: Number(entitlement.download_limit || 0),
    expires_at: toIsoString(entitlement.expires_at),
    first_download_at: toIsoString(entitlement.first_download_at),
    last_download_at: toIsoString(entitlement.last_download_at),
    failure_reason: entitlement.failure_reason || null
  };
}

function mapOrderResponse(order) {
  return {
    id: order.id,
    currency: order.currency,
    status: order.status,
    subtotal_amount: Number(order.subtotal_amount),
    tax_amount: order.tax_amount === null ? null : Number(order.tax_amount),
    total_amount: Number(order.total_amount),
    shipping_method:
      typeof order.shipping_method === "string" && order.shipping_method.trim()
        ? order.shipping_method.trim()
        : null,
    shipping_amount:
      order.shipping_amount === null ? null : Number(order.shipping_amount),
    shipping_details:
      order.shipping_details && typeof order.shipping_details === "object"
        ? order.shipping_details
        : null,
    shipping_quote:
      order.shipping_quote && typeof order.shipping_quote === "object"
        ? order.shipping_quote
        : null,
    shipping_selection: (() => {
      const selection = deriveShippingSelection(order);
      return {
        carrier: selection.carrier,
        service: selection.service,
        tracking_expected: selection.trackingExpected,
        handoff: selection.handoff
      };
    })(),
    ship_by_date: order.ship_by_date ? new Date(order.ship_by_date).toISOString().slice(0, 10) : null,
    work_scheduled_at: toIsoString(order.work_scheduled_at),
    work_completed_at: toIsoString(order.work_completed_at),
    customer_email: order.customer_email || null,
    fulfillment_carrier: order.fulfillment_carrier || null,
    tracking_number: order.tracking_number || null,
    tracking_url: order.tracking_url || null,
    fulfillment_notes: order.fulfillment_notes || null,
    has_delivery_photo: Boolean(order.delivery_photo_path),
    shipped_at: toIsoString(order.shipped_at),
    carrier_status_type: order.carrier_status_type || null,
    carrier_status_code: order.carrier_status_code || null,
    carrier_status_description: order.carrier_status_description || null,
    carrier_status_at: toIsoString(order.carrier_status_at),
    carrier_status_location:
      order.carrier_status_location && typeof order.carrier_status_location === "object"
        ? order.carrier_status_location
        : null,
    estimated_delivery_date: order.estimated_delivery_date
      ? new Date(order.estimated_delivery_date).toISOString().slice(0, 10)
      : null,
    last_tracking_event_at: toIsoString(order.last_tracking_event_at),
    delivered_at: toIsoString(order.delivered_at),
    tracking_subscription_status: order.tracking_subscription_status || null,
    tracking_subscribed_at: toIsoString(order.tracking_subscribed_at),
    tracking_subscription_error: order.tracking_subscription_error || null,
    tracking_events: Array.isArray(order.tracking_events)
      ? order.tracking_events.map((event) => ({
          id: event.id,
          status_type: event.status_type || null,
          status_code: event.status_code || null,
          status_description: event.status_description || null,
          occurred_at: toIsoString(event.occurred_at),
          received_at: toIsoString(event.received_at),
          location: event.location && typeof event.location === "object" ? event.location : null
        }))
      : [],
    notifications:
      order.notifications && typeof order.notifications === "object"
        ? order.notifications
        : {},
    created_at: toIsoString(order.created_at),
    updated_at: toIsoString(order.updated_at),
    items: Array.isArray(order.items) ? order.items.map(mapOrderItemResponse) : [],
    digital_entitlements: Array.isArray(order.digital_entitlements)
      ? order.digital_entitlements.map(mapDigitalEntitlementResponse)
      : []
  };
}

function createAdminOrdersHandler({ getPool }) {
  return async function adminOrdersHandler(req, res) {
    try {
      if (req.method !== "GET" && req.method !== "POST") {
        return methodNotAllowed(res);
      }

      const pool = getPool();

      if (req.method === "GET") {
        const filters = normalizeListOrderFilters(req.query);
        const [orders, statusCounts] = await Promise.all([
          listOrders(pool, filters),
          listOrderStatusCounts(pool)
        ]);
        return res.status(200).json({
          orders: orders.map(mapOrderResponse),
          status_options: ORDER_STATUS_OPTIONS,
          status_counts: statusCounts
        });
      }

      ensureJsonContentType(req);
      const body = parseJsonBody(req);
      const request = normalizeOrderActionRequest(body);

      if (request.action === "update_status") {
        if (!ORDER_STATUS_OPTIONS.includes(request.status)) {
          throw withStatusError(`Unsupported status: ${request.status}`, 400);
        }

        const result = await updateOrderStatusById(pool, {
          orderId: request.id,
          status: request.status
        });

        if (!result) {
          return res.status(404).json({
            error: "Order not found"
          });
        }

        return res.status(200).json({
          changed: result.changed,
          message: result.changed ? "Order status updated." : "Order status was already set.",
          order: mapOrderResponse(result.order)
        });
      }

      if (request.action === "mark_shipped") {
        const existingOrder = await getOrderById(pool, request.id);
        if (!existingOrder) {
          return res.status(404).json({ error: "Order not found" });
        }
        const shippingSelection = deriveShippingSelection(existingOrder);
        if (
          request.withoutTracking &&
          shippingSelection.trackingExpected &&
          !request.trackingExceptionConfirmed
        ) {
          throw withStatusError(
            `Tracking is expected for the customer's paid ${formatShippingSelection(
              shippingSelection
            )} service. Confirm the no-tracking exception before continuing.`,
            409
          );
        }

        const result = await markOrderShipped(pool, {
          orderId: request.id,
          carrier: request.carrier,
          trackingNumber: request.trackingNumber,
          trackingUrl: request.trackingUrl,
          notes: request.notes,
          completeDelivery: request.withoutTracking && shippingSelection.handoff
        });

        if (!result) {
          return res.status(404).json({ error: "Order not found" });
        }

        let integration;
        try {
          integration = await syncOrderFulfillment(result.order);
        } catch (error) {
          integration = {
            status: "failed",
            error: error instanceof Error ? error.message : String(error)
          };
          console.error("Order fulfillment integration failed", {
            orderId: request.id,
            message: integration.error
          });
        }

        return res.status(200).json({
          changed: result.changed,
          message: integration?.status === "failed" || integration?.notification?.status === "failed" || integration?.notification?.status === "skipped"
            ? "Order fulfillment saved, but the customer notification needs attention. Check the customer email and retry fulfillment integrations."
            : request.withoutTracking && shippingSelection.handoff
            ? "Order fulfillment completed."
            : request.withoutTracking
              ? "Order marked as shipped without tracking."
            : integration && integration.subscription && integration.subscription.status === "failed"
              ? "Order marked as shipped, but UPS tracking enrollment needs attention."
              : "Order marked as shipped and customer notification processed.",
          order: mapOrderResponse(await getOrderById(pool, request.id)),
          integration
        });
      }

      if (request.action === "mark_delivered") {
        const result = await markOrderDelivered(pool, { orderId: request.id });
        if (!result) return res.status(404).json({ error: "Order not found" });

        let integration;
        try {
          integration = await syncOrderFulfillment(result.order);
        } catch (error) {
          integration = {
            status: "failed",
            error: error instanceof Error ? error.message : String(error)
          };
        }
        return res.status(200).json({
          changed: result.changed,
          message: "Order marked as delivered.",
          order: mapOrderResponse(await getOrderById(pool, request.id)),
          integration
        });
      }

      if (request.action === "retry_fulfillment_integrations") {
        const order = await getOrderById(pool, request.id);
        if (!order) return res.status(404).json({ error: "Order not found" });
        const integration = await syncOrderFulfillment(order);
        return res.status(200).json({
          changed: false,
          message: "Fulfillment integrations retried.",
          order: mapOrderResponse(await getOrderById(pool, request.id)),
          integration
        });
      }

      if (request.action === "update_customer_email") {
        const result = await updateOrderCustomerEmail(pool, {
          orderId: request.id,
          customerEmail: request.customerEmail
        });
        if (!result) return res.status(404).json({ error: "Order not found" });

        let integration = null;
        if (["shipped", "delivered"].includes(result.order.status)) {
          try {
            integration = await syncOrderFulfillment(result.order);
          } catch (error) {
            integration = {
              status: "failed",
              error: error instanceof Error ? error.message : String(error)
            };
          }
        }

        return res.status(200).json({
          changed: true,
          message: integration
            ? "Customer email saved and fulfillment notifications processed."
            : "Customer email saved.",
          order: mapOrderResponse(await getOrderById(pool, request.id)),
          integration
        });
      }

      if (request.refund) {
        const order = await getOrderById(pool, request.id);
        if (!order) {
          return res.status(404).json({
            error: "Order not found"
          });
        }

        return res.status(200).json({
          changed: false,
          message: "Stripe refunds are not implemented yet. No changes were made.",
          order: mapOrderResponse(order)
        });
      }

      const result = await cancelOrderById(pool, {
        orderId: request.id
      });

      if (!result) {
        return res.status(404).json({
          error: "Order not found"
        });
      }

      return res.status(200).json({
        changed: result.changed,
        message: result.changed ? "Order marked as canceled." : "Order was already canceled.",
        order: mapOrderResponse(result.order)
      });
    } catch (error) {
      const statusCode = Number.isInteger(error.statusCode) ? error.statusCode : 500;
      console.error("adminOrdersHandler error", {
        message: error.message,
        statusCode
      });

      return res.status(statusCode).json({
        error: statusCode === 500 ? "Internal server error" : error.message
      });
    }
  };
}

module.exports = {
  buildTrackingUrl,
  createAdminOrdersHandler,
  deriveShippingSelection,
  normalizeOrderActionRequest
};
