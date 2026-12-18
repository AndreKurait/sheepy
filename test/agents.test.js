// agents.py (src-tauri/src/agents.py), run with python3 as logs.rs runs it
// (isolated, its source given to -c: test/python.js), against a temporary home and stand-ins for ps, lsof and codex on PATH: which
// log a running Codex writes, its latest model, the sessions running outside
// Sheepy, Codex's task list and its models.
//
// The stand-ins' processes have ids from 5000000 up. Linux never gives out a
// process id over 4194304 and macOS none over 99999, so /proc never has them,
// and agents.py asks lsof (the stand-in) for their folders on both.
import { test as nodeTest } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, chmodSync, utimesSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { pythonArgs } from "./python.js";

const AGENTS = new URL("../src-tauri/src/agents.py", import.meta.url).pathname;

// Time limits, so an agents.py that hangs fails its test, saying so, instead of
// hanging the run: each run of it, and each test. Far above what they take
// (under load, a run at most about 2.5 s).
const RUN_LIMIT = 30000;
const test = (name, fn) => nodeTest(name, { timeout: 120000 }, fn);

// Node's SQLite (node:sqlite: Node 22.13 and later, as CONTRIBUTING.md asks), loaded by the
// tests that make a stand-in for Codex's database. Without it they skip, saying why.
let DatabaseSync = null;
async function withSqlite(t) {
  try {
    ({ DatabaseSync } = await import("node:sqlite"));
    return true;
  } catch {
    t.skip(`needs Node's SQLite (node:sqlite, Node 22.13 or later) for its stand-in database; this is Node ${process.versions.node}`);
    return false;
  }
}

// Whether the python3 the tests run can read Codex's database: its partial indexes need SQLite 3.8.
const READS_CODEX_DATABASE = spawnSync("python3", ["-I", "-c", "import sqlite3, sys; sys.exit(sqlite3.sqlite_version_info < (3, 8))"]).status === 0;

// ps(1): the processes in procs.json beside it ({ pid, ppid, tty, comm, args,
// etime, cwd }), in the columns asked for (-o name=), every one (-e) or one
// (-p pid). Its columns are padded as procps pads them; a -p for a process
// that isn't there prints nothing and fails, as ps does.
const PS = `#!/usr/bin/env python3
import json, os, sys
procs = json.load(open(os.path.join(os.path.dirname(sys.argv[0]), "procs.json")))
cols, only, args = [], None, sys.argv[1:]
for i, a in enumerate(args):
    if a == "-o":
        cols.append(args[i + 1].rstrip("="))
    elif a == "-p":
        only = int(args[i + 1])
picked = [p for p in procs if only is None or p["pid"] == only]
for p in picked:
    cells = {"pid": "%7d" % p["pid"], "ppid": "%7d" % p["ppid"], "tty": "%-8s" % p.get("tty", "?"),
             "comm": p["comm"], "args": p.get("args") or p["comm"], "etime": "%11s" % p.get("etime", "00:01")}
    print(" ".join(cells[c] for c in cols))
sys.exit(0 if picked else 1)
`;

// lsof -a -d cwd -p <pid> -Fn: the process's folder in lsof's field output
// (p<pid>, f<descriptor>, n<name>), from the same procs.json.
const LSOF = `#!/usr/bin/env python3
import json, os, sys
procs = json.load(open(os.path.join(os.path.dirname(sys.argv[0]), "procs.json")))
pid = int(sys.argv[sys.argv.index("-p") + 1])
for p in procs:
    if p["pid"] == pid and p.get("cwd"):
        print("p%d\\nfcwd\\nn%s" % (pid, p["cwd"]))
        sys.exit(0)
sys.exit(1)
`;

/** A machine for agents.py: a home, a bin folder with ps and lsof, and `procs` running; gone when test `t` is done. */
function machine(t, procs = []) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sheepy-agents-")));
  const home = join(root, "home");
  const bin = join(root, "bin");
  mkdirSync(home);
  mkdirSync(bin);
  for (const [name, script] of [["ps", PS], ["lsof", LSOF]]) {
    writeFileSync(join(bin, name), script);
    chmodSync(join(bin, name), 0o755);
  }
  writeFileSync(join(bin, "procs.json"), JSON.stringify(procs));
  const write = (path, text, mtime) => {
    const file = join(home, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    if (mtime !== undefined) utimesSync(file, mtime, mtime);
    return file;
  };
  const run = (...args) => {
    const done = spawnSync("python3", pythonArgs(AGENTS, args), {
      encoding: "utf8",
      timeout: RUN_LIMIT,
      env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, PYTHONDONTWRITEBYTECODE: "1" },
    });
    assert.equal(done.error?.code, undefined, `agents.py ${args.join(" ")} ended within ${RUN_LIMIT / 1000} s`);
    assert.equal(done.stderr, "", "agents.py said nothing on stderr");
    return { code: done.status, out: done.stdout };
  };
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, home, bin, write, run };
}

const lines = (...records) => records.map((r) => JSON.stringify(r) + "\n").join("");
// A rollout's first line, as Codex writes it (keys from a real rollout).
const sessionMeta = (id, cwd, timestamp, source = "cli") =>
  ({ timestamp, type: "session_meta", payload: { id, timestamp, cwd, originator: "codex_cli_rs", cli_version: "0.178.0", source } });
// A turn's context, as Codex writes one before each turn.
const turnContext = (timestamp, model, effort, collaborationEffort) => ({
  timestamp, type: "turn_context",
  payload: { cwd: "/srv/shop", approval_policy: "on-request", model, effort, summary: "auto",
    collaboration_mode: { mode: "default", settings: { model, reasoning_effort: collaborationEffort } } },
});
const ID = { a: "01a23855-5da6-7f80-8d85-de4997dc944b", b: "01a23855-5da6-7f80-8d85-de4997dc944c", c: "01a23855-5da6-7f80-8d85-de4997dc944d", d: "01a23855-5da6-7f80-8d85-de4997dc944e",
  e: "01a23855-5da6-7f80-8d85-de4997dc944f", f: "01a23855-5da6-7f80-8d85-de4997dc9450", g: "01a23855-5da6-7f80-8d85-de4997dc9451",
  h: "01a23855-5da6-7f80-8d85-de4997dc9452", k: "01a23855-5da6-7f80-8d85-de4997dc9453", l: "01a23855-5da6-7f80-8d85-de4997dc9454",
  n: "01a23855-5da6-7f80-8d85-de4997dc9455", p: "01a23855-5da6-7f80-8d85-de4997dc9456", q: "01a23855-5da6-7f80-8d85-de4997dc9457",
  s: "01a23855-5da6-7f80-8d85-de4997dc9458" };
const iso = (ms) => new Date(ms).toISOString();
const SECOND = 1000;
const HOUR = 3600 * SECOND;

