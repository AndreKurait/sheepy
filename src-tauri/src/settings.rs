//! The agents' own settings files, on any machine Sheepy reaches: Claude
//! Code's ~/.claude/settings.json and Codex's ~/.codex/config.toml. Read as
//! text; written only after checking they still parse (a broken config would
//! stop the agent from starting), with a backup beside the file, and swapped
//! in whole.

use crate::hc;
use serde_json::{Value, json};

/// The file for an agent, from the home folder.
fn file_of(agent: &str) -> Result<&'static str, String> {
    match agent {
        "claude" => Ok(".claude/settings.json"),
        "codex" => Ok(".codex/config.toml"),
        other => Err(format!("Sheepy doesn't edit {other}'s settings")),
    }
}

/// Whether `text` is a valid settings file for `agent`: an error to show if not.
pub fn check(agent: &str, text: &str) -> Result<(), String> {
    match agent {
        "claude" => {
            if text.trim().is_empty() {
                return Ok(());
            }
            match serde_json::from_str::<Value>(text) {
                Ok(Value::Object(_)) => Ok(()),
                Ok(_) => Err("settings.json has to be a JSON object ({ … })".into()),
                Err(e) => Err(format!("not valid JSON: {e}")),
            }
        }
        "codex" => text.parse::<toml::Table>().map(|_| ()).map_err(|e| {
            format!(
                "not valid TOML: {}",
                e.to_string().lines().next().unwrap_or("").trim()
            )
        }),
        other => Err(format!("Sheepy doesn't edit {other}'s settings")),
    }
}

/// Prints $1 (from home) in full, "yes" and the file, or "no" when it isn't there.
const READ: &str = r#"f="$HOME/$1"; printf '%s\n' "$f"; if [ -f "$f" ]; then echo yes; cat "$f"; else echo no; fi"#;

/// Reads the file: { path, text, exists }.
pub async fn read(machine: Option<&str>, agent: &str) -> Result<Value, String> {
    let rel = file_of(agent)?;
    let out = hc::sh(machine, READ, &[rel], 30).await?;
    if out.code != 0 {
        return Err(out.stderr.trim().to_string());
    }
    let mut lines = out.stdout.splitn(3, '\n');
    let path = lines.next().unwrap_or("").to_string();
    let exists = lines.next() == Some("yes");
    let text = lines.next().unwrap_or("").to_string();
    Ok(json!({ "path": path, "text": text, "exists": exists }))
}

/// Writes $1 (from home) with the new text, from $2 (here) or stdin
/// (another machine): the old file kept as <file>.sheepy-backup, its mode
/// kept, the new one swapped in whole. GNU's stat first: its `-f` is the
/// file system's status, which prints and fails, while the BSDs' `-c`
/// prints nothing.
const WRITE: &str = r#"f="$HOME/$1"; mkdir -p "$(dirname "$f")" || exit 1
[ -f "$f" ] && cp -p "$f" "$f.sheepy-backup"
t="$f.sheepy-new"
if [ "$#" -ge 2 ]; then printf '%s' "$2" > "$t"; else cat > "$t"; fi || exit 1
[ -f "$f" ] && chmod "$(stat -c %a "$f" 2>/dev/null || stat -f %Lp "$f")" "$t" 2>/dev/null
mv -f "$t" "$f" && echo "$f""#;

