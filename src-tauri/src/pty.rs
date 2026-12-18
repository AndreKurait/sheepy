//! A session's own terminal screen in the window: `hc attach <address>` in a
//! pseudo-terminal here, its output sent to the window's terminal view
//! (xterm.js) as "pty" events, what's typed there written back. Closing the
//! view only detaches: the session goes on in its herdr-core terminal.
//!
//! The same pseudo-terminals carry the bottom panel's shells (shell_open): the
//! person's own login shell here, or ssh to a machine herdr-core reaches, for
//! things an agent can't do itself (signing in with a PIN and a security key).

use crate::hc;
use base64::Engine as _;
use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde_json::json;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, State};

pub struct Pty {
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
    child: Box<dyn Child + Send + Sync>,
}

/// A program to run in a pseudo-terminal here, with the environment Sheepy
/// has. In tests, with only the fake home's (`hc::fake::machine_env`), as
/// `hc::local_command` does.
#[allow(clippy::disallowed_methods)] // The one place a terminal's program is made.
fn terminal_command(program: impl AsRef<std::ffi::OsStr>) -> CommandBuilder {
    #[cfg_attr(not(test), allow(unused_mut))]
    let mut cmd = CommandBuilder::new(program);
    #[cfg(test)]
    {
        cmd.env_clear();
        for (k, v) in hc::fake::machine_env(&hc::fake::home()) {
            cmd.env(k, v);
        }
    }
    cmd
}

/// The open terminal views, by the window's id for each.
#[derive(Default)]
pub struct Ptys(pub Mutex<HashMap<String, Pty>>);

/// A terminal's address as herdr-core gives them (`t7`, `devdesk/t7`).
pub fn valid_address(a: &str) -> bool {
    !a.is_empty()
        && a.len() <= 80
        && !a.starts_with('-')
        && a.chars()
            .all(|c| c.is_ascii_alphanumeric() || "/_-.".contains(c))
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        rows: rows.clamp(2, 500),
        cols: cols.clamp(10, 1000),
        pixel_width: 0,
        pixel_height: 0,
    }
}

/// Opens a view of `address`'s screen, `cols` by `rows`, as `id`.
#[tauri::command]
pub fn terminal_open(
    app: AppHandle,
    ptys: State<'_, Ptys>,
    id: String,
    address: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    if !valid_address(&address) {
        return Err(format!("not a terminal: {address}"));
    }
    let mut cmd = terminal_command(hc::bin());
    cmd.args(["attach", &address]);
    cmd.env("TERM", "xterm-256color");
    start(app, &ptys, id, cmd, cols, rows).map_err(|e| format!("can't attach to {address}: {e}"))
}

/// Opens a shell in the bottom panel as `id`, `cols` by `rows`: on this
/// computer (`machine` None) the login shell, in `cwd` when that's a folder
/// here; on another machine `ssh -t` to it, by the ssh target herdr-core keeps
/// for it (the window names the machine, never the target), then `cd` to
/// `cwd` there.
#[tauri::command]
pub async fn shell_open(
    app: AppHandle,
    ptys: State<'_, Ptys>,
    id: String,
    machine: Option<String>,
    cwd: Option<String>,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let cwd = cwd.filter(|c| valid_cwd(c));
    let mut cmd = match machine.as_deref() {
        None => {
            let shell = std::env::var("SHELL")
                .ok()
                .filter(|s| s.starts_with('/'))
                .unwrap_or_else(|| "/bin/zsh".into());
            let mut cmd = terminal_command(shell);
            cmd.arg("-l");
            let home = hc::home();
            if let Some(dir) = cwd
                .map(std::path::PathBuf::from)
                .filter(|p| p.is_dir())
                .or(home)
            {
                cmd.cwd(dir);
            }
            cmd
        }
        Some(name) => {
            let out = hc::run(&["machine", "ls", "--json"]).await?;
            let list: serde_json::Value = serde_json::from_str(out.stdout.trim())
                .map_err(|_| format!("can't list the machines: {}", out.stderr.trim()))?;
            let target = target_of(&list, name).ok_or(format!("no ssh target for {name}"))?;
            let mut cmd = terminal_command("ssh");
            cmd.args(ssh_args(&target, cwd.as_deref()));
            cmd
        }
    };
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    let at = machine.as_deref().unwrap_or("this computer");
    start(app, &ptys, id, cmd, cols, rows).map_err(|e| format!("can't open a shell on {at}: {e}"))
}

