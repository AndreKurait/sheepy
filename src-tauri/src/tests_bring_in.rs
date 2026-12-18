//! Bringing a session into Sheepy, end to end, on this computer and on a
//! machine: the Rust commands driven against herdr-core's stand-in with
//! terminals (`fake::Herdr::with_terminals`), Sheepy's real scripts and
//! helper, and stand-ins for Claude Code and Codex that speak their
//! protocols as the helper drives them (shapes from the recordings of
//! Claude Code 2.1.351 and Codex 0.178 in test/helper-signals.test.js).
//! Each failure is asserted as the person sees it: the error's words, what
//! herdr-core was asked, the helper's state, and how long it took (a bound).

use super::*;
use crate::hc::fake::{self, Herdr, Home};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// The conversations the stand-ins have: Claude Code's, and Codex's thread.
const SID: &str = "0412402d-2239-43de-b2a4-2e360538da88";
const TID: &str = "01a23391-ddb5-7183-a25d-c6052d8c7d86";

/// What "at once" means here: well inside the 20 s Sheepy waits for a chat
/// to start, which is what each such test tells it from, even on a
/// computer under load (the suite on one CPU beside busy loops takes 4 to
/// 7 s for these).
const AT_ONCE: Duration = Duration::from_secs(10);

/// How long a test waits for something it then checks (a start noted, a
/// screen's words): only as long as it takes, so generous.
const WAIT: Duration = Duration::from_secs(15);

/// What a stand-in agent does, from the words in `~/agent-does` on its
/// machine: `quit` (it quits as it starts in Sheepy's chat, with its reason
/// on stderr), `ignore-term` (in a terminal, SIGTERM doesn't end it),
/// `uninstall-on-term` (in a terminal, SIGTERM ends it and its program is
/// gone, as when an update moved it). Without a conversation's log it can't
/// resume it, and says so as the agent does. Every start is noted in
/// `~/agent-runs` (its arguments).
const AGENT_COMMON: &str = r#"
import glob, json, os, signal, sys, time
args = sys.argv[1:]
home = os.environ["HOME"]
with open(os.path.join(home, "agent-runs"), "a") as f:
    f.write(json.dumps([os.path.basename(sys.argv[0])] + args) + "\n")
try:
    does = open(os.path.join(home, "agent-does")).read().split()
except OSError:
    does = []
def out(o):
    sys.stdout.write(json.dumps(o) + "\n")
    sys.stdout.flush()
def terminal(said):
    # In a terminal: its own screen, until it's ended.
    if "ignore-term" in does:
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
    if "uninstall-on-term" in does:
        def uninstalled(*_):
            os.remove(sys.argv[0])
            sys.exit(0)
        signal.signal(signal.SIGTERM, uninstalled)
    print(said, flush=True)
    while True:
        time.sleep(1)
"#;

/// Claude Code: `-p` with stream-json is Sheepy's chat (initialize answered
/// with its commands, then system/init, a reply and the result for each
/// message); without it, a terminal. `--resume <id>` needs the id's log in
/// ~/.claude/projects.
const CLAUDE: &str = r#"
sid = args[args.index("--resume") + 1] if "--resume" in args else None
if sid and not glob.glob(os.path.join(home, ".claude/projects/*/%s.jsonl" % sid)):
    sys.stderr.write("No conversation found with session ID: %s\n" % sid)
    sys.exit(1)
if "-p" not in args:
    terminal("Claude Code (stand-in)" + (" resumed %s" % sid if sid else ""))
if args[args.index("--output-format") + 1] == "text":
    print("Rate limits for the API")  # a title, asked for with the first message
    sys.exit(0)
if "quit" in does:
    sys.stderr.write("Invalid API key · Please run /login\n")
    sys.exit(1)
for line in sys.stdin:
    m = json.loads(line)
    if m.get("type") == "control_request":
        sub = m["request"].get("subtype")
        resp = {"commands": [], "pid": os.getpid()} if sub == "initialize" else {"mcpServers": []} if sub == "mcp_status" else {}
        out({"type": "control_response", "response": {"subtype": "success", "request_id": m["request_id"], "response": resp}})
    elif m.get("type") == "user":
        out({"type": "system", "subtype": "init", "session_id": sid, "model": "claude-sonnet", "permissionMode": "bypassPermissions"})
        out({"type": "assistant", "message": {"content": [{"type": "text", "text": "hi"}]}})
        out({"type": "result", "subtype": "success", "is_error": False})
"#;

/// Codex: `app-server` is Sheepy's chat (JSON-RPC: initialize,
/// thread/resume of a thread whose rollout is under ~/.codex/sessions,
/// else its "no rollout found" error); `resume <id>` or nothing, a terminal.
const CODEX: &str = r#"
def rollout(tid):
    hits = glob.glob(os.path.join(home, ".codex/sessions/*/*/*/rollout-*%s.jsonl" % tid))
    return hits[0] if hits else None
if args[:1] != ["app-server"]:
    tid = args[1] if args[:1] == ["resume"] and len(args) > 1 else None
    if tid and not rollout(tid):
        sys.stderr.write("Error: no rollout found for thread id %s\n" % tid)
        sys.exit(1)
    terminal("Codex (stand-in)" + (" resumed %s" % tid if tid else ""))
if "quit" in does:
    sys.stderr.write("Error: failed to load config: ~/.codex/config.toml: invalid type\n")
    sys.exit(1)
for line in sys.stdin:
    m = json.loads(line)
    if "id" not in m or "method" not in m:
        continue
    method, params = m["method"], m.get("params") or {}
    if method == "initialize":
        out({"id": m["id"], "result": {"userAgent": "codex/0.178.0", "codexHome": home + "/.codex", "platformFamily": "unix", "platformOs": "linux"}})
    elif method == "thread/resume":
        path = rollout(params.get("threadId"))
        if path:
            out({"id": m["id"], "result": {"thread": {"id": params["threadId"], "path": path, "name": None}, "model": "gpt-5", "reasoningEffort": "medium", "approvalPolicy": "on-request"}})
        else:
            out({"id": m["id"], "error": {"code": -32600, "message": "no rollout found for thread id %s" % params.get("threadId")}})
    elif method == "mcpServerStatus/list":
        out({"id": m["id"], "result": {"data": []}})
    else:
        out({"id": m["id"], "result": {}})
