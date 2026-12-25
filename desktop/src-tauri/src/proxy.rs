use std::{fs, path::Path, process::Command};

fn normalize(s: &str) -> Option<String> {
    let s = s.trim();
    let raw = if s.contains("://") {
        s.to_owned()
    } else {
        format!("http://{s}")
    };
    let url = tauri::Url::parse(&raw).ok()?;
    (matches!(url.scheme(), "http" | "https")
        && url.host().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
        && url.path() == "/")
        .then(|| url.origin().ascii_serialization())
}
#[cfg(any(target_os = "macos", test))]
fn scutil(data: &str) -> Option<String> {
    let value = |key: &str| {
        data.lines()
            .filter_map(|l| l.split_once(" : "))
            .find(|(k, _)| k.trim() == key)
            .map(|(_, v)| v.trim())
    };
    ["HTTPS", "HTTP"].into_iter().find_map(|scheme| {
        if value(&format!("{scheme}Enable")) != Some("1") {
            return None;
        }
        normalize(&format!(
            "{}:{}",
            value(&format!("{scheme}Proxy"))?,
            value(&format!("{scheme}Port"))?
        ))
    })
}
#[cfg(target_os = "macos")]
fn system() -> Option<String> {
    let out = Command::new("/usr/sbin/scutil")
        .arg("--proxy")
        .output()
        .ok()?;
    scutil(&String::from_utf8_lossy(&out.stdout))
}
#[cfg(any(windows, test))]
fn windows_proxy(v: &str) -> Option<String> {
    let parts = v.split(';').map(str::trim);
    for key in ["https=", "http="] {
        if let Some(proxy) = parts.clone().find_map(|s| s.strip_prefix(key)) {
            return normalize(proxy);
        }
    }
    normalize(v)
}
#[cfg(windows)]
fn system() -> Option<String> {
    use std::os::windows::process::CommandExt;
    let out = Command::new("reg.exe")
        .args([
            "query",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings",
        ])
        .creation_flags(0x08000000)
        .output()
        .ok()?;
    let reg = String::from_utf8_lossy(&out.stdout);
    let value = |key: &str| {
        reg.lines()
            .map(str::split_whitespace)
            .find(|l| l.clone().next() == Some(key))
            .and_then(|mut l| l.nth(2))
    };
    if value("ProxyEnable") == Some("0x1") {
        if let Some(proxy) = value("ProxyServer").and_then(windows_proxy) {
            return Some(proxy);
        }
    }
    let out = Command::new("netsh.exe")
        .args(["winhttp", "show", "proxy"])
        .creation_flags(0x08000000)
        .output()
        .ok()?;
    let proxy = String::from_utf8_lossy(&out.stdout);
    proxy
        .lines()
        .filter_map(|s| s.split_once(':'))
        .map(|(_, s)| s.trim())
        .filter(|v| v.contains(':'))
        .find_map(windows_proxy)
}

pub fn apply(cmd: &mut Command, data: &Path) {
    let detected = system().or_else(|| {
        std::env::var("HTTPS_PROXY")
            .ok()
            .and_then(|s| normalize(&s))
    });
    let user = fs::read_to_string(data.join("proxy.txt")).unwrap_or_default();
    if let Some(p) = &detected {
        cmd.env("OPENFOLIO_SYSTEM_PROXY", p);
    }
    if user.trim() != "direct" {
        if let Some(p) = normalize(&user).or(detected) {
            for key in ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "FOLIO_PROXY_URL"] {
                cmd.env(key, &p);
            }
            cmd.env("NODE_USE_ENV_PROXY", "1");
        }
    }
    cmd.env("NO_PROXY", "127.0.0.1,localhost,::1");
}
pub fn effective(data: &Path) -> Option<String> {
    let user = fs::read_to_string(data.join("proxy.txt")).unwrap_or_default();
    if user.trim() == "direct" {
        return Some(String::new());
    }
    normalize(&user).or_else(system)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn system_formats() {
        assert_eq!(
            scutil(" HTTPEnable : 1\n HTTPProxy : 127.0.0.1\n HTTPPort : 18080").as_deref(),
            Some("http://127.0.0.1:18080")
        );
        assert_eq!(
            windows_proxy("http=x:80;https=localhost:8123").as_deref(),
            Some("http://localhost:8123")
        );
        assert!(scutil("HTTPEnable : 0\nHTTPPort : 90").is_none());
        assert!(normalize("http://user:password@host").is_none());
        assert!(normalize("").is_none());
    }
}