// A terminal's shell, and Codex as npm installs it: a node wrapper that runs
// the native codex with the same arguments.
const codexUnder = (shell, codex, args, more = {}) => [
  { pid: shell, ppid: 1, tty: "ttys003", comm: "-zsh" },
  { pid: codex - 1, ppid: shell, tty: "ttys003", comm: "node", args: `node /opt/homebrew/bin/codex ${args}`.trim() },
  { pid: codex, ppid: codex - 1, tty: "ttys003", comm: "codex", args: `/opt/homebrew/lib/node_modules/@openai/codex/vendor/aarch64-apple-darwin/codex/codex ${args}`.trim(), ...more },
];

test("locate: a resumed Codex's log is the newest one with the id on its command line", (t) => {
  const m = machine(t, codexUnder(5000001, 5000003, `resume ${ID.a}`));
  // The one written last, whatever its name says: here the first one, written to again.
  const newer = m.write(`.codex/sessions/2026/12/01/rollout-2026-12-01T10-00-00-${ID.a}.jsonl`, lines(sessionMeta(ID.a, "/srv/shop", iso(Date.now()))), Date.now() / 1000 - 60);
  const older = m.write(`.codex/sessions/2026/12/02/rollout-2026-12-02T10-00-00-${ID.a}.jsonl`, lines(sessionMeta(ID.a, "/srv/shop", iso(Date.now()))), Date.now() / 1000 - 7200);
  m.write(`.codex/sessions/2026/12/03/rollout-2026-12-03T10-00-00-${ID.b}.jsonl`, lines(sessionMeta(ID.b, "/srv/shop", iso(Date.now()))));
  assert.notEqual(older, newer);
  assert.deepEqual(m.run("locate", "5000001"), { code: 0, out: newer + "\n" }, "from the terminal's shell, two levels down");
});

test("locate: a new Codex's log is the one in its folder that began closest to when it did", (t) => {
  // Three logs begun in its time, 5 s after it, 90 s after and 30 s before. A folder lists
  // its files in no set order, so the closest is put in each of the three files in turn.
  const offsets = [5, 90, -30];
  for (const turn of [0, 1, 2]) {
    const began = Date.now() - 300 * SECOND; // ps says it has run for 5 minutes
    const m = machine(t);
    const project = join(m.root, "shop");
    mkdirSync(project);
    writeFileSync(join(m.bin, "procs.json"), JSON.stringify(codexUnder(5000001, 5000003, "", { etime: "05:00", cwd: project })));
    const day = ".codex/sessions/2026/12/17";
    const logs = [ID.a, ID.b, ID.c].map((id, i) =>
      m.write(`${day}/rollout-${id}.jsonl`, lines(sessionMeta(id, project, iso(began + offsets[(i + turn) % 3] * SECOND)))));
    m.write(`${day}/rollout-elsewhere.jsonl`, lines(sessionMeta(ID.d, join(m.root, "other"), iso(began))));
    m.write(`${day}/rollout-before.jsonl`, lines(sessionMeta(ID.d, project, iso(began - HOUR))));
    m.write(`${day}/rollout-untouched.jsonl`, lines(sessionMeta(ID.d, project, iso(began))), (began - HOUR) / 1000);
    m.write(`${day}/rollout-no-meta.jsonl`, lines(turnContext(iso(began), "gpt-5.5", "low", "low")));
    m.write(`${day}/rollout-empty.jsonl`, "");
    assert.deepEqual(m.run("locate", "5000001"), { code: 0, out: logs[(3 - turn) % 3] + "\n" },
      `turn ${turn}: not one begun earlier or later in its time, one from another folder, one begun an hour before, one not written to since, or one without a session's first line`);
  }
});

test("locate: a log begun over a minute before the Codex, or over ten minutes after, isn't its own", (t) => {
  const began = Date.now() - 1200 * SECOND; // ps says it has run for 20 minutes
  for (const [offset, note] of [[-90, "90 s before"], [630, "630 s after"]]) {
    const m = machine(t);
    const project = join(m.root, "shop");
    mkdirSync(project);
    writeFileSync(join(m.bin, "procs.json"), JSON.stringify(codexUnder(5000001, 5000003, "", { etime: "20:00", cwd: project })));
    m.write(`.codex/sessions/2026/12/17/rollout-${ID.a}.jsonl`, lines(sessionMeta(ID.a, project, iso(began + offset * SECOND))));
    assert.deepEqual(m.run("locate", "5000001"), { code: 1, out: "" }, note);
  }
});

test("locate: a new Codex whose prompt begins with \"resume\" isn't taken for a resumed one", (t) => {
  // codex "resume 2026-12-17 handoff": ps shows the prompt without its quotes. Only an id
  // (Codex's are UUIDs) after "resume" means a resumed session, not a date in a log's name.
  const began = Date.now() - 300 * SECOND;
  const m = machine(t);
  const project = join(m.root, "shop");
  mkdirSync(project);
  writeFileSync(join(m.bin, "procs.json"), JSON.stringify(codexUnder(5000001, 5000003, "resume 2026-12-17 handoff", { etime: "05:00", cwd: project })));
  m.write(`.codex/sessions/2026/12/17/rollout-2026-12-17T09-00-00-${ID.a}.jsonl`, lines(sessionMeta(ID.a, join(m.root, "other"), iso(began - HOUR))));
  const own = m.write(`.codex/sessions/2026/12/18/rollout-2026-12-18T10-00-00-${ID.b}.jsonl`, lines(sessionMeta(ID.b, project, iso(began + 2 * SECOND))));
  assert.deepEqual(m.run("locate", "5000001"), { code: 0, out: own + "\n" }, "its own log, not the one with the date in its name");
});

