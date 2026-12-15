import { test } from "node:test";
import assert from "node:assert/strict";
import {
  hash64, commentsName, commentsPath, timeOf, recordOf, parseComments, foldThreads, nextThreadId, nextCommentId,
  publishRecords, stateRecord, agentMessage, ago, initials, authorName, parseDrafts,
} from "../src/lib/comments.js";

// A time in milliseconds, as Sheepy writes them, plus `s` seconds.
const T = (s = 0) => 1765700000000 + s * 1000;
const lines = (...records) => records.map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n");

test("a document's comments file is named by a hash of its full path: the same each time, different per path", () => {
  // FNV-1a's published values.
  assert.equal(hash64(""), "cbf29ce484222325");
  assert.equal(hash64("a"), "af63dc4c8601ec8c");
  assert.equal(hash64("foobar"), "85944171f73967e8");
  assert.equal(commentsName("/srv/shop/PLAN.md"), commentsName("/srv/shop/PLAN.md"));
  assert.notEqual(commentsName("/srv/shop/PLAN.md"), commentsName("/srv/shop/plan.md"));
  assert.match(commentsName("/srv/shop/PLAN.md"), /^[0-9a-f]{16}\.jsonl$/);
  // Any path, however odd, is still only hex: nothing to escape the folder with.
  for (const p of ["../../etc/passwd", "/srv/a b/ü.md", "/x\n.md", ""]) assert.match(commentsName(p), /^[0-9a-f]{16}\.jsonl$/);
  assert.equal(commentsPath("/srv/shop/PLAN.md"), `~/.sheepy/comments/${commentsName("/srv/shop/PLAN.md")}`);
});

test("times are milliseconds, seconds or dates; anything else isn't a time", () => {
  assert.equal(timeOf(1765700000000), 1765700000000);
  assert.equal(timeOf(1765700000), 1765700000000, "seconds");
  assert.equal(timeOf("1765700000"), 1765700000000);
  assert.equal(timeOf("2026-12-14T10:00:00Z"), Date.parse("2026-12-14T10:00:00Z"));
  for (const bad of [null, undefined, "", "soon", -5, 0, NaN, {}, []]) assert.equal(timeOf(bad), null, String(bad));
});

test("hand-written lines are read: no `t` is a comment, other words for things are understood", () => {
  const r = parseComments(lines(
    { thread: "c1", author: "agent", text: "Monday works." },
    { t: "reply", thread: 2, author: "Claude", body: "Done" },
    { type: "Resolved", thread: "c1" },
    { t: "unresolve", thread: "c1", author: "me" },
    { quote: "Back up first.", text: "Say how?", time: "2026-12-14T10:00:00Z" },
  ));
  assert.deepEqual(r.map((x) => x.t), ["comment", "comment", "resolve", "reopen", "comment"]);
  assert.equal(r[0].author, "agent");
  assert.equal(r[1].thread, "2", "a number is an id too");
  assert.equal(r[1].text, "Done");
  assert.equal(r[1].author, "agent", "any author that isn't the person is the agent");
  assert.equal(r[3].author, "user");
  assert.equal(r[4].quote, "Back up first.");
  assert.equal(r[4].at, Date.parse("2026-12-14T10:00:00Z"));
  assert.equal(r[0].at, null, "no time: none made up yet");
  assert.equal(r[0].author, "agent");
  assert.equal(recordOf({ text: "hi" }, 1).author, "agent", "no author: the agent's (Sheepy always says)");
});

