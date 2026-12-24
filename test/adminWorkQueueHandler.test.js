"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizePostRequest } = require("../src/handlers/adminWorkQueueHandler");

test("normalizes the existing admin work-item update payload for the model", () => {
  assert.deepEqual(
    normalizePostRequest({
      action: "update_work_item",
      id: "work-item-123",
      status: "in_progress"
    }),
    {
      action: "update_work_item",
      workItemId: "work-item-123",
      status: "in_progress",
      notes: undefined
    }
  );
});

test("accepts canonical snake-case work-item identifiers", () => {
  assert.deepEqual(
    normalizePostRequest({
      action: "update_work_item",
      work_item_id: "work-item-456",
      notes: "Materials prepared"
    }),
    {
      action: "update_work_item",
      workItemId: "work-item-456",
      status: undefined,
      notes: "Materials prepared"
    }
  );
});

test("rejects a work-item update without an identifier", () => {
  assert.throws(
    () =>
      normalizePostRequest({
        action: "update_work_item",
        status: "completed"
      }),
    /work_item_id is required/
  );
});
