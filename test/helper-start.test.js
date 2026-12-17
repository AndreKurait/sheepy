// The helper (src-tauri/src/sheepy_agent.py) when its agent won't get going:
// it says so in its state at once, with why, and ends, so Sheepy starts the
// session in a terminal straight away instead of waiting 20 s (issue #43).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HELPER = new URL("../src-tauri/src/sheepy_agent.py", import.meta.url).pathname;

// A Codex that answers initialize, then refuses the thread (or quits).
const CODEX = (thread) => `#!/usr/bin/env python3
import json, sys
for line in sys.stdin:
    m = json.loads(line)
    if "id" not in m:
        continue
    if m.get("method") == "initialize":
        print(json.dumps({"jsonrpc": "2.0", "id": m["id"], "result": {}}), flush=True)
    elif m.get("method", "").startswith("thread/"):
        ${thread}
`;

// Runs the helper until its state says exited (or 8 s): the state, how long
// it took, and whether the helper itself ended.
async function start(agent, script, extra = []) {
  const dir = mkdtempSync(join(tmpdir(), "sheepy-start-"));
  const program = join(dir, agent);
  writeFileSync(program, script);
  chmodSync(program, 0o755);
  const began = Date.now();
  const p = spawn("python3", [HELPER, join(dir, "agent"), agent, dir, program, ...extra], { stdio: "ignore", env: { ...process.env, SHEEPY_SHELL_ENV: "0" } });
  let ended = false;
  p.on("exit", () => { ended = true; });
  const file = join(dir, "agent", "state");
  let state = null;
  while (Date.now() - began < 8000) {
    try { state = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null; } catch { state = null; }
    if (state?.state === "exited") break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const ms = Date.now() - began;
  for (let i = 0; i < 60 && !ended; i++) await new Promise((r) => setTimeout(r, 50));
  if (!ended) p.kill();
  return { state, ms, ended };
}

test("Codex refusing to resume the thread: exited at once, with its reason", async () => {
  const { state, ms, ended } = await start("codex", CODEX(`print(json.dumps({"jsonrpc": "2.0", "id": m["id"], "error": {"message": "no rollout found for thread old-thread"}}), flush=True)`), ["--resume", "old-thread"]);
  assert.equal(state?.state, "exited");
  assert.equal(state.error, "no rollout found for thread old-thread");
  assert.ok(ms < 4000, `took ${ms} ms`);
  assert.ok(ended, "the helper ends too, not left waiting for a message");
});

test("Codex quitting as it starts: exited at once, its last words the reason", async () => {
  const { state, ms, ended } = await start("codex", `#!/bin/sh\necho "codex: unknown subcommand app-server" >&2\nexit 2\n`);
  assert.equal(state?.state, "exited");
  assert.equal(state.error, "codex: unknown subcommand app-server");
  assert.ok(ms < 4000, `took ${ms} ms`);
  assert.ok(ended);
});

test("Claude Code quitting as it starts, silently: exited at once, with its exit code", async () => {
  const { state, ms, ended } = await start("claude", `#!/bin/sh\nexit 3\n`, ["--resume", "0412402d-2239-43de-b2a4-2e360538da88"]);
  assert.equal(state?.state, "exited");
  assert.match(state.error, /exit code 3/);
  assert.ok(ms < 4000, `took ${ms} ms`);
  assert.ok(ended);
});

test("a program that isn't there: exited, saying so", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sheepy-start-"));
  const p = spawn("python3", [HELPER, join(dir, "agent"), "codex", dir, join(dir, "no-such-codex")], { stdio: "ignore", env: { ...process.env, SHEEPY_SHELL_ENV: "0" } });
  await new Promise((r) => p.on("exit", r));
  const state = JSON.parse(readFileSync(join(dir, "agent", "state"), "utf8"));
  assert.equal(state.state, "exited");
  assert.match(state.error, /isn't installed there/);
});

test("a Codex that got going and quit later isn't called a failed start", async () => {
  const { state } = await start("codex", CODEX(`print(json.dumps({"jsonrpc": "2.0", "id": m["id"], "result": {"thread": {"id": "t1", "path": "/tmp/r.jsonl"}, "model": "gpt"}}), flush=True)
        sys.exit(0)`));
  assert.equal(state?.state, "exited");
  assert.equal(state.error, undefined);
  assert.equal(state.session, "t1");
});

// Its input closed at once: the helper's first message can find it gone
// (a broken pipe), and its last words are still the reason.
for (const agent of ["claude", "codex"]) {
  test(`${agent === "claude" ? "Claude Code" : "Codex"} gone before its first message: its last words, not a broken pipe`, async () => {
    const { state, ms, ended } = await start(agent, `#!/bin/sh\nexec 0<&-\necho "${agent}: not signed in" >&2\nexit 2\n`);
    assert.equal(state?.state, "exited");
    assert.equal(state.error, `${agent}: not signed in`);
    assert.ok(ms < 4000, `took ${ms} ms`);
    assert.ok(ended);
  });
}
