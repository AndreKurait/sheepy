// The checks run on every pull request and before every release: the
// workflows are read as text (no YAML parser needed for these lines).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const ci = read(".github/workflows/ci.yml");
const release = read(".github/workflows/release.yml");
const scripts = JSON.parse(read("package.json")).scripts;

/** A job's lines: from "  name:" to the next job (two-space indent) or the end. */
function job(yaml, name) {
  const lines = yaml.split("\n");
  const at = lines.findIndex((l) => l === `  ${name}:`);
  assert.ok(at >= 0, `no job ${name}`);
  const end = lines.findIndex((l, i) => i > at && /^ {2}\S/.test(l));
  return lines.slice(at, end < 0 ? undefined : end).join("\n");
}

test("CI runs on every pull request, every push to main, and when a release calls it", () => {
  const on = ci.slice(ci.indexOf("\non:"), ci.indexOf("\npermissions:"));
  assert.match(on, /^ {2}pull_request:/m);
  assert.match(on, /^ {2}push:\n {4}branches: \[main\]/m);
  assert.match(on, /^ {2}workflow_call:/m);
  // A release's run isn't cancelled by the push's (or the other way).
  assert.match(ci, /group: ci-\$\{\{ github\.workflow \}\}-\$\{\{ github\.ref \}\}/);
});

test("CI runs every suite: types, logic, window, the build; Rust format, lint, tests", () => {
  const window = job(ci, "window");
  for (const step of ["npm ci", "npm run typecheck", "npm run test:logic", "npm run test:ui", "npm run build"]) assert.ok(window.includes(`run: ${step}`), step);
  const rust = job(ci, "rust");
  for (const step of ["cargo fmt --check", "cargo clippy --all-targets --locked -- -D warnings", "cargo test --locked"]) assert.ok(rust.includes(`run: ${step}`), step);
  // `npm run check` (before every commit) runs the same.
  assert.equal(scripts.test, `${scripts["test:logic"]} && ${scripts["test:ui"]}`);
  for (const part of ["npm run typecheck", "npm test", "cargo fmt --check", "cargo clippy --all-targets --locked -- -D warnings", "cargo test --locked"]) assert.ok(scripts.check.includes(part), part);
});

test("a release builds nothing unless the checks passed on its commit", () => {
  const checks = job(release, "checks");
  assert.match(checks, /uses: \.\/\.github\/workflows\/ci\.yml/);
  assert.match(checks, /needs: version/);
  const app = job(release, "app");
  assert.match(app, /needs: \[version, checks\]/);
});
