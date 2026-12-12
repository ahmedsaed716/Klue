//! Installing an update. Nothing gets killed: the running program is renamed aside (Windows
//! allows that), the new one is copied to its path and started with `--after-update`, and
//! this one quits. The new one waits for it to exit, then deletes the old file and puts its
//! klue-cli next to itself. Disk images and packages go to the system installer instead.

use std::path::{Path, PathBuf};

/// What [`install`] did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// The new version is starting; quit now.
    Restart,
    /// Opened in the system installer.
    Opened,
}

/// Release file suffixes for this build, best first.
pub fn suffixes() -> &'static [&'static str] {
    if cfg!(windows) {
        &["-windows-x64.zip"]
    } else if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        &["-macos-arm64.dmg"]
    } else if cfg!(target_os = "macos") {
        &["-macos-x64.dmg"]
    } else if replaceable() {
        &["-linux-x64.tar.gz", "-linux-x64.deb"]
    } else {
        &["-linux-x64.deb"]
    }
}

/// Download folder in the temp dir.
pub fn download_dir(version: &str) -> PathBuf {
    std::env::temp_dir().join(format!("klue-update-{version}"))
}

/// Installs a downloaded release file.
pub fn install(file: &Path) -> Result<Outcome, String> {
    let name = file.file_name().and_then(|n| n.to_str()).unwrap_or_default().to_ascii_lowercase();
    if name.ends_with(".zip") {
        let new = extract_from_zip(file, "Klue.exe")?;
        replace_running(&new)?;
        relaunch()?;
        Ok(Outcome::Restart)
    } else if name.ends_with(".tar.gz") {
        let new = extract_from_tarball(file)?;
        replace_running(&new)?;
        relaunch()?;
        Ok(Outcome::Restart)
    } else if name.ends_with(".dmg") || name.ends_with(".deb") {
        open_file(file)?;
        Ok(Outcome::Opened)
    } else {
        Err(format!("don't know how to install {name}"))
    }
}

/// klue-cli's program file, next to Klue's.
const CLI: &str = if cfg!(windows) { "klue-cli.exe" } else { "klue-cli" };

/// Where an update moves the running program: `Klue.exe.old`.
fn old_path(exe: &Path) -> PathBuf {
    let mut s = exe.as_os_str().to_owned();
    s.push(".old");
    PathBuf::from(s)
}

fn current_exe() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| format!("can't find Klue's program file: {e}"))?;
    // Replace the file, not a link to it.
    Ok(std::fs::canonicalize(&exe).map(strip_verbatim).unwrap_or(exe))
}

/// `\\?\C:\…` (what canonicalize gives on Windows) as `C:\…`.
fn strip_verbatim(path: PathBuf) -> PathBuf {
    match path.to_str().and_then(|s| s.strip_prefix(r"\\?\")) {
        Some(rest) if !rest.starts_with("UNC") => PathBuf::from(rest),
        _ => path,
    }
}

/// Whether the program's folder is writable.
fn replaceable() -> bool {
    let Some(dir) = current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf)) else { return false };
    let probe = dir.join(format!(".klue-write-test-{}", std::process::id()));
    let ok = std::fs::write(&probe, b"").is_ok();
    let _ = std::fs::remove_file(&probe);
    ok
}

fn replace_running(new: &Path) -> Result<(), String> {
    replace(&current_exe()?, new)
}

/// Moves `exe` to [`old_path`] and copies `new` in its place; puts it back on failure. An `exe`
/// that isn't there yet is just copied.
fn replace(exe: &Path, new: &Path) -> Result<(), String> {
    let exe = exe.to_path_buf();
    let old = old_path(&exe);
    let _ = std::fs::remove_file(&old);
    let moved = match std::fs::rename(&exe, &old) {
        Ok(()) => true,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
        Err(e) => return Err(format!("couldn't move {} aside: {e}", exe.display())),
    };
    if let Err(e) = std::fs::copy(new, &exe) {
        let _ = std::fs::remove_file(&exe);
        if moved {
            let _ = std::fs::rename(&old, &exe);
        }
        return Err(format!("couldn't put the new version at {}: {e}", exe.display()));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755));
    }
    Ok(())
}

/// Starts the new version, which waits for this one to quit.
fn relaunch() -> Result<(), String> {
    let exe = current_exe()?;
    let mut command = std::process::Command::new(&exe);
    command.arg("--after-update");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        command.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
    }
    command.spawn().map(|_| ()).map_err(|e| format!("couldn't start the new Klue: {e}"))
}

