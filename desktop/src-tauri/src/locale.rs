use super::{json, random, Value};
use std::{
    fs::{self, OpenOptions},
    io::{self, Write},
    path::Path,
};

const FILE: &str = "ui-preferences.v1.json";
const SYSTEM: &str = "system";
const EN: &str = "en-US";
const ZH: &str = "zh-CN";

fn preference(value: &str) -> Option<&'static str> {
    [SYSTEM, ZH, EN].into_iter().find(|v| value == *v)
}

fn language(tag: &str) -> Option<&'static str> {
    match tag
        .split(['-', '_', '.'])
        .next()?
        .to_ascii_lowercase()
        .as_str()
    {
        "en" => Some(EN),
        "zh" => Some(ZH),
        _ => None,
    }
}

#[cfg(target_os = "macos")]
fn system_language() -> Option<&'static str> {
    let output = std::process::Command::new("/usr/bin/defaults")
        .args(["read", "-g", "AppleLanguages"])
        .output()
        .ok()?;
    String::from_utf8(output.stdout)
        .ok()?
        .split(['(', ')', ','])
        .find_map(|tag| language(tag.trim().trim_matches('"')))
}

#[cfg(windows)]
fn system_language() -> Option<&'static str> {
    use windows_sys::Win32::Globalization::{GetUserPreferredUILanguages, MUI_LANGUAGE_NAME};
    let mut buffer = [0u16; 4096];
    let mut count = 0;
    let mut size = buffer.len() as u32;
    // SAFETY: size is the number of UTF-16 units available in buffer.
    if unsafe {
        GetUserPreferredUILanguages(
            MUI_LANGUAGE_NAME,
            &mut count,
            buffer.as_mut_ptr(),
            &mut size,
        )
    } == 0
    {
        return None;
    }
    buffer
        .split(|c| *c == 0)
        .take(count as usize)
        .find_map(|tag| language(&String::from_utf16_lossy(tag)))
}

fn read(root: &Path) -> Option<&'static str> {
    if !root.is_absolute() || !root.symlink_metadata().ok()?.is_dir() {
        return None;
    }
    let file = root.join(FILE);
    let meta = file.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() > 256 {
        return None;
    }
    let raw: Value = serde_json::from_slice(&fs::read(file).ok()?).ok()?;
    if raw["v"] != 1 {
        return None;
    }
    preference(raw["preference"].as_str()?)
}

// Kept by the native control loop, outside any active/next library. A language
// change publishes one complete file before becoming visible to the webview.
#[derive(Clone, Copy)]
pub struct UiLocale {
    preference: &'static str,
    system: &'static str,
}

impl UiLocale {
    pub fn load(root: &Path) -> Self {
        Self {
            preference: read(root).unwrap_or(SYSTEM),
            system: system_language().unwrap_or(ZH),
        }
    }

    pub fn english(&self) -> bool {
        self.preference == EN || (self.preference == SYSTEM && self.system == EN)
    }

    pub fn state(&self) -> Value {
        json!({"preference":self.preference,"locale": if self.english() { EN } else { ZH }})
    }

    pub fn save(&mut self, root: &Path, next: &str) -> io::Result<()> {
        let next = preference(next).ok_or(io::ErrorKind::InvalidInput)?;
        if !root.is_absolute() || !root.symlink_metadata()?.is_dir() {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let path = root.join(FILE);
        match path.symlink_metadata() {
            Ok(meta) if !meta.is_file() => return Err(io::ErrorKind::InvalidInput.into()),
            Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
        let temp = root.join(format!(".ui-{}.tmp", random()));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temp)?;
        let result = (|| {
            writeln!(file, "{}", json!({"v":1,"preference":next}))?;
            file.sync_all()?;
            drop(file);
            fs::rename(&temp, path)
        })();
        if result.is_err() {
            let _ = fs::remove_file(temp);
        } else {
            self.preference = next;
            #[cfg(unix)]
            let _ = fs::File::open(root).and_then(|dir| dir.sync_all());
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn languages_are_normalized_only_during_detection() {
        assert_eq!(language("zh-Hant-TW"), Some(ZH));
        assert_eq!(language("en_GB.UTF-8"), Some(EN));
        assert_eq!(language("fr-FR"), None);
        assert_eq!(language("english"), None);
        assert_eq!(preference("en"), None);
    }

    #[test]
    fn locale_survives_restart_and_a_library_switch() {
        let root = std::env::temp_dir().join(random());
        fs::create_dir(&root).unwrap();
        let mut state = UiLocale {
            preference: SYSTEM,
            system: EN,
        };
        assert!(state.english());
        state.save(&root, ZH).unwrap();
        assert!(!state.english());
        fs::create_dir(root.join("restored")).unwrap();
        assert_eq!(UiLocale::load(&root).state()["locale"], ZH);
        assert!(state.save(&root, "bogus").is_err());
        assert_eq!(read(&root), Some(ZH));
        state.save(&root, EN).unwrap();
        assert_eq!(read(&root), Some(EN));
        state.save(&root, SYSTEM).unwrap();
        assert_eq!(read(&root), Some(SYSTEM));
        assert!(state.english());
        fs::write(root.join(FILE), r#"{"v":2,"preference":"en-US"}"#).unwrap();
        assert_eq!(read(&root), None);
        fs::write(root.join(FILE), [0; 257]).unwrap();
        assert_eq!(read(&root), None);
        fs::remove_file(root.join(FILE)).unwrap();
        fs::create_dir(root.join(FILE)).unwrap();
        assert!(state.save(&root, ZH).is_err());
        assert_eq!(state.state()["preference"], SYSTEM);
        fs::remove_dir_all(root).unwrap();
    }
}
