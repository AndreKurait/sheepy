//! herdr-core, the program that keeps terminals (and the agents in them) alive
//! here and on other machines. Sheepy drives it through its CLI, as Herdr's
//! mods do: `ls`, `send`, `keys`, `interrupt`, `exec --on <machine>`, `events`.

use base64::Engine as _;
use serde::Serialize;
use std::path::PathBuf;
use std::process::Stdio;
use tokio::process::Command;

/// Where herdr-core is: on PATH, else where its installer puts it. In tests,
/// the stand-in the test made (`fake::Herdr`), never the real one.
pub fn bin() -> PathBuf {
    #[cfg(test)]
    return fake::bin();
    #[cfg(not(test))]
    {
        if let Some(home) = home() {
            let local = home.join(".local/bin/herdr-core");
            if local.exists() {
                return local;
            }
        }
        PathBuf::from("herdr-core")
    }
}

/// The home folder of this computer's user ($HOME). In tests, the test's
/// fake home (`fake::Home`), never the real one.
pub fn home() -> Option<PathBuf> {
    #[cfg(test)]
    return Some(fake::home());
    #[cfg(not(test))]
    std::env::var_os("HOME").map(PathBuf::from)
}

/// Whether Sheepy may use a program it found at `path` on `on` (None: this
/// computer): always. In tests, one on this computer only inside a test's
/// own folder, so no test runs a real agent; another machine's paths are
/// its own, as in production.
pub fn program_allowed(on: Option<&str>, path: &str) -> bool {
    #[cfg(test)]
    return on.is_some() || fake::is_test_path(path);
    #[cfg(not(test))]
    {
        let _ = (on, path);
        true
    }
}

/// A program to run on this computer, with the environment Sheepy has,
/// ended if Sheepy stops waiting for it (a timeout, a dropped call). In
/// tests, with only the fake home's (`fake::machine_env`), so nothing a test
/// runs reaches the real home, shell or PATH.
#[allow(clippy::disallowed_methods)] // The one place programs are made.
pub fn local_command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    #[cfg(test)]
    let mut cmd = Command::from(fake::command(program));
    #[cfg(not(test))]
    let mut cmd = Command::new(program);
    cmd.kill_on_drop(true);
    cmd
}

/// herdr-core (`bin()`), to run. Its stand-in in tests makes its own
/// environment (see `fake`).
#[allow(clippy::disallowed_methods)]
pub fn core_command() -> Command {
    Command::new(bin())
}

/// A new folder in the temporary folder, `<prefix>-<random>`, that only this
/// user can enter (0700): made new, never one that was there, as `mkdtemp`
/// does, so no other call or program shares it. The caller removes it.
pub fn private_temp_dir(prefix: &str) -> std::io::Result<PathBuf> {
    use std::hash::BuildHasher;
    use std::os::unix::fs::DirBuilderExt;
    use std::sync::atomic::{AtomicU64, Ordering};
    const TRIES: usize = 100;
    static MADE: AtomicU64 = AtomicU64::new(0);
    let base = std::env::temp_dir();
    for _ in 0..TRIES {
        // RandomState's keys are random, and differ for each one made.
        let name = std::collections::hash_map::RandomState::new()
            .hash_one((std::process::id(), MADE.fetch_add(1, Ordering::Relaxed)));
        let path = base.join(format!("{prefix}-{name:016x}"));
        match std::fs::DirBuilder::new().mode(0o700).create(&path) {
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            made => return made.map(|()| path),
        }
    }
    Err(std::io::Error::new(
        std::io::ErrorKind::AlreadyExists,
        format!("no new folder name in {}", base.display()),
    ))
}

/// The test harness: a fake home and a herdr-core stand-in (see its docs).
#[cfg(test)]
pub mod fake;

/// The machine an address is on (`vps/t1f`), or None for this computer.
pub fn machine_of(address: &str) -> Option<&str> {
    address.split_once('/').map(|(m, _)| m)
}

#[derive(Debug, Clone, Serialize)]
pub struct Out {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
}

impl Out {
    pub fn ok(&self) -> bool {
        self.code == 0
    }
}

/// An error herdr-core printed: one line of JSON on stderr,
/// `{"error": {"kind", "message", "hint"}}` (its cli.rs, `fail`).
#[derive(Debug, PartialEq, Eq)]
pub struct CoreError {
    pub kind: String,
    pub message: String,
    pub hint: String,
}