/// After an update: delete the old program files (their processes have exited by now).
pub fn cleanup() {
    let Ok(exe) = current_exe() else { return };
    for old in [old_path(&exe), old_path(&exe.with_file_name(CLI))] {
        if old.exists() {
            match std::fs::remove_file(&old) {
                Ok(()) => tracing::info!("removed {}", old.display()),
                Err(e) => tracing::warn!("couldn't remove {}: {e}", old.display()),
            }
        }
    }
}

/// After an update, in the new version: puts its klue-cli next to it, from the download the
/// update came in. Updating only replaces the running program, and Klue 0.7 knew nothing of
/// klue-cli, so it would otherwise be missing or stay at the old version. Disk images and
/// packages bring their own.
pub fn update_cli() {
    let Ok(exe) = current_exe() else { return };
    let cli = exe.with_file_name(CLI);
    let new = match new_cli(&download_dir(crate::about::VERSION)) {
        Ok(Some(new)) => new,
        Ok(None) => return,
        Err(e) => {
            tracing::warn!("klue-cli wasn't updated: {e}");
            return;
        }
    };
    match replace(&cli, &new) {
        Ok(()) => {
            // Still running somewhere (Windows keeps it then): the next update removes it.
            let _ = std::fs::remove_file(old_path(&cli));
            tracing::info!("updated {}", cli.display());
        }
        Err(e) => tracing::warn!("klue-cli wasn't updated: {e}"),
    }
}

/// The new klue-cli in the folder an update was downloaded to: where the Linux tarball was
/// unpacked, or out of the Windows zip. None when the update didn't come that way.
fn new_cli(download: &Path) -> Result<Option<PathBuf>, String> {
    if let Some(path) = unpacked(download, CLI) {
        return Ok(Some(path));
    }
    let Ok(entries) = std::fs::read_dir(download) else { return Ok(None) };
    let zip = entries.flatten().map(|e| e.path()).find(|p| p.extension().is_some_and(|x| x.eq_ignore_ascii_case("zip")));
    zip.map(|zip| extract_from_zip(&zip, CLI)).transpose()
}

/// `Klue/<name>` from the Windows zip, extracted next to it.
fn extract_from_zip(zip_path: &Path, name: &str) -> Result<PathBuf, String> {
    let file = std::fs::File::open(zip_path).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("the download isn't a zip archive: {e}"))?;
    let index = (0..archive.len())
        .find(|&i| archive.by_index(i).is_ok_and(|f| f.name().rsplit(['/', '\\']).next().is_some_and(|n| n.eq_ignore_ascii_case(name))))
        .ok_or_else(|| format!("the archive has no {name}"))?;
    let mut entry = archive.by_index(index).map_err(|e| e.to_string())?;
    let out = zip_path.with_file_name(format!("{name}.new"));
    let mut target = std::fs::File::create(&out).map_err(|e| e.to_string())?;
    std::io::copy(&mut entry, &mut target).map_err(|e| e.to_string())?;
    Ok(out)
}

/// `klue-<version>/klue` from the Linux tarball, extracted next to it.
fn extract_from_tarball(tarball: &Path) -> Result<PathBuf, String> {
    let download = tarball.parent().ok_or("no folder for the download")?;
    let dir = download.join("unpacked");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let status = std::process::Command::new("tar").arg("-xzf").arg(tarball).arg("-C").arg(&dir).status().map_err(|e| format!("couldn't run tar: {e}"))?;
    if !status.success() {
        return Err(format!("tar failed ({status})"));
    }
    unpacked(download, "klue").ok_or_else(|| "the archive has no klue program".into())
}

/// `klue-<version>/<name>` from the tarball an update unpacked in `download`.
fn unpacked(download: &Path, name: &str) -> Option<PathBuf> {
    std::fs::read_dir(download.join("unpacked")).ok()?.flatten().map(|e| e.path().join(name)).find(|p| p.is_file())
}

/// Opens a disk image or package.
fn open_file(file: &Path) -> Result<(), String> {
    let opener = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
    std::process::Command::new(opener).arg(file).spawn().map(|_| ()).map_err(|e| format!("couldn't open {}: {e}", file.display()))
}

