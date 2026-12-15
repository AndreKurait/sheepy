// Comments on a file in the viewer, discussed with the agent: the records
// in its comments file, folded into threads, and the message that tells the
// agent about them. Plain functions, tested in test/comments.test.js.
//
// A document's comments are one append-only JSONL file on the document's
// machine, outside the repo so nothing gets committed:
// ~/.sheepy/comments/<hash of the document's full path>.jsonl. Sheepy
// appends the person's lines; the agent appends its own by hand, so the
// reading is forgiving: a line without `t` is a comment, missing ids and
// times are made up from where the line is, and a line that isn't JSON (or
// isn't a record) is skipped.
//
//   {"t":"thread","id":"c1","doc":"/srv/shop/PLAN.md","quote":"Ship on Friday","prefix":"…","suffix":"…","heading":"Next steps","author":"user","name":"Ana","at":1765700000000}
//   {"t":"comment","thread":"c1","id":"c1.1","author":"user","name":"Ana","text":"Can it be Monday?","at":1765700000000}
//   {"thread":"c1","author":"agent","text":"Monday works."}
//   {"quote":"Back up first.","author":"agent","text":"Should this say how?"}
//   {"t":"resolve","thread":"c1","author":"user","name":"Ana","at":1765700400000}
//   {"t":"reopen","thread":"c1","author":"user","name":"Ana","at":1765700500000}

/** The folder the comments files are in, on each machine (Rust's comments.rs writes only there). */
export const COMMENTS_DIR = "~/.sheepy/comments";

/**
 * A 64-bit FNV-1a hash of a string's UTF-8 bytes, as 16 hex digits: short,
 * the same everywhere, and enough to keep one person's documents apart.
 */
export function hash64(s) {
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (const b of new TextEncoder().encode(String(s ?? ""))) {
    h ^= BigInt(b);
    h = (h * prime) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, "0");
}

/** The comments file's name for a document at `path` (its full path). */
export const commentsName = (path) => `${hash64(path)}.jsonl`;

/** The comments file for a document, from the home folder. */
export const commentsPath = (path) => `${COMMENTS_DIR}/${commentsName(path)}`;

// What a hand-written `t` may say, as the record it is.
const TYPES = {
  thread: "thread", comment: "comment", reply: "comment", message: "comment",
  resolve: "resolve", resolved: "resolve", close: "resolve", done: "resolve",
  reopen: "reopen", reopened: "reopen", unresolve: "reopen", open: "reopen",
};
// Who a line is from: the person's own words, or anything else (the agent).
const PEOPLE = new Set(["user", "me", "human", "person", "you"]);

const str = (v) => (typeof v === "string" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : null);
const clip = (v, n) => { const s = str(v); return s == null ? null : s.slice(0, n); };
const first = (o, keys) => { for (const k of keys) if (o[k] != null) return o[k]; return null; };

/**
 * A time in milliseconds from what a line says: milliseconds, seconds (a
 * number too small to be milliseconds), or a date string. null when it
 * doesn't say, or says something that isn't a time.
 */
