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
/// kept, the new one swapped in whole. A folder that can't be made is
/// said in Sheepy's words, naming it: mkdir's own differ between systems,
/// and some name nothing. GNU's stat first: its `-f` is the file system's
/// status, which prints and fails, while the BSDs' `-c` prints nothing.
const WRITE: &str = r#"f="$HOME/$1"; d=$(dirname "$f")
mkdir -p "$d" 2>/dev/null || { echo "can't make the folder $d" >&2; exit 1; }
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
    use crate::hc::fake::answer::{Answer, Exec, Kind};
    use std::os::unix::fs::PermissionsExt;

    /// The call herdr-core gets for `script` on vps (`exec` and `-i` or
    /// `--json`), with `rel` as its $1.
    fn call(mode: &str, script: &str, rel: &str) -> Vec<String> {
        let mut argv = vec!["exec", mode, "--on", "vps", "--timeout", "30", "--"];
        argv.extend(["sh", "-c", script, "sh", rel]);
        argv.into_iter().map(String::from).collect()
    }

    #[tokio::test]
    async fn settings_on_another_machine_are_read_there() {
        let herdr = fake::Herdr::machine("");
        let home = herdr.home();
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
        let read_it = call("--json", READ, ".claude/settings.json");
        assert_eq!(herdr.calls(), [read_it.clone(), read_it]);
        assert_eq!(
            read(Some("vps"), "kiro").await.unwrap_err(),
            "Sheepy doesn't edit kiro's settings"
        );
        assert_eq!(herdr.calls().len(), 2, "nothing runs for another agent");
    }

    #[tokio::test]
    async fn settings_here_are_read_from_the_home_folder() {
        let home = fake::Home::new();
        let path = home.join(".codex/config.toml");
        assert_eq!(
            read(None, "codex").await.unwrap(),
            json!({ "path": path, "text": "", "exists": false })
        );
        home.write(".codex/config.toml", "model = \"a\"\n");
        assert_eq!(
            read(None, "codex").await.unwrap(),
            json!({ "path": path, "text": "model = \"a\"\n", "exists": true })
        );
    }

    #[tokio::test]
    async fn reading_says_why_it_couldnt() {
        {
            // The shell there failing, with its own exit code and words.
            let _herdr =
                fake::Herdr::answering(&Exec::exited(2, "", "sh: 1: cannot fork\n").answer());
            assert_eq!(
                read(Some("vps"), "codex").await.unwrap_err(),
                "sh: 1: cannot fork"
            );
        }
        {
            let _herdr = fake::Herdr::answering(&Answer::error(
                Kind::MachineUnknown,
                "unknown machine \"vps\"",
                "no machines yet: hc machine add <ssh-target>",
            ));
            assert_eq!(
                read(Some("vps"), "codex").await.unwrap_err(),
                "unknown machine \"vps\"; no machines yet: hc machine add <ssh-target>"
            );
        }
    }

    #[tokio::test]
    async fn saving_on_another_machine_keeps_a_backup_and_the_files_mode() {
        let herdr = fake::Herdr::machine("");
        let home = herdr.home();
        std::fs::create_dir_all(home.join(".codex")).unwrap();
        let file = home.join(".codex/config.toml");
        std::fs::write(&file, "model = \"a\"\n").unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600)).unwrap();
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
            herdr.calls(),
            [
                call("-i", WRITE, ".codex/config.toml"),
                call("-i", WRITE, ".claude/settings.json"),
            ]
        );
        assert_eq!(herdr.stdin(0).as_deref(), Some(&b"model = \"b\"\n"[..]));
        assert_eq!(herdr.stdin(1).as_deref(), Some(&b"{}"[..]));
    }

    #[tokio::test]
    async fn saving_what_fails_there_or_wouldnt_parse_says_so() {
        // exec -i ends with the program's own exit code (herdr-core exec
        // --help: "exactly what it wrote, and its exit code").
        let herdr = fake::Herdr::answering(&Exec::exited(1, "", "").raw());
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
            herdr.calls(),
            [call("-i", WRITE, ".claude/settings.json")],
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
        let home = crate::hc::fake::Home::new();
        home.write(".codex/config.toml", "model = \"a\"\n");
        let saved = write(None, "codex", "model = \"b\"\n").await.unwrap();
        assert_eq!(saved, home.join(".codex/config.toml").to_str().unwrap());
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
        assert_eq!(
            std::fs::read_to_string(home.join(".codex/config.toml")).unwrap(),
            "model = \"b\"\n"
        );
    }

    #[tokio::test]
    async fn saving_here_where_its_folder_cant_be_made_says_why() {
        let home = fake::Home::new();
        home.write(".claude", "a file where the folder goes");
        assert_eq!(
            write(None, "claude", "{}").await.unwrap_err(),
            format!(
                "couldn't save it: can't make the folder {}/.claude",
                home.display()
            )
        );
        assert_eq!(
            std::fs::read_to_string(home.join(".claude")).unwrap(),
            "a file where the folder goes"
        );
    }
}
