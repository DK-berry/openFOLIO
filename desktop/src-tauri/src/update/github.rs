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
fn redirect(raw: &str) -> Result<Url> {
    if raw.len() > 8192
        || raw
            .bytes()
            .any(|c| c.is_ascii_control() || c == b'\\' || c == b' ')
        || !(raw.starts_with("https://objects.githubusercontent.com/")
            || raw.starts_with("https://release-assets.githubusercontent.com/"))
    {
        return Err("redirect".into());
    }
    let next = Url::parse(raw)?;
    if !allowed(&next) {
        return Err("redirect".into());
    }
    Ok(next)
}
pub fn fetch(client: &Client, raw: &str) -> Result<Response> {
    if !allowed_download(raw) {
        return Err("not a release asset".into());
    }
    let mut url = Url::parse(raw)?;
    let mut visited = std::collections::HashSet::new();
    let metadata = raw.ends_with("/SHA256SUMS.txt") || raw.ends_with("/latest.json");
    for _ in 0..4 {
        if !visited.insert(url.clone()) {
            break;
        }
        let request = client.get(url.clone());
        let resp = if metadata {
            request.timeout(Duration::from_secs(15))
        } else {
            request
        }
        .send()?;
        if resp.status() == 200 {
            return Ok(resp);
        }
        if !matches!(resp.status().as_u16(), 301 | 302 | 303 | 307 | 308)
            || resp.headers().get_all("location").iter().count() != 1
        {
            break;
        }
        url = redirect(resp.headers().get("location").ok_or("redirect")?.to_str()?)?;
    }
    Err("download refused".into())
}
pub fn small(client: &Client, url: &str, cap: u64) -> Result<String> {
    bounded(fetch(client, url)?, cap)
}
fn bounded(body: impl Read, cap: u64) -> Result<String> {
    let mut s = String::new();
    body.take(cap + 1).read_to_string(&mut s)?;
    if s.len() as u64 > cap {
        return Err("oversized".into());
    }
    Ok(s)
}
const HEAD: &str = "https://github.com/DK-berry/openFOLIO/releases/latest";
const TAG: &str = "https://github.com/DK-berry/openFOLIO/releases/tag/";
fn asset_name(v: &semver::Version) -> Result<String> {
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
    Ok(name)
}

fn fallback_reason(status: Option<u16>) -> Result<&'static str> {
    match status {
        Some(403 | 429) => Ok("rate_limited"),
        None => Ok("api_unavailable"),
        _ => Err("api refused".into()),
    }
}
fn direct(
    status: Option<u16>,
    head: impl FnOnce() -> Result<String>,
    read: impl FnOnce(&str) -> Result<String>,
) -> Result<(Option<Release>, Value)> {
    let reason = fallback_reason(status)?;
    let location = head()?;
    let tag = location.strip_prefix(TAG).ok_or("redirect")?;
    let v = semver::Version::parse(tag.strip_prefix('v').ok_or("tag")?)?;
    if !v.pre.is_empty() || !v.build.is_empty() || tag != format!("v{v}") {
        return Err("non-stable".into());
    }
    let current = semver::Version::parse(env!("CARGO_PKG_VERSION"))?;
    if v < current {
        return Err("downgrade".into());
    }
    let meta = json!({"tag_name":tag,"fallback":reason});
    if v == current {
        return Ok((None, meta));
    }
    let name = asset_name(&v)?;
    let base = format!("{PREFIX}{tag}/");
    let manifest = read(&format!("{base}SHA256SUMS.txt"))?;
    let sha = checksum(&manifest, &name)?;
    Ok((
        Some(Release {
            id: crate::random(),
            version: v.to_string(),
            base,
            name,
            digest: Some(format!("sha256:{sha}")),
            ..Default::default()
        }),
        meta,
    ))
}

pub fn check(client: &Client) -> Result<(Option<Release>, Value)> {
    let status = match client.get(API).timeout(Duration::from_secs(20)).send() {
        Ok(resp) if resp.status() == 200 => {
            let mut meta: Value = serde_json::from_str(&bounded(resp, 2_000_000)?)?;
            let release = parse(&meta)?;
            meta["fallback"] = Value::Null;
            return Ok((release, meta));
        }
        Ok(resp) => Some(resp.status().as_u16()),
        Err(error) if error.is_connect() || error.is_timeout() => None,
        Err(error) => return Err(error.into()),
    };
    direct(
        status,
        || {
            let resp = client.head(HEAD).timeout(Duration::from_secs(20)).send()?;
            if !matches!(resp.status().as_u16(), 301 | 302 | 303 | 307 | 308)
                || resp.headers().get_all("location").iter().count() != 1
            {
                return Err("redirect".into());
            }
            Ok(resp
                .headers()
                .get("location")
                .ok_or("redirect")?
                .to_str()?
                .to_owned())
        },
        |url| small(client, url, 65536),
    )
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
    let name = asset_name(&v)?;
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
    fn fallback_is_status_and_tag_bound() {
        for status in [Some(403), Some(429), None] {
            let name = asset_name(&semver::Version::parse("999.1.2").unwrap()).unwrap();
            let (release, meta) = direct(
                status,
                || Ok(format!("{TAG}v999.1.2")),
                |url| {
                    assert_eq!(url, format!("{PREFIX}v999.1.2/SHA256SUMS.txt"));
                    Ok(format!("{}  {name}", "a".repeat(64)))
                },
            )
            .unwrap();
            let release = release.unwrap();
            assert_eq!(release.size, 0);
            assert_eq!(
                release.digest.unwrap(),
                format!("sha256:{}", "a".repeat(64))
            );
            assert_eq!(
                meta["fallback"],
                if status.is_some() {
                    "rate_limited"
                } else {
                    "api_unavailable"
                }
            );
        }
        assert!(direct(Some(404), || panic!(), |_| panic!()).is_err());
        for location in [
            "https://example.org/v999.1.2",
            "https://github.com/DK-berry/other/releases/tag/v999.1.2",
            "/DK-berry/openFOLIO/releases/tag/v999.1.2",
        ] {
            assert!(direct(Some(403), || Ok(location.to_owned()), |_| panic!()).is_err());
        }
        for tag in [
            "v0.0.1",
            "v999.1.2-alpha",
            "v999.1.2+build",
            "v999.1.2?x",
            "v999.1.2/../a",
            "v999.1.2#x",
            "v999.01.2",
        ] {
            assert!(direct(Some(429), || Ok(format!("{TAG}{tag}")), |_| panic!()).is_err());
        }
        assert!(direct(
            Some(403),
            || Ok(format!("{TAG}v999.1.2")),
            |_| Ok(format!("{}  wrong.exe", "a".repeat(64)))
        )
        .is_err());
        #[cfg(feature = "signed-updates")]
        #[cfg(target_os = "macos")]
        assert!(direct(
            Some(403),
            || Ok(format!("{TAG}v999.1.2")),
            |_| Ok(format!("{}  openFOLIO_999.1.2_arm64.dmg", "a".repeat(64)))
        )
        .is_err());
    }
    #[test]
    fn redirect_boundaries() {
        for bad in [
            "//objects.githubusercontent.com/asset",
            "https://objects.githubusercontent.com:443/asset",
            "https://objects.githubusercontent.com/a#x",
            "https://objects.githubusercontent.com.evil/a",
        ] {
            assert!(redirect(bad).is_err());
        }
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