// `codex resume [SESSION_ID] [PROMPT]`. What isn't an id (Codex's ThreadId, a UUID) is a
// label: Codex resumes the one session, not archived and not a sub-agent, whose label is
// exactly that argument. A label is the session's name, or, when it has none, its preview
// (usually its first message); a legacy session's name is its title when that isn't its first
// message, else its name in the session index (codex-rs/tui/src/named_session_lookup.rs:46-53,
// 129-131; codex-rs/thread-store/src/local/helpers.rs:131-134, 273-303). ps shows the label
// and any prompt after it as one line, and a new Codex's prompt that begins with "resume <a
// label>" the same way. A resumed session appends to its log, and writes to it once the session
// starts work (codex-rs/core/src/session/mod.rs:2045-2060); a new one writes a log of its own.
//
// The sessions here, by their key in ID:
//   a  index names "First try", then "Checkout timeout fix"; two logs (`newer` is written
//      last) and a copy whose file name only contains a's id
//   b, h  both named "Review" in the index
//   c  named "Payments review" in the database; k, a sub-agent of it, has the same name
//   d  the log begun in the folder as this Codex started, when `started`
//   e  index name "Lost", no log
//   f  index name "Nightly  build" (spaces as Codex keeps them)
//   l  a legacy session whose title, "Old checkout notes", isn't its first message
//   n  named "Release prep", with the preview "Draft the release notes"
//   p  no name; preview "Nightly build fails on arm64" (begins with f's name)
//   q  no name; preview "Speed up the API tests"
//   s  named "Shelved", archived
//   g  the log begun 10 s before the codex-linux-sandbox child started, when `child`
// and damaged index entries: "Weird" (id "*"), "Starred" (an id with more than one), and
// "Unnumbered" (no id).
//
// A machine where a Codex, run for 5 minutes in ~/shop, has `args` on its command line.
// `fresh`: the keys whose logs have been written since it started (the rest were written two
// hours ago). `database`: Codex's ("codex"); one from a Codex between migrations 0041 and
// 0064, with names and previews but not yet the partial index, which an SQLite before 3.8 can
// read too ("unindexed"); an older Codex's without name, preview or history_mode ("older");
// one that can't be read ("unreadable"); or none ("none"). A database other than
// "unreadable" or "none" needs withSqlite first.
function resumedByLabel(t, args, { fresh = [], started = false, child = false, newer = 0, database = "codex" } = {}) {
  const began = Date.now() - 300 * SECOND;
  const m = machine(t);
  const project = join(m.root, "shop");
  mkdirSync(project);
  const procs = codexUnder(5000001, 5000003, args, { etime: "05:00", cwd: project });
  if (child) {
    procs.push({ pid: 5000004, ppid: 5000003, tty: "ttys003", comm: "codex-linux-sandbox", etime: "00:10", cwd: project,
      args: "/opt/homebrew/lib/node_modules/@openai/codex/vendor/x86_64-unknown-linux-musl/codex/codex-linux-sandbox --sandbox-policy-cwd . -- npm test" });
  }
  writeFileSync(join(m.bin, "procs.json"), JSON.stringify(procs));
  const day = ".codex/sessions/2026/12";
  const now = Date.now() / 1000;
  const written = (key) => (fresh.includes(key) ? now - 60 : now - 7200);
  const log = (key, date, at, mtime = written(key)) =>
    m.write(`${day}/${date.slice(8, 10)}/rollout-${date}T10-00-00-${ID[key]}.jsonl`, lines(sessionMeta(ID[key], project, iso(at))), mtime);
  const a = [log("a", "2026-12-01", began - 400 * HOUR, written("a") - (newer === 0 ? 0 : 60)), log("a", "2026-12-05", began - 300 * HOUR, written("a") - (newer === 1 ? 0 : 60))];
  const logs = { a: a[newer] };
  for (const [key, date] of [["b", "2026-12-02"], ["h", "2026-12-07"], ["c", "2026-12-03"], ["f", "2026-12-04"], ["l", "2026-11-20"], ["n", "2026-11-21"], ["p", "2026-11-22"], ["q", "2026-11-23"], ["s", "2026-11-24"]]) {
    logs[key] = log(key, date, began - 100 * HOUR);
  }
  m.write(`${day}/06/rollout-2026-12-06T10-00-00-${ID.a}.copy.jsonl`, lines(sessionMeta(ID.a, project, iso(began - 200 * HOUR))), now);
  if (started) logs.d = m.write(`${day}/18/rollout-2026-12-18T10-00-00-${ID.d}.jsonl`, lines(sessionMeta(ID.d, project, iso(began + 2 * SECOND))));
  if (child) logs.g = m.write(`${day}/18/rollout-2026-12-18T10-04-40-${ID.g}.jsonl`, lines(sessionMeta(ID.g, project, iso(Date.now() - 20 * SECOND))));
  m.write(".codex/session_index.jsonl", lines(
    { id: ID.a, thread_name: "First try", updated_at: "2026-12-01T10:00:00Z" },
    ["a line that isn't an object"],
    { id: ID.a, thread_name: "Checkout timeout fix", updated_at: "2026-12-01T11:00:00Z" },
    { id: ID.b, thread_name: "Review", updated_at: "2026-12-02T11:00:00Z" },
    { id: ID.h, thread_name: "Review", updated_at: "2026-12-07T11:00:00Z" },
    { id: ID.f, thread_name: "Nightly  build\t", updated_at: "2026-12-04T11:00:00Z" },
    { id: ID.e, thread_name: "Lost", updated_at: "2026-12-05T11:00:00Z" },
    { id: "*", thread_name: "Weird", updated_at: "2026-12-06T11:00:00Z" },
    { id: `*${ID.b}`, thread_name: "Starred", updated_at: "2026-12-06T11:30:00Z" },
    { thread_name: "Unnumbered", updated_at: "2026-12-06T12:00:00Z" },
  ) + "not json\n");
  const row = (key, { source = "cli", title = "", name = null, archived = 0, first = "", preview = first, mode = "paginated" } = {}) =>
    [ID[key], logs[key] ?? `/r/${key}.jsonl`, 100, null, null, source, project, title, name, archived, first, "gpt-5.5", null, preview, mode];
  const rows = [
    row("c", { title: "Payments code review", name: "Payments review", first: "review payments" }),
    row("k", { source: JSON.stringify({ subagent: { thread_spawn: { parent_thread_id: ID.c } } }), name: "Payments review", first: "check the totals" }),
    row("d", { title: "Review", first: "" }),
    row("l", { title: "Old checkout notes", first: "fix checkout", mode: "legacy" }),
    row("n", { name: "Release prep", first: "Draft the release notes" }),
    row("p", { title: "Nightly build fails on arm64", first: "Nightly build fails on arm64" }),
    row("q", { title: "Speed up the API tests", first: "Speed up the API tests" }),
    row("s", { name: "Shelved", archived: 1, first: "park this" }),
  ];
  const db = join(m.home, ".codex/state_5.sqlite");
  if (["codex", "unindexed", "older"].includes(database)) {
    codexDatabase(m.home, ".codex/state_5.sqlite", rows, { older: database === "older", indexed: database === "codex" });
  }
  if (database === "unreadable") m.write(".codex/state_5.sqlite", "not a database");
  return { m, logs, db };
}

const found = (log) => (log ? { code: 0, out: log + "\n" } : { code: 1, out: "" });
// What a python3 whose SQLite can't read Codex's database gives instead: none, since a label
// only the database holds can't be told from a prompt, nor a name and a prompt from a preview.
const readable = (key, database) => (database === "unindexed" || READS_CODEX_DATABASE ? key : null);
// The databases with names and previews: Codex's, and one every SQLite reads (so the label
// rules run on Python 3.7 too).
const LABELLED = ["codex", "unindexed"];

