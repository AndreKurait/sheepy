//! Getting a machine ready for Sheepy, with as little as possible asked of
//! the person: herdr-core (which runs the terminals) from its official
//! installer, and encontra (search, and reading long logs) from its GitHub
//! release, checksum-checked, into ~/.local/bin. Nothing needs admin rights.
//! Claude Code and Codex are only looked for: each needs its own sign-in.

use crate::hc;
use serde_json::{Value, json};
use std::time::Duration;

/// herdr-core's official installer (Apache-2.0; checks its download's
/// checksum, installs into ~/.local/bin, starts no core on a fresh install).
const HERDR_CORE_INSTALLER: &str = "https://releases.herdr.dev/core/install.sh";

/// encontra's latest release on GitHub.
const ENCONTRA_RELEASES: &str = "https://github.com/aseghehey/encontra/releases/latest/download";

/// Installs encontra on the machine it runs on: $1 is the release base URL.
/// Picks the build for this OS and CPU, checks it against its published
/// checksum, and swaps it into ~/.local/bin in one step. Exit 0: installed;
/// 5: checksum mismatch; 6: couldn't download (no network to GitHub, say);
/// 7: no build for this machine.
const ENCONTRA_INSTALL: &str = r#"set -u
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) t=aarch64-apple-darwin ;;
  Linux-x86_64) t=x86_64-unknown-linux-musl ;;
  *) echo "no encontra build for $(uname -s) $(uname -m)"; exit 7 ;;
esac
d=$(mktemp -d) || exit 6
trap 'rm -rf "$d"' EXIT
curl -fsSL "$1/encontra-$t.tar.gz" -o "$d/e.tgz" && curl -fsSL "$1/encontra-$t.tar.gz.sha256" -o "$d/e.sha" || { echo "couldn't download encontra"; exit 6; }
want=$(awk '{print $1}' "$d/e.sha")
if command -v sha256sum >/dev/null 2>&1; then have=$(sha256sum < "$d/e.tgz" | awk '{print $1}'); else have=$(shasum -a 256 < "$d/e.tgz" | awk '{print $1}'); fi
[ -n "$want" ] && [ "$want" = "$have" ] || { echo "the encontra download is damaged (checksum mismatch)"; exit 5; }
tar -xzf "$d/e.tgz" -C "$d" encontra || { echo "couldn't unpack encontra"; exit 5; }
mkdir -p "$HOME/.local/bin" && chmod 755 "$d/encontra" && mv -f "$d/encontra" "$HOME/.local/bin/encontra" || exit 1
echo "installed $HOME/.local/bin/encontra""#;

/// Whether encontra runs on a machine: its path, or nothing.
const ENCONTRA_FIND: &str = r#"for s in "$HOME/.local/bin/encontra" "$(command -v encontra 2>/dev/null)"; do
  [ -n "$s" ] && [ -x "$s" ] && "$s" stats >/dev/null 2>&1 && { echo "$s"; exit 0; }
  [ -n "$s" ] && [ -x "$s" ] && { echo "$s"; exit 0; }
done
exit 1"#;

/// What your computer has of what Sheepy needs.
pub async fn status() -> Value {
    let version = core_version().await;
    let encontra = find_encontra(None).await;
    let claude = crate::find_program(None, "claude").await;
    let codex = crate::find_program(None, "codex").await;
    status_of(version, encontra, claude, codex)
}

/// herdr-core's version, when it's there and says one.
async fn core_version() -> Option<String> {
    if !hc::bin().exists() {
        return None;
    }
    hc::run(&["--version"])
        .await
        .ok()
        .map(|o| o.stdout.trim().to_string())
        .filter(|v| !v.is_empty())
}

/// The setup screen's status: herdr-core's version (installed when it
/// has one), and where encontra, Claude Code and Codex are.
fn status_of(
    version: Option<String>,
    encontra: Option<String>,
    claude: Option<String>,
    codex: Option<String>,
) -> Value {
    json!({
        "herdr_core": { "installed": version.is_some(), "version": version },
        "encontra": { "installed": encontra.is_some(), "path": encontra },
        "claude": claude,
        "codex": codex,
        "arch": std::env::consts::ARCH,
    })
}

/// Where encontra is on `on`, if it's there.
pub async fn find_encontra(on: Option<&str>) -> Option<String> {
    let out = hc::sh(on, ENCONTRA_FIND, &[], 20).await.ok()?;
    let path = out.stdout.lines().next()?.trim().to_string();
    (out.code == 0 && !path.is_empty()).then_some(path)
}