/// Runs `cmd` in a new pseudo-terminal kept as `id` (replacing one there),
/// its output sent to the window as "pty" events until it ends.
fn start(
    app: AppHandle,
    ptys: &Ptys,
    id: String,
    cmd: CommandBuilder,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let pair = native_pty_system()
        .openpty(size(cols, rows))
        .map_err(|e| e.to_string())?;
    let child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let tid = id.clone();
    std::thread::spawn(move || {
        let mut buf = [0u8; 16 * 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let data = base64::engine::general_purpose::STANDARD.encode(&buf[..n]);
                    let _ = app.emit("pty", json!({ "id": tid, "data": data }));
                }
            }
        }
        let _ = app.emit("pty", json!({ "id": tid, "exit": true }));
    });
    let mut all = ptys.0.lock().unwrap();
    if let Some(mut old) = all.remove(&id) {
        let _ = old.child.kill();
    }
    all.insert(
        id,
        Pty {
            writer,
            master: pair.master,
            child,
        },
    );
    Ok(())
}

/// A folder path to start a shell in: absolute, one line, not absurdly long.
fn valid_cwd(c: &str) -> bool {
    c.starts_with('/') && c.len() <= 4096 && !c.chars().any(char::is_control)
}

/// How ssh reaches a machine, as herdr-core keeps it (`machine ls --json`:
/// `{"machines":[{"name","target","host"}]}`, its target, else its host):
/// only one that can't be read as an option.
fn target_of(list: &serde_json::Value, name: &str) -> Option<String> {
    let m = list
        .get("machines")?
        .as_array()?
        .iter()
        .find(|m| m.get("name").and_then(|n| n.as_str()) == Some(name))?;
    let t = ["target", "host"]
        .iter()
        .find_map(|k| {
            m.get(*k)
                .and_then(|t| t.as_str())
                .filter(|t| !t.trim().is_empty())
        })?
        .trim();
    let ok = !t.is_empty()
        && t.len() <= 255
        && !t.starts_with('-')
        && !t.chars().any(|c| c.is_whitespace() || c.is_control());
    ok.then(|| t.to_string())
}

/// ssh's arguments for an interactive shell on `target` (a Host, `user@host`
/// or `user@host:port`), in `cwd` there when given (else the home folder).
fn ssh_args(target: &str, cwd: Option<&str>) -> Vec<String> {
    let mut args = vec!["-t".to_string()];
    let (dest, port) = match target.rsplit_once(':') {
        Some((d, p))
            if !d.contains(':') && !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()) =>
        {
            (d, Some(p))
        }
        _ => (target, None),
    };
    if let Some(p) = port {
        args.extend(["-p".to_string(), p.to_string()]);
    }
    args.extend(["--".to_string(), dest.to_string()]);
    if let Some(dir) = cwd {
        args.push(format!(
            "cd -- {} 2>/dev/null; exec \"${{SHELL:-sh}}\" -l",
            shell_quote(dir)
        ));
    }
    args
}

/// `s` as one word for a POSIX shell.
fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// What was typed in a view.
#[tauri::command]
pub fn terminal_input(ptys: State<'_, Ptys>, id: String, data: String) -> Result<(), String> {
    let mut all = ptys.0.lock().unwrap();
    let pty = all.get_mut(&id).ok_or("that terminal view is closed")?;
    pty.writer
        .write_all(data.as_bytes())
        .map_err(|e| e.to_string())?;
    pty.writer.flush().map_err(|e| e.to_string())
}

/// A view's new size.
#[tauri::command]
pub fn terminal_resize(
    ptys: State<'_, Ptys>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let all = ptys.0.lock().unwrap();
    let pty = all.get(&id).ok_or("that terminal view is closed")?;
    pty.master
        .resize(size(cols, rows))
        .map_err(|e| e.to_string())
}

