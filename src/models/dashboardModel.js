"use strict";

const { listOrders } = require("./orderModel");
const { listCommissions } = require("./commissionModel");
const {
  listCalendarDays,
  listCreators,
  listQueueItems,
  mapCalendarDay,
  mapCreator,
  mapQueueItem
} = require("./workQueueModel");

const CLOSED_COMMISSION_STATUSES = new Set([
  "closed",
  "admin_cancelled",
  "customer_canceled"
]);
const CAPTURED_PAYMENT_ORDER_STATUSES = new Set([
  "paid",
  "scheduled",
  "in_production",
  "ready_to_ship",
  "shipped",
  "created"
]);

function toIsoString(value) {
  return value ? new Date(value).toISOString() : null;
}

function addDays(dateOnly, dayCount) {
  const date = new Date(`${dateOnly}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + dayCount);
  return date.toISOString().slice(0, 10);
}

function mapRecentOrder(order, commissionIds) {
  const items = Array.isArray(order.items) ? order.items : [];
  return {
    id: order.id,
    currency: order.currency || "USD",
    status: order.status,
    total_amount: Number(order.total_amount || 0),
    created_at: toIsoString(order.created_at),
    item_count: items.reduce((total, item) => total + Number(item.quantity || 0), 0),
    item_names: items
      .map((item) => String(item.name || "").trim())
      .filter(Boolean)
      .slice(0, 3),
    is_commission: items.some((item) => commissionIds.has(item.product_id))
  };
}

function mapFulfillmentOrder(order) {
  const items = Array.isArray(order.items) ? order.items : [];
  return {
    id: order.id,
    ship_by_date: order.ship_by_date
      ? new Date(order.ship_by_date).toISOString().slice(0, 10)
      : null,
    work_completed_at: toIsoString(order.work_completed_at),
    item_count: items.reduce((total, item) => total + Number(item.quantity || 0), 0),
    item_names: items
      .map((item) => String(item.name || "").trim())
      .filter(Boolean)
      .slice(0, 3)
  };
}

function summarizeCommissions(commissions) {
  const openCommissions = commissions.filter(
    (commission) => !CLOSED_COMMISSION_STATUSES.has(String(commission.status || "").toLowerCase())
  );

  const countStatus = (status) =>
    openCommissions.filter((commission) => commission.status === status).length;
  const activeStatuses = new Set([
    "committed",
    "in_progress",
    "ready_to_ship",
    "payment_received",
    "shipped"
  ]);

  return {
    new_requests: countStatus("received"),
    awaiting_customer: countStatus("quoted"),
    active: openCommissions.filter((commission) => activeStatuses.has(commission.status)).length,
    open_total: openCommissions.length,
    quoted_value: openCommissions.reduce(
      (total, commission) => total + Number(commission.total_cost || 0),
      0
    ),
    recent: openCommissions.slice(0, 5).map((commission) => ({
      id: commission.id,
      item_name: commission.item_name,
      status: commission.status,
      total_cost: commission.total_cost === null ? null : Number(commission.total_cost),
      created_at: toIsoString(commission.created_at)
    }))
  };
}

function summarizeQueue(queue, today, weekEnd) {
  const openQueue = queue.filter(
    (item) => item.status !== "completed" && item.status !== "canceled"
  );
  const unscheduled = openQueue.filter(
    (item) => !item.creator_id || !item.scheduled_start_date || !item.scheduled_end_date
  );
  const overdue = openQueue.filter(
    (item) => item.order?.ship_by_date && item.order.ship_by_date < today
  );
  const dueThisWeek = openQueue.filter(
    (item) =>
      item.order?.ship_by_date &&
      item.order.ship_by_date >= today &&
      item.order.ship_by_date <= weekEnd
  );

  return {
    open: openQueue.length,
    unscheduled: unscheduled.length,
    overdue: overdue.length,
    due_this_week: dueThisWeek.length,
    unscheduled_items: unscheduled.slice(0, 8).map(mapQueueItem),
    upcoming_items: openQueue.slice(0, 8).map(mapQueueItem)
  };
}

async function getDashboard(pool, { today, salesDays, weekStart }) {
  const salesStart = addDays(today, -(salesDays - 1));
  const weekEnd = addDays(weekStart, 6);
  const todayDate = new Date(`${today}T00:00:00.000Z`);
  const currentWeekEnd = addDays(today, 6 - todayDate.getUTCDay());

  const [orders, readyToShipOrders, commissions, queue, creators] = await Promise.all([
    listOrders(pool, {
      id: null,
      productId: null,
      status: null,
      startDate: salesStart,
      endDate: today,
      sortBy: "date",
      sortOrder: "desc"
    }),
    listOrders(pool, {
      id: null,
      productId: null,
      status: "ready_to_ship",
      startDate: null,
      endDate: null,
      sortBy: "date",
      sortOrder: "asc"
    }),
    listCommissions(pool, {
      id: null,
      submissionKey: null,
      itemName: null,
      yarnType: null,
      yarnColor: null,
      attachmentMaterialType: null,
      status: null
    }),
    listQueueItems(pool, {
      creatorId: null,
      status: null,
      includeCompleted: false
    }),
    listCreators(pool, { includeInactive: false })
  ]);

  const creatorCalendars = await Promise.all(
    creators.map(async (creator) => {
      const calendar = await listCalendarDays(pool, {
        creatorId: creator.id,
        startDate: weekStart,
        endDate: weekEnd
      });
      return {
        creator: mapCreator(creator),
        days: calendar.days.map(mapCalendarDay)
      };
    })
  );

  const commissionIds = new Set(commissions.map((commission) => commission.id));
  const paidOrders = orders.filter((order) =>
    CAPTURED_PAYMENT_ORDER_STATUSES.has(order.status)
  );
  const paidOrderSummaries = paidOrders.map((order) => mapRecentOrder(order, commissionIds));
  const revenue = paidOrderSummaries.reduce((total, order) => total + order.total_amount, 0);
  const commissionRevenue = paidOrderSummaries
    .filter((order) => order.is_commission)
    .reduce((total, order) => total + order.total_amount, 0);
  const currencies = Array.from(new Set(paidOrderSummaries.map((order) => order.currency)));

  return {
    generated_at: new Date().toISOString(),
    range: {
      today,
      sales_days: salesDays,
      sales_start_date: salesStart,
      sales_end_date: today,
      week_start_date: weekStart,
      week_end_date: weekEnd
    },
    sales: {
      currency: currencies.length === 1 ? currencies[0] : "USD",
      revenue,
      paid_orders: paidOrderSummaries.length,
      average_order_value:
        paidOrderSummaries.length > 0 ? Math.round(revenue / paidOrderSummaries.length) : 0,
      commission_revenue: commissionRevenue,
      regular_revenue: Math.max(0, revenue - commissionRevenue),
      recent_orders: paidOrderSummaries.slice(0, 7)
    },
    commissions: summarizeCommissions(commissions),
    fulfillment: {
      ready_to_ship: readyToShipOrders.length,
      ready_orders: readyToShipOrders.slice(0, 8).map(mapFulfillmentOrder)
    },
    work: {
      ...summarizeQueue(queue, today, currentWeekEnd),
      calendars: creatorCalendars
    }
  };
}

module.exports = { getDashboard };