test("bad lines are skipped, never fatal", () => {
  const text = [
    "",
    "not json",
    '{"thread":"c1","text":"half a line',
    "[1,2,3]",
    '"just a string"',
    "null",
    "42",
    JSON.stringify({ t: "launch", thread: "c1" }),
    JSON.stringify({ thread: "c1", text: "   " }),
    JSON.stringify({ t: "resolve" }),
    JSON.stringify({ t: "thread", id: "c1", quote: "Ship it" }),
    "   ",
    JSON.stringify({ thread: "c1", text: "kept", author: "user" }) + "   ",
    "\r",
    "{}",
  ].join("\n");
  const r = parseComments(text);
  assert.deepEqual(r.map((x) => [x.t, x.line]), [["thread", 11], ["comment", 13]]);
  assert.deepEqual(parseComments(""), []);
  assert.deepEqual(parseComments(null), []);
  assert.deepEqual(parseComments(lines({ t: "thread", id: "c1" }).replace(/\n/g, "\r\n")).length, 1, "Windows line ends");
  // Long fields are cut, not refused.
  assert.equal(recordOf({ text: "x".repeat(30000) }, 1).text.length, 20000);
});

test("records fold into threads with their comments, in order, ids and times made up where missing", () => {
  const threads = foldThreads(parseComments(lines(
    { t: "thread", id: "c1", doc: "/srv/shop/PLAN.md", quote: "Ship on Friday", prefix: "Then ", suffix: ".", heading: "Next steps", author: "user", name: "Ana", at: T(1) },
    { t: "comment", thread: "c1", id: "c1.1", author: "user", name: "Ana", text: "Monday?", at: T(1) },
    { thread: "c1", text: "Monday works." },
    { thread: "1", text: "Also: the backups.", at: T(5) },
    { quote: "Back up first.", text: "Should this say how?" },
    { thread: "x9", text: "About the whole plan" },
    { text: "Nothing named" },
  )));
  assert.deepEqual(threads.map((t) => t.id), ["c1", "a5", "x9", "a7"]);
  const [c1, a5, x9, a7] = threads;
  assert.equal(c1.quote, "Ship on Friday");
  assert.equal(c1.heading, "Next steps");
  assert.equal(c1.doc, "/srv/shop/PLAN.md");
  assert.deepEqual(c1.comments.map((c) => [c.id, c.author, c.text, c.at]), [
    ["c1.1", "user", "Monday?", T(1)],
    ["L3", "agent", "Monday works.", T(1)],
    ["L4", "agent", "Also: the backups.", T(5)],
  ], "a missing time is the one before; \"1\" is c1");
  assert.equal(c1.updated, T(5));
  assert.equal(a5.quote, "Back up first.", "the agent's own thread, from its quote");
  assert.equal(a5.author, "agent");
  assert.equal(a5.at, T(5));
  assert.equal(x9.quote, "", "a thread with an unknown id and no quote is about the whole document");
  assert.equal(a7.comments[0].text, "Nothing named");
});

test("the same comment written twice is one; an id reused for other words is kept apart", () => {
  const [t] = foldThreads(parseComments(lines(
    { t: "thread", id: "c1", quote: "q" },
    { thread: "c1", id: "r1", text: "Yes" },
    { thread: "c1", id: "r1", text: "Yes" },
    { thread: "c1", id: "r1", text: "And another thing" },
    { t: "thread", id: "c1", quote: "a second thread record isn't a new thread" },
  )));
  assert.deepEqual(t.comments.map((c) => [c.id, c.text]), [["r1", "Yes"], ["r1@4", "And another thing"]]);
  assert.equal(t.quote, "q");
});

test("resolve and reopen; a reply to a resolved thread opens it again; unknown threads are ignored", () => {
  const fold = (...r) => foldThreads(parseComments(lines({ t: "thread", id: "c1", quote: "q" }, ...r)))[0];
  assert.equal(fold().resolved, false);
  const done = fold({ t: "resolve", thread: "c1", author: "user", name: "Ana", at: T(2) });
  assert.equal(done.resolved, true);
  assert.deepEqual(done.resolvedBy, { author: "user", name: "Ana", at: T(2) });
  assert.equal(fold({ t: "resolve", thread: "c1" }, { t: "reopen", thread: "c1" }).resolved, false);
  assert.equal(fold({ t: "resolve", thread: "c1" }, { t: "reopen", thread: "c1" }).resolvedBy, null);
  assert.equal(fold({ t: "resolve", thread: "c1" }, { thread: "c1", text: "One more thing" }).resolved, false);
  assert.equal(fold({ t: "resolve", thread: "c1" }, { thread: "c1", text: "Fixed." }, { t: "resolve", thread: "c1" }).resolved, true, "the agent may resolve it too");
  assert.equal(fold({ t: "resolve", thread: "c404" }).resolved, false);
  assert.equal(foldThreads(parseComments(lines({ t: "resolve", thread: "c404" }))).length, 0);
});

