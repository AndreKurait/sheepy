// scripts/coverage.mjs: how lines count as tested, and how the suites add up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FLOORS, linesOf, addCoverage, windowFiles, pythonFiles, summary } from "../scripts/coverage.mjs";

// Istanbul's coverage of one file: statements at lines, and how often each ran.
const file = (statements) => ({
  statementMap: Object.fromEntries(statements.map(([line], i) => [i, { start: { line, column: 0 }, end: { line, column: 1 } }])),
  s: Object.fromEntries(statements.map(([, count], i) => [i, count])),
});

test("every part is held to at least 80% of its lines: the window, the helper's Python and the Rust side", () => {
  assert.deepEqual(FLOORS, { window: 80, helper: 80, rust: 80 });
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