test("locate: a Codex resumed by a label has that session's log once it's been written since the Codex started, its database only read", async (t) => {
  if (!(await withSqlite(t))) return;
  const cases = (database) => [
    ["resume Checkout timeout fix", "a", "a", "its name in the index (its latest)"],
    ["resume Checkout timeout fix go on with the tests", "a", readable("a", database), "a name, then a prompt"],
    ["resume First try", "a", "a", "the name it had before (the index keeps it)"],
    ["resume Nightly build", "f", "f", "a name with its spaces as ps shows them"],
    ["resume Payments review", "c", readable("c", database), "its name in the database (not its sub-agent's, the same)"],
    ["resume Speed up the API tests", "q", readable("q", database), "no name: its preview"],
    ["resume Old checkout notes", "l", readable("l", database), "a legacy session's title"],
  ];
  for (const database of LABELLED) {
    for (const newer of [0, 1]) {
      for (const [args, fresh, want, note] of cases(database)) {
        const { m, logs, db } = resumedByLabel(t, args, { fresh: [fresh], newer, database });
        const before = [readFileSync(db), readFileSync(db + "-wal")];
        assert.deepEqual(m.run("locate", "5000001"), found(logs[want]), `${database} database, ${args}: ${note} (log ${newer} of a's written last)`);
        assert.deepEqual([readFileSync(db), readFileSync(db + "-wal")], before, `${args}: Codex's database and its -wal are as they were`);
      }
    }
  }
});

test("locate: a Codex resumed by a label whose log hasn't been written since it started has none yet", async (t) => {
  if (!(await withSqlite(t))) return;
  const cases = [
    ["resume Checkout timeout fix", "a resume before its first turn, or a new Codex's prompt before its own log"],
    ["resume Checkout timeout fix and add tests", "a session's name, then words: a new Codex's prompt can begin so"],
    ["resume Speed up the API tests", "a preview"],
  ];
  for (const database of LABELLED) {
    const got = cases.map(([args, note]) => [args, note, resumedByLabel(t, args, { database }).m.run("locate", "5000001")]);
    assert.deepEqual(got, cases.map(([args, note]) => [args, note, found(null)]), `${database} database`);
    const both = resumedByLabel(t, "resume Review", { fresh: ["b", "h"], database });
    assert.deepEqual(both.m.run("locate", "5000001"), found(null), `${database} database: two sessions named so, both written since it started`);
    const prefixed = resumedByLabel(t, "resume Nightly build fails on arm64", { fresh: ["f", "p"], database });
    assert.deepEqual(prefixed.m.run("locate", "5000001"), found(null), `${database} database: a preview that begins with another session's name: either could be meant`);
  }
});

test("locate: a Codex resumed by a label that can't be told has no log, not one begun as it started or a process under it's", async (t) => {
  if (!(await withSqlite(t))) return;
  const cases = [
    ["resume Checkout timeout fix", ["a"], "a session's name and its log written since, but also a log begun as it started"],
    ["resume Checkout timeout fix and add tests", ["a"], "the same, with words after the name"],
    ["resume Review", ["b", "h"], "two sessions named so"],
    ["resume --last", [], "the most recent one Codex chose: not on its command line"],
    ["resume", [], "Codex's picker: not on its command line"],
    ["resume Lost", [], "the one session so named has no log here"],
    [`resume ${ID.e}`, [], "the session by its id, which has no log here"],
    ["resume Weird", [], "the index's entry for that name has no session's id"],
    ["resume Unnumbered", [], "the index's entry for that name has no id"],
    ["resume Starred", [], "the index's entry for that name has more than a session's id"],
    ["resume Payments review", ["c"], "named in the database, but also a log begun as it started"],
    ["resume Nightly build fails on arm64", ["p"], "a preview that begins with another session's name: two could be meant"],
    ["resume Speed up the API tests", ["q"], "a preview, but also a log begun as it started"],
  ];
  for (const database of LABELLED) {
    const got = cases.map(([args, fresh, note]) => [args, note, resumedByLabel(t, args, { fresh, started: true, child: true, database }).m.run("locate", "5000001")]);
    assert.deepEqual(got, cases.map(([args, , note]) => [args, note, found(null)]), `${database} database`);
  }
});

test("locate: a new Codex whose prompt begins with \"resume\" and no session's label: its own log", async (t) => {
  if (!(await withSqlite(t))) return;
  const cases = [
    ["resume Reviewer notes", "a prompt that begins with a name's first word"],
    ["resume Draft the release notes", "a named session's preview isn't its label"],
    ["resume Shelved", "an archived session's name: Codex doesn't resume those"],
    ["resume Payments code review", "a session's title isn't its label once it has a name in the database"],
  ];
  for (const database of LABELLED) {
    for (const [args, note] of cases) {
      const { m, logs } = resumedByLabel(t, args, { started: true, child: true, database });
      assert.deepEqual(m.run("locate", "5000001"), found(logs[readable("d", database)]), `${database} database, ${args}: ${note}`);
    }
  }
});

test("locate: without Codex's database, by its index alone", (t) => {
  const none = [
    ["resume --last", "the most recent one Codex chose"],
    [`resume ${ID.e}`, "the session by its id, which has no log here"],
    ["resume Review", "two sessions named so"],
  ];
  const got = none.map(([args, note]) => [args, note, resumedByLabel(t, args, { fresh: ["b", "h"], started: true, child: true, database: "none" }).m.run("locate", "5000001")]);
  assert.deepEqual(got, none.map(([args, note]) => [args, note, found(null)]));
  const prompt = resumedByLabel(t, "resume Reviewer notes", { started: true, child: true, database: "none" });
  assert.deepEqual(prompt.m.run("locate", "5000001"), found(prompt.logs.d), "a prompt: its own log");
  const named = resumedByLabel(t, "resume Checkout timeout fix", { fresh: ["a"], database: "none" });
  assert.deepEqual(named.m.run("locate", "5000001"), found(named.logs.a), "a name in the index");
});

test("locate: an older Codex's database, without names or previews, is read for what it has", async (t) => {
  if (!(await withSqlite(t))) return;
  const prompt = resumedByLabel(t, "resume the work on payments", { started: true, database: "older" });
  assert.deepEqual(prompt.m.run("locate", "5000001"), found(prompt.logs.d), "a prompt: its own log, as it can't be a name there");
  const legacy = resumedByLabel(t, "resume Old checkout notes", { fresh: ["l"], database: "older" });
  assert.deepEqual(legacy.m.run("locate", "5000001"), found(legacy.logs.l), "a title it has");
  const first = resumedByLabel(t, "resume Speed up the API tests", { fresh: ["q"], database: "older" });
  assert.deepEqual(first.m.run("locate", "5000001"), found(first.logs.q), "without previews, an unnamed session's first message");
  for (const [args, note] of [["resume park this", "an archived session's first message"], ["resume check the totals", "a sub-agent's first message"]]) {
    const { m, logs } = resumedByLabel(t, args, { started: true, database: "older" });
    assert.deepEqual(m.run("locate", "5000001"), found(logs.d), `${args}: ${note} isn't a label Codex resumes by: a prompt, its own log`);
  }
});