test("new ids: one past the highest, never one used", () => {
  assert.equal(nextThreadId([]), "c1");
  assert.equal(nextThreadId([{ id: "c2" }, { id: "a9" }, { id: "c10" }, { id: "cx" }]), "c11");
  assert.equal(nextThreadId([{ id: "c1" }], ["c2"]), "c3");
  assert.equal(nextCommentId({ id: "c1", comments: [] }), "c1.1");
  assert.equal(nextCommentId({ id: "c1", comments: [{ id: "c1.1" }, { id: "L3" }] }), "c1.3");
  assert.equal(nextCommentId({ id: "c1", comments: [{ id: "c1.2" }, { id: "c1.3" }] }), "c1.4");
});

test("publishing drafts makes a thread and its first comment each, or a reply; empty drafts are left out", () => {
  const threads = foldThreads(parseComments(lines({ t: "thread", id: "c1", quote: "Ship on Friday", heading: "Next steps" }, { thread: "c1", id: "c1.1", text: "?" })));
  const { records, items } = publishRecords([
    { kind: "thread", quote: "Back up first.", prefix: "> ", suffix: "", heading: "Plan", text: " Say how? " },
    { kind: "thread", quote: "Cache", text: "   " },
    { kind: "reply", thread: "c1", text: "Monday, then." },
    { kind: "reply", thread: "c404", text: "lost" },
    { kind: "thread", quote: "Ana", heading: null, text: "Who else?" },
  ], threads, { doc: "/srv/shop/PLAN.md", name: "Ana Lima", at: 7 });
  assert.deepEqual(records, [
    { t: "thread", id: "c2", doc: "/srv/shop/PLAN.md", quote: "Back up first.", prefix: "> ", suffix: "", heading: "Plan", author: "user", name: "Ana Lima", at: 7 },
    { t: "comment", thread: "c2", id: "c2.1", author: "user", name: "Ana Lima", at: 7, text: "Say how?" },
    { t: "comment", thread: "c1", id: "c1.2", author: "user", name: "Ana Lima", at: 7, text: "Monday, then." },
    { t: "thread", id: "c3", doc: "/srv/shop/PLAN.md", quote: "Ana", prefix: "", suffix: "", heading: null, author: "user", name: "Ana Lima", at: 7 },
    { t: "comment", thread: "c3", id: "c3.1", author: "user", name: "Ana Lima", at: 7, text: "Who else?" },
  ]);
  assert.deepEqual(items.map((i) => [i.thread, i.reply]), [["c2", false], ["c1", true], ["c3", false]]);
  assert.equal(items[1].quote, "Ship on Friday", "a reply's message quotes its thread");
  // Folded back, they're what was published.
  const back = foldThreads([...parseComments(lines({ t: "thread", id: "c1", quote: "Ship on Friday" }, { thread: "c1", id: "c1.1", text: "?" })), ...parseComments(lines(...records))]);
  assert.deepEqual(back.map((t) => [t.id, t.comments.length]), [["c1", 2], ["c2", 1], ["c3", 1]]);
  assert.equal(back[1].author, "user");
  assert.equal(publishRecords([{ kind: "thread", quote: "x", text: "y" }], [], { doc: "/d", name: "" }).records[0].name, "User");
  assert.deepEqual(stateRecord("c1", true, "Ana", 9), { t: "resolve", thread: "c1", author: "user", name: "Ana", at: 9 });
  assert.equal(stateRecord("c1", false, null, 9).t, "reopen");
});

