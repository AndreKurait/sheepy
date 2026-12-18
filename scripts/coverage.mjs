// How much of the code the tests run, by line, and the floor CI holds each
// part to. `npm run coverage` runs the screen tests with vitest's coverage
// (coverage/ui), then this: the logic tests with Node's own V8 coverage, and
// with coverage.py for the helper's Python they start, then the report.
//   - The window (src/): a line counts as tested when either suite ran it.
//   - The helper (every .py file under src-tauri/src), run by the logic
//     tests. Measured when `python3 -m coverage` is there, which CI requires.
// It also fails, naming file:line, on a coverage-ignore comment in either
// part, and on a Python file coverage.py didn't report.
// The Rust side is measured in CI's rust job: cargo llvm-cov, then
// scripts/rust-coverage.mjs, held to FLOORS.rust here.
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import astV8ToIstanbul from "ast-v8-to-istanbul";
import { parseAstAsync } from "vitest/node";

/** The least share of lines the tests must run, in percent, for each part. */
export const FLOORS = { window: 90, helper: 90, rust: 90 };

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SRC = join(ROOT, "src") + "/";
/** The helper's Python. */
const PY_SRC = join(ROOT, "src-tauri/src");
const OUT = join(ROOT, "coverage");

/** The window's coverage-ignore comments: the hints ast-v8-to-istanbul honors (its src/ignore-hints.ts). */
const WINDOW_IGNORE = /(?:istanbul|[cv]8|node:coverage)\s+ignore\b/;
/** coverage.py's: its default exclusion pragma (DEFAULT_EXCLUDE in coverage/config.py). */
const PYTHON_IGNORE = /#\s*(?:pragma|PRAGMA)[:\s]?\s*(?:no|NO)\s*(?:cover|COVER)/;
const IGNORED = "a coverage-ignore comment leaves code out of the measurement";
const UNREPORTED = "coverage.py didn't measure this file (it skips names with characters such as . + # in them), so it can't be counted; rename it";

/**
 * The lines of one file's Istanbul coverage that hold a statement, each
 * with how often its most-run statement ran: Map(line → count).
 */
export function linesOf({ statementMap, s }) {
  const lines = new Map();
  for (const [id, { start }] of Object.entries(statementMap)) {
    lines.set(start.line, Math.max(lines.get(start.line) ?? 0, s[id] ?? 0));
  }
  return lines;
}

/** Adds one Istanbul coverage map ({ file: coverage }) into `into` (Map(file → lines)). */
export function addCoverage(into, coverage) {
  for (const [file, data] of Object.entries(coverage)) {
    const lines = into.get(file) ?? new Map();
    for (const [line, count] of linesOf(data)) lines.set(line, Math.max(lines.get(line) ?? 0, count));
    into.set(file, lines);
  }
  return into;
}

/** Each file's { file, tested, total } lines, as coverage.py's JSON report counts them. */
export function pythonFiles(report) {
  return Object.entries(report.files).map(([file, { summary }]) => ({ file, tested: summary.covered_lines, total: summary.num_statements }));
}

/** The window's files as { file, tested, total } lines, from addCoverage's map. */
export function windowFiles(files) {
  return [...files].map(([file, lines]) => ({ file, tested: [...lines.values()].filter((count) => count > 0).length, total: lines.size }));
}

/** Rows (worst first, with each one's percent) and the total of { file, tested, total } counts. */
export function summary(counts) {
  const percent = (tested, total) => (total ? (100 * tested) / total : 100);
  const rows = counts.map((c) => ({ ...c, percent: percent(c.tested, c.total) }));
  rows.sort((a, b) => a.percent - b.percent || b.total - a.total);
  const tested = rows.reduce((n, r) => n + r.tested, 0);
  const total = rows.reduce((n, r) => n + r.total, 0);
  return { rows, tested, total, percent: percent(tested, total) };
}

/** The logic tests' V8 coverage (in `dir`) of the files under `src`, as Istanbul coverage maps. */
export async function logicCoverage(dir, src = SRC) {
  const maps = [];
  for (const name of readdirSync(dir)) {
    const { result } = JSON.parse(readFileSync(join(dir, name), "utf8"));
    for (const script of result) {
      if (!script.url.startsWith("file://")) continue;
      const file = fileURLToPath(script.url);
      if (!file.startsWith(src)) continue;
      const code = readFileSync(file, "utf8");
      // Node runs a .ts file by blanking its types, which keeps every offset,
      // so V8's ranges fit the TypeScript source parsed as TypeScript.
      const lang = /\.[cm]?ts$/.test(file) ? "ts" : "js";
      maps.push(await astV8ToIstanbul({ code, ast: parseAstAsync(code, { lang }), coverage: script }));
    }
  }
  return maps;
}

