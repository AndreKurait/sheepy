import { test } from "node:test";
import assert from "node:assert/strict";
import { checkDue, UPDATE_EVERY, UPDATE_ON_FOCUS } from "../src/lib/update.js";

test("asks hourly, and on focus at most every 15 minutes", () => {
  assert.equal(UPDATE_EVERY, 3600000);
  assert.equal(UPDATE_ON_FOCUS, 900000);
  assert.ok(60 * 60 * 1000 / UPDATE_ON_FOCUS + 1 <= 60, "within GitHub's 60 an hour");
});

test("due on focus: never asked, or long enough ago", () => {
  const t = 1_800_000_000_000;
  assert.equal(checkDue(0, t), true, "never asked");
  assert.equal(checkDue(NaN, t), true);
  assert.equal(checkDue(t, t), false, "just asked");
  assert.equal(checkDue(t, t + UPDATE_ON_FOCUS - 1), false);
  assert.equal(checkDue(t, t + UPDATE_ON_FOCUS), true, "exactly the gap");
  assert.equal(checkDue(t, t + 6 * 3600000), true, "after a long sleep");
  assert.equal(checkDue(t, t - 1000), true, "a clock set back");
  assert.equal(checkDue(t, NaN), false, "no clock: wait for the hourly ask");
  assert.equal(checkDue(t, t + 5000, 1000), true, "another gap");
});
