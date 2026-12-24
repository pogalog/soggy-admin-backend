"use strict";

const { getDashboard } = require("../models/dashboardModel");

function withStatusError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function isDateOnly(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function readDate(value, fallback, fieldName) {
  if (value === undefined || value === null || value === "") return fallback;
  if (!isDateOnly(value)) throw withStatusError(`${fieldName} must be YYYY-MM-DD`, 400);
  return value;
}

function readSalesDays(value) {
  if (value === undefined || value === null || value === "") return 30;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 366) {
    throw withStatusError("sales_days must be between 1 and 366", 400);
  }
  return parsed;
}

function defaultWeekStart(today) {
  const date = new Date(`${today}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() - date.getUTCDay());
  return date.toISOString().slice(0, 10);
}

function createAdminDashboardHandler({ getPool }) {
  return async function adminDashboardHandler(req, res) {
    try {
      if (req.method !== "GET") {
        res.set("Allow", "GET");
        return res.status(405).json({ error: "Method not allowed" });
      }

      const query = req.query && typeof req.query === "object" ? req.query : {};
      const systemToday = new Date().toISOString().slice(0, 10);
      const today = readDate(query.today, systemToday, "today");
      const weekStart = readDate(
        query.week_start ?? query.weekStart,
        defaultWeekStart(today),
        "week_start"
      );
      const salesDays = readSalesDays(query.sales_days ?? query.salesDays);

      return res.status(200).json(
        await getDashboard(getPool(), { today, salesDays, weekStart })
      );
    } catch (error) {
      const statusCode = Number.isInteger(error.statusCode) ? error.statusCode : 500;
      console.error("adminDashboardHandler error", {
        message: error.message,
        statusCode
      });
      return res.status(statusCode).json({
        error: statusCode === 500 ? "Internal server error" : error.message
      });
    }
  };
}

module.exports = { createAdminDashboardHandler };