export function timeOf(v) {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return v < 1e11 ? Math.round(v * 1000) : Math.round(v);
  if (typeof v === "string" && v.trim()) {
    if (/^\d+(\.\d+)?$/.test(v.trim())) return timeOf(Number(v));
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

/**
 * One line of a comments file as a record, or null when it isn't one.
 * `line`: its number in the file (1 first), which made-up ids come from.
 */
export function recordOf(v, line) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const said = str(first(v, ["t", "type", "kind"]));
  const t = said == null ? "comment" : TYPES[said.trim().toLowerCase()];
  if (!t) return null;
  const who = str(first(v, ["author", "from", "role", "by"]));
  const r = {
    t,
    line,
    id: clip(t === "thread" ? first(v, ["id", "thread"]) : v.id, 80)?.trim() || null,
    thread: clip(first(v, ["thread", "threadId", "thread_id"]), 80)?.trim() || null,
    // A line Sheepy didn't write is the agent's, unless it says otherwise.
    author: who && PEOPLE.has(who.trim().toLowerCase()) ? "user" : "agent",
    name: clip(v.name, 80)?.trim() || null,
    at: timeOf(first(v, ["at", "time", "ts", "created", "date"])),
  };
  if (t === "thread" || t === "comment") {
    r.quote = clip(v.quote, 4000) ?? "";
    r.prefix = clip(v.prefix, 200) ?? "";
    r.suffix = clip(v.suffix, 200) ?? "";
    r.heading = clip(v.heading, 200)?.trim() || null;
    r.doc = clip(v.doc, 4000);
  }
  if (t === "comment") {
    r.text = (clip(first(v, ["text", "body", "comment", "message", "content"]), 20000) ?? "").trim();
    if (!r.text) return null;
  }
  if ((t === "resolve" || t === "reopen") && !r.thread) return null;
  return r;
}

/** Every record in a comments file's text, in order; lines that aren't records are skipped. */
export function parseComments(text) {
  const out = [];
  String(text ?? "").split("\n").forEach((raw, i) => {
    const s = raw.trim();
    if (!s) return;
    let v;
    try { v = JSON.parse(s); } catch { return; }
    const r = recordOf(v, i + 1);
    if (r) out.push(r);
  });
  return out;
}

/**
 * The records as threads, in the order they were started: { id, doc,
 * quote, prefix, suffix, heading, author, name, at, comments: [{ id,
 * author, name, text, at }], resolved, resolvedBy, updated }.
 *
 * A comment names its thread by id ("c3", or just 3); one with a thread
 * that isn't known starts it, about its `quote` (or the document as a whole
 * when it has none). A reply to a resolved thread opens it again. A time a
 * line doesn't say is the one before it, so the order still reads right;
 * lines after the last that says one (an agent's, appended since) are as
 * new as the file (`fileTime`: when it was last written, when known).
 */
/**
 * @param {any[]} records
 * @param {number | null} [fileTime]
 */
export function foldThreads(records, fileTime = null) {
  const threads = new Map();
  let last = 0;
  const list = records ?? [];
  let lastTimed = -1;
  list.forEach((r, i) => { if (r.at != null) lastTimed = i; });
  const find = (id) => {
    if (id == null) return null;
    if (threads.has(id)) return threads.get(id);
    if (/^\d+$/.test(id) && threads.has(`c${id}`)) return threads.get(`c${id}`);
    return null;
  };
  const start = (id, r, at) => {
    const t = {
      id, doc: r.doc ?? null, quote: r.quote ?? "", prefix: r.prefix ?? "", suffix: r.suffix ?? "", heading: r.heading ?? null,
      author: r.author, name: r.name, at, comments: [], resolved: false, resolvedBy: null, updated: at,
    };
    threads.set(id, t);
    return t;
  };
  for (const [i, r] of list.entries()) {
    const newest = i > lastTimed && Number.isFinite(fileTime) && fileTime > 0 ? Math.max(last, fileTime) : last;
    const at = r.at ?? newest;
    last = Math.max(last, at);
    if (r.t === "thread") {
      const id = r.id ?? `t${r.line}`;
      if (!find(id)) start(id, r, at);
      continue;
    }
    if (r.t === "comment") {
      const thread = find(r.thread) ?? start(r.thread ?? `a${r.line}`, r, at);
      let id = r.id ?? `L${r.line}`;
      if (thread.comments.some((c) => c.id === id)) {
        // The same id twice: the same words are the same comment (a line
        // written again); different ones are an agent reusing an id.
        if (thread.comments.some((c) => c.id === id && c.text === r.text)) continue;
        id = `${id}@${r.line}`;
      }
      thread.comments.push({ id, author: r.author, name: r.name, text: r.text, at });
      thread.updated = Math.max(thread.updated, at);
      if (thread.resolved) { thread.resolved = false; thread.resolvedBy = null; }
      continue;
    }
    const thread = find(r.thread);
    if (!thread) continue;
    thread.resolved = r.t === "resolve";
    thread.resolvedBy = thread.resolved ? { author: r.author, name: r.name, at } : null;
    thread.updated = Math.max(thread.updated, at);
  }
  return [...threads.values()];
}

/** The id for a new thread: one past the highest "c<n>" there is. */
export function nextThreadId(threads, taken = []) {
  let n = 0;
  for (const id of [...(threads ?? []).map((t) => t.id), ...taken]) {
    const m = /^c(\d+)$/.exec(id ?? "");
    if (m) n = Math.max(n, Number(m[1]));
  }
  return `c${n + 1}`;
}

/** The id for a new comment in a thread: "<thread>.<n>", one not used yet. */
export function nextCommentId(thread) {
  const used = new Set((thread?.comments ?? []).map((c) => c.id));
  let n = (thread?.comments?.length ?? 0) + 1;
  while (used.has(`${thread.id}.${n}`)) n += 1;
  return `${thread.id}.${n}`;
}

/**
 * The lines Sheepy appends for drafts being published: a thread and its
 * first comment for a new one, a comment for a reply. `drafts`: [{ kind:
 * "thread" | "reply", thread (a reply's), quote, prefix, suffix, heading,
 * text }]; `threads`: those there are. Returns { records, items }, items
 * being what the message to the agent says of each (lib agentMessage).
 */
export function publishRecords(drafts, threads, { doc, name, at = Date.now() }) {
  const records = [];
  const items = [];
  const made = [];
  for (const d of drafts ?? []) {
    const text = String(d?.text ?? "").trim();
    if (!text) continue;
    const who = { author: "user", name: name || "User", at };
    if (d.kind === "reply") {
      const thread = (threads ?? []).find((t) => t.id === d.thread);
      if (!thread) continue;
      const id = nextCommentId({ id: thread.id, comments: [...thread.comments, ...records.filter((r) => r.thread === thread.id)] });
      records.push({ t: "comment", thread: thread.id, id, ...who, text });
      items.push({ thread: thread.id, quote: thread.quote, heading: thread.heading, text, reply: true });
      continue;
    }
    const id = nextThreadId(threads, made);
    made.push(id);
    const quote = String(d.quote ?? "");
    records.push({ t: "thread", id, doc, quote, prefix: d.prefix ?? "", suffix: d.suffix ?? "", heading: d.heading ?? null, ...who });
    records.push({ t: "comment", thread: id, id: `${id}.1`, ...who, text });
    items.push({ thread: id, quote, heading: d.heading ?? null, text, reply: false });
  }
  return { records, items };
}

/** A resolve or reopen line for a thread. */
export const stateRecord = (thread, resolved, name, at = Date.now()) =>
  ({ t: resolved ? "resolve" : "reopen", thread, author: "user", name: name || "User", at });

// A quote as the message shows it: whole when short, else its start; each
// of its lines quoted (lib/anno.js quoteBlock does the same for the chat).
const QUOTE_MAX = 280;
function quoted(text) {
  let q = String(text ?? "").replace(/\r\n?/g, "\n").trim();
  if (q.length > QUOTE_MAX) q = `${q.slice(0, QUOTE_MAX).trimEnd()}…`;
  return q.split("\n").map((l) => (l.trim() ? `> ${l.trimEnd()}` : ">")).join("\n");
}
// Backticks in a path would end its code span early.
const code = (s) => `\`${String(s).replace(/`/g, "'")}\``;

