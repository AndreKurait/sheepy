import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

test("a resumed Claude session can find its transcript without PID metadata", () => {
  const result = execFileSync("python3", ["-c", `
import json, os, runpy, tempfile
from pathlib import Path

agents = runpy.run_path('src-tauri/src/agents.py')
scope = agents['discover'].__globals__
with tempfile.TemporaryDirectory() as home:
    os.environ['HOME'] = home
    session = '9b14ab8e-0409-468c-a092-eaf22cb9938e'
    log = Path(home) / '.claude' / 'projects' / '-tmp-project' / (session + '.jsonl')
    log.parent.mkdir(parents=True)
    log.touch()
    scope.update(
        processes=lambda: {10: (1, '?', 'herdr-core'), 11: (10, 'pts/1', 'claude'),
                           12: (11, 'pts/1', 'claude'), 13: (10, 'pts/2', 'claude')},
        run=lambda *args: '' if args[-1] == '13' else '/bin/claude --resume ' + session,
        cwd_of=lambda pid: '/tmp/project',
        tree=lambda pid: [11, 12],
    )
    found = agents['discover']()
    print(json.dumps([[(s['pid'], s['session'], s['app']) for s in found],
                      agents['locate_transcript'](11) == str(log)]))
`], { encoding: "utf8" });
  assert.deepEqual(JSON.parse(result), [
    [[12, "9b14ab8e-0409-468c-a092-eaf22cb9938e", "herdr"]], true,
  ]);
});