test("locate: when Codex's database can't be read, its index still names sessions, and a label only the database could hold can't be told", (t) => {
  const cases = [
    ["resume Payments review", { started: true }, null, "a name in the database: not the log begun as it started"],
    ["resume Reviewer notes", { started: true }, null, "a prompt, which can't be told from a label there: not the log begun as it started"],
    ["resume Checkout timeout fix", { fresh: ["a"] }, "a", "a name in the index: still that session's log"],
    ["resume Checkout timeout fix go on with the tests", { fresh: ["a"] }, null, "a name, then words: they could be another session's preview there"],
  ];
  for (const [args, options, want, note] of cases) {
    const { m, logs } = resumedByLabel(t, args, { ...options, database: "unreadable" });
    assert.deepEqual(m.run("locate", "5000001"), found(logs[want]), `${args}: ${note}`);
  }
});

test("locate: an id as Codex takes one, written any of its ways, is that session's; a name that only looks like one is a name", (t) => {
  const simple = ID.f.replaceAll("-", "");
  const cases = [
    [`resume {${ID.a}}`, "a", "in braces"],
    [`resume urn:uuid:${ID.b}`, "b", "after urn:uuid:"],
    [`resume ${simple.toUpperCase()}`, "f", "32 hex digits, in capitals"],
    ["resume checkout-timeout-fix-2", null, "16 or more letters and dashes: a name, and no session has it"],
  ];
  for (const [args, want, note] of cases) {
    const { m, logs } = resumedByLabel(t, args, { database: "none" });
    assert.deepEqual(m.run("locate", "5000001"), found(logs[want]), `${args}: ${note}`);
  }
  for (const name of ["checkout-timeout-fix-2", `ticket-${ID.b}`]) {
    const named = resumedByLabel(t, `resume ${name}`, { fresh: ["a"], database: "none" });
    named.m.write(".codex/session_index.jsonl", lines({ id: ID.a, thread_name: name, updated_at: "2026-12-01T11:00:00Z" }));
    assert.deepEqual(named.m.run("locate", "5000001"), found(named.logs.a), `${name}: a name that looks like an id, or has one in it, is that session's name`);
  }
});

test("locate: only the outermost Codex is asked, not a codex-named process under it begun near another session's log", (t) => {
  // A new Codex, run for 20 minutes in ~/shop through npm's node wrapper (not codex-named, so the
  // native codex under it is the outermost), whose own log isn't written yet. 10 s ago it started
  // a process with a codex name; another session's log began in the folder 10 s before that.
  const under = [
    ["codex-linux-sandbox", "/opt/homebrew/lib/node_modules/@openai/codex/vendor/x86_64-unknown-linux-musl/codex/codex-linux-sandbox --sandbox-policy-cwd . -- npm test", "its sandbox"],
    ["codex-code-mode-host", "/opt/homebrew/lib/node_modules/@openai/codex/vendor/aarch64-apple-darwin/codex/codex-code-mode-host", "its code-mode host"],
    ["codex", "codex exec summarise the diff", "a Codex one of its commands runs"],
  ];
  for (const own of [false, true]) {
    for (const [comm, args, note] of under) {
      const m = machine(t);
      const project = join(m.root, "shop");
      mkdirSync(project);
      writeFileSync(join(m.bin, "procs.json"), JSON.stringify([
        ...codexUnder(5000001, 5000003, "", { etime: "20:00", cwd: project }),
        { pid: 5000004, ppid: 5000003, tty: "ttys003", comm: "bash", args: "/bin/bash -lc npm test", etime: "00:11", cwd: project },
        { pid: 5000005, ppid: 5000004, tty: "ttys003", comm, args, etime: "00:10", cwd: project },
      ]));
      const day = ".codex/sessions/2026/12/18";
      m.write(`${day}/rollout-2026-12-18T10-19-40-${ID.g}.jsonl`, lines(sessionMeta(ID.g, project, iso(Date.now() - 20 * SECOND))));
      const log = own ? m.write(`${day}/rollout-2026-12-18T10-00-02-${ID.d}.jsonl`, lines(sessionMeta(ID.d, project, iso(Date.now() - 1198 * SECOND)))) : null;
      assert.deepEqual(m.run("locate", "5000001"), found(log), own ? `${note}: its own log, once written` : `${note}: none yet, not the log begun as that process started`);
    }
  }
});

test("locate: \"resume\" after other words, Codex's options or a prompt's, can't be told: none", (t) => {
  // Codex takes its options before a command (`codex [OPTIONS] <COMMAND> [ARGS]`,
  // codex-rs/cli/src/main.rs:124; its own tests parse `codex --profile work resume`, :3106), and
  // ps shows a prompt with the word "resume" in it the same way.
  const none = [
    ["-m o3 resume Checkout timeout fix", ["a"], "options, then a session's name"],
    ["--search resume Checkout timeout fix", ["a"], "a flag without a value (codex-rs/tui/src/cli.rs:91-92), then a name"],
    ["--profile work resume", [], "options, then Codex's picker"],
    ["-c model=o3 resume Review", ["b"], "options, then a name"],
    ["fix the resume flow", [], "a prompt with the word in it"],
  ];
  const got = none.map(([args, fresh, note]) => [args, note, resumedByLabel(t, args, { fresh, started: true, database: "none" }).m.run("locate", "5000001")]);
  assert.deepEqual(got, none.map(([args, , note]) => [args, note, found(null)]), "not the log begun as it started, nor the named session's");
  const prompt = resumedByLabel(t, "fix the resumed upload", { started: true, database: "none" });
  assert.deepEqual(prompt.m.run("locate", "5000001"), found(prompt.logs.d), "a word that only begins with it: a prompt, its own log");
  const id = resumedByLabel(t, `-m o3 resume ${ID.a}`, { database: "none" });
  assert.deepEqual(id.m.run("locate", "5000001"), found(id.logs.a), "options, then an id: that session's log");
});

test("locate: a Codex that has run for days, as ps writes it (dd-hh:mm:ss)", (t) => {
  const began = Date.now() - (2 * 86400 + 3 * 3600 + 4 * 60 + 5) * SECOND;
  const m = machine(t);
  const project = join(m.root, "shop");
  mkdirSync(project);
  writeFileSync(join(m.bin, "procs.json"), JSON.stringify(codexUnder(5000001, 5000003, "", { etime: "2-03:04:05", cwd: project })));
  const day = ".codex/sessions/2026/12/15";
  const log = m.write(`${day}/rollout-a-${ID.a}.jsonl`, lines(sessionMeta(ID.a, project, iso(began + 2 * SECOND))));
  m.write(`${day}/rollout-b-${ID.b}.jsonl`, lines(sessionMeta(ID.b, project, "yesterday")));
  assert.deepEqual(m.run("locate", "5000001"), { code: 0, out: log + "\n" }, "not one whose time can't be read");
});

