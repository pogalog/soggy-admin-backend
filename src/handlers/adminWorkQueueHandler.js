"use strict";

const {
  WORK_ITEM_STATUS_OPTIONS,
  deleteWorkdayOverride,
  getWorkQueueSettings,
  listCalendarDays,
  listCreators,
  listQueueItems,
  listWeeklyAvailability,
  listWorkdayOverrides,
  mapCalendarDay,
  mapCreator,
  mapQueueItem,
  mapSettings,
  mapWeeklyAvailability,
  mapWorkdayOverride,
  replaceWeeklyAvailability,
  updateWorkItem,
  updateWorkQueueSettings,
  upsertCreator,
  upsertWorkdayOverride
} = require("../models/workQueueModel");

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

function readOptionalString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function readRequiredString(value, fieldName) {
  const normalized = readOptionalString(value);
  if (!normalized) {
    throw withStatusError(`${fieldName} is required`, 400);
  }

  return normalized;
}

function readOptionalNullableString(value, fieldName) {
  if (value === undefined || value === null) {
    return null;
  }

  if (typeof value !== "string") {
    throw withStatusError(`${fieldName} must be a string or null`, 400);
  }

  return value.trim() || null;
}

function readBoolean(value, fieldName, defaultValue) {
  if (value === undefined || value === null || value === "") {
    return defaultValue;
  }

  if (typeof value === "boolean") {
    return value;
  }

  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;
  }

  throw withStatusError(`${fieldName} must be a boolean`, 400);
}

function readPositiveInteger(value, fieldName) {
  const numberValue = Number(value);
  if (!Number.isInteger(numberValue) || numberValue <= 0) {
    throw withStatusError(`${fieldName} must be a positive integer`, 400);
  }

  return numberValue;
}

function readNonNegativeNumber(value, fieldName) {
  const numberValue = Number(value);
  if (!Number.isFinite(numberValue) || numberValue < 0) {
    throw withStatusError(`${fieldName} must be a non-negative number`, 400);
  }

  return numberValue;
}

