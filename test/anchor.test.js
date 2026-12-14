import { test } from "node:test";
import assert from "node:assert/strict";
import { squash, describe, locate, anchorAll, headingAt, stackCards, CONTEXT } from "../src/lib/anchor.js";

// Where `quote` is found in `full`, as the text there.
const found = (full, anchor, near) => {
  const p = locate(full, anchor, near);
  return p && full.slice(p.start, p.end);
};

test("white space is squashed, and each character still knows where it was", () => {
  const s = squash("  Ship\n\n  on\tFriday  ");
  assert.equal(s.text, "Ship on Friday");
  assert.equal(s.at.length, s.text.length);
  assert.equal("  Ship\n\n  on\tFriday  "[s.at[5]], "o");
  assert.deepEqual(squash(""), { text: "", at: [] });
  assert.deepEqual(squash(null), { text: "", at: [] });
});

test("a selection is described by its quote and the text around it, trimmed", () => {
  const full = "Shop plan\nWe ship on Friday.\nThen we rest.";
  const at = full.indexOf("ship on");
  const d = describe(full, at - 1, at + "ship on Friday".length + 0);
  assert.equal(d.quote, "ship on Friday", "the space selected before it isn't part of it");
  assert.equal(d.start, at);
  assert.equal(d.prefix, "Shop plan We");
  assert.equal(d.suffix, ". Then we rest.");
  assert.equal(describe(full, 0, 0), null);
  assert.equal(describe(full, 9, 10), null, "only white space");
  assert.equal(describe(full, 14, 10).quote, describe(full, 10, 14).quote, "backwards is the same");
  const long = `${"a".repeat(200)}QUOTE${"b".repeat(200)}`;
  const l = describe(long, 200, 205);
  assert.equal(l.prefix.length, CONTEXT);
  assert.equal(l.suffix.length, CONTEXT);
});

test("a quote is found again: exactly, across changed white space, and after edits elsewhere", () => {
  const anchor = { quote: "ship on Friday", prefix: "We ", suffix: "." };
  assert.equal(found("We ship on Friday.", anchor), "ship on Friday");
  assert.equal(found("We ship on\n  Friday.", anchor), "ship on\n  Friday", "the document drawn with other line breaks");
  assert.equal(found("# New intro\n\nLots of new text.\n\nWe ship on Friday.", anchor), "ship on Friday");
  const p = locate("abc We ship on Friday.", anchor);
  assert.deepEqual(p, { start: 7, end: 21 });
});

test("among repeats, the one whose prefix and suffix match wins, then the nearest, then the first", () => {
  const full = "Cache: Ana owns it. Deploy: Bo owns it. Docs: Cy owns it.";
  const it = (prefix, suffix, near) => locate(full, { quote: "owns it", prefix, suffix }, near)?.start;
  assert.equal(it("Deploy: Bo ", ". Docs"), full.indexOf("owns it", full.indexOf("Bo")));
  assert.equal(it("Docs: Cy ", "."), full.lastIndexOf("owns it"));
  assert.equal(it("Cache: Ana ", ". Deploy"), full.indexOf("owns it"));
  assert.equal(it("", ""), full.indexOf("owns it"), "no context: the first");
  assert.equal(it("", "", full.lastIndexOf("owns it") - 2), full.lastIndexOf("owns it"), "no context: the nearest to where it was");
  // The suffix alone decides when the prefixes are alike.
  const same = "x - item - x\nx - item - y";
  assert.equal(locate(same, { quote: "item", prefix: "x - ", suffix: " - y" }).start, same.lastIndexOf("item"));
  // A repeat added above the original doesn't steal its thread.
  const before = "Intro.\n\nWe ship on Friday. Then rest.";
  const d = describe(before, before.indexOf("Friday"), before.indexOf("Friday") + 6);
  const after = "Recap: ship Friday or not.\n\nIntro.\n\nWe ship on Friday. Then rest.";
  assert.equal(locate(after, d).start, after.lastIndexOf("Friday"));
});

