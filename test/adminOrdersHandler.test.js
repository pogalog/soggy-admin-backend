"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildTrackingUrl,
  deriveShippingSelection,
  normalizeOrderActionRequest
} = require("../src/handlers/adminOrdersHandler");

test("normalizes shipment details and generates a USPS tracking link", () => {
  assert.deepEqual(
    normalizeOrderActionRequest({
      action: "mark_shipped",
      id: "order-123",
      carrier: "USPS",
      tracking_number: "9400 1234",
      notes: "Packed with care"
    }),
    {
      action: "mark_shipped",
      id: "order-123",
      carrier: "USPS",
      withoutTracking: false,
      trackingExceptionConfirmed: false,
      trackingNumber: "9400 1234",
      trackingUrl:
        "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400%201234",
      notes: "Packed with care"
    }
  );
});

test("keeps an explicit tracking URL for other carriers", () => {
  const request = normalizeOrderActionRequest({
    action: "mark_shipped",
    id: "order-456",
    carrier: "Other",
    tracking_number: "ABC123",
    tracking_url: "https://carrier.example/ABC123"
  });

  assert.equal(request.trackingUrl, "https://carrier.example/ABC123");
  assert.equal(buildTrackingUrl("Other", "ABC123"), null);
});

test("requires tracking details before shipping", () => {
  assert.throws(
    () =>
      normalizeOrderActionRequest({
        action: "mark_shipped",
        id: "order-789",
        carrier: "UPS"
      }),
    /tracking_number is required unless without_tracking is true/
  );
});

test("allows fulfillment without a tracking number", () => {
  assert.deepEqual(
    normalizeOrderActionRequest({
      action: "mark_shipped",
      id: "order-pickup",
      carrier: "Market pickup",
      without_tracking: true,
      tracking_number: "ignored"
    }),
    {
      action: "mark_shipped",
      id: "order-pickup",
      carrier: "Market pickup",
      withoutTracking: true,
      trackingExceptionConfirmed: false,
      trackingNumber: null,
      trackingUrl: null,
      notes: null
    }
  );
});

test("captures an explicit no-tracking exception confirmation", () => {
  const request = normalizeOrderActionRequest({
    action: "mark_shipped",
    id: "order-untracked",
    carrier: "USPS",
    without_tracking: true,
    tracking_exception_confirmed: true
  });

  assert.equal(request.withoutTracking, true);
  assert.equal(request.trackingExceptionConfirmed, true);
});

test("derives courier and tracking expectations from current and legacy shipping data", () => {
  assert.deepEqual(
    deriveShippingSelection({
      shipping_method: "Ground",
      shipping_quote: { carrier: "UPS", serviceName: "UPS Ground" }
    }),
    {
      carrier: "UPS",
      service: "UPS Ground",
      trackingExpected: true,
      handoff: false
    }
  );

  assert.deepEqual(
    deriveShippingSelection({ shipping_method: "Parcel Select", shipping_quote: null }),
    {
      carrier: "USPS",
      service: "Parcel Select",
      trackingExpected: true,
      handoff: false
    }
  );

  assert.deepEqual(
    deriveShippingSelection({ shipping_method: "market", shipping_quote: null }),
    {
      carrier: null,
      service: "market",
      trackingExpected: false,
      handoff: true
    }
  );
});

test("normalizes and validates customer email updates", () => {
  assert.deepEqual(
    normalizeOrderActionRequest({
      action: "update_customer_email",
      id: "order-email",
      customer_email: " Customer@Example.COM "
    }),
    {
      action: "update_customer_email",
      id: "order-email",
      customerEmail: "customer@example.com"
    }
  );

  assert.throws(
    () =>
      normalizeOrderActionRequest({
        action: "update_customer_email",
        id: "order-email",
        customer_email: "not-an-email"
      }),
    /customer_email must be a valid email address/
  );
});
