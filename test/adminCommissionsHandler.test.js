"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeShippingProfile } = require("../src/handlers/adminCommissionsHandler");

test("commission package measurements support carrier quotes and reject incomplete packages", () => {
  assert.deepEqual(normalizeShippingProfile({ weightLbs: "1.5", dimensionsIn: { length: "10", width: "8", height: "4" } }), { weightLbs: 1.5, dimensionsIn: { length: 10, width: 8, height: 4 } });
  assert.equal(normalizeShippingProfile(null), null);
  for (const profile of [{}, { weightLbs: 1 }, { weightLbs: -1, dimensionsIn: { length: 10, width: 8, height: 4 } }]) {
    assert.throws(() => normalizeShippingProfile(profile), /positive numbers/);
  }
});