impl CoreError {
    /// The error in `text` (herdr-core's stderr), if it is one: the whole of
    /// it, else its last line.
    pub fn parse(text: &str) -> Option<CoreError> {
        let text = text.trim();
        let last = text.lines().last().unwrap_or("");
        [text, last].into_iter().find_map(|t| {
            let v: serde_json::Value = serde_json::from_str(t).ok()?;
            let e = v.get("error")?;
            let field = |k: &str| e.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
            Some(CoreError {
                kind: field("kind"),
                message: field("message"),
                hint: field("hint"),
            })
            .filter(|e| !e.message.is_empty())
        })
    }

    /// The exit code herdr-core gives with an error of `kind`
    /// (crates/herdr-core/src/rpc.rs, `RpcError::exit_code`; any other
    /// kind, unreachable, spawn_failed and internal among them: 1).
    pub fn exit_code_of(kind: &str) -> i32 {
        match kind {
            "usage" => 2,
            "not_found" => 3,
            "machine_unknown" => 4,
            "unavailable" => 5,
            "invalid_params" => 6,
            "needs_target" => 7,
            "config" => 8,
            "blocked" => 9,
            "status_mismatch" => 10,
            "finished" => 11,
            "cancelled" => 130,
            _ => 1,
        }
    }

    /// Whether herdr-core, exiting with `code`, printed it: the code is
    /// the one it gives for the error's kind. A program that `exec` ran
    /// may print the same shape, with its own code.
    pub fn is_herdr_cores(&self, code: i32) -> bool {
        CoreError::exit_code_of(&self.kind) == code
    }

    /// In plain words for the person: what happened, then what to do.
    pub fn words(&self) -> String {
        if self.hint.is_empty() {
            self.message.clone()
        } else {
            format!("{}; {}", self.message, self.hint)
        }
    }
}

/// Runs herdr-core with `args`; what it printed.
pub async fn run(args: &[&str]) -> Result<Out, String> {
    let out = core_command()
        .args(args)
        .stdin(Stdio::null())
        .kill_on_drop(true)
        .output()
        .await
        .map_err(|e| format!("can't run herdr-core: {e}"))?;
    Ok(Out {
        code: out.status.code().unwrap_or(-1),
        stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
    })
}

/// Runs `argv` on `on` (None: this computer, directly), at most `timeout` seconds.
pub async fn exec(on: Option<&str>, argv: &[String], timeout: u64) -> Result<Out, String> {
    match on {
        None => {
            let (prog, rest) = argv.split_first().ok_or("nothing to run")?;
            let child = local_command(prog).args(rest).stdin(Stdio::null()).output();
            let out = tokio::time::timeout(std::time::Duration::from_secs(timeout), child)
                .await
                .map_err(|_| format!("{prog} took longer than {timeout}s"))?
                .map_err(|e| format!("can't run {prog}: {e}"))?;
            Ok(Out {
                code: out.status.code().unwrap_or(-1),
                stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
                stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
            })
        }
        Some(machine) => {
            let t = timeout.to_string();
            let mut args = vec![
                "exec",
                "--json",
                "--on",
                machine,
                "--timeout",
                t.as_str(),
                "--",
            ];
            args.extend(argv.iter().map(String::as_str));
            let out = run(&args).await?;
            if !out.ok() && out.stdout.trim().is_empty() {
                return Err(CoreError::parse(&out.stderr)
                    .map(|e| e.words())
                    .unwrap_or_else(|| out.stderr.trim().to_string()));
            }
            let v: serde_json::Value = serde_json::from_str(out.stdout.trim())
                .map_err(|e| format!("herdr-core exec answered something unexpected: {e}"))?;
            let b64 = |k: &str| {
                let s = v.get(k).and_then(|x| x.as_str()).unwrap_or("");
                base64::engine::general_purpose::STANDARD
                    .decode(s)
                    .map(|b| String::from_utf8_lossy(&b).into_owned())
                    .unwrap_or_default()
            };
            if v.get("timed_out").and_then(|x| x.as_bool()) == Some(true) {
                return Err(format!("took longer than {timeout}s on {machine}"));
            }
            Ok(Out {
                code: v.get("code").and_then(|x| x.as_i64()).unwrap_or(-1) as i32,
                stdout: b64("stdout"),
                stderr: b64("stderr"),
            })
        }
    }
}