test("locate: nothing, and exit 1, without a Codex under the process or before its log is written", (t) => {
  const m = machine(t);
  const project = join(m.root, "shop");
  mkdirSync(project);
  // An editor on a file named for Codex, opened when a Codex log in its folder began.
  writeFileSync(join(m.bin, "procs.json"), JSON.stringify([
    { pid: 5000001, ppid: 1, comm: "-zsh" }, { pid: 5000002, ppid: 5000001, comm: "vim", args: "vim codex.md", etime: "05:00", cwd: project },
    ...codexUnder(5000010, 5000012, `resume ${ID.a}`)]));
  m.write(`.codex/sessions/2026/12/17/rollout-${ID.b}.jsonl`, lines(sessionMeta(ID.b, project, iso(Date.now() - 300 * SECOND))));
  assert.deepEqual(m.run("locate", "5000001"), { code: 1, out: "" }, "no Codex there");
  assert.deepEqual(m.run("locate", "5000010"), { code: 1, out: "" }, "a resumed Codex whose log isn't there");
  assert.deepEqual(m.run("locate", "5009999"), { code: 1, out: "" }, "no such process");
  assert.deepEqual(m.run("locate"), { code: 1, out: "" }, "no process given");
});

test("models: each Codex's model and effort from its latest turn, the collaboration mode's effort when the turn has none", (t) => {
  // The second as Codex's older npm package ran it: bin/codex-<target>.
  const older = codexUnder(5000011, 5000013, `resume ${ID.b}`).map((p) => (p.pid === 5000013 ? { ...p, comm: "codex-aarch64-apple-darwin",
    args: `/opt/homebrew/lib/node_modules/@openai/codex/bin/codex-aarch64-apple-darwin resume ${ID.b}` } : p));
  const m = machine(t, [...codexUnder(5000001, 5000003, `resume ${ID.a}`), ...older, { pid: 5000021, ppid: 1, comm: "-zsh" }]);
  m.write(`.codex/sessions/2026/12/17/rollout-a-${ID.a}.jsonl`, lines(
    sessionMeta(ID.a, "/srv/shop", "2026-12-17T10:00:00.000Z"),
    turnContext("2026-12-17T10:00:01.000Z", "gpt-5.4", "low", "low"),
    turnContext("2026-12-17T10:05:00.000Z", "gpt-5.5", null, "high"),
  ) + '{"timestamp":"2026-12-17T10:06:00.000Z","type":"turn_context","payload":{"model":"gpt-5.5","eff');
  m.write(`.codex/sessions/2026/12/17/rollout-b-${ID.b}.jsonl`, lines(
    sessionMeta(ID.b, "/srv/api", "2026-12-17T11:00:00.000Z"),
    turnContext("2026-12-17T11:00:01.000Z", "gpt-5.5", "medium", "low"),
  ));
  assert.deepEqual(m.run("models", "5000001", "5000011", "5000021", "not-a-pid"), {
    code: 0,
    out: "5000001\tgpt-5.5\thigh\t2026-12-17T10:05:00.000Z\n5000011\tgpt-5.5\tmedium\t2026-12-17T11:00:01.000Z\n",
  }, "a half-written last line is skipped; the shell without Codex has no line");
});

test("models: a Codex whose log has no turn yet has no line", (t) => {
  const m = machine(t, codexUnder(5000001, 5000003, `resume ${ID.a}`));
  m.write(`.codex/sessions/2026/12/17/rollout-a-${ID.a}.jsonl`, lines(sessionMeta(ID.a, "/srv/shop", "2026-12-17T10:00:00.000Z")));
  assert.deepEqual(m.run("models", "5000001"), { code: 0, out: "" });
});

