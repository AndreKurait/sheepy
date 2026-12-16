import { test } from "node:test";
import assert from "node:assert/strict";
import { feature, FEATURES } from "../src/lib/features.js";

const store = (kv) => ({ getItem: (k) => (k in kv ? kv[k] : null) });

test("the sidebar's sub-agents are off unless turned on here", () => {
  assert.equal(FEATURES.sidebarSubagents, false);
  assert.equal(feature("sidebarSubagents", store({})), false);
  assert.equal(feature("sidebarSubagents", store({ "feature:sidebarSubagents": "on" })), true);
  assert.equal(feature("sidebarSubagents", store({ "feature:sidebarSubagents": "off" })), false);
  assert.equal(feature("sidebarSubagents", store({ "feature:sidebarSubagents": "yes" })), false, "only on or off");
});

test("an unknown feature is off, even when turned on; a store that fails is none", () => {
  assert.equal(feature("teleport", store({ "feature:teleport": "on" })), false);
  assert.equal(feature("sidebarSubagents", { getItem() { throw new Error("no storage"); } }), false);
  assert.equal(feature("sidebarSubagents", null), false);
});