"#;

/// The python3 this test runs with: the stand-ins' own, by its full path,
/// so a `python3` a test puts first on a machine's PATH isn't theirs.
fn python3() -> PathBuf {
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .map(|d| d.join("python3"))
        .find(|p| p.is_file())
        .expect("python3 for the stand-in agents")
}

/// A machine (or this computer) with Claude Code and Codex in `home`'s
/// `bin`, a project folder `w`, Claude Code's log of SID and Codex's
/// rollout of TID.
fn agents_in(home: &Path) {
    std::fs::create_dir_all(home.join("bin")).unwrap();
    for (name, body) in [("claude", CLAUDE), ("codex", CODEX)] {
        fake::write_program(
            &home.join("bin").join(name),
            &format!("#!{} -I\n{AGENT_COMMON}{body}", python3().display()),
        );
    }
    std::fs::create_dir_all(home.join("w")).unwrap();
    let log = home.join(format!(".claude/projects/-w/{SID}.jsonl"));
    std::fs::create_dir_all(log.parent().unwrap()).unwrap();
    std::fs::write(
        &log,
        "{\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":\"Add rate limits\"}}\n",
    )
    .unwrap();
    let rollout = home.join(format!(
        ".codex/sessions/2026/12/01/rollout-2026-12-01T15-45-27-{TID}.jsonl"
    ));
    std::fs::create_dir_all(rollout.parent().unwrap()).unwrap();
    std::fs::write(
        &rollout,
        format!(
            "{{\"type\":\"session_meta\",\"payload\":{{\"id\":\"{TID}\",\"cwd\":\"{}\"}}}}\n",
            home.join("w").display()
        ),
    )
    .unwrap();
}

/// A session running outside Sheepy (a terminal app's): the agent at
/// `program` with `args`, in a machine's environment. Ended when dropped,
/// if nothing ended it.
struct Outside(std::process::Child);

impl Outside {
    fn start(home: &Path, program: &Path, args: &[&str]) -> Outside {
        // In `home`'s environment, which may be a machine's, not this thread's.
        let child = fake::command(program)
            .args(args)
            .current_dir(home.join("w"))
            .envs(fake::machine_env(home))
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let outside = Outside(child);
        // Started for real (its arguments noted) before a test ends it.
        let until = Instant::now() + WAIT;
        while !runs(home).iter().any(|r| r[1..] == *args) && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(5));
        }
        outside
    }

    fn pid(&self) -> u64 {
        self.0.id().into()
    }

    /// Whether it's still running (not ended, not waiting to be reaped).
    fn running(&mut self) -> bool {
        self.0.try_wait().unwrap().is_none()
    }
}