test("discover: every interactive Claude Code and outermost terminal Codex running, with its log, name and app", (t) => {
  const procs = [
    { pid: 1, ppid: 0, comm: "/sbin/launchd" },
    // Claude Code in tmux: its server, a pane's shell, then claude.
    { pid: 5000100, ppid: 1, comm: "tmux" },
    { pid: 5000101, ppid: 5000100, tty: "ttys001", comm: "-zsh" },
    { pid: 5000102, ppid: 5000101, tty: "ttys001", comm: "claude" },
    // Claude Code in VS Code's extension, under its helper process.
    { pid: 5000200, ppid: 1, comm: "/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin)" },
    { pid: 5000201, ppid: 5000200, comm: "claude" },
    // Codex in iTerm2, with a Codex it started under it; another Codex with no terminal.
    { pid: 5000300, ppid: 1, comm: "/Applications/iTerm.app/Contents/MacOS/iTerm2" },
    ...codexUnder(5000301, 5000303, `resume ${ID.a}`).map((p) => (p.ppid === 1 ? { ...p, ppid: 5000300 } : p)),
    { pid: 5000304, ppid: 5000303, tty: "ttys003", comm: "codex", args: "codex exec --json review" },
    { pid: 5000400, ppid: 1, tty: "??", comm: "codex", args: "codex app-server" },
    { pid: 5000401, ppid: 1, tty: "?", comm: "codex", args: "codex app-server" }, // Linux's "no terminal"
    // Claude Code in VS Code's extension over Remote-SSH: on the remote host it runs under
    // VS Code's server (node), started by sshd; it says it's the extension.
    { pid: 5000210, ppid: 1, comm: "sshd" },
    { pid: 5000211, ppid: 5000210, comm: "bash" },
    { pid: 5000212, ppid: 5000211, comm: "node" },
    { pid: 5000213, ppid: 5000212, comm: "claude" },
    // Claude Code in an attached GNU screen in iTerm2: the nearest app is the one it runs in.
    { pid: 5000500, ppid: 1, comm: "/Applications/iTerm.app/Contents/MacOS/iTerm2" },
    { pid: 5000501, ppid: 5000500, tty: "ttys005", comm: "-zsh" },
    { pid: 5000502, ppid: 5000501, tty: "ttys005", comm: "screen" },
    { pid: 5000503, ppid: 5000502, comm: "SCREEN" },
    { pid: 5000504, ppid: 5000503, tty: "ttys006", comm: "-zsh" },
    { pid: 5000505, ppid: 5000504, tty: "ttys006", comm: "claude" },
    // A Claude Code session that isn't a person's terminal.
    { pid: 5000600, ppid: 1, comm: "claude" },
  ];
  const m = machine(t, procs);
  // Claude Code's own records (~/.claude/sessions/<pid>.json, keys as it writes them).
  const record = (pid, sessionId, more) => JSON.stringify({ pid, sessionId, cwd: "/srv/shop", startedAt: 1797540000000, kind: "interactive", entrypoint: "cli", version: "2.1.0", status: "busy", ...more });
  m.write(".claude/sessions/5000102.json", record(5000102, "s-tmux", { name: "Fix checkout", status: "waiting" }));
  m.write(".claude/sessions/5000201.json", record(5000201, "s-code", { entrypoint: "claude-vscode", status: "idle" }));
  m.write(".claude/sessions/5000213.json", record(5000213, "s-remote", { entrypoint: "claude-vscode", status: "idle" }));
  m.write(".claude/sessions/5000505.json", record(5000505, "s-screen", {}));
  // agents.py lists only "interactive" records (the only kind on this host's; the other kinds' names unverified).
  m.write(".claude/sessions/5000600.json", record(5000600, "s-other", { kind: "background" }));
  m.write(".claude/sessions/5000999.json", record(5000999, "s-gone", {})); // not running any more
  m.write(".claude/sessions/5000998.json", "{\"pid\": 50009"); // being written
  const oldLog = m.write(".claude/projects/-srv-old/s-tmux.jsonl", "{}\n", Date.now() / 1000 - 600);
  const tmuxLog = m.write(".claude/projects/-srv-shop/s-tmux.jsonl", "{}\n");
  m.write(`.codex/sessions/2026/12/17/rollout-a-${ID.a}.jsonl`, lines(sessionMeta(ID.a, "/srv/api", "2026-12-17T10:00:00.000Z")));
  m.write(".codex/session_index.jsonl", lines({ id: ID.a, thread_name: "Speed up the API tests", updated_at: "2026-12-17T10:00:00Z" }));
  assert.notEqual(oldLog, tmuxLog);
  const { code, out } = m.run("discover");
  assert.equal(code, 0);
  // The window orders them itself (src/lib/elsewhere.js); agents.py lists them as the filesystem does.
  const byPid = (list) => [...list].sort((a, b) => a.pid - b.pid);
  assert.deepEqual(byPid(JSON.parse(out).sessions), [
    { agent: "claude", pid: 5000102, ancestors: [5000101, 5000100, 1], cwd: "/srv/shop", session: "s-tmux", log: tmuxLog, title: "Fix checkout", status: "waiting", app: "tmux" },
    { agent: "claude", pid: 5000201, ancestors: [5000200, 1], cwd: "/srv/shop", session: "s-code", log: null, title: null, status: "idle", app: "VS Code" },
    { agent: "claude", pid: 5000213, ancestors: [5000212, 5000211, 5000210, 1], cwd: "/srv/shop", session: "s-remote", log: null, title: null, status: "idle", app: "VS Code" },
    { agent: "codex", pid: 5000303, ancestors: [5000302, 5000301, 5000300, 1], cwd: "/srv/api", session: ID.a, log: join(m.home, `.codex/sessions/2026/12/17/rollout-a-${ID.a}.jsonl`), title: "Speed up the API tests", status: null, app: "iTerm" },
    { agent: "claude", pid: 5000505, ancestors: [5000504, 5000503, 5000502, 5000501, 5000500, 1], cwd: "/srv/shop", session: "s-screen", log: null, title: null, status: "busy", app: "screen" },
  ], "the newest copy of a log; not a session that ended, one of another kind, a record being written, the Codex another started, or one with no terminal");
});

test("discover: a Codex with no log yet is still found, in the folder it runs in", (t) => {
  const m = machine(t);
  const project = join(m.root, "shop");
  mkdirSync(project);
  writeFileSync(join(m.bin, "procs.json"), JSON.stringify([{ pid: 5000001, ppid: 1, tty: "pts/3", comm: "codex", args: "codex", cwd: project }]));
  assert.deepEqual(JSON.parse(m.run("discover").out), { sessions: [
    { agent: "codex", pid: 5000001, ancestors: [1], cwd: project, session: null, log: null, title: null, status: null, app: null },
  ] });
});

// Codex's state database: the threads table with the columns agents.py reads (named as in a
// real ~/.codex/state_5.sqlite), one row per [id, ...values]. A shorter row gets the columns'
// defaults for the rest, as Codex's migrations make them (preview '', history_mode 'legacy').
const THREADS = ["id", "rollout_path", "updated_at", "updated_at_ms", "recency_at_ms", "source", "cwd", "title", "name", "archived", "first_user_message", "model", "reasoning_effort",
  "preview", "history_mode"];
const DEFAULTS = { preview: "", history_mode: "legacy" };
// What an older Codex's table doesn't have: name (codex-rs/state/migrations/0041), history_mode
// (0040) and preview (0032). Its partial indexes came later still (0064).
const NEWER = ["name", "history_mode", "preview"];
// Codex's state database at `path` in `home`, as a running Codex leaves it: in WAL mode, as
// Codex opens it (codex-rs/state/src/sqlite/connection.rs), with its writes still in the -wal
// file, and with Codex's partial index (codex-rs/state/migrations/0064_thread_listing_indexes.sql,
// on this table's columns), which an SQLite before 3.8 can't read, as it can't read the real
// one. `indexed`: false leaves the partial index out, as before migration 0064. `older`: an
// older Codex's, without NEWER (or the partial index). Made with Node's SQLite (withSqlite
// first), whatever python3 the tests run. Its path.
function codexDatabase(home, path, rows, { older = false, indexed = !older } = {}) {
  const file = join(home, path);
  mkdirSync(dirname(file), { recursive: true });
  const making = join(mkdtempSync(join(dirname(home), "codex-db-")), "state.sqlite");
  const db = new DatabaseSync(making);
  db.exec("pragma journal_mode = wal; pragma wal_autocheckpoint = 0");
  const columns = THREADS.filter((c) => !(older && NEWER.includes(c)));
  db.exec(`create table threads (${columns.join(", ")})`);
  if (indexed) {
    db.exec(`create index idx_threads_interactive_recency_at_ms on threads(archived, recency_at_ms desc, id desc)
      where archived = 0 and source in ('cli', 'vscode')`);
  }
  const insert = db.prepare(`insert into threads values (${columns.map(() => "?").join(", ")})`);
  for (const row of rows) insert.run(...columns.map((c) => { const i = THREADS.indexOf(c); return i < row.length ? row[i] : DEFAULTS[c]; }));
  // Copied while it's open: closing it would move its writes into the file and remove the -wal.
  for (const end of ["", "-wal"]) copyFileSync(making + end, file + end);
  db.close();
  return file;
}