/// Runs herdr-core's official installer, then starts the core.
pub async fn install_herdr_core() -> Result<String, String> {
    install_herdr_core_with(&format!("curl -fsSL {HERDR_CORE_INSTALLER} | sh")).await
}

/// Runs `installer` (a shell command: herdr-core's official installer),
/// then starts the core.
async fn install_herdr_core_with(installer: &str) -> Result<String, String> {
    let run = tokio::process::Command::new("sh")
        .args(["-c", installer])
        .stdin(std::process::Stdio::null())
        .output();
    let out = tokio::time::timeout(Duration::from_secs(300), run)
        .await
        .map_err(|_| "the herdr-core installer took longer than 5 minutes".to_string())?
        .map_err(|e| format!("couldn't run the herdr-core installer: {e}"))?;
    let said = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    if !out.status.success() || !hc::bin().exists() {
        let last = said
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("it failed")
            .trim();
        return Err(format!("herdr-core didn't install: {last}"));
    }
    // A fresh install starts no core; Sheepy needs one running.
    let start = hc::run(&["server", "start"]).await?;
    if start.code != 0 {
        let st = hc::run(&["server", "status"]).await?;
        if st.code != 0 {
            return Err(format!(
                "herdr-core installed, but its core didn't start: {}",
                start.stderr.trim()
            ));
        }
    }
    log::info!("installed herdr-core");
    Ok("herdr-core is installed and running".into())
}

/// Installs encontra on `on` (None: your computer). On a machine that can't
/// reach GitHub, the Linux build is downloaded here, checked, and sent over.
pub async fn install_encontra(on: Option<&str>) -> Result<String, String> {
    install_encontra_from(on, ENCONTRA_RELEASES).await
}

/// `install_encontra`, from the release at `releases` (its base URL).
async fn install_encontra_from(on: Option<&str>, releases: &str) -> Result<String, String> {
    let place = on.unwrap_or("your computer");
    let out = hc::sh(on, ENCONTRA_INSTALL, &[releases], 180).await?;
    match out.code {
        0 => {
            log::info!("installed encontra on {place}");
            Ok(format!("encontra is installed on {place}"))
        }
        6 if on.is_some() => push_encontra(on.unwrap(), releases).await,
        _ => Err(format!(
            "couldn't install encontra on {place}: {}",
            last_line(&out)
        )),
    }
}

/// Fetches encontra's Linux build from the release at $1 into folder $2,
/// here: exit 6, couldn't download; 5, checksum mismatch.
const ENCONTRA_FETCH: &str = r#"set -u
d=$2
curl -fsSL "$1/encontra-x86_64-unknown-linux-musl.tar.gz" -o "$d/e.tgz" && curl -fsSL "$1/encontra-x86_64-unknown-linux-musl.tar.gz.sha256" -o "$d/e.sha" || exit 6
want=$(awk '{print $1}' "$d/e.sha"); have=$(shasum -a 256 < "$d/e.tgz" | awk '{print $1}')
[ -n "$want" ] && [ "$want" = "$have" ] || exit 5
tar -xzf "$d/e.tgz" -C "$d" encontra"#;

/// Writes encontra, from stdin, into ~/.local/bin on the machine it runs on.
const ENCONTRA_WRITE: &str = r#"mkdir -p "$HOME/.local/bin" && cat > "$HOME/.local/bin/encontra.new" && chmod 755 "$HOME/.local/bin/encontra.new" && mv -f "$HOME/.local/bin/encontra.new" "$HOME/.local/bin/encontra""#;