const FILE = "/Users/ana/.sheepy/comments/0123456789abcdef.jsonl";

test("the agent's message: the file, the thread, the quote, the comment, and how to answer", () => {
  const one = agentMessage({ doc: "/srv/shop/PLAN.md", file: FILE, items: [{ thread: "c3", quote: "Ship on Friday", heading: "Next steps", text: "Can it be Monday?" }] });
  assert.equal(one, [
    "Comment c3 on `/srv/shop/PLAN.md`, under “Next steps”:",
    "",
    "> Ship on Friday",
    "",
    "Can it be Monday?",
    "",
    "Answer in the thread by appending one JSON line to `/Users/ana/.sheepy/comments/0123456789abcdef.jsonl`:",
    '`{"thread":"c3","author":"agent","text":"…"}`',
    'You may also edit the document, or comment on other text with `{"quote":"exact text","author":"agent","text":"…"}`.',
  ].join("\n"));
  // Its example line is a record the parser reads as a reply in that thread.
  const example = JSON.parse(one.match(/`(\{"thread".*?\})`/)[1]);
  const [r] = parseComments(JSON.stringify(example));
  assert.deepEqual([r.t, r.thread, r.author], ["comment", "c3", "agent"]);
  const own = JSON.parse(one.match(/`(\{"quote".*?\})`/)[1]);
  assert.equal(parseComments(JSON.stringify(own))[0].quote, "exact text");
});

test("a reply's message is shorter: no heading, no invitation to start threads", () => {
  const m = agentMessage({ doc: "/srv/shop/PLAN.md", file: FILE, items: [{ thread: "c3", quote: "Ship on Friday", heading: "Next steps", text: "Monday, then.", reply: true }] });
  assert.match(m, /^Reply in comment thread c3 on `\/srv\/shop\/PLAN.md`:\n\n> Ship on Friday\n\nMonday, then.\n\n/);
  assert.doesNotMatch(m, /Next steps/);
  assert.doesNotMatch(m, /You may also/);
});