impl Drop for Outside {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// The agents started on a machine, each one's program and arguments.
fn runs(home: &Path) -> Vec<Vec<String>> {
    std::fs::read_to_string(home.join("agent-runs"))
        .unwrap_or_default()
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect()
}

/// The helper's key in a `run` that started one (its `sheepy.helper` label).
fn key_of(call: &[String]) -> String {
    call.iter()
        .find_map(|a| a.strip_prefix("sheepy.helper="))
        .expect("a helper's run")
        .to_string()
}

/// The `run` that starts Sheepy's helper for `agent` at `program`, resuming
/// `session` in `cwd`, on `machine`, as herdr-core is asked it.
fn helper_run(
    key: &str,
    machine: Option<&str>,
    cwd: &str,
    agent: &str,
    program: &str,
    session: &str,
) -> Vec<String> {
    let mut call: Vec<String> = ["run", "--bg", "--json", "--no-parent", "--cwd", cwd]
        .map(String::from)
        .to_vec();
    if let Some(m) = machine {
        call.extend(["--on".into(), m.into()]);
    }
    call.extend([
        "--label".into(),
        format!("sheepy.helper={key}"),
        "--label".into(),
        format!("sheepy.agent={agent}"),
        "--".into(),
    ]);
    call.extend(agentd::helper_argv(
        key,
        agent,
        program,
        Some(session),
        None,
        None,
        None,
    ));
    call
}

/// A helper's state on a machine, once it's written.
fn state_of(home: &Path, key: &str) -> Value {
    let text = std::fs::read_to_string(home.join(format!(".sheepy/agents/{key}/state")))
        .unwrap_or_else(|_| "null".into());
    serde_json::from_str(&text).unwrap()
}

/// The calls to herdr-core other than `get`s of `address` (how often a
/// wait looks at a terminal depends on how fast things go).
fn without_gets(calls: Vec<Vec<String>>, address: &str) -> Vec<Vec<String>> {
    calls
        .into_iter()
        .filter(|c| *c != ["get", address, "--json"])
        .collect()
}

/// Takes over the session of `outside` (`agent`, `session`, in `cwd`).
async fn take_over_of(
    machine: Option<&str>,
    outside: &Outside,
    agent: &str,
    session: &str,
    cwd: &Path,
) -> Result<String, String> {
    take_over_timed(
        &mut timing::Clock::new(),
        machine.map(String::from),
        outside.pid(),
        agent.into(),
        session.into(),
        cwd.to_str().unwrap().into(),
        Some("API work".into()),
    )
    .await
}

/// Waits (at most `WAIT`) for terminal `address`'s screen to say `text`.
async fn screen_says(herdr: &Herdr, address: &str, text: &str) -> String {
    let until = Instant::now() + WAIT;
    while !herdr.screen(address).contains(text) && Instant::now() < until {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    herdr.screen(address)
}

/// herdr-core's list of terminals, which Sheepy asks for before it starts a
/// conversation, to see whether it's open already.
const LS: [&str; 2] = ["ls", "--json"];

/// The `run`s herdr-core was asked: every start.
fn starts(herdr: &Herdr) -> Vec<Vec<String>> {
    herdr
        .calls()
        .into_iter()
        .filter(|c| c[0] == "run")
        .collect()
}

/// Whether process `pid` runs (not ended, not waiting to be reaped), as the
/// harness's `ps` sees the test's own processes.
fn alive(pid: u64) -> bool {
    let ps = fake::command("ps")
        .args(["-o", "stat=", "-p", &pid.to_string()])
        .output()
        .unwrap();
    let stat = String::from_utf8_lossy(&ps.stdout).trim().to_string();
    !stat.is_empty() && !stat.starts_with('Z')
}

/// What runs conversation `session` now, on `home`'s machine: the keys of
/// the helpers there whose state has it and whose process runs, and the
/// live terminals (all machines', from herdr-core's list) whose program in
/// front resumes it, helpers' aside. Two in all is two agents on it.
async fn agents_on(home: &Path, session: &str) -> (Vec<String>, Vec<String>) {
    let mut helpers = vec![];
    if let Ok(all) = std::fs::read_dir(home.join(".sheepy/agents")) {
        for e in all.flatten() {
            let state: Value = std::fs::read_to_string(e.path().join("state"))
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or(Value::Null);
            if state["session"] == session
                && state["state"] != "exited"
                && state["pid"].as_u64().is_some_and(alive)
            {
                helpers.push(e.file_name().to_string_lossy().into_owned());
            }
        }
    }
    let list = hc::run(&LS).await.unwrap();
    let list: Value = serde_json::from_str(list.stdout.trim()).unwrap();
    let terminals = list["terminals"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|t| t["labels"].get(agentd::KEY_LABEL).is_none())
        .filter(|t| {
            t["foreground"]["argv"]
                .as_array()
                .is_some_and(|a| a.iter().any(|x| x == session))
        })
        .map(|t| t["address"].as_str().unwrap().to_string())
        .collect();
    (helpers, terminals)
}

// ------------------------------------------------------------ taking over

#[tokio::test]
async fn a_claude_code_session_here_is_continued_in_sheepys_chat() {
    let home = Home::new();
    agents_in(&home);
    let herdr = Herdr::with_terminals("");
    let claude = home.join("bin/claude");
    let mut outside = Outside::start(&home, &claude, &["--resume", SID]);
    let began = Instant::now();
    let address = take_over_of(None, &outside, "claude", SID, &home.join("w")).await;
    let took = began.elapsed();
    assert_eq!(address.as_deref(), Ok("t1"));
    assert!(took < AT_ONCE, "took {took:?}");
    assert!(!outside.running(), "the outside session ended");
    let calls = without_gets(herdr.calls(), "t1");
    let key = key_of(&calls[1]);
    let w = home.join("w");
    assert_eq!(
        calls,
        [
            LS.map(String::from).to_vec(),
            helper_run(
                &key,
                None,
                w.to_str().unwrap(),
                "claude",
                claude.to_str().unwrap(),
                SID
            )
        ]
    );
    assert_eq!(agents_on(&home, SID).await, (vec![key.clone()], vec![]));
    let state = state_of(&home, &key);
    assert_eq!(
        (
            state["state"].as_str(),
            state["session"].as_str(),
            state["agent"].as_str()
        ),
        (Some("idle"), Some(SID), Some("claude"))
    );
    let chat = runs(&home)
        .into_iter()
        .find(|r| r.iter().any(|a| a == "stream-json"))
        .unwrap();
    assert_eq!(
        chat[1..6],
        [
            "-p",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json"
        ]
    );
}

#[tokio::test]
async fn a_codex_session_on_a_machine_is_continued_in_sheepys_chat() {
    let _home = Home::new();
    let herdr = Herdr::with_terminals("");
    let m = herdr.home();
    agents_in(&m);
    let codex = m.join("bin/codex");
    let mut outside = Outside::start(&m, &codex, &["resume", TID]);
    let began = Instant::now();
    let address = take_over_of(Some("vps"), &outside, "codex", TID, &m.join("w")).await;
    let took = began.elapsed();
    assert_eq!(address.as_deref(), Ok("vps/t1"));
    assert!(took < AT_ONCE, "took {took:?}");
    assert!(!outside.running());
    let calls = without_gets(herdr.calls(), "vps/t1");
    let run = calls.iter().find(|c| c[0] == "run").unwrap();
    let key = key_of(run);
    let w = m.join("w");
    assert_eq!(
        *run,
        helper_run(
            &key,
            Some("vps"),
            w.to_str().unwrap(),
            "codex",
            codex.to_str().unwrap(),
            TID
        )
    );
    assert!(
        calls
            .iter()
            .all(|c| c[0] == "run" || c[0] == "exec" || *c == LS),
        "only scripts run there, the list, and the one start: {calls:?}"
    );
    let state = state_of(&m, &key);
    assert_eq!(
        (state["state"].as_str(), state["session"].as_str()),
        (Some("idle"), Some(TID))
    );
}

/// The agent's program isn't on the machine's PATH, nor its login shell's
/// (it runs from a folder of its own): Sheepy can't start it, so the
/// session it would end is left running, and says so.
#[tokio::test]
async fn an_agent_sheepy_cant_find_is_left_running() {
    let home = Home::new();
    agents_in(&home);
    std::fs::create_dir_all(home.join("opt")).unwrap();
    std::fs::rename(home.join("bin/claude"), home.join("opt/claude")).unwrap();
    let herdr = Herdr::with_terminals("");
    let mut outside = Outside::start(&home, &home.join("opt/claude"), &["--resume", SID]);
    let began = Instant::now();
    let r = take_over_of(None, &outside, "claude", SID, &home.join("w")).await;
    assert_eq!(
        r,
        Err("Claude Code isn't installed on this computer (claude wasn't found), so it was left running there.".into())
    );
    assert!(began.elapsed() < AT_ONCE, "took {:?}", began.elapsed());
    assert!(outside.running(), "the session outside Sheepy goes on");
    assert_eq!(herdr.calls(), [LS], "nothing started");
}

/// The agent's program was found once (when Sheepy started, say) and has
/// moved since (an update through a version manager): Sheepy looks it up
/// again before it ends anything, so the session is left running, and the
/// reason is the program, not its folder.
#[tokio::test]
async fn a_program_that_moved_since_it_was_found_is_looked_up_again() {
    let home = Home::new();
    agents_in(&home);
    let herdr = Herdr::with_terminals("");
    let found = agent_argv(None, Agent::Claude).await;
    assert_eq!(found[0], home.join("bin/claude").to_str().unwrap());
    std::fs::create_dir_all(home.join("opt")).unwrap();
    std::fs::rename(home.join("bin/claude"), home.join("opt/claude")).unwrap();
    let mut outside = Outside::start(&home, &home.join("opt/claude"), &["--resume", SID]);
    let r = take_over_of(None, &outside, "claude", SID, &home.join("w")).await;
    assert_eq!(
        r,
        Err("Claude Code isn't installed on this computer (claude wasn't found), so it was left running there.".into())
    );
    assert!(outside.running(), "the session outside Sheepy goes on");
    assert_eq!(herdr.calls(), [LS], "nothing started");
}

/// The session's folder is gone (moved, deleted): Claude Code finds a
/// conversation only from its folder, so it can't be resumed here, and the
/// session outside is left running.
#[tokio::test]
async fn a_folder_thats_gone_leaves_the_session_running() {
    let _home = Home::new();
    let herdr = Herdr::with_terminals("");
    let m = herdr.home();
    agents_in(&m);
    let mut outside = Outside::start(&m, &m.join("bin/claude"), &["--resume", SID]);
    let gone = m.join("gone");
    let r = take_over_of(Some("vps"), &outside, "claude", SID, &gone).await;
    assert_eq!(
        r,
        Err(format!(
            "There's no folder {} on vps, so it was left running there.",
            gone.display()
        ))
    );
    assert!(outside.running());
    assert!(
        herdr.calls().iter().all(|c| c[0] == "exec" || *c == LS),
        "nothing started: {:?}",
        herdr.calls()
    );
}

/// A Claude Code that ignores SIGTERM (busy, or a wrapper that traps it):
/// after its 10 s, Sheepy says to quit it where it runs, and starts nothing.
#[tokio::test]
async fn a_session_that_ignores_sigterm_is_left_running_and_said() {
    let home = Home::new();
    agents_in(&home);
    std::fs::write(home.join("agent-does"), "ignore-term").unwrap();
    let herdr = Herdr::with_terminals("");
    let mut outside = Outside::start(&home, &home.join("bin/claude"), &["--resume", SID]);
    let began = Instant::now();
    let r = take_over_of(None, &outside, "claude", SID, &home.join("w")).await;
    let took = began.elapsed();
    assert_eq!(
        r,
        Err("it didn't stop: quit it where it runs, then try again".into())
    );
    assert!(
        (Duration::from_secs(9)..Duration::from_secs(30)).contains(&took),
        "its 10 s: {took:?}"
    );
    assert!(outside.running());
    assert_eq!(herdr.calls(), [LS]);
}

/// "Continue in Sheepy" twice at once (a double click, two windows): one
/// session in Sheepy, not two agents writing to the same conversation.
#[tokio::test]
async fn a_second_take_over_at_once_starts_no_second_session() {
    let home = Home::new();
    agents_in(&home);
    let herdr = Herdr::with_terminals("");
    let outside = Outside::start(&home, &home.join("bin/claude"), &["--resume", SID]);
    let w = home.join("w");
    let (a, b) = tokio::join!(
        take_over_of(None, &outside, "claude", SID, &w),
        take_over_of(None, &outside, "claude", SID, &w)
    );
    let mut got = [a, b];
    got.sort();
    assert_eq!(
        got,
        [
            Ok("t1".to_string()),
            Err("Sheepy is already continuing this conversation".to_string())
        ]
    );
    let runs: Vec<_> = herdr
        .calls()
        .into_iter()
        .filter(|c| c[0] == "run")
        .collect();
    assert_eq!(runs.len(), 1, "one start: {runs:?}");
}

/// A retry once the first take-over is done (its process is gone): the
/// conversation is open in Sheepy already, so nothing else starts.
#[tokio::test]
async fn a_retry_after_it_was_continued_starts_no_second_session() {
    let home = Home::new();
    agents_in(&home);
    let herdr = Herdr::with_terminals("");
    let outside = Outside::start(&home, &home.join("bin/claude"), &["--resume", SID]);
    let w = home.join("w");
    assert_eq!(
        take_over_of(None, &outside, "claude", SID, &w)
            .await
            .as_deref(),
        Ok("t1")
    );
    let again = take_over_of(None, &outside, "claude", SID, &w).await;
    assert_eq!(
        again,
        Err("It's open in Sheepy already (in t1), so it was left running there.".into()),
        "not resumed a second time"
    );
    let runs = starts(&herdr);
    assert_eq!(runs.len(), 1, "{runs:?}");
    let (helpers, terminals) = agents_on(&home, SID).await;
    assert_eq!((helpers, terminals), (vec![key_of(&runs[0])], vec![]));
}

/// A retry once the first take-over went on in a terminal (its chat
/// couldn't start): the conversation runs in that terminal, so the retry
/// starts nothing, and says where it is.
#[tokio::test]
async fn a_retry_after_it_went_on_in_a_terminal_starts_no_second_session() {
    let home = Home::new();
    agents_in(&home);
    fake::write_program(
        &home.join("bin/python3"),
        "#!/bin/sh\necho 'xcrun: error: invalid active developer path' >&2\nexit 1\n",
    );
    let herdr = Herdr::with_terminals("");
    let outside = Outside::start(&home, &home.join("bin/claude"), &["--resume", SID]);
    let w = home.join("w");
    let first = take_over_of(None, &outside, "claude", SID, &w).await;
    assert_eq!(first.as_deref(), Ok("t2"), "in a terminal");
    assert_eq!(
        screen_says(&herdr, "t2", "resumed").await,
        format!("Claude Code (stand-in) resumed {SID}\n")
    );
    // The chat could start now: it still mustn't.
    std::fs::remove_file(home.join("bin/python3")).unwrap();
    let again = take_over_of(None, &outside, "claude", SID, &w).await;
    assert_eq!(
        again,
        Err("It's open in Sheepy already (in t2), so it was left running there.".into())
    );
    assert_eq!(starts(&herdr).len(), 2, "the chat, then its terminal");
    assert_eq!(agents_on(&home, SID).await, (vec![], vec!["t2".into()]));
}

// ------------------------------------------------- a chat that can't start

/// python3 isn't on the machine: the chat's helper can't start, so the
/// conversation goes on in a terminal of its own, at once.
#[tokio::test]
async fn without_python3_on_the_machine_it_goes_on_in_a_terminal_at_once() {
    let _home = Home::new();
    let herdr = Herdr::with_terminals("");
    let m = herdr.home();
    agents_in(&m);
    herdr.terminal_path(m.join("bin").to_str().unwrap());
    let mut outside = Outside::start(&m, &m.join("bin/claude"), &["--resume", SID]);
    let began = Instant::now();
    let r = take_over_of(Some("vps"), &outside, "claude", SID, &m.join("w")).await;
    let took = began.elapsed();
    assert_eq!(r.as_deref(), Ok("vps/t1"));
    assert!(took < AT_ONCE, "took {took:?}");
    assert!(!outside.running());
    let starts: Vec<_> = herdr
        .calls()
        .into_iter()
        .filter(|c| c[0] == "run")
        .collect();
    assert_eq!(starts.len(), 2, "the chat, then a terminal: {starts:?}");
    let claude = m.join("bin/claude");
    let terminal = &starts[1];
    let tail = &terminal[terminal.iter().position(|a| a == "--").unwrap() + 1..];
    assert_eq!(
        [&tail[..2], &tail[tail.len() - 2..]].concat(),
        [
            claude.to_str().unwrap(),
            "--dangerously-skip-permissions",
            "--resume",
            SID
        ]
    );
    assert!(
        screen_says(&herdr, "vps/t1", "resumed")
            .await
            .contains(&format!("Claude Code (stand-in) resumed {SID}")),
        "the terminal has the conversation"
    );
}

/// A python3 that's there but can't run (macOS's own before its developer
/// tools are installed: it prints why and exits): the helper ends before it
/// writes anything, which Sheepy sees from its terminal, not 20 s later.
#[tokio::test]
async fn a_helper_that_ends_before_its_first_word_is_seen_at_once() {
    let home = Home::new();
    agents_in(&home);
    fake::write_program(
        &home.join("bin/python3"),
        "#!/bin/sh\necho 'xcrun: error: invalid active developer path (/Library/Developer/CommandLineTools)' >&2\nexit 1\n",
    );
    let herdr = Herdr::with_terminals("");
    let mut outside = Outside::start(&home, &home.join("bin/claude"), &["--resume", SID]);
    let began = Instant::now();
    let r = take_over_of(None, &outside, "claude", SID, &home.join("w")).await;
    let took = began.elapsed();
    assert_eq!(r.as_deref(), Ok("t2"), "in a terminal");
    assert!(took < AT_ONCE, "took {took:?}");
    assert!(!outside.running());
    let calls = herdr.calls();
    assert_eq!(calls.iter().filter(|c| c[0] == "run").count(), 2);
    assert!(
        calls.contains(&vec!["kill".to_string(), "t1".into()])
            && calls.contains(&vec!["rm".to_string(), "t1".into()]),
        "the helper's terminal is cleared: {calls:?}"
    );
}

/// The agent quits as it starts in the chat (a login that expired, a bad
/// config): its reason is in the helper's state at once, and the
/// conversation goes on in a terminal, where the agent's own screen says it.
#[tokio::test]
async fn an_agent_that_quits_as_the_chat_starts_goes_on_in_a_terminal_at_once() {
    for agent in ["claude", "codex"] {
        let _home = Home::new();
        let herdr = Herdr::with_terminals("");
        let m = herdr.home();
        agents_in(&m);
        std::fs::write(m.join("agent-does"), "quit").unwrap();
        let (session, args) = match agent {
            "claude" => (SID, ["--resume", SID]),
            _ => (TID, ["resume", TID]),
        };
        let outside = Outside::start(&m, &m.join("bin").join(agent), &args);
        let began = Instant::now();
        let r = take_over_of(Some("vps"), &outside, agent, session, &m.join("w")).await;
        let took = began.elapsed();
        assert_eq!(r.as_deref(), Ok("vps/t2"), "{agent}: in a terminal");
        assert!(took < AT_ONCE, "{agent} took {took:?}");
        let run = herdr.calls().into_iter().find(|c| c[0] == "run").unwrap();
        let state = state_of(&m, &key_of(&run));
        let why = match agent {
            "claude" => "Invalid API key · Please run /login",
            _ => "Error: failed to load config: ~/.codex/config.toml: invalid type",
        };
        assert_eq!(
            (state["state"].as_str(), state["error"].as_str()),
            (Some("exited"), Some(why)),
            "{agent}"
        );
    }
}

/// A conversation the agent can't resume (its log gone): the chat stops
/// with the agent's words at once, and the terminal it falls back to shows
/// the same words. The person sees the agent's own error, in a terminal.
#[tokio::test]
async fn a_conversation_the_agent_cant_resume_shows_its_words_at_once() {
    for agent in ["claude", "codex"] {
        let home = Home::new();
        agents_in(&home);
        let herdr = Herdr::with_terminals("");
        let (session, why) = match agent {
            "claude" => (
                "5d7a0c1e-0000-4000-8000-000000000000",
                "No conversation found with session ID: 5d7a0c1e-0000-4000-8000-000000000000",
            ),
            _ => (
                "01a2ffff-0000-7000-8000-000000000000",
                "no rollout found for thread id 01a2ffff-0000-7000-8000-000000000000",
            ),
        };
        // It ran before its log went: a process to take over.
        let outside = Outside::start(&home, &home.join("bin").join(agent), &[]);
        let began = Instant::now();
        let r = take_over_of(None, &outside, agent, session, &home.join("w")).await;
        let took = began.elapsed();
        assert_eq!(r.as_deref(), Ok("t2"), "{agent}");
        assert!(took < AT_ONCE, "{agent} took {took:?}");
        let run = herdr.calls().into_iter().find(|c| c[0] == "run").unwrap();
        let state = state_of(&home, &key_of(&run));
        assert_eq!(state["state"], "exited", "{agent}");
        assert!(
            state["error"].as_str().unwrap_or("").ends_with(why),
            "{agent}: {}",
            state["error"]
        );
        assert!(
            screen_says(&herdr, "t2", why).await.contains(why),
            "{agent}: the terminal says why"
        );
    }
}

// ------------------------------------------------------ a machine that drops

/// The machine can't be reached at all: nothing is ended, and the person
/// reads why.
#[tokio::test]
async fn a_machine_that_cant_be_reached_ends_nothing() {
    let _home = Home::new();
    let herdr = Herdr::with_terminals("");
    let m = herdr.home();
    agents_in(&m);
    let mut outside = Outside::start(&m, &m.join("bin/claude"), &["--resume", SID]);
    herdr.drop_at(0);
    let r = take_over_of(Some("vps"), &outside, "claude", SID, &m.join("w")).await;
    let err = r.unwrap_err();
    assert!(
        err.starts_with("cannot reach vps: ssh: connect to host vps port 22: Connection refused; check that `ssh vps` logs in"),
        "{err}"
    );
    assert!(outside.running());
    assert!(herdr.calls().iter().all(|c| c[0] == "exec" || *c == LS));
}

/// The machine drops once the session there was ended, before it starts in
/// Sheepy: the person is told it ended there, so they know where it is.
#[tokio::test]
async fn a_machine_that_drops_after_the_end_says_so() {
    let _home = Home::new();
    let herdr = Herdr::with_terminals("");
    let m = herdr.home();
    agents_in(&m);
    let mut outside = Outside::start(&m, &m.join("bin/claude"), &["--resume", SID]);
    herdr.drop_on("run", 0);
    let began = Instant::now();
    let r = take_over_of(Some("vps"), &outside, "claude", SID, &m.join("w")).await;
    assert!(began.elapsed() < AT_ONCE, "took {:?}", began.elapsed());
    assert!(!outside.running());
    assert_eq!(
        r,
        Err("It ended there, but couldn't start here. Cannot reach vps: ssh: connect to host vps port 22: Connection refused. The conversation is kept: resume it from Archived (⌘⇧F).".into())
    );
    assert_eq!(starts(&herdr).len(), 2, "the chat, then a terminal");
}

/// The agent's program goes as the session there ends (an update replaced
/// it): neither the chat nor a terminal can start it, and the person reads
/// that the program is missing, not its folder, in whole sentences.
#[tokio::test]
async fn a_program_gone_once_it_ended_there_is_said_to_be_missing() {
    let home = Home::new();
    agents_in(&home);
    std::fs::write(home.join("agent-does"), "uninstall-on-term").unwrap();
    let herdr = Herdr::with_terminals("");
    let claude = home.join("bin/claude");
    let mut outside = Outside::start(&home, &claude, &["--resume", SID]);
    let r = take_over_of(None, &outside, "claude", SID, &home.join("w")).await;
    assert!(!outside.running());
    assert!(!claude.exists(), "it went as it ended");
    assert_eq!(
        r,
        Err(format!(
            "It ended there, but couldn't start here. Claude Code isn't installed on this computer ({} wasn't found). The conversation is kept: resume it from Archived (⌘⇧F).",
            claude.display()
        ))
    );
    assert_eq!(starts(&herdr).len(), 2, "the chat, then a terminal");
    assert_eq!(agents_on(&home, SID).await, (vec![], vec![]));
}

/// The machine drops while the session there is being ended: it may have
/// ended or not, so the person reads that, and nothing starts.
#[tokio::test]
async fn a_machine_that_drops_while_it_ends_says_it_may_have_ended() {
    let _home = Home::new();
    let herdr = Herdr::with_terminals("");
    let m = herdr.home();
    agents_in(&m);
    let mut outside = Outside::start(&m, &m.join("bin/claude"), &["--resume", SID]);
    herdr.drop_on_argument(STOP);
    let r = take_over_of(Some("vps"), &outside, "claude", SID, &m.join("w")).await;
    assert_eq!(
        r,
        Err("Sheepy lost touch with vps while ending it, so it may have ended there or still be running: cannot reach vps: ssh: connect to host vps port 22: Connection refused; check that `ssh vps` logs in without a password prompt (keys or an agent)".into())
    );
    assert!(outside.running(), "the stand-in dropped before it ran");
    assert_eq!(starts(&herdr), Vec::<Vec<String>>::new(), "nothing started");
}

/// The machine is away for a moment (Wi-Fi roaming, a VPN reconnecting)
/// as the chat starts there: Sheepy keeps waiting for it rather than give
/// up and start the conversation again beside the chat that's running.
#[tokio::test]
async fn a_blip_as_the_chat_starts_is_waited_out() {
    let _home = Home::new();
    let herdr = Herdr::with_terminals("");
    let m = herdr.home();
    agents_in(&m);
    let outside = Outside::start(&m, &m.join("bin/claude"), &["--resume", SID]);
    // Away for the 5 calls after the chat's start: more than Sheepy used to
    // give up after, and the kill and rm it then sent.
    herdr.drop_on("run", 1);
    herdr.drop_for(5);
    let began = Instant::now();
    let r = take_over_of(Some("vps"), &outside, "claude", SID, &m.join("w")).await;
    let took = began.elapsed();
    assert_eq!(r.as_deref(), Ok("vps/t1"), "the chat");
    assert!(took < AT_ONCE, "took {took:?}");
    let runs = starts(&herdr);
    assert_eq!(runs.len(), 1, "one start: {runs:?}");
    assert_eq!(state_of(&m, &key_of(&runs[0]))["state"], "idle");
    assert_eq!(agents_on(&m, SID).await, (vec![key_of(&runs[0])], vec![]));
}

/// The machine drops as the chat starts there, and stays away: Sheepy waits
/// its 20 s, can't end the chat it started, so it starts nothing else and
/// says the chat may still run there (not "resume it from Archived"). Once
/// the machine is back, resuming the conversation is refused, as the chat
/// runs.
#[tokio::test]
async fn a_machine_that_drops_as_the_chat_starts_starts_nothing_else() {
    let _home = Home::new();
    let herdr = Herdr::with_terminals("");
    let m = herdr.home();
    agents_in(&m);
    let outside = Outside::start(&m, &m.join("bin/claude"), &["--resume", SID]);
    herdr.drop_on("run", 1);
    let began = Instant::now();
    let r = take_over_of(Some("vps"), &outside, "claude", SID, &m.join("w")).await;
    let took = began.elapsed();
    assert_eq!(
        r,
        Err("It ended there. Its chat may still be running on vps, as Sheepy couldn't end it (cannot reach vps: ssh: connect to host vps port 22: Connection refused): nothing else was started. Look for it in the sidebar before starting it again.".into())
    );
    assert!(
        (Duration::from_secs(19)..Duration::from_secs(40)).contains(&took),
        "its 20 s: {took:?}"
    );
    let runs = starts(&herdr);
    assert_eq!(runs.len(), 1, "the chat only: {runs:?}");
    let key = key_of(&runs[0]);
    herdr.reconnect();
    assert_eq!(agents_on(&m, SID).await, (vec![key], vec![]), "it runs");
    let again = resume_timed(
        &mut timing::Clock::new(),
        Some("vps".into()),
        m.join("w").to_str().unwrap().into(),
        SID.into(),
        None,
        Some("claude".into()),
    )
    .await;
    assert_eq!(
        again,
        Err("It's open in Sheepy already (in vps/t1).".into())
    );
    assert_eq!(starts(&herdr).len(), 1, "nothing else started");
}

// ------------------------------------------------------------ resuming

/// Reopening a session after a restart whose folder is gone: it says the
/// folder isn't there, not that the agent isn't installed.
#[tokio::test]
async fn a_resume_whose_folder_is_gone_says_so() {
    let home = Home::new();
    agents_in(&home);
    let _herdr = Herdr::with_terminals("");
    let gone = home.join("gone");
    let r = resume_timed(
        &mut timing::Clock::new(),
        None,
        gone.to_str().unwrap().into(),
        SID.into(),
        Some("API work".into()),
        Some("claude".into()),
    )
    .await;
    assert_eq!(
        r,
        Err(format!(
            "There's no folder {} on this computer (or Claude Code isn't installed there).",
            gone.display()
        ))
    );
}

// ---------------------------------- a terminal's agent, and restarts

/// A Claude Code in a terminal of Sheepy's, resuming SID, as Sheepy starts
/// one: its address and its program's pid.
async fn claude_in_a_terminal(home: &Path) -> (String, u64) {
    let claude = home.join("bin/claude");
    let w = home.join("w");
    let out = hc::run(&[
        "run",
        "--bg",
        "--json",
        "--no-parent",
        "--keep",
        "--cwd",
        w.to_str().unwrap(),
        "--",
        claude.to_str().unwrap(),
        "--resume",
        SID,
    ])
    .await
    .unwrap();
    let t: Value = serde_json::from_str(&out.stdout).unwrap();
    (
        t["address"].as_str().unwrap().into(),
        t["pid"].as_u64().unwrap(),
    )
}

/// "Back to Sheepy's chat" from a terminal: the agent there ends, its
/// terminal goes, and the conversation goes on in the chat, in its group.
#[tokio::test]
async fn an_agent_in_a_terminal_goes_on_in_the_chat() {
    let home = Home::new();
    agents_in(&home);
    let herdr = Herdr::with_terminals("");
    let (t, pid) = claude_in_a_terminal(&home).await;
    let w = home.join("w");
    let new = agent_from_terminal(
        t.clone(),
        pid,
        "claude".into(),
        SID.into(),
        w.to_str().unwrap().into(),
        Some("API work".into()),
        Some("Shop".into()),
    )
    .await;
    assert_eq!(new.as_deref(), Ok("t2"));
    let calls = herdr.calls();
    assert_eq!(
        calls[1],
        ["get", "t1", "--json"],
        "that it still runs {pid}"
    );
    // The terminal it was in goes, as closing it does: keep off (else a
    // shell takes the agent's place), killed, finished, removed.
    let rest: Vec<_> = calls[2..].iter().filter(|c| c[0] != "get").collect();
    assert_eq!(rest.len(), 4, "{rest:?}");
    assert_eq!(*rest[0], ["keep", "t1", "--off"]);
    assert_eq!(*rest[1], ["kill", "t1"]);
    assert_eq!(*rest[2], ["rm", "t1"]);
    let run = rest[3];
    for label in ["sheepy.group=Shop", "sheepy.title=API work"] {
        assert!(run.iter().any(|a| a == label), "{label}: {run:?}");
    }
    assert_eq!(state_of(&home, &key_of(run))["state"], "idle");
    // Gone, which herdr-core's rm refuses while anything runs there, the
    // shell --keep gives included: the agent there was stopped.
    let t1 = hc::run(&["get", "t1", "--json"]).await.unwrap();
    assert_eq!((t1.code, t1.stdout.as_str()), (3, ""));
    assert_eq!(agents_on(&home, SID).await, (vec![key_of(run)], vec![]));
}

/// "Back to Sheepy's chat" with a pid that isn't the terminal's agent any
/// more (the person quit it there and started it again): nothing is
/// stopped or started, and the agent there goes on.
#[tokio::test]
async fn an_agent_in_a_terminal_that_changed_is_left_as_it_is() {
    let home = Home::new();
    agents_in(&home);
    let herdr = Herdr::with_terminals("");
    let (t, pid) = claude_in_a_terminal(&home).await;
    let mut ended = fake::command("true").spawn().unwrap();
    ended.wait().unwrap();
    let stale = u64::from(ended.id());
    let new = agent_from_terminal(
        t.clone(),
        stale,
        "claude".into(),
        SID.into(),
        home.join("w").to_str().unwrap().into(),
        None,
        None,
    )
    .await;
    assert_eq!(
        new,
        Err(format!(
            "t1 doesn't run process {stale} any more, so nothing was moved: try again"
        ))
    );
    assert_eq!(herdr.calls()[1..], [["get", "t1", "--json"]]);
    assert!(alive(pid), "its agent goes on");
    assert_eq!(agents_on(&home, SID).await, (vec![], vec!["t1".into()]));
}

/// Its terminal can't be closed once the agent there stopped (the machine
/// dropped): nothing else is started, and the person is told to quit it
/// there. Then the same for a chat moved to a terminal and a chat
/// restarted: each one's terminal is confirmed gone before anything starts.
#[tokio::test]
async fn a_terminal_that_cant_be_closed_starts_nothing_else() {
    let _home = Home::new();
    let herdr = Herdr::with_terminals("");
    let m = herdr.home();
    agents_in(&m);
    let w = m.join("w");
    let out = hc::run(&[
        "run",
        "--bg",
        "--json",
        "--no-parent",
        "--keep",
        "--cwd",
        w.to_str().unwrap(),
        "--on",
        "vps",
        "--",
        m.join("bin/claude").to_str().unwrap(),
        "--resume",
        SID,
    ])
    .await
    .unwrap();
    let pid = serde_json::from_str::<Value>(&out.stdout).unwrap()["pid"]
        .as_u64()
        .unwrap();
    herdr.drop_on("rm", 0);
    herdr.drop_for(1);
    let new = agent_from_terminal(
        "vps/t1".into(),
        pid,
        "claude".into(),
        SID.into(),
        w.to_str().unwrap().into(),
        None,
        None,
    )
    .await;
    let unreachable = "cannot reach vps: ssh: connect to host vps port 22: Connection refused";
    assert_eq!(
        new,
        Err(format!(
            "Sheepy couldn't close vps/t1 ({unreachable}), so nothing else was started: quit it there, then try again"
        ))
    );
    assert_eq!(starts(&herdr).len(), 1, "only the terminal's own");

    herdr.reconnect();
    for moved in ["to a terminal", "restarted"] {
        let (chat, key) = start_helper(
            Some("vps"),
            w.to_str().unwrap(),
            None,
            Agent::Claude,
            SID,
            None,
            None,
        )
        .await
        .unwrap();
        ready(&mut timing::Clock::new(), Some("vps"), &key, &chat)
            .await
            .unwrap();
        let before = starts(&herdr).len();
        herdr.drop_on("rm", 0);
        herdr.drop_for(1);
        let new = match moved {
            "to a terminal" => {
                agent_to_terminal(
                    chat.clone(),
                    key,
                    "claude".into(),
                    SID.into(),
                    w.to_str().unwrap().into(),
                    None,
                    None,
                )
                .await
            }
            _ => {
                agent_restart(
                    chat.clone(),
                    key,
                    "claude".into(),
                    SID.into(),
                    w.to_str().unwrap().into(),
                    None,
                    None,
                )
                .await
            }
        };
        assert_eq!(
            new,
            Err(format!(
                "Sheepy couldn't close {chat} ({unreachable}), so nothing else was started: quit it there, then try again"
            )),
            "{moved}"
        );
        assert_eq!(starts(&herdr).len(), before, "{moved}: nothing started");
        herdr.reconnect();
    }
}

/// The chat can't start (the agent quits as it starts there): the
/// conversation goes on in a terminal again, in its group, rather than in
/// a chat that's already over.
#[tokio::test]
async fn an_agent_in_a_terminal_that_cant_go_on_in_the_chat_stays_in_a_terminal() {
    let home = Home::new();
    agents_in(&home);
    let herdr = Herdr::with_terminals("");
    let (t, pid) = claude_in_a_terminal(&home).await;
    std::fs::write(home.join("agent-does"), "quit").unwrap();
    let w = home.join("w");
    let began = Instant::now();
    let new = agent_from_terminal(
        t,
        pid,
        "claude".into(),
        SID.into(),
        w.to_str().unwrap().into(),
        Some("API work".into()),
        Some("Shop".into()),
    )
    .await;
    assert!(began.elapsed() < AT_ONCE, "took {:?}", began.elapsed());
    assert_eq!(
        new.as_deref(),
        Ok("t3"),
        "a terminal, not the chat that ended (t2)"
    );
    let calls = herdr.calls();
    assert!(calls.contains(&vec![
        "label".into(),
        "t3".into(),
        "sheepy.group=Shop".into()
    ]));
    assert!(
        screen_says(&herdr, "t3", "resumed")
            .await
            .contains(&format!("resumed {SID}")),
        "the conversation, in its agent's own screen"
    );
    assert_eq!(agents_on(&home, SID).await, (vec![], vec!["t3".into()]));
}

/// A helper restarted on a newer Sheepy's (after an update) whose agent
/// won't start in the chat now: the conversation goes on in a terminal.
#[tokio::test]
async fn a_helper_restarted_whose_chat_cant_start_goes_on_in_a_terminal() {
    let _home = Home::new();
    let herdr = Herdr::with_terminals("");
    let m = herdr.home();
    agents_in(&m);
    let w = m.join("w");
    let (old, key) = start_helper(
        Some("vps"),
        w.to_str().unwrap(),
        None,
        Agent::Claude,
        SID,
        None,
        None,
    )
    .await
    .unwrap();
    ready(&mut timing::Clock::new(), Some("vps"), &key, &old)
        .await
        .unwrap();
    std::fs::write(m.join("agent-does"), "quit").unwrap();
    let began = Instant::now();
    let new = agent_restart(
        old.clone(),
        key,
        "claude".into(),
        SID.into(),
        w.to_str().unwrap().into(),
        Some("API work".into()),
        None,
    )
    .await;
    assert!(began.elapsed() < AT_ONCE, "took {:?}", began.elapsed());
    assert_eq!(
        new.as_deref(),
        Ok("vps/t3"),
        "a terminal, not the chat that ended (vps/t2)"
    );
    assert!(
        screen_says(&herdr, "vps/t3", "resumed")
            .await
            .contains(&format!("resumed {SID}"))
    );
}