/// encontra for a machine that can't download it: fetched and checked here,
/// then written there through herdr-core (its stdin), into ~/.local/bin.
async fn push_encontra(machine: &str, releases: &str) -> Result<String, String> {
    let dir = std::env::temp_dir().join(format!("sheepy-encontra-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    let dir_s = dir.to_string_lossy().to_string();
    let got = hc::sh(None, ENCONTRA_FETCH, &[releases, &dir_s], 180).await?;
    let result = if got.code != 0 {
        Err(format!(
            "couldn't download encontra for {machine} here either ({})",
            got.code
        ))
    } else {
        let bytes = std::fs::read(dir.join("encontra")).map_err(|e| e.to_string())?;
        let code = hc::exec_with_input(machine, &["sh", "-c", ENCONTRA_WRITE], &bytes, 180).await?;
        if code == 0 {
            log::info!("sent encontra to {machine}");
            Ok(format!("encontra is installed on {machine}"))
        } else {
            Err(format!("couldn't write encontra on {machine}"))
        }
    };
    let _ = std::fs::remove_dir_all(&dir);
    result
}

/// encontra on `on`, installed if it isn't there: what was done, if anything.
pub async fn ensure_encontra(on: Option<&str>) -> Result<Option<String>, String> {
    ensure_encontra_from(on, ENCONTRA_RELEASES).await
}

/// `ensure_encontra`, from the release at `releases` (its base URL).
async fn ensure_encontra_from(on: Option<&str>, releases: &str) -> Result<Option<String>, String> {
    if find_encontra(on).await.is_some() {
        return Ok(None);
    }
    install_encontra_from(on, releases).await.map(Some)
}

fn last_line(out: &hc::Out) -> String {
    let text = format!("{}\n{}", out.stdout, out.stderr);
    text.lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("it failed")
        .trim()
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hc::fake;
    use std::path::{Path, PathBuf};

    /// A fresh folder for one test.
    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sheepy-setup-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// The machines' builds of encontra, as its releases name them.
    const TARGETS: [&str; 2] = ["aarch64-apple-darwin", "x86_64-unknown-linux-musl"];

    /// A stand-in for encontra's release in `dir`: a build for each machine
    /// (a script printing `says`) and its published checksum, a wrong one
    /// unless `checked`. Its address.
    fn release(dir: &Path, says: &str, checked: bool) -> String {
        let build = dir.join("build");
        std::fs::create_dir_all(&build).unwrap();
        std::fs::write(build.join("encontra"), program_text(says)).unwrap();
        for t in TARGETS {
            let tgz = dir.join(format!("encontra-{t}.tar.gz"));
            let made = std::process::Command::new("tar")
                .arg("-czf")
                .arg(&tgz)
                .arg("-C")
                .arg(&build)
                .arg("encontra")
                .status()
                .unwrap();
            assert!(made.success());
            let sum = std::process::Command::new("shasum")
                .args(["-a", "256"])
                .arg(&tgz)
                .output()
                .unwrap();
            let sum = String::from_utf8_lossy(&sum.stdout)
                .split_whitespace()
                .next()
                .unwrap()
                .to_string();
            let published = if checked { sum } else { "0000".into() };
            std::fs::write(
                dir.join(format!("encontra-{t}.tar.gz.sha256")),
                format!("{published}  encontra-{t}.tar.gz\n"),
            )
            .unwrap();
        }
        format!("file://{}", dir.display())
    }

    fn program_text(says: &str) -> String {
        format!("#!/bin/sh\necho '{says}'\n")
    }

    fn mode(path: &Path) -> u32 {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    #[tokio::test]
    async fn encontra_is_installed_on_a_machine_once_and_found_there_after() {
        let dir = folder("ensure");
        let url = release(&dir, "encontra 9.9", true);
        let home = dir.join("home");
        std::fs::create_dir_all(&home).unwrap();
        let herdr = fake::Herdr::machine(&home);
        assert_eq!(find_encontra(Some("vps")).await, None);
        assert_eq!(
            ensure_encontra_from(Some("vps"), &url).await,
            Ok(Some("encontra is installed on vps".to_string()))
        );
        let installed = home.join(".local/bin/encontra");
        assert_eq!(
            std::fs::read_to_string(&installed).unwrap(),
            program_text("encontra 9.9")
        );
        assert_eq!(mode(&installed), 0o755);
        assert_eq!(
            find_encontra(Some("vps")).await,
            Some(installed.display().to_string())
        );
        assert_eq!(
            ensure_encontra_from(Some("vps"), &url).await,
            Ok(None),
            "already there: nothing done"
        );
        let find = format!("exec --json --on vps --timeout 20 -- sh -c {ENCONTRA_FIND} sh");
        let install =
            format!("exec --json --on vps --timeout 180 -- sh -c {ENCONTRA_INSTALL} sh {url}");
        assert_eq!(
            herdr.calls().join("\n"),
            [&find, &find, &install, &find, &find]
                .map(|c| c.as_str())
                .join("\n")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn a_damaged_download_isnt_installed_on_a_machine() {
        let dir = folder("damaged");
        let url = release(&dir, "encontra 9.9", false);
        let home = dir.join("home");
        std::fs::create_dir_all(&home).unwrap();
        let _herdr = fake::Herdr::machine(&home);
        assert_eq!(
            install_encontra_from(Some("vps"), &url).await,
            Err("couldn't install encontra on vps: the encontra download is damaged (checksum mismatch)".to_string())
        );
        assert!(!home.join(".local/bin/encontra").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn herdr_cores_version_is_what_it_says() {
        assert_eq!(core_version().await, None, "no herdr-core");
        {
            // herdr-core 0.1.21's own answer to --version.
            let herdr = fake::Herdr::new("echo 'hc 0.1.21'");
            assert_eq!(core_version().await, Some("hc 0.1.21".to_string()));
            assert_eq!(herdr.calls(), ["--version"]);
        }
        let _herdr = fake::Herdr::new("exit 1");
        assert_eq!(core_version().await, None, "one that says nothing");
    }

    #[test]
    fn the_status_says_what_is_there() {
        assert_eq!(
            status_of(
                Some("hc 0.1.21".into()),
                Some("/h/.local/bin/encontra".into()),
                Some("/usr/local/bin/claude".into()),
                None
            ),
            json!({
                "herdr_core": { "installed": true, "version": "hc 0.1.21" },
                "encontra": { "installed": true, "path": "/h/.local/bin/encontra" },
                "claude": "/usr/local/bin/claude",
                "codex": null,
                "arch": std::env::consts::ARCH,
            })
        );
        assert_eq!(
            status_of(None, None, None, None),
            json!({
                "herdr_core": { "installed": false, "version": null },
                "encontra": { "installed": false, "path": null },
                "claude": null,
                "codex": null,
                "arch": std::env::consts::ARCH,
            })
        );
    }

    #[tokio::test]
    async fn the_install_script_refuses_a_damaged_download() {
        // A fake release: a tarball whose published checksum doesn't match.
        let dir = std::env::temp_dir().join(format!("sheepy-setup-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let target = if cfg!(target_os = "macos") {
            "aarch64-apple-darwin"
        } else {
            "x86_64-unknown-linux-musl"
        };
        std::fs::write(dir.join("encontra"), "#!/bin/sh\necho fake\n").unwrap();
        let tgz = dir.join(format!("encontra-{target}.tar.gz"));
        let made = std::process::Command::new("tar")
            .args([
                "-czf",
                tgz.to_str().unwrap(),
                "-C",
                dir.to_str().unwrap(),
                "encontra",
            ])
            .status()
            .unwrap();
        assert!(made.success());
        std::fs::write(
            dir.join(format!("encontra-{target}.tar.gz.sha256")),
            "0000  x\n",
        )
        .unwrap();
        let home = dir.join("home");
        std::fs::create_dir_all(&home).unwrap();
        let url = format!("file://{}", dir.display());
        let script = format!("HOME='{}'; export HOME; {ENCONTRA_INSTALL}", home.display());
        let out = hc::sh(None, &script, &[&url], 30).await.unwrap();
        assert_eq!(out.code, 5, "{} {}", out.stdout, out.stderr);
        assert!(!home.join(".local/bin/encontra").exists());

        // With the right checksum it installs.
        let sum = std::process::Command::new("shasum")
            .args(["-a", "256", tgz.to_str().unwrap()])
            .output()
            .unwrap();
        let sum = String::from_utf8_lossy(&sum.stdout)
            .split_whitespace()
            .next()
            .unwrap()
            .to_string();
        std::fs::write(
            dir.join(format!("encontra-{target}.tar.gz.sha256")),
            format!("{sum}  x\n"),
        )
        .unwrap();
        let out = hc::sh(None, &script, &[&url], 30).await.unwrap();
        assert_eq!(out.code, 0, "{} {}", out.stdout, out.stderr);
        assert!(home.join(".local/bin/encontra").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn a_missing_download_says_so() {
        let dir = std::env::temp_dir().join(format!("sheepy-setup-none-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("home")).unwrap();
        let script = format!(
            "HOME='{}'; export HOME; {ENCONTRA_INSTALL}",
            dir.join("home").display()
        );
        let out = hc::sh(
            None,
            &script,
            &[&format!("file://{}/nothing", dir.display())],
            30,
        )
        .await
        .unwrap();
        assert_eq!(out.code, 6);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// Sheepy's releases, for knowing when there's a newer one.
const RELEASES_API: &str = "https://api.github.com/repos/aseghehey/sheepy/releases/latest";
/// The installer the README gives, which also updates.
const INSTALLER: &str = "https://raw.githubusercontent.com/aseghehey/sheepy/main/install.sh";

/// Whether `latest` (a release tag, "v0.2.0") is newer than `current`
/// ("0.1.0"): numbers compared part by part; anything unreadable isn't.
pub fn newer(latest: &str, current: &str) -> bool {
    let parts = |v: &str| -> Option<Vec<u64>> {
        v.trim()
            .trim_start_matches('v')
            .split(['.', '-'])
            .take(3)
            .map(|p| p.parse().ok())
            .collect()
    };
    match (parts(latest), parts(current)) {
        (Some(a), Some(b)) => a > b,
        _ => false,
    }
}

/// The latest release's tag and its notes, from GitHub (no account needed).
pub async fn latest_release() -> Result<(String, Option<String>), String> {
    latest_release_at(RELEASES_API).await
}

/// `latest_release`, asked of `api` (GitHub's latest-release address).
async fn latest_release_at(api: &str) -> Result<(String, Option<String>), String> {
    let run = tokio::process::Command::new("curl")
        .args([
            "-fsSL",
            "-H",
            "Accept: application/vnd.github+json",
            "-A",
            "Sheepy",
            api,
        ])
        .stdin(std::process::Stdio::null())
        .output();
    let out = tokio::time::timeout(Duration::from_secs(20), run)
        .await
        .map_err(|_| "GitHub didn't answer".to_string())?
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err("couldn't reach GitHub".into());
    }
    let v: Value = serde_json::from_slice(&out.stdout)
        .map_err(|_| "GitHub answered something unexpected".to_string())?;
    let tag = v
        .get("tag_name")
        .and_then(Value::as_str)
        .map(String::from)
        .ok_or("no release yet".to_string())?;
    let notes = v
        .get("body")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|b| !b.is_empty())
        .map(String::from);
    Ok((tag, notes))
}

/// The folder the running Sheepy.app is in, when it's an installed app
/// (…/Sheepy.app/Contents/MacOS/sheepy), not a development build.
pub fn app_folder(exe: &std::path::Path) -> Option<std::path::PathBuf> {
    let bundle = exe.parent()?.parent()?.parent()?;
    (bundle.file_name()? == "Sheepy.app")
        .then(|| bundle.parent().map(std::path::Path::to_path_buf))?
}

/// Installs the latest release over this one, with the same installer
/// (checksum-checked, swapped in whole), without opening it: the caller
/// restarts into it.
pub async fn install_update() -> Result<String, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    install_update_with(&exe, &format!("curl -fsSL {INSTALLER} | sh")).await
}

/// `install_update` of the Sheepy at `exe`, with `installer` (a shell
/// command: the installer the README gives).
async fn install_update_with(exe: &std::path::Path, installer: &str) -> Result<String, String> {
    let dir = app_folder(exe)
        .ok_or("this isn't an installed Sheepy (a development build updates from its source)")?;
    let run = tokio::process::Command::new("sh")
        .args(["-c", installer])
        .env("SHEEPY_NO_OPEN", "1")
        .env("SHEEPY_APPS", &dir)
        .stdin(std::process::Stdio::null())
        .output();
    let out = tokio::time::timeout(Duration::from_secs(300), run)
        .await
        .map_err(|_| "the update took longer than 5 minutes".to_string())?
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        let said = String::from_utf8_lossy(&out.stderr);
        return Err(said
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("the update failed")
            .trim()
            .to_string());
    }
    log::info!("updated Sheepy in {}", dir.display());
    Ok("updated".into())
}

#[cfg(test)]
mod update_tests {
    use super::*;

    #[test]
    fn which_release_is_newer() {
        assert!(newer("v0.2.0", "0.1.0"));
        assert!(newer("v0.10.0", "0.9.3"), "numbers, not text");
        assert!(newer("v1.0.0", "0.99.99"));
        assert!(!newer("v0.1.0", "0.1.0"));
        assert!(!newer("v0.1.0", "0.2.0"));
        assert!(!newer("nightly", "0.1.0"), "unreadable: not newer");
        assert!(!newer("v0.2.0", "dev"));
    }

    #[test]
    fn only_an_installed_app_updates_itself() {
        let installed = std::path::Path::new("/Applications/Sheepy.app/Contents/MacOS/sheepy");
        assert_eq!(
            app_folder(installed),
            Some(std::path::PathBuf::from("/Applications"))
        );
        let mine = std::path::Path::new("/Users/me/Applications/Sheepy.app/Contents/MacOS/sheepy");
        assert_eq!(
            app_folder(mine),
            Some(std::path::PathBuf::from("/Users/me/Applications"))
        );
        assert_eq!(
            app_folder(std::path::Path::new(
                "/w/sheepy/src-tauri/target/debug/sheepy"
            )),
            None
        );
        assert_eq!(
            app_folder(std::path::Path::new(
                "/Applications/Sheepy Dev.app/Contents/MacOS/sheepy"
            )),
            None
        );
    }
}