test("codex-tasks: Codex's own list, newest first, with the running ones live", async (t) => {
  if (!READS_CODEX_DATABASE) return t.skip("this python3's SQLite can't read Codex's database: the next test is what it does");
  if (!(await withSqlite(t))) return;
  const m = machine(t, codexUnder(5000001, 5000003, `resume ${ID.a}`));
  m.write(`.codex/sessions/2026/12/17/rollout-a-${ID.a}.jsonl`, lines(sessionMeta(ID.a, "/srv/api", "2026-12-17T10:00:00.000Z")));
  codexDatabase(m.home, ".codex/state_9.sqlite", [[ID.c, "/r/stale.jsonl", 900, 900000, 900000, "cli", "/srv/x", "From an older database", null, 0, "x", "m", null]]);
  codexDatabase(m.home, ".codex/state_10.sqlite", [
    [ID.a, "/r/a.jsonl", 300, 300000, 300500, "cli", "/srv/api", "Ignored title", "Speed up the API tests", 0, "make them fast", "gpt-5.5", "high"],
    [ID.b, "/r/b.jsonl", 100, null, null, "vscode", "/srv/shop", "Fix checkout", "  ", 0, "", "gpt-5.4", null],
    ["t-archived", "/r/x.jsonl", 400, 400000, 400000, "cli", "/srv/x", "Archived", null, 1, "", "m", null],
    ["t-guardian", "/r/g.jsonl", 500, 500000, 500000, '{"subagent":{"other":"guardian"}}', "/srv/api", "Guardian review", null, 0, "", "m", null],
  ]);
  const { code, out } = m.run("codex-tasks");
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(out), { sessions: [
    { agent: "codex", session: ID.a, name: "Speed up the API tests", first: "make them fast", project: "/srv/api", last_ts: 300500, file: "/r/a.jsonl", model: "gpt-5.5", effort: "high",
      live: { pid: 5000003, ancestors: [5000002, 5000001, 1] } },
    { agent: "codex", session: ID.b, name: "Fix checkout", first: null, project: "/srv/shop", last_ts: 100000, file: "/r/b.jsonl", model: "gpt-5.4", effort: null, live: null },
  ] }, "the newest database by its number; a blank name gives way to the title, an empty first message is none; not archived ones or Codex's helpers");
});

test("codex-tasks: without a database it can read, from Codex's session index and session files", (t) => {
  const m = machine(t);
  m.write(".codex/state_5.sqlite", "not a database"); // as an old SQLite finds Codex's
  const day = ".codex/sessions/2026/12/03";
  const at = (s) => Date.UTC(2026, 11, 3, 0, 0, s) / 1000;
  const named = m.write(`${day}/rollout-2026-12-03T00-00-00-${ID.a}.jsonl`, lines(sessionMeta(ID.a, "/srv/api", "2026-12-03T00:00:00.000Z")), at(10));
  m.write(`${day}/rollout-2026-12-03T00-00-01-${ID.b}.jsonl`, lines(sessionMeta(ID.b, "/srv/api", "2026-12-03T00:00:01.000Z", { subagent: "review" })), at(30));
  const unnamed = m.write(`${day}/rollout-2026-12-03T00-00-02-${ID.c}.jsonl`, lines(sessionMeta(ID.c, "/srv/shop", "2026-12-03T00:00:02.000Z")), at(20));
  m.write(`${day}/rollout-not-a-session.jsonl`, "{}\n");
  m.write(".codex/session_index.jsonl", lines(
    { id: ID.a, thread_name: "First name", updated_at: "2026-12-03T00:00:05.5Z" },
    { id: ID.a, thread_name: "Speed up the API tests", updated_at: "2030-01-02T00:00:00.123456789Z" },
    { id: ID.b, thread_name: "Review", updated_at: "2026-12-03T00:00:31Z" },
  ) + "not json\n");
  const { code, out } = m.run("codex-tasks");
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(out), { sessions: [
    { agent: "codex", session: ID.a, name: "Speed up the API tests", first: null, project: "/srv/api", last_ts: Date.UTC(2030, 0, 2), file: named, model: null, effort: null, live: null },
    { agent: "codex", session: ID.c, name: null, first: "Untitled task", project: "/srv/shop", last_ts: at(20) * 1000, file: unnamed, model: null, effort: null, live: null },
  ] }, "the latest name and its time; an unnamed one too; not Codex's helper or a file that isn't a session's");
});

test("codex-tasks: a home without Codex has none", (t) => {
  const m = machine(t);
  assert.deepEqual(m.run("codex-tasks"), { code: 0, out: '{"sessions": []}\n' });
});

// codex debug models: Codex's model list (keys as Codex 0.178 prints them).
const CODEX = (output) => `#!/bin/sh
[ "$1 $2" = "debug models" ] || exit 2
cat <<'EOF'
${output}
EOF
`;
const model = (slug, more = {}) => ({
  slug, display_name: slug.toUpperCase(), description: "x", default_reasoning_level: "medium", visibility: "list", priority: 1,
  supported_reasoning_levels: [{ effort: "low", description: "Fast" }, { effort: "medium", description: "Balanced" }, { effort: "high", description: "Deep" }], ...more,
});

test("codex-models: the models Codex lists, with their efforts, and the one its config chooses", (t) => {
  const m = machine(t);
  const codex = join(m.bin, "codex");
  writeFileSync(codex, CODEX(JSON.stringify({ models: [
    model("gpt-5.5"),
    model("gpt-5.4-mini", { display_name: "GPT-5.4 mini", supported_reasoning_levels: [{ effort: "low", description: "Fast" }], default_reasoning_level: "low" }),
    model("codex-auto-review", { visibility: "hide" }),
  ] })));
  chmodSync(codex, 0o755);
  m.write(".codex/config.toml", '# mine\nmodel_reasoning_effort = "high"\nmodel = "gpt-5.4-mini"\n\n[profiles.fast]\nmodel = "gpt-5.5"\n');
  assert.deepEqual(JSON.parse(m.run("codex-models", codex).out), {
    models: [
      { slug: "gpt-5.5", name: "GPT-5.5", efforts: ["low", "medium", "high"], effort: "medium" },
      { slug: "gpt-5.4-mini", name: "GPT-5.4 mini", efforts: ["low"], effort: "low" },
    ],
    default: "gpt-5.4-mini",
  }, "not hidden ones; the top-level model, not a profile's");
});

test("codex-models: a Codex that won't list them, or none, gives no models; a config without a model, no default", (t) => {
  const m = machine(t);
  const codex = join(m.bin, "codex");
  writeFileSync(codex, "#!/bin/sh\necho 'error: unknown command debug' >&2\nexit 2\n");
  chmodSync(codex, 0o755);
  m.write(".codex/config.toml", '[profiles.fast]\nmodel = "gpt-5.5"\n');
  assert.deepEqual(JSON.parse(m.run("codex-models", codex).out), { models: [], default: null });
  writeFileSync(codex, CODEX("not json"));
  assert.deepEqual(JSON.parse(m.run("codex-models", codex).out), { models: [], default: null });
  assert.deepEqual(JSON.parse(m.run("codex-models", join(m.bin, "no-codex")).out), { models: [], default: null });
  assert.deepEqual(JSON.parse(m.run("codex-models").out), { models: [], default: null });
});