test("several comments published together are one message, each with its thread id", () => {
  const m = agentMessage({ doc: "/srv/shop/PLAN.md", file: FILE, items: [
    { thread: "c3", quote: "Ship on Friday", heading: "Next steps", text: "Monday?" },
    { thread: "c1", quote: "Cache", text: "Which one?", reply: true },
    { thread: "c4", quote: "", text: "Overall: good." },
  ] });
  assert.match(m, /^3 comments on `\/srv\/shop\/PLAN.md`:\n\nc3, under “Next steps”:\n> Ship on Friday\n\nMonday\?\n\nReply in c1:\n> Cache\n\nWhich one\?\n\nc4:\nOverall: good.\n\n/);
  assert.match(m, /Answer each thread by appending one JSON line per reply to `\/Users\/ana/);
  assert.match(m, /You may also edit the document/);
});

test("the message keeps long and many-line quotes readable, and survives odd input", () => {
  const long = "word ".repeat(100);
  const m = agentMessage({ doc: "/d.md", file: FILE, items: [{ thread: "c1", quote: `${long}\n\nsecond line`, text: "x" }] });
  const quote = m.split("\n\n")[1];
  assert.ok(quote.length < 300, quote.length);
  assert.ok(quote.endsWith("…"));
  assert.match(agentMessage({ doc: "/d.md", file: FILE, items: [{ thread: "c1", quote: "one\n\ntwo", text: "x" }] }), /> one\n>\n> two/);
  assert.equal(agentMessage({ doc: "/d.md", file: FILE, items: [{ thread: "c1", quote: "q", text: "  " }] }), "");
  assert.equal(agentMessage({ doc: "/d.md", file: FILE, items: [] }), "");
  assert.match(agentMessage({ doc: "/odd `name`.md", file: FILE, items: [{ thread: "c1", text: "x" }] }), /^Comment c1 on `\/odd 'name'.md`:/);
});

test("relative times, initials and names as the cards show them", () => {
  const now = Date.parse("2026-12-14T12:00:00Z");
  assert.equal(ago(now - 10_000, now), "now");
  assert.equal(ago(now - 5 * 60_000, now), "5m");
  assert.equal(ago(now - 3 * 3600_000, now), "3h");
  assert.equal(ago(now - 2 * 86400_000, now), "2d");
  assert.equal(ago(Date.parse("2026-11-03T12:00:00Z"), now), "Nov 3");
  assert.equal(ago(Date.parse("2025-11-03T12:00:00Z"), now), "Nov 3, 2025");
  assert.equal(ago(now + 60_000, now), "now", "a clock a little ahead");
  assert.equal(ago(0, now), "");
  assert.equal(initials("Ana Lima"), "AL");
  assert.equal(initials("ana maria de lima"), "AL");
  assert.equal(initials("Claude"), "C");
  assert.equal(initials("  "), "?");
  assert.equal(initials("élodie"), "É");
  assert.equal(authorName({ author: "user", name: "Ana" }), "Ana");
  assert.equal(authorName({ author: "user", name: null }), "User");
  assert.equal(authorName({ author: "agent", name: null }, "Claude"), "Claude");
  assert.equal(authorName({ author: "agent", name: "Codex" }, "Claude"), "Codex", "what the agent called itself");
  assert.equal(authorName({ author: "agent" }), "Agent");
});

test("kept drafts come back, whatever was stored", () => {
  const d = [{ id: "d1", kind: "thread", quote: "Ship", text: "Why?", at: 5 }, { id: "r:c1", kind: "reply", thread: "c1", text: "Ok" }];
  assert.deepEqual(parseDrafts(JSON.stringify(d)).map((x) => [x.id, x.kind, x.text]), [["d1", "thread", "Why?"], ["r:c1", "reply", "Ok"]]);
  assert.equal(parseDrafts(JSON.stringify(d))[0].prefix, "");
  for (const bad of [null, "", "nope", "{}", "[1]", JSON.stringify([{ id: "d", kind: "thread", quote: "  " }, { kind: "reply" }, { id: 3, kind: "thread", quote: "q" }])]) {
    assert.deepEqual(parseDrafts(bad), [], String(bad));
  }
});

test("a reply with no time, appended after the last line that has one, is as new as the file", () => {
  const records = parseComments(lines(
    { t: "thread", id: "c1", quote: "q", at: T(1) },
    { thread: "c1", author: "user", text: "Monday?", at: T(2) },
    { thread: "c1", text: "Monday works." },
    { thread: "c1", text: "And I moved it." },
  ));
  const [t] = foldThreads(records, T(90));
  assert.deepEqual(t.comments.map((c) => c.at), [T(2), T(90), T(90)]);
  assert.equal(t.updated, T(90));
  // The file's time not known (just written here): the line before's.
  assert.deepEqual(foldThreads(records)[0].comments.map((c) => c.at), [T(2), T(2), T(2)]);
  assert.deepEqual(foldThreads(records, -1)[0].comments.map((c) => c.at), [T(2), T(2), T(2)]);
  // A line without a time between two that have one: the one before it, not the file's.
  const [u] = foldThreads(parseComments(lines(
    { t: "thread", id: "c1", quote: "q", at: T(1) },
    { thread: "c1", text: "between" },
    { thread: "c1", author: "user", text: "later", at: T(5) },
  )), T(90));
  assert.deepEqual(u.comments.map((c) => c.at), [T(1), T(5)]);
  // A file older than its lines' times (a clock behind): never earlier than them.
  assert.equal(foldThreads(records, T(1.5))[0].comments[1].at, T(2));
});
