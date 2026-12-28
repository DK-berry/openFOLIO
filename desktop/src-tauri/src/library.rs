use super::{fs, Command, PathBuf, Result};
use std::path::Path;

// A session gets a new, unpublished directory until the engine confirms
// migration and health. Never pass the old active-library to the new engine.
pub fn plan(original: &Path) -> Result<(PathBuf, PathBuf)> {
    let versions = original.join("v0.16");
    if !original.symlink_metadata()?.is_dir() {
        return Err("invalid library root".into());
    }
    match versions.symlink_metadata() {
        Ok(meta) if !meta.is_dir() => return Err("invalid versions directory".into()),
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
        _ => {}
    }
    let entry = versions.join("entry");
    let id = match entry.symlink_metadata() {
        Ok(meta) if meta.is_dir() => {
            let marker = entry.join("current");
            let file = marker.symlink_metadata()?;
            if !file.is_file() || file.len() != 32 {
                return Err("invalid generation marker".into());
            }
            fs::read_to_string(marker)?
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let fresh = versions.join(&super::random()[..32]);
            return Ok((fresh.clone(), fresh));
        }
        _ => return Err("invalid generation marker".into()),
    };
    if id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("invalid generation".into());
    }
    let root = versions.join(id);
    if !root.symlink_metadata()?.is_dir() {
        return Err("missing generation".into());
    }
    let data = active_library(&root)?;
    Ok((root, data))
}

fn active_library(root: &Path) -> Result<PathBuf> {
    let pending = root.join("next-library");
    let marker = match pending.symlink_metadata() {
        Ok(_) => pending,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => root.join("active-library"),
        Err(e) => return Err(e.into()),
    };
    let meta = marker.symlink_metadata()?;
    if !meta.is_file() || meta.len() > 64 {
        return Err("invalid marker".into());
    }
    let id = fs::read_to_string(marker)?;
    if id == "base" && root.join("app.db").symlink_metadata()?.is_file() {
        return Ok(root.to_owned());
    }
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
pub fn choose(english: bool) -> Result<PathBuf> {
    let prompt = if english {
        "Select a legacy Folio data directory"
    } else {
        "请选择旧版 Folio 数据目录"
    };
    #[cfg(target_os = "macos")]
    let result = Command::new("/usr/bin/osascript")
        .args([
            "-e",
            &format!("POSIX path of (choose folder with prompt \"{prompt}\")"),
        ])
        .output()?;
    #[cfg(windows)]
 let result=Command::new("powershell.exe").env("OPENFOLIO_FOLDER_PROMPT", prompt).args(["-NoProfile","-NonInteractive","-STA","-Command","Add-Type -AssemblyName System.Windows.Forms; $d=New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description=$env:OPENFOLIO_FOLDER_PROMPT; if ($d.ShowDialog() -eq 'OK') { [Console]::OutputEncoding=[Text.Encoding]::UTF8; [Console]::WriteLine($d.SelectedPath) }"]).output()?;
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
