"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  deriveOrderStatusFromWorkCounts
} = require("../src/models/workQueueModel");

test("derives the operational order lifecycle from active work", () => {
  assert.equal(
    deriveOrderStatusFromWorkCounts({
      activeCount: 2,
      completedCount: 0,
      scheduledCount: 2,
      inProgressCount: 0
    }),
    "scheduled"
  );
  assert.equal(
    deriveOrderStatusFromWorkCounts({
      activeCount: 2,
      completedCount: 0,
      scheduledCount: 1,
      inProgressCount: 1
    }),
    "in_production"
  );
  assert.equal(
    deriveOrderStatusFromWorkCounts({
      activeCount: 2,
      completedCount: 1,
      scheduledCount: 1,
      inProgressCount: 0
    }),
    "in_production"
  );
  assert.equal(
    deriveOrderStatusFromWorkCounts({
      activeCount: 2,
      completedCount: 2,
      scheduledCount: 0,
      inProgressCount: 0
    }),
    "ready_to_ship"
  );
});

test("does not roll orders with no active work", () => {
  assert.equal(
    deriveOrderStatusFromWorkCounts({
      activeCount: 0,
      completedCount: 0,
      scheduledCount: 0,
      inProgressCount: 0
    }),
    null
  );
});
