// The release workflow's shape: only main is released, the app built on a
// Mac image, and built again on another when that build doesn't succeed (a
// Mac runner that never came), published the same way both times.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// YAML as JSON, with what the machine has (Python's yaml, else Ruby's).
function load(name) {
  const file = new URL(`../.github/workflows/${name}`, import.meta.url).pathname;
  const tries = [
    ["python3", ["-c", "import json,sys,yaml;print(json.dumps(yaml.safe_load(open(sys.argv[1]))))", file]],
    ["ruby", ["-ryaml", "-rjson", "-e", "puts JSON.generate(YAML.safe_load(File.read(ARGV[0]), aliases: true))", file]],
  ];
  for (const [cmd, args] of tries) {
    try { return JSON.parse(execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })); } catch { /* the next */ }
  }
  throw new Error("no YAML reader here (python3 with yaml, or ruby)");
}

const release = load("release.yml");
const app = load("app.yml");

test("the app is built on macos-15, then again on macos-14 when that doesn't succeed", () => {
  const { app: first, "app-again": again } = release.jobs;
  assert.equal(first.uses, "./.github/workflows/app.yml");
  assert.equal(first.with.runner, "macos-15");
  assert.deepEqual(first.needs, ["version", "checks"]);
  assert.equal(again.uses, "./.github/workflows/app.yml");
  assert.equal(again.with.runner, "macos-14");
  assert.ok(again.needs.includes("app"), "after the first build");
  // Even when the first was cancelled or failed; never when the checks failed, or there's nothing to release.
  assert.match(again.if, /always\(\)/);
  assert.match(again.if, /needs\.app\.result != 'success'/);
  assert.match(again.if, /needs\.checks\.result == 'success'/);
  assert.match(again.if, /needs\.version\.outputs\.release == 'true'/);
  for (const job of [first, again]) {
    assert.deepEqual(Object.keys(job.with).sort(), ["previous", "runner", "tag", "version"]);
    assert.equal(job.with.tag, "${{ needs.version.outputs.tag }}");
  }
});

test("only the schedule and Run workflow start a release: a pushed tag doesn't", () => {
  // YAML 1.1 readers take the key "on" for true.
  const on = release.on ?? release.true;
  assert.deepEqual(Object.keys(on).sort(), ["schedule", "workflow_dispatch"]);
});

// The version step's script, run as GitHub would on `ref`, in a scratch
// repository whose `gh` has no release yet. Returns its exit code and output.
function versionStep(ref) {
  const dir = mkdtempSync(join(tmpdir(), "sheepy-release-"));
  try {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "gh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    mkdirSync(join(dir, "src-tauri"));
    writeFileSync(join(dir, "src-tauri", "tauri.conf.json"), JSON.stringify({ version: "0.3.0" }));
    const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "ignore", env: { PATH: process.env.PATH, HOME: dir } });
    git("init", "-q");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x");
    const output = join(dir, "out");
    writeFileSync(output, "");
    const script = release.jobs.version.steps.find((s) => s.id === "v").run;
    const env = { PATH: `${bin}:${process.env.PATH}`, HOME: dir, GITHUB_REF: ref, GITHUB_REPOSITORY: "o/r", GITHUB_OUTPUT: output };
    const r = spawnSync("bash", ["-c", script], { cwd: dir, env, encoding: "utf8" });
    return { status: r.status, log: r.stdout + r.stderr, outputs: readFileSync(output, "utf8") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a run started anywhere but main stops before it decides a version", () => {
  for (const ref of ["refs/heads/feature", "refs/tags/v9.9.9", "refs/pull/1/merge"]) {
    const r = versionStep(ref);
    assert.equal(r.status, 1, ref);
    assert.match(r.log, new RegExp(`Releases are built from main only, not ${ref}\\.`));
    assert.equal(r.outputs, "", `${ref}: no tag or version is handed on`);
  }
});

test("on main with no release yet, the configured version is released", () => {
  const r = versionStep("refs/heads/main");
  assert.equal(r.status, 0, r.log);
  assert.equal(r.outputs, "tag=v0.3.0\nversion=0.3.0\nrelease=true\nprevious=\n");
});

test("no job waits on macos-latest", () => {
  const runners = [...Object.values(release.jobs), ...Object.values(app.jobs)].map((j) => j["runs-on"]).filter(Boolean);
  assert.ok(!runners.includes("macos-latest"), runners.join(", "));
});

test("app.yml builds on the runner it's given, and publishes with the retrying script", () => {
  // YAML 1.1 readers take the key "on" for true.
  const on = app.on ?? app.true;
  assert.ok(on.workflow_call.inputs.runner.required);
  const build = app.jobs.build;
  assert.equal(build["runs-on"], "${{ inputs.runner }}");
  const steps = build.steps;
  const publish = steps.find((s) => s.name === "Publish");
  assert.match(publish.run, /scripts\/publish-release\.sh Sheepy-aarch64\.zip Sheepy-aarch64\.zip\.sha256/);
  assert.equal(publish.env.TAG, "${{ inputs.tag }}");
  assert.ok(!steps.some((s) => String(s.uses ?? "").includes("action-gh-release")), "one way to publish");
  // Nothing left from when it was release.yml's job.
  assert.ok(!JSON.stringify(app).includes("needs."), "a called workflow has no needs");
  assert.equal(app.permissions.contents, "write");
});