/// Closes a view: detaches from the session, which goes on.
#[tauri::command]
pub fn terminal_close(ptys: State<'_, Ptys>, id: String) {
    if let Some(mut pty) = ptys.0.lock().unwrap().remove(&id) {
        let _ = pty.child.kill();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_terminal_addresses() {
        assert!(valid_address("t7"));
        assert!(valid_address("devdesk/t2m"));
        assert!(!valid_address("-rf"));
        assert!(!valid_address("t7; rm -rf /"));
        assert!(!valid_address(""));
    }

    #[test]
    fn a_machines_ssh_target_from_herdr_core() {
        let list = json!({ "machines": [
            { "name": "devdesk", "target": "me@devdesk.example.com" },
            { "name": "odd", "target": "-oProxyCommand=evil" },
            { "name": "spaced", "target": "a b" },
            { "name": "none" },
            { "name": "hosted", "host": "box.example.com" },
        ]});
        assert_eq!(
            target_of(&list, "devdesk").as_deref(),
            Some("me@devdesk.example.com")
        );
        assert_eq!(target_of(&list, "odd"), None);
        assert_eq!(target_of(&list, "spaced"), None);
        assert_eq!(target_of(&list, "none"), None);
        assert_eq!(
            target_of(&list, "hosted").as_deref(),
            Some("box.example.com")
        );
        assert_eq!(target_of(&list, "elsewhere"), None);
        assert_eq!(target_of(&json!({}), "devdesk"), None);
    }

    #[test]
    fn ssh_to_a_machine_and_its_folder() {
        assert_eq!(ssh_args("devdesk", None), ["-t", "--", "devdesk"]);
        assert_eq!(
            ssh_args("me@box:2222", None),
            ["-t", "-p", "2222", "--", "me@box"]
        );
        assert_eq!(ssh_args("me@box:", None), ["-t", "--", "me@box:"]);
        let a = ssh_args("devdesk", Some("/home/me/it's here"));
        assert_eq!(a[..3], ["-t", "--", "devdesk"]);
        assert_eq!(
            a[3],
            r#"cd -- '/home/me/it'\''s here' 2>/dev/null; exec "${SHELL:-sh}" -l"#
        );
    }

    #[test]
    fn a_shell_quoted_word_stays_one_word() {
        let _home = crate::hc::fake::Home::new();
        let out = crate::hc::fake::command("sh")
            .args([
                "-c",
                &format!("printf %s {}", shell_quote("a 'b' $HOME; `x`")),
            ])
            .output()
            .unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout), "a 'b' $HOME; `x`");
    }

    #[test]
    fn only_absolute_one_line_folders() {
        assert!(valid_cwd("/srv/api"));
        assert!(!valid_cwd("srv"));
        assert!(!valid_cwd("/a\nb"));
        assert!(!valid_cwd(""));
    }

    #[test]
    fn sizes_stay_sane() {
        let s = size(0, 0);
        assert_eq!((s.cols, s.rows), (10, 2));
        let s = size(120, 40);
        assert_eq!((s.cols, s.rows), (120, 40));
    }

    /// A program run in a pseudo-terminal the way a view runs hc attach:
    /// its output comes back, what's written reaches it.
    #[test]
    fn a_pty_carries_both_ways() {
        let home = crate::hc::fake::Home::new();
        let pair = native_pty_system().openpty(size(80, 24)).unwrap();
        let mut cmd = terminal_command("sh");
        cmd.args(["-c", "read line; echo got:$line; echo home:$HOME"]);
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().unwrap();
        let mut writer = pair.master.take_writer().unwrap();
        writer.write_all(b"hello\r").unwrap();
        let mut out = String::new();
        let mut buf = [0u8; 1024];
        let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
        // Its environment is the fake home's.
        let in_home = format!("home:{}", home.display());
        while !out.contains(&in_home) && std::time::Instant::now() < until {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => out.push_str(&String::from_utf8_lossy(&buf[..n])),
            }
        }
        assert!(out.contains("got:hello"), "{out:?}");
        assert!(out.contains(&in_home), "{out:?}");
        let _ = child.wait();
    }
}