/// Writes the file after checking it, keeping the old one as
/// <file>.sheepy-backup (the last one only).
pub async fn write(machine: Option<&str>, agent: &str, text: &str) -> Result<String, String> {
    check(agent, text)?;
    let rel = file_of(agent)?;
    let script = WRITE;
    let written = match machine {
        None => {
            let out = hc::sh(None, script, &[rel, text], 30).await?;
            if out.code != 0 {
                return Err(format!("couldn't save it: {}", out.stderr.trim()));
            }
            out.stdout.trim().to_string()
        }
        Some(m) => {
            let code =
                hc::exec_with_input(m, &["sh", "-c", script, "sh", rel], text.as_bytes(), 30)
                    .await?;
            if code != 0 {
                return Err(format!("couldn't save it on {m}"));
            }
            format!("~/{rel}")
        }
    };
    log::info!(
        "saved {agent} settings on {}: {written}",
        machine.unwrap_or("this computer")
    );
    Ok(written)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hc::fake;
    use std::os::unix::fs::PermissionsExt;

    /// A fresh folder for one test.
    fn folder(name: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("sheepy-settings-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn settings_on_another_machine_are_read_there() {
        let home = folder("read");
        let herdr = fake::Herdr::machine(&home);
        let path = format!("{}/.claude/settings.json", home.display());
        assert_eq!(
            read(Some("vps"), "claude").await.unwrap(),
            json!({ "path": path, "text": "", "exists": false })
        );
        std::fs::create_dir_all(home.join(".claude")).unwrap();
        let text = "{\n  \"model\": \"opus\"\n}\n";
        std::fs::write(home.join(".claude/settings.json"), text).unwrap();
        assert_eq!(
            read(Some("vps"), "claude").await.unwrap(),
            json!({ "path": path, "text": text, "exists": true })
        );
        let call =
            format!("exec --json --on vps --timeout 30 -- sh -c {READ} sh .claude/settings.json");
        assert_eq!(herdr.calls(), [call.clone(), call]);
        assert_eq!(
            read(Some("vps"), "kiro").await.unwrap_err(),
            "Sheepy doesn't edit kiro's settings"
        );
        assert_eq!(herdr.calls().len(), 2, "nothing runs for another agent");
        let _ = std::fs::remove_dir_all(&home);
    }

    #[tokio::test]
    async fn reading_says_why_it_couldnt() {
        {
            let _herdr = fake::Herdr::new(&fake::unknown_machine("vps"));
            assert_eq!(
                read(Some("vps"), "codex").await.unwrap_err(),
                r#"unknown machine "vps""#
            );
        }
        {
            // The shell there failing, with its own exit code and words.
            let _herdr = fake::Herdr::new(&fake::exec_answer(2, "", "sh: 1: cannot fork\n"));
            assert_eq!(
                read(Some("vps"), "codex").await.unwrap_err(),
                "sh: 1: cannot fork"
            );
        }
    }

    #[tokio::test]
    async fn saving_on_another_machine_keeps_a_backup_and_the_files_mode() {
        let home = folder("write");
        std::fs::create_dir_all(home.join(".codex")).unwrap();
        let file = home.join(".codex/config.toml");
        std::fs::write(&file, "model = \"a\"\n").unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600)).unwrap();
        let herdr = fake::Herdr::machine(&home);
        assert_eq!(
            write(Some("vps"), "codex", "model = \"b\"\n")
                .await
                .unwrap(),
            "~/.codex/config.toml"
        );
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "model = \"b\"\n");
        assert_eq!(
            std::fs::read_to_string(home.join(".codex/config.toml.sheepy-backup")).unwrap(),
            "model = \"a\"\n"
        );
        let mode = std::fs::metadata(&file).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "only its owner reads it, as before");
        assert!(!home.join(".codex/config.toml.sheepy-new").exists());
        // Not there yet: made, with its folder, and nothing to back up.
        assert_eq!(
            write(Some("vps"), "claude", "{}").await.unwrap(),
            "~/.claude/settings.json"
        );
        assert_eq!(
            std::fs::read_to_string(home.join(".claude/settings.json")).unwrap(),
            "{}"
        );
        assert!(!home.join(".claude/settings.json.sheepy-backup").exists());
        assert_eq!(
            herdr.calls().join("\n"),
            [
                format!("exec -i --on vps --timeout 30 -- sh -c {WRITE} sh .codex/config.toml"),
                format!("exec -i --on vps --timeout 30 -- sh -c {WRITE} sh .claude/settings.json"),
            ]
            .join("\n"),
            "each call's arguments, its script's lines and all"
        );
        let _ = std::fs::remove_dir_all(&home);
    }

    #[tokio::test]
    async fn saving_what_fails_there_or_wouldnt_parse_says_so() {
        // exec -i ends with the program's own exit code (herdr-core exec
        // --help: "exactly what it wrote, and its exit code").
        let herdr = fake::Herdr::new("cat > /dev/null; exit 1");
        assert_eq!(
            write(Some("vps"), "claude", "{}").await.unwrap_err(),
            "couldn't save it on vps"
        );
        assert_eq!(
            write(Some("vps"), "claude", "[1]").await.unwrap_err(),
            "settings.json has to be a JSON object ({ … })"
        );
        assert_eq!(
            write(Some("vps"), "kiro", "{}").await.unwrap_err(),
            "Sheepy doesn't edit kiro's settings"
        );
        assert_eq!(
            herdr.calls().join("\n"),
            format!("exec -i --on vps --timeout 30 -- sh -c {WRITE} sh .claude/settings.json"),
            "one call: only what parses is sent"
        );
    }

    #[test]
    fn settings_are_checked_before_saving() {
        assert!(
            check(
                "claude",
                r#"{"model": "opus", "permissions": {"defaultMode": "plan"}}"#
            )
            .is_ok()
        );
        assert!(check("claude", "").is_ok(), "an empty file is no settings");
        assert!(
            check("claude", r#"{"model": "opus",}"#)
                .unwrap_err()
                .starts_with("not valid JSON")
        );
        assert!(check("claude", "[1, 2]").unwrap_err().contains("object"));
        assert!(
            check(
                "codex",
                "model = \"openai.gpt-5.6-sol\"\n[model_providers.x]\nname = \"x\"\n"
            )
            .is_ok()
        );
        assert!(
            check("codex", "model = openai\n")
                .unwrap_err()
                .starts_with("not valid TOML")
        );
        assert!(check("kiro", "{}").is_err());
    }

    #[tokio::test]
    async fn saving_keeps_a_backup_and_refuses_what_wouldnt_parse() {
        let home = std::env::temp_dir().join(format!("sheepy-settings-{}", std::process::id()));
        std::fs::create_dir_all(home.join(".codex")).unwrap();
        std::fs::write(home.join(".codex/config.toml"), "model = \"a\"\n").unwrap();
        let script = |inner: &str| format!("HOME='{}'; export HOME; {inner}", home.display());
        let w = WRITE;
        let out = hc::sh(
            None,
            &script(w),
            &[".codex/config.toml", "model = \"b\"\n"],
            10,
        )
        .await
        .unwrap();
        assert_eq!(out.code, 0, "{}", out.stderr);
        assert_eq!(
            std::fs::read_to_string(home.join(".codex/config.toml")).unwrap(),
            "model = \"b\"\n"
        );
        assert_eq!(
            std::fs::read_to_string(home.join(".codex/config.toml.sheepy-backup")).unwrap(),
            "model = \"a\"\n"
        );
        assert!(!home.join(".codex/config.toml.sheepy-new").exists());
        // What wouldn't parse never reaches the file.
        assert!(write(None, "codex", "model = \n").await.is_err());
        let _ = std::fs::remove_dir_all(&home);
    }
}
