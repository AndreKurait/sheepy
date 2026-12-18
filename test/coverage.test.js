// scripts/coverage.mjs: how lines count as tested, and how the suites add up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FLOORS, linesOf, addCoverage, windowFiles, pythonFiles, summary, logicCoverage, coverageIgnores, unreportedPython, pythonMeasuring, pythonReport } from "../scripts/coverage.mjs";

// Istanbul's coverage of one file: statements at lines, and how often each ran.
const file = (statements) => ({
  statementMap: Object.fromEntries(statements.map(([line], i) => [i, { start: { line, column: 0 }, end: { line, column: 1 } }])),
  s: Object.fromEntries(statements.map(([, count], i) => [i, count])),
});

test("every part is held to at least 90% of its lines: the window, the helper's Python and the Rust side", () => {
  assert.deepEqual(FLOORS, { window: 90, helper: 90, rust: 90 });
});

test("a line is tested when any statement on it ran", () => {
  assert.deepEqual([...linesOf(file([[1, 0], [1, 3], [2, 0], [4, 1]]))], [[1, 3], [2, 0], [4, 1]]);
});

test("a line either suite ran is tested, and a line only one suite has still counts", () => {
  const files = new Map();
  addCoverage(files, { "/r/src/a.js": file([[1, 1], [2, 0], [3, 0]]) });
  addCoverage(files, { "/r/src/a.js": file([[2, 5], [3, 0], [9, 0]]), "/r/src/b.js": file([[1, 0]]) });
  assert.deepEqual(windowFiles(files), [{ file: "/r/src/a.js", tested: 2, total: 4 }, { file: "/r/src/b.js", tested: 0, total: 1 }]);
});

test("coverage.py's report gives each file's lines run and lines it could run", () => {
  const report = { files: { "/r/src-tauri/src/agents.py": { summary: { covered_lines: 30, num_statements: 40 } } } };
  assert.deepEqual(pythonFiles(report), [{ file: "/r/src-tauri/src/agents.py", tested: 30, total: 40 }]);
});

test("the summary puts the least tested first and totals by line, not by file", () => {
  const { rows, tested, total, percent } = summary([
    { file: "big", tested: 90, total: 100 },
    { file: "small", tested: 0, total: 10 },
    { file: "empty", tested: 0, total: 0 },
  ]);
  assert.deepEqual(rows.map((r) => [r.file, r.percent]), [["small", 0], ["big", 90], ["empty", 100]]);
  assert.equal(tested, 90);
  assert.equal(total, 110);
  assert.equal(percent.toFixed(2), "81.82");
});

test("a logic test's .ts file from src/ is counted by the lines Node ran, not a parse error", async (t) => {
  // Node runs .ts files by stripping their types; the report reads them as TypeScript.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sheepy-coverage-ts-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const src = join(root, "src");
  mkdirSync(src);
  const core = join(src, "core.ts");
  writeFileSync(core, [
    "export interface Box { size: number }", //          1
    "export function size(name: string): number {", //   2
    "  const box = { size: name.length } as Box;", //    3
    "  return box.size;", //                              4
    "}", //                                               5
    "export function unused<T>(xs: T[]): T {", //         6
    "  return xs[0];", //                                 7
    "}", //                                               8
  ].join("\n"));
  writeFileSync(join(root, "run.mjs"), 'import { size } from "./src/core.ts"; size("ab");\n');
  const v8 = join(root, "v8");
  const ran = spawnSync(process.execPath, [join(root, "run.mjs")], { env: { ...process.env, NODE_V8_COVERAGE: v8 } });
  assert.equal(ran.status, 0, String(ran.stderr));
  const files = new Map();
  for (const map of await logicCoverage(v8, `${src}/`)) addCoverage(files, map);
  assert.deepEqual(windowFiles(files), [{ file: core, tested: 2, total: 3 }]);
});

test("a coverage-ignore comment in the window or the helper's Python fails, naming its file and line", () => {
  const problems = coverageIgnores([
    { file: "src/a.js", text: "const a = 1;\n/* v8 ignore next */\nb();" },
    { file: "src/b.ts", text: "// c8 ignore start" },
    { file: "src/c.tsx", text: "x\ny\n/* istanbul ignore file */" },
    { file: "src/d.js", text: "/* node:coverage ignore next */" },
    { file: "src/ok.js", text: "// the v8 engine ignores nothing here; pragma: no cover is Python's" },
    { file: "src-tauri/src/x.py", text: "import os\ndef f():  # pragma: no cover\n    pass\n#PRAGMA NO COVER" },
    { file: "src-tauri/src/ok.py", text: "# v8 ignore next is the window's, not Python's" },
  ]);
  assert.deepEqual(problems, [
    "src/a.js:2: a coverage-ignore comment leaves code out of the measurement",
    "src/b.ts:1: a coverage-ignore comment leaves code out of the measurement",
    "src/c.tsx:3: a coverage-ignore comment leaves code out of the measurement",
    "src/d.js:1: a coverage-ignore comment leaves code out of the measurement",
    "src-tauri/src/x.py:2: a coverage-ignore comment leaves code out of the measurement",
    "src-tauri/src/x.py:4: a coverage-ignore comment leaves code out of the measurement",
  ]);
});

test("a Python file coverage.py didn't report fails, naming it", () => {
  const report = { files: { "/r/src-tauri/src/agents.py": { summary: { covered_lines: 1, num_statements: 1 } } } };
  assert.deepEqual(unreportedPython(report, ["/r/src-tauri/src/agents.py", "/r/src-tauri/src/a+b.py"], "/r"), [
    "src-tauri/src/a+b.py: coverage.py didn't measure this file (it skips names with characters such as . + # in them), so it can't be counted; rename it",
  ]);
});

const hasCoveragePy = spawnSync("python3", ["-m", "coverage", "--version"], { stdio: "ignore" }).status === 0;

test("a Python file in a folder without __init__.py, which nothing runs, counts as 0 of its statements", { skip: !hasCoveragePy && "needs coverage.py" }, (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sheepy-coverage-py-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, "src");
  mkdirSync(join(source, "tools"), { recursive: true });
  writeFileSync(join(source, "run.py"), "x = 1\n");
  writeFileSync(join(source, "tools", "fmt.py"), "a = 1\nb = 2\nc = 3\n");
  const out = join(root, "out");
  const measuring = pythonMeasuring(out, source);
  const ran = spawnSync("python3", [join(source, "run.py")], { env: { ...process.env, ...measuring.env } });
  assert.equal(ran.status, 0, String(ran.stderr));
  const files = pythonFiles(pythonReport(measuring, out)).sort((a, b) => a.file.localeCompare(b.file));
  assert.deepEqual(files, [
    { file: join(source, "run.py"), tested: 1, total: 1 },
    { file: join(source, "tools", "fmt.py"), tested: 0, total: 3 },
  ]);
});