/**
 * The message the agent gets for comments published together, as it reads
 * in the chat: the document, each thread's id, quote and comment, and how
 * to answer (a JSON line appended to the comments file, which `file`
 * names in full). `items`: [{ thread, quote, heading, text, reply }].
 */
export function agentMessage({ doc, file, items }) {
  const list = (items ?? []).filter((i) => i && String(i.text ?? "").trim());
  if (!list.length) return "";
  const where = (i) => (i.heading ? `, under “${i.heading}”` : "");
  const body = (i) => [i.quote?.trim() ? quoted(i.quote) : null, String(i.text).trim()].filter(Boolean).join("\n\n");
  const parts = [];
  if (list.length === 1) {
    const i = list[0];
    parts.push(i.reply ? `Reply in comment thread ${i.thread} on ${code(doc)}:` : `Comment ${i.thread} on ${code(doc)}${where(i)}:`);
    parts.push(body(i));
  } else {
    parts.push(`${list.length} comments on ${code(doc)}:`);
    for (const i of list) parts.push(`${i.reply ? `Reply in ${i.thread}` : i.thread}${i.reply ? "" : where(i)}:\n${body(i)}`);
  }
  const example = `{"thread":"${list[0].thread}","author":"agent","text":"…"}`;
  const how = [`Answer ${list.length === 1 ? "in the thread" : "each thread"} by appending one JSON line${list.length === 1 ? "" : " per reply"} to ${code(file)}:`, code(example)];
  if (list.some((i) => !i.reply)) how.push(`You may also edit the document, or comment on other text with ${code('{"quote":"exact text","author":"agent","text":"…"}')}.`);
  parts.push(how.join("\n"));
  return parts.join("\n\n");
}

/** How long ago a time was, briefly: "now", "5m", "3h", "2d", then the date. */
export function ago(at, now = Date.now()) {
  if (!Number.isFinite(at) || at <= 0) return "";
  const s = Math.max(0, (now - at) / 1000);
  if (s < 45) return "now";
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  if (s < 7 * 86400) return `${Math.round(s / 86400)}d`;
  const d = new Date(at);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString("en-US", sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
}

/** A name's initials for an avatar: "Ana Lima" is "AL", "Claude" is "C". */
export function initials(name) {
  const words = String(name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "?";
  const letters = words.length === 1 ? [words[0]] : [words[0], words[words.length - 1]];
  return letters.map((w) => [...w][0].toUpperCase()).join("");
}

/** Who wrote a comment, as the card says it: the person's name, or the agent's. */
export function authorName(c, agentName = "Agent") {
  if (c?.author === "user") return c.name || "User";
  return c?.name || agentName || "Agent";
}

/**
 * The drafts kept for a document, from what was stored: only ones with
 * the shape a draft has (a broken or older value is nothing).
 */
export function parseDrafts(stored) {
  let v = null;
  try { v = JSON.parse(stored ?? "null"); } catch { v = null; }
  if (!Array.isArray(v)) return [];
  return v.filter((d) => d && typeof d.id === "string" && (d.kind === "thread" ? typeof d.quote === "string" && d.quote.trim() : d.kind === "reply" && typeof d.thread === "string"))
    .map((d) => ({ id: d.id, kind: d.kind, thread: d.thread ?? null, quote: d.quote ?? "", prefix: d.prefix ?? "", suffix: d.suffix ?? "", heading: d.heading ?? null, text: typeof d.text === "string" ? d.text : "", at: Number(d.at) || 0 }));
}
