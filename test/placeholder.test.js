import { test } from "node:test";
import assert from "node:assert/strict";
import { placeholder, isNarrow, NARROW_CHAT_PX } from "../src/lib/placeholder.js";

test("the message box's words: shorter when the chat is narrow", () => {
  assert.equal(placeholder({ agentName: "Claude" }), "Message Claude");
  assert.equal(placeholder({ agentName: "Codex", narrow: true }), "Message Codex", "short already");
  assert.equal(placeholder({ agentName: "Claude", working: true }), "Message Claude (it's queued until Claude is ready)");
  assert.equal(placeholder({ agentName: "Claude", working: true, narrow: true }), "Queued until Claude is ready");
  assert.equal(placeholder({ blocked: true }), "Answer the question above, or type your own answer");
  assert.equal(placeholder({ blocked: true, working: true, narrow: true }), "Answer above, or type your own", "a question comes first");
  assert.equal(placeholder(), "Message Claude");
  for (const p of [placeholder({ working: true, narrow: true }), placeholder({ blocked: true, narrow: true })]) assert.ok(p.length <= 30, p);
});

test("narrow: below the width, not when it isn't known (0: not laid out yet)", () => {
  assert.equal(isNarrow(NARROW_CHAT_PX - 1), true);
  assert.equal(isNarrow(NARROW_CHAT_PX), false);
  assert.equal(isNarrow(1200), false);
  assert.equal(isNarrow(0), false);
  assert.equal(isNarrow(NaN), false);
  assert.equal(isNarrow(undefined), false);
});