/// A fake update for "Check for updates" in demo mode.
pub fn demo_release() -> klue_core::update::Release {
    use klue_core::update::{Version, VersionNotes};
    let now = chrono::Utc::now();
    let mine = Version::parse(crate::about::VERSION).unwrap_or(Version { major: 0, minor: 0, patch: 0, pre: None });
    let history = vec![
        VersionNotes { version: Version { major: 9, minor: 9, patch: 0, pre: None }, published: Some(now), notes: "- Usage graphs for every bundle\n- The package speed on WE lines\n- Smoother scrolling".into() },
        VersionNotes { version: Version { major: 9, minor: 8, patch: 0, pre: None }, published: Some(now - chrono::Duration::days(20)), notes: "- Widgets on your phone\n- Reports in Arabic".into() },
        VersionNotes { version: mine, published: Some(now - chrono::Duration::days(41)), notes: "- What this version brought".into() },
    ];
    klue_core::update::Release {
        version: Version { major: 9, minor: 9, patch: 0, pre: None },
        tag: "v9.9.0".into(),
        title: "Klue v9.9.0".into(),
        notes: String::new(),
        page: crate::about::REPO.to_string(),
        published: Some(now),
        prerelease: false,
        assets: Vec::new(),
        target: "main".into(),
        history,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_old_program_sits_next_to_the_new_one() {
        assert_eq!(old_path(Path::new("/opt/klue/klue")), PathBuf::from("/opt/klue/klue.old"));
        assert_eq!(strip_verbatim(PathBuf::from(r"\\?\C:\Klue\Klue.exe")), PathBuf::from(r"C:\Klue\Klue.exe"));
        assert_eq!(strip_verbatim(PathBuf::from(r"\\?\UNC\server\share")), PathBuf::from(r"\\?\UNC\server\share"));
    }

    #[test]
    fn replaces_a_program_in_place_and_keeps_the_old_one_aside() {
        let dir = std::env::temp_dir().join(format!("klue-updater-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let (exe, new) = (dir.join("klue"), dir.join("klue.new"));
        std::fs::write(&exe, b"old").unwrap();
        std::fs::write(&new, b"new").unwrap();
        // A leftover from an earlier update doesn't get in the way.
        std::fs::write(old_path(&exe), b"older").unwrap();
        replace(&exe, &new).unwrap();
        assert_eq!((std::fs::read(&exe).unwrap(), std::fs::read(old_path(&exe)).unwrap()), (b"new".to_vec(), b"old".to_vec()));
        // Nothing to copy: the old program goes back where it was.
        std::fs::remove_file(&new).unwrap();
        assert!(replace(&exe, &new).is_err());
        assert_eq!(std::fs::read(&exe).unwrap(), b"new".to_vec());
        // A program that isn't there yet, like klue-cli updating from Klue 0.7, is just copied.
        let (cli, new_cli) = (dir.join("klue-cli"), dir.join("klue-cli.new"));
        std::fs::write(&new_cli, b"cli").unwrap();
        replace(&cli, &new_cli).unwrap();
        assert_eq!(std::fs::read(&cli).unwrap(), b"cli".to_vec());
        assert!(!old_path(&cli).exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn finds_klue_cli_in_the_download_an_update_came_in() {
        use std::io::Write;
        let dir = std::env::temp_dir().join(format!("klue-updater-test-{}", uuid::Uuid::new_v4()));
        // Nothing downloaded, or a disk image or package: nothing to do.
        assert_eq!(new_cli(&dir.join("klue-update-9.9.0")), Ok(None));
        std::fs::create_dir_all(dir.join("dmg")).unwrap();
        std::fs::write(dir.join("dmg/Klue-9.9.0-macos-arm64.dmg"), b"").unwrap();
        assert_eq!(new_cli(&dir.join("dmg")), Ok(None));

        // The Windows zip has Klue/Klue.exe and Klue/klue-cli.exe; each is found by its own name.
        std::fs::create_dir_all(dir.join("zip")).unwrap();
        let zip = dir.join("zip/Klue-9.9.0-windows-x64.zip");
        let mut writer = zip::ZipWriter::new(std::fs::File::create(&zip).unwrap());
        let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        for (name, body) in [("Klue/Klue.exe".to_string(), b"app"), (format!("Klue/{CLI}"), b"cli"), ("Klue/LICENSE.txt".to_string(), b"gpl")] {
            writer.start_file(name, options).unwrap();
            writer.write_all(body).unwrap();
        }
        writer.finish().unwrap();
        let read = |p: Option<PathBuf>| std::fs::read(p.unwrap()).unwrap();
        assert_eq!(read(new_cli(&dir.join("zip")).unwrap()), b"cli".to_vec());
        assert_eq!(read(extract_from_zip(&zip, "Klue.exe").ok()), b"app".to_vec());

        // The Linux tarball, which the update unpacked next to it.
        let folder = dir.join("tarball/unpacked/klue-9.9.0");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("klue"), b"app").unwrap();
        std::fs::write(folder.join(CLI), b"cli").unwrap();
        assert_eq!(new_cli(&dir.join("tarball")), Ok(Some(folder.join(CLI))));
        assert_eq!(unpacked(&dir.join("tarball"), "klue"), Some(folder.join("klue")));
        let _ = std::fs::remove_dir_all(dir);
    }
}