/// Runs `argv` on `machine` with `input` fed to its stdin (herdr-core
/// exec -i), at most `timeout` seconds; its exit code. herdr-core's own
/// failures (the machine unreachable, too much input, the time up) are
/// errors, not exit codes.
pub async fn exec_with_input(
    machine: &str,
    argv: &[&str],
    input: &[u8],
    timeout: u64,
) -> Result<i32, String> {
    use tokio::io::AsyncWriteExt;
    let t = timeout.to_string();
    let mut args = vec!["exec", "-i", "--on", machine, "--timeout", t.as_str(), "--"];
    args.extend(argv);
    let mut child = core_command()
        .args(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("can't run herdr-core: {e}"))?;
    let mut stdin = child.stdin.take().ok_or("no stdin")?;
    // herdr-core stops reading when it has had enough (or ends early): what
    // it says then is the answer, not the broken pipe.
    match stdin.write_all(input).await {
        Err(e) if e.kind() != std::io::ErrorKind::BrokenPipe => return Err(e.to_string()),
        _ => {}
    }
    drop(stdin);
    let out = tokio::time::timeout(
        std::time::Duration::from_secs(timeout + 10),
        child.wait_with_output(),
    )
    .await
    .map_err(|_| format!("took longer than {timeout}s on {machine}"))?
    .map_err(|e| e.to_string())?;
    let code = out.status.code().unwrap_or(-1);
    if code != 0 {
        let stderr = String::from_utf8_lossy(&out.stderr);
        if let Some(e) = CoreError::parse(&stderr).filter(|e| e.is_herdr_cores(code)) {
            return Err(e.words());
        }
        // herdr-core's note when it ended the program (its cli/output.rs).
        let timed_out = stderr
            .lines()
            .last()
            .is_some_and(|l| l.starts_with("[hc] timed out after "));
        if code == 124 && timed_out {
            return Err(format!("took longer than {timeout}s on {machine}"));
        }
    }
    Ok(code)
}