function isValidDateOnly(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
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

function readDateOnly(value, fieldName) {
  if (!isValidDateOnly(value)) {
    throw withStatusError(`${fieldName} must be a valid YYYY-MM-DD date`, 400);
  }

  return value;
}

function defaultStartDate() {
  return new Date().toISOString().slice(0, 10);
}

function addDays(dateOnly, days) {
  const date = new Date(`${dateOnly}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function normalizeDateRange(query) {
  const startDate = query.start_date
    ? readDateOnly(query.start_date, "start_date")
    : defaultStartDate();
  const endDate = query.end_date
    ? readDateOnly(query.end_date, "end_date")
    : addDays(startDate, 34);

  if (startDate > endDate) {
    throw withStatusError("start_date must be on or before end_date", 400);
  }

  return { startDate, endDate };
}

function readStatus(value) {
  const status = readOptionalString(value);
  if (!status) {
    return null;
  }

  if (!WORK_ITEM_STATUS_OPTIONS.includes(status)) {
    throw withStatusError(`Unsupported work item status: ${status}`, 400);
  }

  return status;
}

function readRequiredStatus(value) {
  const status = readStatus(value);
  if (!status) {
    throw withStatusError("status is required", 400);
  }

  return status;
}

function normalizeGetView(query) {
  const view = readOptionalString(query.view) || "overview";
  const allowedViews = new Set([
    "overview",
    "creators",
    "settings",
    "availability",
    "overrides",
    "calendar",
    "queue"
  ]);

  if (!allowedViews.has(view)) {
    throw withStatusError(`Unsupported view: ${view}`, 400);
  }

  return view;
}

function normalizeWeeklyAvailability(value) {
  if (!Array.isArray(value)) {
    throw withStatusError("availability must be an array", 400);
  }

  const seenDays = new Set();
  return value.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw withStatusError("Each availability entry must be an object", 400);
    }

    const dayOfWeek = Number(entry.day_of_week ?? entry.dayOfWeek);
    if (!Number.isInteger(dayOfWeek) || dayOfWeek < 0 || dayOfWeek > 6) {
      throw withStatusError("day_of_week must be an integer between 0 and 6", 400);
    }

    if (seenDays.has(dayOfWeek)) {
      throw withStatusError(`Duplicate availability entry for day ${dayOfWeek}`, 400);
    }
    seenDays.add(dayOfWeek);

    return {
      dayOfWeek,
      availableSlots: readNonNegativeNumber(
        entry.available_slots ?? entry.availableSlots,
        "available_slots"
      )
    };
  });
}

function normalizePostRequest(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw withStatusError("Request body must be a JSON object", 400);
  }

  const action = readRequiredString(body.action, "action").toLowerCase();

  if (action === "upsert_creator") {
    return {
      action,
      id: readOptionalString(body.id),
      displayName: readRequiredString(
        body.display_name ?? body.displayName,
        "display_name"
      ),
      slug: readOptionalNullableString(body.slug, "slug"),
      isActive: readBoolean(body.is_active ?? body.isActive, "is_active", true)
    };
  }

  if (action === "update_settings") {
    return {
      action,
      defaultCreatorId: readOptionalNullableString(
        body.default_creator_id ?? body.defaultCreatorId,
        "default_creator_id"
      ),
      reservationTtlMinutes: readPositiveInteger(
        body.reservation_ttl_minutes ?? body.reservationTtlMinutes,
        "reservation_ttl_minutes"
      ),
      schedulingHorizonDays: readPositiveInteger(
        body.scheduling_horizon_days ?? body.schedulingHorizonDays,
        "scheduling_horizon_days"
      )
    };
  }

  if (action === "replace_weekly_availability") {
    return {
      action,
      creatorId: readRequiredString(body.creator_id ?? body.creatorId, "creator_id"),
      availability: normalizeWeeklyAvailability(body.availability)
    };
  }

  if (action === "upsert_day_override") {
    return {
      action,
      creatorId: readRequiredString(body.creator_id ?? body.creatorId, "creator_id"),
      workDate: readDateOnly(body.work_date ?? body.workDate, "work_date"),
      availableSlots: readNonNegativeNumber(
        body.available_slots ?? body.availableSlots,
        "available_slots"
      ),
      note: readOptionalNullableString(body.note, "note")
    };
  }

  if (action === "delete_day_override") {
    return {
      action,
      creatorId: readRequiredString(body.creator_id ?? body.creatorId, "creator_id"),
      workDate: readDateOnly(body.work_date ?? body.workDate, "work_date")
    };
  }

  if (action === "update_work_item") {
    const hasStatus = Object.prototype.hasOwnProperty.call(body, "status");
    const hasNotes =
      Object.prototype.hasOwnProperty.call(body, "notes") ||
      Object.prototype.hasOwnProperty.call(body, "note");

    if (!hasStatus && !hasNotes) {
      throw withStatusError("At least one of status or notes is required", 400);
    }

    return {
      action,
      workItemId: readRequiredString(
        body.work_item_id ?? body.workItemId ?? body.id,
        "work_item_id"
      ),
      status: hasStatus ? readRequiredStatus(body.status) : undefined,
      notes: hasNotes
        ? readOptionalNullableString(body.notes ?? body.note, "notes")
        : undefined
    };
  }

  throw withStatusError(`Unsupported action: ${action}`, 400);
}

async function buildOverview(pool) {
  const [creators, settings, queue] = await Promise.all([
    listCreators(pool, { includeInactive: true }),
    getWorkQueueSettings(pool),
    listQueueItems(pool, { creatorId: null, status: null, includeCompleted: false })
  ]);

  return {
    creators: creators.map(mapCreator),
    settings: mapSettings(settings),
    queue: queue.map(mapQueueItem),
    work_item_status_options: WORK_ITEM_STATUS_OPTIONS
  };
}

function createAdminWorkQueueHandler({ getPool }) {
  return async function adminWorkQueueHandler(req, res) {
    try {
      if (req.method !== "GET" && req.method !== "POST") {
        return methodNotAllowed(res);
      }

      const pool = getPool();

      if (req.method === "GET") {
        const query = req.query && typeof req.query === "object" ? req.query : {};
        const view = normalizeGetView(query);
        const creatorId = readOptionalString(query.creator_id ?? query.creatorId);

        if (view === "overview") {
          return res.status(200).json(await buildOverview(pool));
        }

        if (view === "creators") {
          const includeInactive = readBoolean(
            query.include_inactive ?? query.includeInactive,
            "include_inactive",
            false
          );
          const creators = await listCreators(pool, { includeInactive });
          return res.status(200).json({ creators: creators.map(mapCreator) });
        }

        if (view === "settings") {
          const settings = await getWorkQueueSettings(pool);
          return res.status(200).json({ settings: mapSettings(settings) });
        }

        if (view === "availability") {
          const availability = await listWeeklyAvailability(pool, { creatorId });
          return res.status(200).json({
            creator_id: availability.creatorId,
            availability: availability.availability.map(mapWeeklyAvailability)
          });
        }

        if (view === "overrides") {
          const range = normalizeDateRange(query);
          const overrides = await listWorkdayOverrides(pool, {
            creatorId,
            startDate: range.startDate,
            endDate: range.endDate
          });
          return res.status(200).json({
            creator_id: overrides.creatorId,
            start_date: range.startDate,
            end_date: range.endDate,
            overrides: overrides.overrides.map(mapWorkdayOverride)
          });
        }

        if (view === "calendar") {
          const range = normalizeDateRange(query);
          const calendar = await listCalendarDays(pool, {
            creatorId,
            startDate: range.startDate,
            endDate: range.endDate
          });
          return res.status(200).json({
            creator_id: calendar.creatorId,
            start_date: range.startDate,
            end_date: range.endDate,
            days: calendar.days.map(mapCalendarDay)
          });
        }

        const includeCompleted = readBoolean(
          query.include_completed ?? query.includeCompleted,
          "include_completed",
          false
        );
        const status = readStatus(query.status);
        const orderId = readOptionalString(query.order_id ?? query.orderId);
        const queue = await listQueueItems(pool, {
          creatorId,
          status,
          includeCompleted,
          orderId
        });
        return res.status(200).json({
          queue: queue.map(mapQueueItem),
          work_item_status_options: WORK_ITEM_STATUS_OPTIONS
        });
      }

      ensureJsonContentType(req);
      const request = normalizePostRequest(parseJsonBody(req));

      if (request.action === "upsert_creator") {
        const creator = await upsertCreator(pool, request);
        return res.status(200).json({ creator: mapCreator(creator) });
      }

      if (request.action === "update_settings") {
        const settings = await updateWorkQueueSettings(pool, request);
        return res.status(200).json({ settings: mapSettings(settings) });
      }

      if (request.action === "replace_weekly_availability") {
        const availability = await replaceWeeklyAvailability(pool, request);
        return res.status(200).json({
          creator_id: availability.creatorId,
          availability: availability.availability.map(mapWeeklyAvailability)
        });
      }

      if (request.action === "upsert_day_override") {
        const override = await upsertWorkdayOverride(pool, request);
        return res.status(200).json({ override: mapWorkdayOverride(override) });
      }

      if (request.action === "delete_day_override") {
        const deleted = await deleteWorkdayOverride(pool, request);
        return res.status(deleted ? 200 : 404).json(
          deleted
            ? { deleted: true }
            : { error: "Workday override not found" }
        );
      }

      const item = await updateWorkItem(pool, request);
      if (!item) {
        return res.status(404).json({ error: "Work item not found" });
      }

      return res.status(200).json({
        work_item: mapQueueItem(item)
      });
    } catch (error) {
      const statusCode = Number.isInteger(error.statusCode) ? error.statusCode : 500;
      console.error("adminWorkQueueHandler error", {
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
  createAdminWorkQueueHandler,
  normalizePostRequest
};
