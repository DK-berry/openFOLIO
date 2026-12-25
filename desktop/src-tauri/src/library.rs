use super::{fs, Command, PathBuf, Result};
use std::path::Path;

pub fn active_library(root: &Path) -> Result<PathBuf> {
    let marker = root.join("active-library");
    let Ok(meta) = marker.symlink_metadata() else {
        if marker.try_exists()? {
            return Err("unreadable marker".into());
        }
        return Ok(root.to_owned());
    };
    if !meta.is_file() {
        return Err("invalid marker".into());
    }
    let id = fs::read_to_string(marker)?;
    let suffix = id.strip_prefix("restored-").ok_or("invalid library")?;
    if suffix.len() != 36
        || !suffix.bytes().enumerate().all(|(i, c)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                c == b'-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
    {
        return Err("invalid library".into());
    }
    let path = root.join(id);
    if !path.symlink_metadata()?.is_dir()
        || !path.join("app.db").symlink_metadata()?.is_file()
        || path.canonicalize()?.parent() != Some(root.canonicalize()?.as_path())
    {
        return Err("missing library".into());
    }
    Ok(path)
}
pub fn choose() -> Result<PathBuf> {
    #[cfg(target_os = "macos")]
    let result = Command::new("/usr/bin/osascript")
        .args([
            "-e",
            "POSIX path of (choose folder with prompt \"Select a legacy Folio data directory\")",
        ])
        .output()?;
    #[cfg(windows)]
 let result=Command::new("powershell.exe").args(["-NoProfile","-NonInteractive","-STA","-Command","Add-Type -AssemblyName System.Windows.Forms; $d=New-Object System.Windows.Forms.FolderBrowserDialog; if ($d.ShowDialog() -eq 'OK') { [Console]::OutputEncoding=[Text.Encoding]::UTF8; [Console]::WriteLine($d.SelectedPath) }"]).output()?;
    if !result.status.success() {
        return Err("cancelled".into());
    }
    let mut path = PathBuf::from(String::from_utf8(result.stdout)?.trim());
    if !path.is_absolute() || !path.symlink_metadata()?.is_dir() {
        return Err("invalid directory".into());
    }
    if !path.join("app.db").exists() {
        path.push("data");
    }
    if !path.symlink_metadata()?.is_dir() || !path.join("app.db").symlink_metadata()?.is_file() {
        return Err("invalid library".into());
    }
    Ok(path.canonicalize()?)
}
