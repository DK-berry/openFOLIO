#![cfg(not(feature = "signed-updates"))]
use super::{Path, Result};
use serde_json::{json, Value};
use std::process::Command;
#[cfg(target_os = "macos")]
pub fn launch(file: &Path) -> Result<Value> {
    if !Command::new("/usr/bin/hdiutil")
        .arg("verify")
        .arg(file)
        .status()?
        .success()
    {
        return Err("invalid disk image".into());
    }
    if !Command::new("/usr/bin/hdiutil")
        .args(["attach", "-readonly", "-autoopen"])
        .arg(file)
        .status()?
        .success()
    {
        return Err("cannot mount disk".into());
    }
    Ok(json!({"ok":true,"mode":"dmg_opened"}))
}
#[cfg(windows)]
pub fn launch(file: &Path) -> Result<Value> {
    use std::io::Read;
    use std::os::windows::process::CommandExt;
    let mut header = [0; 2];
    std::fs::File::open(file)?.read_exact(&mut header)?;
    if &header != b"MZ" {
        return Err("invalid installer".into());
    }
    // Parent is the shell, outside the kill-on-close job assigned only to Node.
    Command::new(file)
        .creation_flags(0x01000000 | 0x00000200)
        .spawn()?;
    Ok(json!({"ok":true,"mode":"nsis_launched"}))
}