test("a quote that's gone is stale (null); a thread on the whole document isn't anchored at all", () => {
  assert.equal(locate("We ship on Monday.", { quote: "ship on Friday" }), null);
  assert.equal(locate("", { quote: "x" }), null);
  assert.equal(locate("anything", { quote: "" }), null);
  assert.equal(locate("anything", { quote: "   " }), null);
  const threads = [
    { id: "c1", quote: "ship on Friday", prefix: "We ", suffix: "." },
    { id: "c2", quote: "Back up first." },
    { id: "c3", quote: "" },
  ];
  const before = anchorAll("We ship on Friday. Back up first.", threads);
  assert.deepEqual(Object.keys(before), ["c1", "c2"]);
  assert.ok(before.c1 && before.c2);
  const after = anchorAll("We ship on Monday. Back up first.", threads, before);
  assert.equal(after.c1, null, "its words were edited away");
  assert.deepEqual(after.c2, { start: 19, end: 33 });
  const deleted = anchorAll("We ship on Friday.", threads, before);
  assert.equal(deleted.c2, null, "its words were deleted");
  assert.deepEqual(deleted.c1, before.c1);
  // Back again: found again.
  assert.deepEqual(anchorAll("We ship on Friday. Back up first.", threads, after), before);
});

test("an agent's quote with Markdown in it is found as the document draws it", () => {
  const full = "Shop plan\nThe cache must be warm before deploy.\nNext steps\nShip it";
  assert.equal(found(full, { quote: "The cache **must** be warm" }), "The cache must be warm");
  assert.equal(found(full, { quote: "`cache` must" }), "cache must");
  assert.equal(found(full, { quote: "## Next steps" }), "Next steps");
  assert.equal(found(full, { quote: "- [ ] Ship it" }), "Ship it");
  assert.equal(found(full, { quote: "see [the cache](docs/cache.md) must" }), null, "words that aren't there still aren't");
  assert.equal(found("Read the docs now", { quote: "[the docs](https://example.com)" }), "the docs");
  assert.equal(found("use snake_case_names here", { quote: "snake_case_names" }), "snake_case_names", "underscores inside words stay");
});

test("the heading a selection is under", () => {
  const h = [{ at: 0, text: "Plan" }, { at: 40, text: "Next steps" }, { at: 90, text: "Risks" }];
  assert.equal(headingAt(h, 10), "Plan");
  assert.equal(headingAt(h, 40), "Next steps");
  assert.equal(headingAt(h, 89), "Next steps");
  assert.equal(headingAt(h, 500), "Risks");
  assert.equal(headingAt([{ at: 30, text: "Late" }], 5), null);
  assert.equal(headingAt([], 5), null);
});

test("cards sit at their highlights, nudged down so none overlap", () => {
  const tops = stackCards([
    { id: "b", want: 100, height: 80 },
    { id: "a", want: 20, height: 60 },
    { id: "c", want: 110, height: 40 },
    { id: "d", want: 400, height: 40 },
  ], null, 10);
  assert.deepEqual(tops, { a: 20, b: 100, c: 190, d: 400 });
  assert.deepEqual(stackCards([]), {});
  assert.deepEqual(stackCards([{ id: "a", want: -30, height: 10 }], null, 8, 24), { a: 24 }, "never above the margin's head");
  // Same height wanted: in the order given.
  assert.deepEqual(stackCards([{ id: "x", want: 50, height: 20 }, { id: "y", want: 50, height: 20 }], null, 5), { x: 50, y: 75 });
});

test("the focused card is exactly at its highlight; the ones above move up, the ones below down", () => {
  const cards = [
    { id: "a", want: 100, height: 80 },
    { id: "b", want: 120, height: 60 },
    { id: "c", want: 130, height: 40 },
  ];
  assert.deepEqual(stackCards(cards, "b", 10), { a: 30, b: 120, c: 190 });
  assert.deepEqual(stackCards(cards, "a", 10), { a: 100, b: 190, c: 260 }, "the first focused: like none");
  // Pushed past the top: the ones above stay below the top, and the rest follow.
  const top = stackCards(cards, "c", 10, 0);
  assert.equal(top.a, 0);
  assert.equal(top.b, 90);
  assert.equal(top.c, 160, "it can't be at its highlight and leave room above");
  assert.deepEqual(stackCards(cards, "zz", 10), stackCards(cards, null, 10), "an unknown focus is none");
});
