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
        if let Some(home) = std::env::var_os("HOME") {
            let local = PathBuf::from(home).join(".local/bin/herdr-core");
            if local.exists() {
                return local;
            }
        }
        PathBuf::from("herdr-core")
    }
}

/// A stand-in for herdr-core in tests, so they can drive what runs it
/// without the real one, which could end a developer's own terminals.
#[cfg(test)]
pub mod fake {
    use std::cell::RefCell;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicUsize, Ordering};

    thread_local! {
        /// Per test thread, so tests running at once don't share one. A
        /// `#[tokio::test]` runs its tasks on its own thread; work moved to
        /// another thread finds no stand-in and fails to start herdr-core.
        static HERDR: RefCell<Option<PathBuf>> = const { RefCell::new(None) };
    }

    /// Where no herdr-core is: what a test without a stand-in runs.
    const NONE: &str = "/nonexistent/herdr-core";

    pub(super) fn bin() -> PathBuf {
        HERDR
            .with(|h| h.borrow().clone())
            .unwrap_or_else(|| PathBuf::from(NONE))
    }

    /// herdr-core for this test's thread, until dropped: `script`, sh with
    /// the call's arguments as `$@`, run after the call is noted for `calls`.
    pub struct Herdr {
        dir: PathBuf,
    }

    impl Herdr {
        pub fn new(script: &str) -> Herdr {
            static MADE: AtomicUsize = AtomicUsize::new(0);
            let n = MADE.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!("sheepy-herdr-{}-{n}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            let path = dir.join("herdr-core");
            program(
                &path,
                &format!("printf '%s\\n' \"$*\" >> \"$0.calls\"\n{script}"),
            );
            HERDR.with(|h| *h.borrow_mut() = Some(path));
            Herdr { dir }
        }

        /// herdr-core whose other machines are all this computer, each with
        /// `home` as its home folder and only the system's programs on its
        /// PATH: what `exec` (`--json` or `-i`) is to run there runs here,
        /// answered as herdr-core answers (see `exec_answer`).
        pub fn machine(home: &Path) -> Herdr {
            Herdr::new(&format!(
                r#"[ "$1" = exec ] || exit 2
mode=$2; shift 6; [ "$1" = -- ] && shift
HOME='{home}'; PATH=/usr/bin:/bin; export HOME PATH
cd "$HOME" || exit 1
[ "$mode" = -i ] && exec "$@"
"$@" > "$0.out.$$" 2> "$0.err.$$"; code=$?
printf '{{"code":%d,"ms":1,"signal":null,"stderr":"%s","stdout":"%s","timed_out":false,"truncated":false}}\n' "$code" "$(base64 < "$0.err.$$" | tr -d '\n')" "$(base64 < "$0.out.$$" | tr -d '\n')"
rm -f "$0.out.$$" "$0.err.$$""#,
                home = home.display()
            ))
        }

        /// Its folder, where a script can leave files (`"$0.<name>"`).
        pub fn dir(&self) -> &std::path::Path {
            &self.dir
        }

        /// The calls it got, oldest first: each one's arguments, space-separated.
        pub fn calls(&self) -> Vec<String> {
            std::fs::read_to_string(self.dir.join("herdr-core.calls"))
                .unwrap_or_default()
                .lines()
                .map(str::to_string)
                .collect()
        }
    }

    /// What herdr-core prints for an `exec --json` that ran (and exits 0),
    /// as a line for a stand-in's script. Its real answer, for
    /// `exec --json -- sh -c 'echo hi; echo e >&2; exit 3'`:
    /// {"code":3,"ms":49,"signal":null,"stderr":"ZQo=","stdout":"aGkK","timed_out":false,"truncated":false}
    pub fn exec_answer(code: i32, stdout: &str, stderr: &str) -> String {
        use base64::Engine as _;
        let b64 = |s: &str| base64::engine::general_purpose::STANDARD.encode(s);
        format!(
            r#"echo '{{"code":{code},"ms":1,"signal":null,"stderr":"{}","stdout":"{}","timed_out":false,"truncated":false}}'"#,
            b64(stderr),
            b64(stdout)
        )
    }

    /// What herdr-core prints for an `exec --on` a machine it doesn't
    /// know, as a line for a stand-in's script: its real answer (on stdout,
    /// exit code 4) for `exec --json --on <machine> -- true`.
    pub fn unknown_machine(machine: &str) -> String {
        format!(
            r#"echo '{{"error":{{"hint":"no machines yet: hc machine add <ssh-target>","kind":"machine_unknown","message":"unknown machine \"{machine}\""}}}}'; exit 4"#
        )
    }

    /// An sh script at `path`, ready to run. Copied into place by another
    /// process, so this one never has the program open for writing: a
    /// child another test forked meanwhile would keep it open, and running
    /// it would fail ("Text file busy").
    pub fn program(path: &Path, script: &str) {
        let text = path.with_extension("text");
        std::fs::write(&text, format!("#!/bin/sh\n{script}\n")).unwrap();
        let copied = std::process::Command::new("cp")
            .arg(&text)
            .arg(path)
            .status();
        assert!(
            copied.unwrap().success(),
            "couldn't make {}",
            path.display()
        );
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    impl Drop for Herdr {
        fn drop(&mut self) {
            HERDR.with(|h| *h.borrow_mut() = None);
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }
}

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

/// Runs herdr-core with `args`; what it printed.
pub async fn run(args: &[&str]) -> Result<Out, String> {
    let out = Command::new(bin())
        .args(args)
        .stdin(Stdio::null())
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
            let child = Command::new(prog).args(rest).stdin(Stdio::null()).output();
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
                return Err(out.stderr.trim().to_string());
            }
            let v: serde_json::Value = serde_json::from_str(out.stdout.trim())
                .map_err(|e| format!("herdr-core exec answered something unexpected: {e}"))?;
            // herdr-core couldn't run it there (an unknown machine, say):
            // { "error": { "kind", "message", "hint" } }.
            if let Some(e) = v.get("error") {
                return Err(e
                    .get("message")
                    .and_then(|m| m.as_str())
                    .map(String::from)
                    .unwrap_or_else(|| e.to_string()));
            }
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
/// exec -i), at most `timeout` seconds; its exit code.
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
    let mut child = Command::new(bin())
        .args(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("can't run herdr-core: {e}"))?;
    let mut stdin = child.stdin.take().ok_or("no stdin")?;
    stdin.write_all(input).await.map_err(|e| e.to_string())?;
    drop(stdin);
    let out = tokio::time::timeout(
        std::time::Duration::from_secs(timeout + 10),
        child.wait_with_output(),
    )
    .await
    .map_err(|_| format!("took longer than {timeout}s on {machine}"))?
    .map_err(|e| e.to_string())?;
    Ok(out.status.code().unwrap_or(-1))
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

    #[tokio::test]
    async fn herdr_core_is_the_tests_stand_in_and_never_the_real_one() {
        let none = run(&["ls"]).await.unwrap_err();
        assert!(none.contains("can't run herdr-core"), "{none}");
        let herdr = fake::Herdr::new("echo listed");
        let out = run(&["ls", "--json"]).await.unwrap();
        assert_eq!(out.stdout, "listed\n");
        assert_eq!(herdr.calls(), ["ls --json"]);
        drop(herdr);
        assert!(run(&["ls"]).await.is_err(), "gone with the stand-in");
    }

    #[tokio::test]
    async fn exec_on_a_machine_goes_through_herdr_core_and_decodes_its_answer() {
        // "hi\n" and "e", base64.
        let herdr = fake::Herdr::new(r#"echo '{"code": 3, "stdout": "aGkK", "stderr": "ZQ=="}'"#);
        let out = exec(Some("vps"), &["echo".into(), "hi".into()], 7)
            .await
            .unwrap();
        assert_eq!(
            (out.code, out.stdout.as_str(), out.stderr.as_str()),
            (3, "hi\n", "e")
        );
        assert_eq!(
            herdr.calls(),
            ["exec --json --on vps --timeout 7 -- echo hi"]
        );
    }

    #[tokio::test]
    async fn exec_on_a_machine_says_why_it_failed() {
        let argv = ["true".to_string()];
        {
            let _herdr = fake::Herdr::new(r#"echo '{"timed_out": true, "code": -1}'"#);
            let err = exec(Some("vps"), &argv, 2).await.unwrap_err();
            assert_eq!(err, "took longer than 2s on vps");
        }
        {
            let _herdr = fake::Herdr::new("echo 'vps is unreachable' >&2; exit 1");
            assert_eq!(
                exec(Some("vps"), &argv, 2).await.unwrap_err(),
                "vps is unreachable"
            );
        }
        {
            let _herdr = fake::Herdr::new("echo not json");
            let err = exec(Some("vps"), &argv, 2).await.unwrap_err();
            assert!(
                err.starts_with("herdr-core exec answered something unexpected"),
                "{err}"
            );
        }
    }

    #[tokio::test]
    async fn exec_with_input_feeds_it_and_gives_the_exit_code() {
        let herdr = fake::Herdr::new(r#"cat > "$0.input"; exit 5"#);
        let code = exec_with_input("vps", &["tee", "f"], b"some input", 3)
            .await
            .unwrap();
        assert_eq!(code, 5);
        assert_eq!(herdr.calls(), ["exec -i --on vps --timeout 3 -- tee f"]);
        let fed = std::fs::read_to_string(herdr.dir().join("herdr-core.input")).unwrap();
        assert_eq!(fed, "some input");
    }

    #[test]
    fn machine_of_reads_the_address() {
        assert_eq!(machine_of("vps/t1f"), Some("vps"));
        assert_eq!(machine_of("t3"), None);
    }

    #[tokio::test]
    async fn local_exec_runs_directly() {
        let out = sh(None, "echo \"$1\"; echo e >&2; exit 4", &["hi there"], 5)
            .await
            .unwrap();
        assert_eq!(out.code, 4);
        assert_eq!(out.stdout, "hi there\n");
        assert_eq!(out.stderr, "e\n");
    }

    /// A fresh folder for one test.
    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sheepy-hc-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn a_machine_stand_in_runs_what_its_given_in_its_own_home() {
        let home = folder("machine");
        std::fs::write(home.join("notes.txt"), "kept\n").unwrap();
        let herdr = fake::Herdr::machine(&home);
        let out = sh(
            Some("vps"),
            r#"printf '%s|%s|' "$HOME" "$1"; cat notes.txt; echo oops >&2; exit 3"#,
            &["it's $(x)"],
            9,
        )
        .await
        .unwrap();
        assert_eq!(out.code, 3);
        assert_eq!(out.stdout, format!("{}|it's $(x)|kept\n", home.display()));
        assert_eq!(out.stderr, "oops\n");
        let code = exec_with_input("vps", &["sh", "-c", "cat > fed.txt"], b"in", 9)
            .await
            .unwrap();
        assert_eq!(code, 0);
        assert_eq!(std::fs::read_to_string(home.join("fed.txt")).unwrap(), "in");
        let script = r#"printf '%s|%s|' "$HOME" "$1"; cat notes.txt; echo oops >&2; exit 3"#;
        assert_eq!(
            herdr.calls(),
            [
                format!("exec --json --on vps --timeout 9 -- sh -c {script} sh it's $(x)"),
                "exec -i --on vps --timeout 9 -- sh -c cat > fed.txt".to_string(),
            ]
        );
        let _ = std::fs::remove_dir_all(&home);
    }

    #[tokio::test]
    async fn a_scripted_answer_reads_as_herdr_cores_own() {
        let _herdr = fake::Herdr::new(&fake::exec_answer(2, "out\n", "err\n"));
        let out = exec(Some("vps"), &["true".into()], 5).await.unwrap();
        assert_eq!(
            (out.code, out.stdout.as_str(), out.stderr.as_str()),
            (2, "out\n", "err\n")
        );
    }

    #[tokio::test]
    async fn a_program_that_isnt_there_says_so() {
        let err = exec(None, &["/nonexistent/sheepy-program".into()], 5)
            .await
            .unwrap_err();
        assert!(
            err.starts_with("can't run /nonexistent/sheepy-program: "),
            "{err}"
        );
        assert_eq!(exec(None, &[], 5).await.unwrap_err(), "nothing to run");
        // No stand-in: no herdr-core to feed.
        let err = exec_with_input("vps", &["true"], b"", 5).await.unwrap_err();
        assert!(err.starts_with("can't run herdr-core: "), "{err}");
    }

    #[tokio::test]
    async fn exec_on_a_machine_herdr_core_doesnt_know_says_so() {
        let _herdr = fake::Herdr::new(&fake::unknown_machine("vps"));
        assert_eq!(
            exec(Some("vps"), &["true".into()], 5).await.unwrap_err(),
            r#"unknown machine "vps""#
        );
    }

    #[tokio::test]
    async fn local_exec_times_out() {
        let err = sh(None, "sleep 3", &[], 1).await.unwrap_err();
        assert!(err.contains("longer than 1s"), "{err}");
    }
}
