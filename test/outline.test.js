import { test } from "node:test";
import assert from "node:assert/strict";
import { promptLine, outlineOf, currentOf, jumpKind } from "../src/lib/outline.js";

test("a prompt's line: the first that says something, spaces single, cut short", () => {
  assert.equal(promptLine("Find the slow query"), "Find the slow query");
  assert.equal(promptLine("\n  \n  Fix   the\tbuild  \nand more"), "Fix the build");
  const long = "word ".repeat(40);
  const cut = promptLine(long);
  assert.ok(cut.length <= 90 && cut.endsWith("…"), cut);
  assert.equal(promptLine("> You learned from the chat\n> more"), "You learned from the chat", "a quote's marks left out");
  assert.equal(promptLine(">\n>> \nFix it"), "Fix it");
  assert.equal(promptLine("a > b"), "a > b");
  assert.equal(promptLine(""), "");
  assert.equal(promptLine(null), "");
});

test("the outline is the person's prompts, with where each is", () => {
  const entries = [
    { kind: "user", text: "Find the slow query" },
    { kind: "assistant", text: "It's the join." },
    { kind: "tools", items: [] },
    { kind: "user", text: "/model opus", command: true },
    { kind: "user", text: "", images: [{ data: "x" }] },
    { kind: "user", text: "   " },
    { kind: "note", text: "Interrupted" },
    { kind: "user", text: "Fix it\nplease" },
  ];
  assert.deepEqual(outlineOf(entries), [
    { index: 0, text: "Find the slow query", command: false },
    { index: 3, text: "/model opus", command: true },
    { index: 4, text: "Image", command: false },
    { index: 7, text: "Fix it", command: false },
  ]);
  assert.deepEqual(outlineOf(undefined), []);
});

test("the prompt the view is in", () => {
  const items = [{ index: 0 }, { index: 5 }, { index: 9 }];
  assert.equal(currentOf(items, 0), 0);
  assert.equal(currentOf(items, 4), 0);
  assert.equal(currentOf(items, 5), 1);
  assert.equal(currentOf(items, 100), 2);
  assert.equal(currentOf([{ index: 3 }], 1), 0, "above the first prompt: the first");
  assert.equal(currentOf([], 4), -1);
});

test("a prompt near the view is glided to; one far off or not drawn yet, faded to", () => {
  assert.equal(jumpKind(300, 800), "glide");
  assert.equal(jumpKind(-1900, 800), "glide");
  assert.equal(jumpKind(2001, 800), "fade");
  assert.equal(jumpKind(-5000, 800), "fade");
  assert.equal(jumpKind(null, 800), "fade", "not drawn yet");
  assert.equal(jumpKind(0, 0), "glide", "already there");
  assert.equal(jumpKind(40, 0), "fade", "no view to measure");
  assert.equal(jumpKind(NaN, 800), "fade");
});
