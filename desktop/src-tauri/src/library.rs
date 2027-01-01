use super::{fs, Command, PathBuf, Result};
use std::path::Path;

pub fn generation_dir_from_version(version: &str) -> String {
    let clean = version.trim().trim_start_matches('v');
    let parsed = semver::Version::parse(clean)
        .unwrap_or_else(|_| panic!("invalid package version for generation directory: {version}"));
    format!("v{}.{}", parsed.major, parsed.minor)
}

pub fn current_generation_dir() -> String {
    generation_dir_from_version(env!("CARGO_PKG_VERSION"))
}

pub fn strip_windows_verbatim_prefix(path: PathBuf) -> PathBuf {
    let Some(raw) = path.to_str() else {
        return path;
    };
    let Some(rest) = raw.strip_prefix(r"\\?\") else {
        return path;
    };
    let bytes = rest.as_bytes();
    if bytes.len() >= 2
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes.len() == 2 || bytes[2] == b'\\' || bytes[2] == b'/')
    {
        return PathBuf::from(rest);
    }
    if rest.len() > 4
        && rest.is_char_boundary(4)
        && rest[..4].eq_ignore_ascii_case(r"UNC\")
        && !rest[4..].starts_with('\\')
    {
        return PathBuf::from(format!(r"\\{}", &rest[4..]));
    }
    path
}

// A session gets a new, unpublished directory until the engine confirms
// migration and health. Never pass the old active-library to the new engine.
pub fn plan(original: &Path) -> Result<(PathBuf, PathBuf)> {
    let versions = original.join(current_generation_dir());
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
    match root.join("next-library").symlink_metadata() {
        Ok(_) => selection(root, true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => selection(root, false),
        Err(e) => Err(e.into()),
    }
}

fn selection(root: &Path, pending: bool) -> Result<PathBuf> {
    let marker = root.join(if pending {
        "next-library"
    } else {
        "active-library"
    });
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
        || path.canonicalize()?.parent() != Some(root.canonicalize()?.as_path())
    {
        return Err("missing library".into());
    }
    match path.join("app.db").symlink_metadata() {
        Ok(meta) if meta.is_file() => {}
        Ok(_) => return Err("invalid library file".into()),
        Err(e) if pending && e.kind() == std::io::ErrorKind::NotFound => {
            // Keep the requested path. Only the engine, under both locks, can
            // validate the active DB and retire this request without opening it.
            let current = selection(root, false)?.join("app.db").symlink_metadata()?;
            if !current.is_file() || current.len() == 0 {
                return Err("invalid current library".into());
            }
        }
        Err(e) => return Err(e.into()),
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
    Ok(strip_windows_verbatim_prefix(path.canonicalize()?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generation_dir_derives_major_and_minor_without_bare_major_collision() {
        assert_eq!(generation_dir_from_version("0.19.1"), "v0.19");
        assert_eq!(generation_dir_from_version("1.0.0"), "v1.0");
        assert_ne!(generation_dir_from_version("1.0.0"), "v1");
        assert_eq!(generation_dir_from_version("1.2.3-rc.1"), "v1.2");
        assert_eq!(generation_dir_from_version("v2.10.4"), "v2.10");
        assert_eq!(
            current_generation_dir(),
            generation_dir_from_version(env!("CARGO_PKG_VERSION"))
        );
    }

    #[test]
    fn windows_verbatim_prefix_is_stripped_safely_including_unicode_and_spaces() {
        let cases = [
            (
                r"\\?\C:\Users\测试 用户\AppData\Roaming\openFOLIO",
                r"C:\Users\测试 用户\AppData\Roaming\openFOLIO",
            ),
            (
                r"\\?\D:\Research Space\中文 目录\Folio Library\data",
                r"D:\Research Space\中文 目录\Folio Library\data",
            ),
            (r"\\?\C:\", r"C:\"),
            (
                r"\\?\UNC\fileserver\科研 共享\openFOLIO",
                r"\\fileserver\科研 共享\openFOLIO",
            ),
            (
                r"\\?\unc\NAS\Lab Data\openFOLIO",
                r"\\NAS\Lab Data\openFOLIO",
            ),
            (
                r"C:\Users\测试 用户\AppData\Roaming\openFOLIO",
                r"C:\Users\测试 用户\AppData\Roaming\openFOLIO",
            ),
            (r"\\server\share\openFOLIO", r"\\server\share\openFOLIO"),
            (
                "/Users/测试 用户/Library/Application Support/openFOLIO",
                "/Users/测试 用户/Library/Application Support/openFOLIO",
            ),
            (
                r"\\?\Volume{12345678-1234-1234-1234-123456789abc}\openFOLIO",
                r"\\?\Volume{12345678-1234-1234-1234-123456789abc}\openFOLIO",
            ),
            (r"\\?\UNC\", r"\\?\UNC\"),
        ];
        for (input, expected) in cases {
            assert_eq!(
                strip_windows_verbatim_prefix(PathBuf::from(input)),
                PathBuf::from(expected),
                "input={input}"
            );
        }
    }
}
