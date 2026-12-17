// scripts/publish-release.sh against a stand-in for GitHub's gh: it retries
// when GitHub fails, and carries on with a release made on an earlier try.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = new URL("../scripts/publish-release.sh", import.meta.url).pathname;

// A gh that keeps its calls, fails the first FAILS "create" or "upload"
// calls (as GitHub's 500s do), and knows a release once one was created.
const GH = `#!/bin/sh
d=$(dirname "$0")
echo "$*" >> "$d/calls"
n=$(cat "$d/failed" 2>/dev/null || echo 0)
case "$1 $2" in
  "release view") [ -f "$d/made" ] && exit 0 || exit 1 ;;
  "release create"|"release upload")
    if [ "$n" -lt "\${FAILS:-0}" ]; then
      echo $((n + 1)) > "$d/failed"
      [ "$2" = create ] && [ -n "\${MAKES_ANYWAY:-}" ] && touch "$d/made"
      echo "HTTP 500: Internal Server Error" >&2; exit 1
    fi
    touch "$d/made"; exit 0 ;;
  "release edit") exit 0 ;;
esac
exit 3
`;

function publish(env = {}, files = ["app.zip", "app.zip.sha256"]) {
  const dir = mkdtempSync(join(tmpdir(), "sheepy-publish-"));
  writeFileSync(join(dir, "gh"), GH);
  chmodSync(join(dir, "gh"), 0o755);
  for (const f of ["app.zip", "app.zip.sha256", "notes.md"]) writeFileSync(join(dir, f), f);
  const r = spawnSync("sh", [SCRIPT, ...files], {
    cwd: dir, encoding: "utf8",
    env: { PATH: `${dir}:${process.env.PATH}`, TAG: "v0.2.8", SHA: "abc123", NOTES: "notes.md", WAIT: "0", ...env },
  });
  const calls = existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8").trim().split("\n") : [];
  return { code: r.status, out: r.stdout, err: r.stderr, calls };
}

test("releases at once when GitHub answers", () => {
  const r = publish();
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.calls, ["release view v0.2.8", "release create v0.2.8 app.zip app.zip.sha256 --target abc123 --title v0.2.8 --notes-file notes.md"]);
  assert.match(r.out, /released v0\.2\.8/);
});

test("GitHub failing a few times: tries again, and releases", () => {
  const r = publish({ FAILS: "3" });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.calls.filter((c) => c.startsWith("release create")).length, 4);
  assert.match(r.err, /try 3 of 6/);
});

test("a release made though GitHub said it failed: carried on, not made twice", () => {
  const r = publish({ FAILS: "1", MAKES_ANYWAY: "1" });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.calls.filter((c) => c.startsWith("release create")).length, 1);
  assert.ok(r.calls.includes("release upload v0.2.8 app.zip app.zip.sha256 --clobber"));
  assert.ok(r.calls.includes("release edit v0.2.8 --notes-file notes.md"));
  assert.match(r.out, /carried on/);
});

test("GitHub failing every time: gives up after its tries, saying so", () => {
  const r = publish({ FAILS: "99", TRIES: "3" });
  assert.equal(r.code, 1);
  assert.equal(r.calls.filter((c) => c.startsWith("release create")).length, 3);
  assert.match(r.err, /couldn't release v0\.2\.8 after 3 tries/);
});

test("nothing to release, or no notes: refused before asking GitHub", () => {
  for (const [env, files, why] of [[{}, [], /no files/], [{}, ["missing.zip"], /no such file: missing\.zip/], [{ NOTES: "gone.md" }, undefined, /no such notes file/], [{ TAG: "" }, undefined, /the tag/]]) {
    const r = publish(env, files);
    assert.notEqual(r.code, 0);
    assert.match(r.err, why);
    assert.deepEqual(r.calls, []);
  }
});