/** What a python3 the logic tests start needs to measure the files under `source` into `dir`, or null without coverage.py. */
export function pythonMeasuring(dir, source = PY_SRC) {
  if (spawnSync("python3", ["-m", "coverage", "--version"], { stdio: "ignore" }).status !== 0) return null;
  const site = join(dir, "site");
  mkdirSync(site, { recursive: true });
  writeFileSync(join(site, "sitecustomize.py"), "import coverage\ncoverage.process_startup()\n");
  const rc = join(dir, "coveragerc");
  // include_namespace_packages: also report files in folders without an
  // __init__.py, which coverage.py skips otherwise; at 0 when nothing ran them.
  writeFileSync(rc, `[run]\nparallel = True\ndata_file = ${join(dir, ".coverage")}\nsource = ${source}\nsigterm = True\n[report]\ninclude_namespace_packages = True\n`);
  return { rc, env: { PYTHONPATH: [site, process.env.PYTHONPATH].filter(Boolean).join(":"), COVERAGE_PROCESS_START: rc, PYTHONDONTWRITEBYTECODE: "1" } };
}

/** coverage.py's JSON report of what the logic tests' python3 ran. */
export function pythonReport({ rc }, dir) {
  const run = (...args) => {
    const done = spawnSync("python3", ["-m", "coverage", ...args, `--rcfile=${rc}`], { cwd: dir, stdio: "inherit" });
    if (done.status !== 0) throw new Error(`python3 -m coverage ${args[0]} failed`);
  };
  run("combine", "--quiet");
  run("json", "--quiet", "-o", join(dir, "coverage.json"));
  return JSON.parse(readFileSync(join(dir, "coverage.json"), "utf8"));
}

/** Every file under `dir`, as absolute paths. */
function filesUnder(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

/** "file:line: why" for each coverage-ignore comment in [{ file, text }]: Python's in .py files, the window's in the rest. */
export function coverageIgnores(sources) {
  return sources.flatMap(({ file, text }) => {
    const marker = file.endsWith(".py") ? PYTHON_IGNORE : WINDOW_IGNORE;
    return text.split("\n").flatMap((line, i) => (marker.test(line) ? [`${file}:${i + 1}: ${IGNORED}`] : []));
  });
}

/** "file: why" for each of the helper's Python `sources` (absolute) missing from coverage.py's report; paths relative to `root`. */
export function unreportedPython(report, sources, root = ROOT) {
  return sources.filter((file) => !(file in report.files)).map((file) => `${relative(root, file)}: ${UNREPORTED}`);
}

/** Prints a part's rows and total against its floor; true when it's at or above it. */
export function print(part, { rows, tested, total, percent }) {
  console.log(`\n${part}:`);
  for (const r of rows) console.log(`${r.percent.toFixed(1).padStart(6)}%  ${String(r.tested).padStart(5)}/${String(r.total).padEnd(5)} ${relative(ROOT, r.file)}`);
  console.log(`${part} lines tested: ${percent.toFixed(2)}% (${tested} of ${total}); the floor is ${FLOORS[part]}%.`);
  return percent >= FLOORS[part];
}

async function main() {
  const logic = join(OUT, "logic");
  const python = join(OUT, "python");
  rmSync(logic, { recursive: true, force: true });
  rmSync(python, { recursive: true, force: true });
  const measuring = pythonMeasuring(python);
  if (!measuring && process.env.CI) throw new Error("coverage.py is missing: CI measures the helper's Python with it");
  const tests = readdirSync(join(ROOT, "test")).filter((f) => f.endsWith(".test.js")).map((f) => join("test", f));
  const ran = spawnSync(process.execPath, ["--test", ...tests], { cwd: ROOT, stdio: "inherit", env: { ...process.env, NODE_V8_COVERAGE: logic, ...measuring?.env } });
  if (ran.status !== 0) throw new Error("the logic tests failed");

  const files = addCoverage(new Map(), JSON.parse(readFileSync(join(OUT, "ui/coverage-final.json"), "utf8")));
  for (const map of await logicCoverage(logic)) addCoverage(files, map);
  let ok = print("window", summary(windowFiles(files)));
  // Real paths, as coverage.py reports them.
  const pythonSources = filesUnder(realpathSync(PY_SRC)).filter((file) => file.endsWith(".py"));
  const problems = coverageIgnores([...filesUnder(SRC), ...pythonSources].map((file) => ({ file: relative(ROOT, file), text: readFileSync(file, "utf8") })));
  if (measuring) {
    const report = pythonReport(measuring, python);
    problems.push(...unreportedPython(report, pythonSources));
    ok = print("helper", summary(pythonFiles(report))) && ok;
  } else console.log("\nhelper: not measured here (no coverage.py: pip install coverage)");
  for (const problem of problems) console.error(problem);
  if (!ok || problems.length > 0) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