/// `sh -c script` with `args` as $1.., on `on`.
pub async fn sh(
    on: Option<&str>,
    script: &str,
    args: &[&str],
    timeout: u64,
) -> Result<Out, String> {
    let mut argv = vec![
        "sh".to_string(),
        "-c".to_string(),
        script.to_string(),
        "sh".to_string(),
    ];
    argv.extend(args.iter().map(|s| s.to_string()));
    exec(on, &argv, timeout).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use fake::answer::{Answer, Exec, Kind};

    #[tokio::test]
    async fn herdr_core_is_the_tests_stand_in_and_never_the_real_one() {
        assert_eq!(bin(), PathBuf::from(fake::NO_HERDR));
        let none = run(&["ls"]).await.unwrap_err();
        assert_eq!(none, "can't run herdr-core: Not a directory (os error 20)");
        let herdr = fake::Herdr::new("echo listed");
        let out = run(&["ls", "--json"]).await.unwrap();
        assert_eq!(
            (out.code, out.stdout.as_str(), out.stderr.as_str()),
            (0, "listed\n", "")
        );
        assert_eq!(herdr.calls(), [["ls", "--json"]]);
        drop(herdr);
        assert_eq!(
            run(&["ls"]).await.unwrap_err(),
            none,
            "gone with the stand-in"
        );
    }

    #[tokio::test]
    async fn exec_on_a_machine_goes_through_herdr_core_and_decodes_its_answer() {
        let herdr = fake::Herdr::answering(&Exec::exited(3, "hi\n", "e").answer());
        let out = exec(Some("vps"), &["echo".into(), "hi".into()], 7)
            .await
            .unwrap();
        assert_eq!(
            (out.code, out.stdout.as_str(), out.stderr.as_str()),
            (3, "hi\n", "e")
        );
        assert_eq!(
            herdr.calls(),
            [[
                "exec",
                "--json",
                "--on",
                "vps",
                "--timeout",
                "7",
                "--",
                "echo",
                "hi"
            ]]
        );
    }

    #[tokio::test]
    async fn exec_on_a_machine_says_why_it_failed() {
        let argv = ["true".to_string()];
        let call = [
            "exec",
            "--json",
            "--on",
            "vps",
            "--timeout",
            "2",
            "--",
            "true",
        ];
        {
            let herdr = fake::Herdr::answering(&Exec::timed_out(2004).answer());
            let err = exec(Some("vps"), &argv, 2).await.unwrap_err();
            assert_eq!(err, "took longer than 2s on vps");
            assert_eq!(herdr.calls(), [call]);
        }
        {
            let herdr = fake::Herdr::answering(&Answer::error(
                Kind::Unreachable,
                "cannot reach vps: ssh: connect to host vps port 22: Connection refused",
                "check that `ssh vps` logs in without a password prompt (keys or an agent)",
            ));
            assert_eq!(
                exec(Some("vps"), &argv, 2).await.unwrap_err(),
                "cannot reach vps: ssh: connect to host vps port 22: Connection refused; \
                 check that `ssh vps` logs in without a password prompt (keys or an agent)"
            );
            assert_eq!(herdr.calls(), [call]);
        }
        {
            let _herdr = fake::Herdr::answering(&Answer::error(
                Kind::MachineUnknown,
                "unknown machine \"vps\"",
                "no machines yet: hc machine add <ssh-target>",
            ));
            assert_eq!(
                exec(Some("vps"), &argv, 2).await.unwrap_err(),
                "unknown machine \"vps\"; no machines yet: hc machine add <ssh-target>"
            );
        }
        {
            let _herdr = fake::Herdr::new("echo 'not herdr-core JSON' >&2; exit 1");
            assert_eq!(
                exec(Some("vps"), &argv, 2).await.unwrap_err(),
                "not herdr-core JSON",
                "anything else: its words"
            );
        }
        {
            let herdr = fake::Herdr::new("echo not json");
            let err = exec(Some("vps"), &argv, 2).await.unwrap_err();
            assert_eq!(
                err,
                "herdr-core exec answered something unexpected: expected ident at line 1 column 2"
            );
            assert_eq!(herdr.calls(), [call]);
        }
    }

    #[tokio::test]
    async fn exec_with_input_feeds_it_and_gives_the_exit_code() {
        let herdr = fake::Herdr::answering(&Exec::exited(5, "", "").raw());
        let code = exec_with_input("vps", &["tee", "f"], b"some input", 3)
            .await
            .unwrap();
        assert_eq!(code, 5);
        assert_eq!(
            herdr.calls(),
            [[
                "exec",
                "-i",
                "--on",
                "vps",
                "--timeout",
                "3",
                "--",
                "tee",
                "f"
            ]]
        );
        assert_eq!(herdr.stdin(0).as_deref(), Some(&b"some input"[..]));
    }

    /// herdr-core's own failures are errors; the program's exit code,
    /// whatever it is, is the answer.
    #[tokio::test]
    async fn exec_with_input_tells_herdr_cores_errors_from_the_programs() {
        {
            let _herdr = fake::Herdr::answering(&Answer::error(
                Kind::Unreachable,
                "cannot reach vps: Connection refused",
                "check that `ssh vps` logs in without a password prompt (keys or an agent)",
            ));
            assert_eq!(
                exec_with_input("vps", &["true"], b"x", 3).await,
                Err("cannot reach vps: Connection refused; \
                     check that `ssh vps` logs in without a password prompt (keys or an agent)"
                    .into())
            );
        }
        {
            let _herdr = fake::Herdr::answering(&Exec::timed_out(3000).raw());
            assert_eq!(
                exec_with_input("vps", &["sleep", "9"], b"x", 3).await,
                Err("took longer than 3s on vps".into())
            );
        }
        {
            // More than herdr-core takes: it stops reading and says so.
            let herdr = fake::Herdr::new("true");
            let big = vec![b'x'; fake::MAX_STDIN + (1 << 20)];
            assert_eq!(
                exec_with_input("vps", &["true"], &big, 3).await,
                Err("at most 8 MB piped in".into())
            );
            assert_eq!(herdr.calls().len(), 1);
        }
        {
            let _herdr = fake::Herdr::answering(&Exec::exited(124, "", "its own words\n").raw());
            assert_eq!(
                exec_with_input("vps", &["timeout", "1", "x"], b"x", 3).await,
                Ok(124),
                "the program's own 124"
            );
        }
        {
            // A program's own error in herdr-core's shape, with an exit code
            // herdr-core wouldn't give for it (unavailable is 5): the
            // program's.
            let said = Answer::error(Kind::Unavailable, "the program said this", "").stderr;
            let _herdr = fake::Herdr::answering(&Exec::exited(3, "", &said).raw());
            assert_eq!(exec_with_input("vps", &["x"], b"x", 3).await, Ok(3));
        }
    }

    #[test]
    fn machine_of_reads_the_address() {
        assert_eq!(machine_of("vps/t1f"), Some("vps"));
        assert_eq!(machine_of("t3"), None);
    }

    #[tokio::test]
    async fn local_exec_runs_directly() {
        let _home = fake::Home::new();
        let out = sh(None, "echo \"$1\"; echo e >&2; exit 4", &["hi there"], 5)
            .await
            .unwrap();
        assert_eq!(out.code, 4);
        assert_eq!(out.stdout, "hi there\n");
        assert_eq!(out.stderr, "e\n");
    }

    #[tokio::test]
    async fn local_exec_times_out() {
        let _home = fake::Home::new();
        let err = sh(None, "sleep 3", &[], 1).await.unwrap_err();
        assert_eq!(err, "sh took longer than 1s");
    }

    /// Whether process `pid` (one this test started) has ended: gone, or
    /// only waiting to be reaped, within 5 s.
    async fn ends(pid: &str) -> bool {
        for _ in 0..50 {
            let ps = fake::command("ps")
                .args(["-o", "stat=", "-p", pid])
                .output()
                .unwrap();
            let stat = String::from_utf8_lossy(&ps.stdout).trim().to_string();
            if stat.is_empty() || stat.starts_with('Z') {
                return true;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        false
    }

    /// Reads the pid a script left in `file`, once it's there (within 10 s,
    /// else the test fails rather than waiting forever).
    async fn pid_in(file: &std::path::Path) -> String {
        for _ in 0..500 {
            if let Ok(pid) = std::fs::read_to_string(file) {
                return pid.trim().to_string();
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        panic!("no pid in {} after 10 s", file.display())
    }

    /// A call Sheepy stops waiting for ends its process, here or through
    /// herdr-core, rather than leaving it running.
    #[tokio::test]
    async fn a_call_given_up_on_ends_its_process() {
        let home = fake::Home::new();
        let err = sh(
            None,
            r#"echo $$ > "$HOME/pid.part"; mv "$HOME/pid.part" "$HOME/pid"; exec sleep 30"#,
            &[],
            1,
        )
        .await
        .unwrap_err();
        assert_eq!(err, "sh took longer than 1s");
        assert!(
            ends(&pid_in(&home.join("pid")).await).await,
            "the local one"
        );
        // Any other program run here (an installer, `ssh -G`) as well.
        let given_up = tokio::time::timeout(
            std::time::Duration::from_secs(1),
            local_command("sh")
                .args([
                    "-c",
                    r#"echo $$ > "$HOME/other.part"; mv "$HOME/other.part" "$HOME/other"; exec sleep 30"#,
                ])
                .output(),
        )
        .await;
        assert!(given_up.is_err(), "{given_up:?}");
        assert!(
            ends(&pid_in(&home.join("other")).await).await,
            "another program here"
        );

        let herdr = fake::Herdr::new(
            r#"echo $$ > "$HERDR_STAND_IN/pid.part"; mv "$HERDR_STAND_IN/pid.part" "$HERDR_STAND_IN/pid"; exec sleep 30"#,
        );
        let file = herdr.dir().join("pid");
        let pid = tokio::select! {
            _ = run(&["events", "--json"]) => panic!("it ended by itself"),
            pid = pid_in(&file) => pid,
        };
        assert!(ends(&pid).await, "herdr-core's");
    }

    #[test]
    fn the_home_is_the_tests_own() {
        assert_eq!(home(), Some(PathBuf::from(fake::NO_HOME)));
        let fake = fake::Home::new();
        assert_eq!(home().as_deref(), Some(fake.path()));
        assert_ne!(home(), std::env::var_os("HOME").map(PathBuf::from));
    }
}
