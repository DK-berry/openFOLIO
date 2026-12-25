use super::*;
use reqwest::blocking::{Client, Response};
use reqwest::Url;
pub const PREFIX: &str = "https://github.com/DK-berry/openFOLIO/releases/download/";
const API: &str = "https://api.github.com/repos/DK-berry/openFOLIO/releases/latest";
pub fn client(data: &Path) -> Result<Client> {
    let mut builder = Client::builder()
        .https_only(true)
        .user_agent("openFOLIO-updater")
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(600))
        .redirect(reqwest::redirect::Policy::none());
    if let Some(proxy) = crate::proxy::effective(data) {
        builder = builder.no_proxy();
        if !proxy.is_empty() {
            builder = builder.proxy(reqwest::Proxy::all(proxy)?);
        }
    }
    Ok(builder.build()?)
}
fn allowed_download(raw: &str) -> bool {
    let Some((tag, asset)) = raw.strip_prefix(PREFIX).and_then(|s| s.split_once('/')) else {
        return false;
    };
    let Some(version) = tag
        .strip_prefix('v')
        .and_then(|s| semver::Version::parse(s).ok())
    else {
        return false;
    };
    version.pre.is_empty()
        && version.build.is_empty()
        && (matches!(asset, "SHA256SUMS.txt" | "latest.json")
            || asset == format!("openFOLIO_{version}_arm64.dmg")
            || ["darwin-aarch64.app.tar.gz", "windows-x86_64-setup.exe"]
                .iter()
                .any(|suffix| asset == format!("openFOLIO-{version}-{suffix}")))
}
const LATEST: &str = "https://github.com/DK-berry/openFOLIO/releases/latest/download/latest.json";
fn allowed(url: &Url) -> bool {
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && url.fragment().is_none()
        && matches!(
            url.host_str(),
            Some("objects.githubusercontent.com" | "release-assets.githubusercontent.com")
        )
}
pub fn fetch(client: &Client, raw: &str) -> Result<Response> {
    if raw != API && raw != LATEST && !allowed_download(raw) {
        return Err("not a release asset".into());
    }
    let mut url = Url::parse(raw)?;
    for _ in 0..4 {
        let resp = client.get(url.clone()).send()?;
        if resp.status() == 200 {
            return Ok(resp);
        }
        if !resp.status().is_redirection() {
            break;
        }
        url = url.join(resp.headers().get("location").ok_or("redirect")?.to_str()?)?;
        if !(allowed(&url)
            || (raw == LATEST
                && allowed_download(url.as_str())
                && url.path().ends_with("/latest.json")))
        {
            break;
        }
    }
    Err("download refused".into())
}
pub fn small(client: &Client, url: &str, cap: u64) -> Result<String> {
    let mut s = String::new();
    fetch(client, url)?.take(cap + 1).read_to_string(&mut s)?;
    if s.len() as u64 > cap {
        return Err("oversized".into());
    }
    Ok(s)
}
pub fn check(client: &Client) -> Result<(Option<Release>, Value)> {
    let meta: Value = serde_json::from_str(&small(client, API, 2_000_000)?)?;
    Ok((parse(&meta)?, meta))
}
pub fn parse(meta: &Value) -> Result<Option<Release>> {
    if meta["draft"] != false || meta["prerelease"] != false {
        return Err("non-stable".into());
    }
    let tag = meta["tag_name"].as_str().ok_or("tag")?;
    let v = semver::Version::parse(tag.strip_prefix('v').ok_or("tag")?)?;
    if !v.pre.is_empty() || !v.build.is_empty() {
        return Err("tag".into());
    }
    if v <= semver::Version::parse(env!("CARGO_PKG_VERSION"))? {
        return Ok(None);
    }
    let name = match (
        std::env::consts::OS,
        std::env::consts::ARCH,
        cfg!(feature = "signed-updates"),
    ) {
        ("macos", "aarch64", false) => format!("openFOLIO_{v}_arm64.dmg"),
        ("macos", "aarch64", true) => format!("openFOLIO-{v}-darwin-aarch64.app.tar.gz"),
        ("windows", "x86_64", _) => format!("openFOLIO-{v}-windows-x86_64-setup.exe"),
        _ => return Err("unsupported".into()),
    };
    let base = format!("{PREFIX}{tag}/");
    let assets = meta["assets"].as_array().ok_or("no assets")?;
    let find = |key: &str| -> Result<&Value> {
        let mut matching = assets.iter().filter(|a| a["name"] == key);
        let a = matching.next().ok_or("missing asset")?;
        if matching.next().is_some()
            || a["state"] != "uploaded"
            || a["browser_download_url"] != format!("{base}{key}")
        {
            return Err("ambiguous".into());
        }
        Ok(a)
    };
    find("SHA256SUMS.txt")?;
    let package = find(&name)?;
    let size = package["size"]
        .as_u64()
        .filter(|s| *s > 0 && *s <= 1_073_741_824)
        .ok_or("size")?;
    let digest = package["digest"].as_str().map(str::to_owned);
    Ok(Some(Release {
        id: crate::random(),
        version: v.to_string(),
        name,
        size,
        base,
        digest,
        notes: meta["body"]
            .as_str()
            .unwrap_or_default()
            .chars()
            .take(16000)
            .collect(),
        ..Default::default()
    }))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn redirect_boundaries() {
        for url in [
            "https://github.com.evil.example/",
            "http://objects.githubusercontent.com/x",
            "https://bad@objects.githubusercontent.com/y",
            "https://127.0.0.1/x",
        ] {
            assert!(!allowed(&Url::parse(url).unwrap()));
        }
        assert!(allowed(
            &Url::parse("https://release-assets.githubusercontent.com/a").unwrap()
        ));
    }
    #[test]
    fn release_assets_are_exact() {
        assert!(allowed_download(&format!("{PREFIX}v1.2.3/latest.json")));
        assert!(allowed_download(&format!(
            "{PREFIX}v1.2.3/openFOLIO_1.2.3_arm64.dmg"
        )));
        for asset in [
            "v1.2.3/../latest.json",
            "v1.2.3/latest.json?x",
            "v1.2.3-beta/latest.json",
            "v1.2.3/openFOLIO_2.0.0_arm64.dmg",
            "v1.2.3/not-an-asset",
        ] {
            assert!(!allowed_download(&format!("{PREFIX}{asset}")));
        }
        let mut assets = vec![];
        for suffix in [
            "SHA256SUMS.txt",
            "openFOLIO_999.0.0_arm64.dmg",
            "openFOLIO-999.0.0-darwin-aarch64.app.tar.gz",
            "openFOLIO-999.0.0-windows-x86_64-setup.exe",
        ] {
            assets.push(json!({"name":suffix,"size":7,"state":"uploaded","browser_download_url":format!("{PREFIX}v999.0.0/{suffix}")}));
        }
        let mut m = json!({"draft":false,"prerelease":false,"tag_name":"v999.0.0","assets":assets});
        assert_eq!(parse(&m).unwrap().unwrap().size, 7);
        m["assets"][0]["browser_download_url"] = json!("https://example.org/SHA256SUMS.txt");
        assert!(parse(&m).is_err());
    }
    #[test]
    fn release_identity() {
        let mut m = json!({"draft":false,"prerelease":false,"tag_name":"v999.0.0","assets":[]});
        assert!(parse(&m).is_err());
        m["tag_name"] = json!("v0.0.1");
        assert!(parse(&m).unwrap().is_none());
        m["tag_name"] = json!("v999.1.1-beta");
        assert!(parse(&m).is_err());
    }
}
