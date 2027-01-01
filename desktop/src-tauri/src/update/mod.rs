mod github;
mod install;
use crate::{random, Result};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::{Duration, Instant},
};
#[derive(Default)]
pub struct State {
    release: Mutex<Option<Release>>,
    cancel: AtomicBool,
}
#[derive(Default)]
pub struct Release {
    id: String,
    version: String,
    name: String,
    size: u64,
    base: String,
    notes: String,
    digest: Option<String>,
    sha: String,
    token: Option<(String, Instant)>,
    #[cfg(feature = "signed-updates")]
    signed: Option<tauri_plugin_updater::Update>,
}
fn dir(data: &Path) -> Result<PathBuf> {
    let path = data.join("updates");
    if !path.try_exists()? {
        fs::create_dir(&path)?;
    }
    if !path.symlink_metadata()?.is_dir()
        || path.canonicalize()?.parent() != Some(data.canonicalize()?.as_path())
    {
        return Err("invalid staging".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700))?;
    }
    Ok(path)
}
pub fn error_code(reason: &str) -> &'static str {
    match reason {
        "manifest" | "length" | "checksum" | "asset digest" | "size" | "mismatch" | "oversized"
        | "tampered" => "UPDATE_INTEGRITY",
        "next generation" | "install the next generation separately" => "UPDATE_NEXT_GENERATION",
        _ => "NATIVE_OPERATION_FAILED",
    }
}

fn ensure_same_generation_for_install(current: &str, target: &str) -> Result<()> {
    if !same_generation(current, target)? {
        return Err("install the next generation separately".into());
    }
    Ok(())
}

fn build_check_response(
    current: &str,
    release: Option<&Release>,
    meta: &Value,
    signed_channel: bool,
) -> Result<Value> {
    let metadata = |mut value: Value| {
        if let Some(reason) = meta["fallback"].as_str() {
            value["metadataSource"] = json!("direct_fallback");
            value["fallbackReason"] = json!(reason);
        } else {
            value["metadataSource"] = json!("github_api");
        }
        value
    };
    let url = format!(
        "https://github.com/DK-berry/openFOLIO/releases/tag/{}",
        meta["tag_name"].as_str().ok_or("tag")?
    );
    let published = &meta["published_at"];
    let Some(r) = release else {
        let latest = meta["tag_name"]
            .as_str()
            .ok_or("tag")?
            .trim_start_matches('v');
        let notes: String = meta["body"]
            .as_str()
            .unwrap_or_default()
            .chars()
            .take(16000)
            .collect();
        return Ok(metadata(json!({
            "available": false,
            "nextGeneration": false,
            "current": current,
            "latest": latest,
            "publishedAt": published,
            "releaseUrl": url,
            "notesZh": notes,
            "notesEn": notes
        })));
    };
    let next_generation = !same_generation(current, &r.version)?;
    Ok(metadata(json!({
        "current": current,
        "available": true,
        "nextGeneration": next_generation,
        "latest": r.version,
        "publishedAt": published,
        "releaseUrl": url,
        "notesZh": r.notes,
        "notesEn": r.notes,
        "runId": r.id,
        "channel": if signed_channel { "signed" } else { "community" },
        "asset": { "name": r.name, "size": r.size }
    })))
}
fn package_part(name: &str) -> bool {
    let Some(name) = name.strip_suffix(".part") else {
        return false;
    };
    let version = name
        .strip_prefix("openFOLIO_")
        .and_then(|s| s.strip_suffix("_arm64.dmg"))
        .or_else(|| {
            name.strip_prefix("openFOLIO-").and_then(|s| {
                s.strip_suffix("-windows-x86_64-setup.exe")
                    .or_else(|| s.strip_suffix("-darwin-aarch64.app.tar.gz"))
            })
        });
    version
        .and_then(|s| semver::Version::parse(s).ok())
        .is_some_and(|v| v.pre.is_empty() && v.build.is_empty())
}
// Closing one descriptor need not release a lock while a duplicate is
// open (for example, during a concurrent process launch on Unix).
struct UpdateLock(File);
impl Drop for UpdateLock {
    fn drop(&mut self) {
        let _ = self.0.unlock();
    }
}
fn update_lock(root: &Path) -> Result<UpdateLock> {
    let path = root.join(".update-lock");
    if let Ok(meta) = path.symlink_metadata() {
        if !meta.is_file() {
            return Err("unsafe lock".into());
        }
    }
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)?;
    lock.try_lock()?;
    Ok(UpdateLock(lock))
}
impl State {
    pub fn cleanup(&self, data: &Path) -> Result<()> {
        let guard = self.release.try_lock().map_err(|_| "busy")?;
        if guard.is_some() {
            return Ok(());
        }
        let root = dir(data)?;
        let _lock = update_lock(&root)?;
        for entry in fs::read_dir(&root)? {
            let entry = entry?;
            if !package_part(&entry.file_name().to_string_lossy()) || !entry.file_type()?.is_file()
            {
                continue;
            }
            let meta = entry.metadata()?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                if meta.nlink() != 1 || meta.uid() != root.metadata()?.uid() {
                    continue;
                }
            }
            if meta.modified()?.elapsed().unwrap_or_default() >= Duration::from_secs(24 * 3600) {
                let file = File::open(entry.path())?;
                if file.try_lock().is_ok() {
                    fs::remove_file(entry.path())?;
                }
            }
        }
        Ok(())
    }
}
#[test]
fn cleanup_owns_only_expired_inactive_parts() {
    let root = std::env::temp_dir().join(random());
    fs::create_dir(&root).unwrap();
    let folder = dir(&root).unwrap();
    let files = [
        "openFOLIO_0.6.0_arm64.dmg.part",
        "openFOLIO_0.6.0_arm64.dmg",
        "other.part",
        "openFOLIO-1.0.0-windows-x86_64-setup.exe.part",
    ];
    for (i, name) in files.iter().enumerate() {
        let f = File::create(folder.join(name)).unwrap();
        if i != 3 {
            f.set_modified(std::time::SystemTime::now() - Duration::from_secs(100000))
                .unwrap();
        }
    }
    let state = State::default();
    let held = update_lock(&folder).unwrap();
    assert!(state.cleanup(&root).is_err());
    // Model a child still holding the same open file description. The next
    // operation must be able to start before the child closes its handle.
    #[cfg(unix)]
    let duplicate = held.0.try_clone().unwrap();
    drop(held);
    let file = File::open(folder.join(files[0])).unwrap();
    file.try_lock().unwrap();
    state.cleanup(&root).unwrap();
    assert!(folder.join(files[0]).exists());
    #[cfg(unix)]
    drop(duplicate);
    file.unlock().unwrap();
    drop(file);
    state.cleanup(&root).unwrap();
    for (i, name) in files.iter().enumerate() {
        assert_eq!(folder.join(name).exists(), i != 0);
    }
    assert_eq!(error_code("checksum"), "UPDATE_INTEGRITY");
    assert_eq!(error_code("connection"), "NATIVE_OPERATION_FAILED");
    fs::remove_dir_all(root).unwrap();
}
fn checksum(text: &str, name: &str) -> Result<String> {
    let mut all = std::collections::HashMap::new();
    for line in text.lines() {
        let (digest, file) = line
            .split_once("  ")
            .or_else(|| line.split_once(" *"))
            .ok_or("manifest")?;
        if digest.len() != 64
            || !digest.bytes().all(|c| c.is_ascii_hexdigit())
            || file.is_empty()
            || file.starts_with('.')
            || !file
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
            || all
                .insert(file.to_ascii_lowercase(), (file, digest))
                .is_some()
        {
            return Err("manifest".into());
        }
    }
    let (_, sha) = all
        .get(&name.to_ascii_lowercase())
        .filter(|(f, _)| *f == name)
        .ok_or("manifest")?;
    Ok(sha.to_ascii_lowercase())
}
fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
fn hash_file(path: &Path, size: u64) -> Result<String> {
    let meta = path.symlink_metadata()?;
    if !meta.is_file() || meta.len() != size {
        return Err("file".into());
    }
    let mut file = File::open(path)?;
    let mut h = Sha256::new();
    let mut buffer = [0; 65536];
    loop {
        let n = file.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        h.update(&buffer[..n]);
    }
    Ok(hex(&h.finalize()))
}
fn copy_verified(
    mut input: impl Read,
    path: &Path,
    r: &Release,
    cancel: &AtomicBool,
    emit: &impl Fn(Value),
) -> Result<u64> {
    let mut file = OpenOptions::new().create_new(true).write(true).open(path)?;
    let start = Instant::now();
    let mut tick = start;
    let mut buf = [0; 65536];
    let mut n = 0u64;
    let mut h = Sha256::new();
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err("cancelled".into());
        }
        let len = input.read(&mut buf)?;
        if len == 0 {
            break;
        }
        n += len as u64;
        if n > 1_073_741_824 || (r.size > 0 && n > r.size) {
            return Err("size".into());
        }
        file.write_all(&buf[..len])?;
        h.update(&buf[..len]);
        if tick.elapsed() >= Duration::from_millis(200) || n == r.size {
            let speed = n as f64 / start.elapsed().as_secs_f64().max(0.001);
            emit(
                json!({"downloadedBytes":n,"totalBytes":r.size,"percent":(100*n).checked_div(r.size).unwrap_or_default(),"speedBps":speed as u64,"etaSec":(r.size.saturating_sub(n) as f64/speed).ceil() as u64}),
            );
            tick = Instant::now();
        }
    }
    if n == 0 || (r.size > 0 && n != r.size) || hex(&h.finalize()) != r.sha {
        return Err("checksum".into());
    }
    file.sync_all()?;
    Ok(n)
}
impl State {
    pub fn execute<R: tauri::Runtime>(
        &self,
        app: &tauri::AppHandle<R>,
        data: &Path,
        msg: &Value,
        emit: impl Fn(Value),
    ) -> Result<Value> {
        let op = msg["op"].as_str().ok_or("missing op")?;
        if op == "cancel_update" {
            self.cancel.store(true, Ordering::SeqCst);
            if let Ok(mut guard) = self.release.try_lock() {
                if let Some(r) = guard.as_mut() {
                    r.token = None;
                    let root = dir(data)?;
                    let _lock = update_lock(&root)?;
                    let _ = fs::remove_file(root.join(format!("{}.part", r.name)));
                    let _ = fs::remove_file(root.join(&r.name));
                }
            }
            return Ok(json!({"ok":true}));
        }
        let mut guard = self.release.try_lock().map_err(|_| "busy")?;
        if op == "check_update" {
            *guard = None;
            let client = github::client(data)?;
            #[cfg_attr(not(feature = "signed-updates"), allow(unused_mut))]
            let (mut release, meta) = github::check(&client)?;
            let current = env!("CARGO_PKG_VERSION");
            #[cfg(feature = "signed-updates")]
            if let Some(r) = release.as_mut() {
                // Signed installers replace the running bundle. Each library
                // generation needs a separate installation for paired rollback,
                // so only fetch signed in-place metadata within the same generation.
                if same_generation(current, &r.version)? {
                    use tauri_plugin_updater::UpdaterExt;
                    let raw: Value = serde_json::from_str(&github::small(
                        &client,
                        &format!("{}latest.json", r.base),
                        1_000_000,
                    )?)?;
                    let update = app
                        .updater()?
                        .restore_update(raw)?
                        .ok_or("signed metadata")?;
                    if update.version != r.version
                        || update.download_url.as_str() != format!("{}{}", r.base, r.name)
                        || update.signature.is_empty()
                    {
                        return Err("signature metadata".into());
                    }
                    r.signed = Some(update);
                }
            }
            let info = build_check_response(
                current,
                release.as_ref(),
                &meta,
                cfg!(feature = "signed-updates"),
            )?;
            *guard = release;
            return Ok(info);
        }
        if !matches!(op, "download_update" | "verify_update" | "install_update") {
            return Err("unknown operation".into());
        }
        let r = guard.as_mut().ok_or("check first")?;
        if msg["runId"] != r.id {
            return Err("stale".into());
        }
        ensure_same_generation_for_install(env!("CARGO_PKG_VERSION"), &r.version)?;
        let root = dir(data)?;
        let _lock = update_lock(&root)?;
        let final_path = root.join(&r.name);
        let part = root.join(format!("{}.part", r.name));
        if op == "download_update" {
            self.cancel.store(false, Ordering::SeqCst);
            r.token = None;
            let client = github::client(data)?;
            let manifest = github::small(&client, &format!("{}SHA256SUMS.txt", r.base), 65536)?;
            r.sha = checksum(&manifest, &r.name)?;
            if r.digest
                .as_ref()
                .is_some_and(|d| d != &format!("sha256:{}", r.sha))
            {
                return Err("asset digest".into());
            }
            let body = github::fetch(&client, &format!("{}{}", r.base, r.name))?;
            if let Some(n) = body.content_length() {
                if n == 0 || n > 1_073_741_824 || (r.size > 0 && n != r.size) {
                    return Err("length".into());
                }
                r.size = n;
            }
            if part.try_exists()? {
                fs::remove_file(&part)?
            }
            let result = copy_verified(body, &part, r, &self.cancel, &emit).and_then(|size| {
                r.size = size;
                if self.cancel.load(Ordering::SeqCst) {
                    Err("cancelled".into())
                } else {
                    Ok(())
                }
            });
            if let Err(e) = result {
                let _ = fs::remove_file(&part);
                return Err(e);
            }
            return Ok(json!({"manifest":manifest,"fileName":r.name,"sha256":r.sha,"size":r.size}));
        }
        if self.cancel.load(Ordering::SeqCst)
            || msg["fileName"] != r.name
            || msg["sha256"] != r.sha
            || r.sha.is_empty()
        {
            return Err("invalid update".into());
        }
        if op == "verify_update" {
            let result = (|| -> Result<()> {
                if hash_file(&part, r.size)? != r.sha {
                    return Err("mismatch".into());
                }
                #[cfg(feature = "signed-updates")]
                r.signed
                    .as_ref()
                    .ok_or("missing signature")?
                    .verify(&fs::read(&part)?)?;
                if final_path.try_exists()? {
                    fs::remove_file(&final_path)?
                }
                fs::rename(&part, &final_path)?;
                Ok(())
            })();
            if let Err(e) = result {
                let _ = fs::remove_file(part);
                return Err(e);
            }
            let token = random();
            r.token = Some((token.clone(), Instant::now()));
            return Ok(json!({"installToken":token,"sha256":r.sha,"fileName":r.name}));
        }
        if op != "install_update" {
            return Err("unknown operation".into());
        }
        let (token, time) = r.token.take().ok_or("not verified")?;
        if msg["installToken"] != token || time.elapsed() > Duration::from_secs(600) {
            return Err("expired".into());
        }
        if hash_file(&final_path, r.size).ok().as_ref() != Some(&r.sha) {
            let _ = fs::remove_file(final_path);
            return Err("tampered".into());
        }
        #[cfg(feature = "signed-updates")]
        {
            let updater = r.signed.as_ref().ok_or("missing signature")?;
            let bytes = fs::read(&final_path)?;
            // Reverify the exact owned bytes passed to the installer.
            if hex(&Sha256::digest(&bytes)) != r.sha || updater.verify(&bytes).is_err() {
                let _ = fs::remove_file(final_path);
                return Err("signature mismatch".into());
            }
            updater.install(bytes)?;
            app.request_restart();
            Ok(json!({"ok":true,"mode":"restarting"}))
        }
        #[cfg(not(feature = "signed-updates"))]
        {
            let _ = app;
            install::launch(&final_path)
        }
    }
}
fn same_generation(current: &str, release: &str) -> Result<bool> {
    let current = semver::Version::parse(current)?;
    let release = semver::Version::parse(release)?;
    Ok((current.major, current.minor) == (release.major, release.minor))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signed_installers_cannot_replace_an_older_generation() {
        let current = env!("CARGO_PKG_VERSION");
        assert!(same_generation("0.19.0", current).unwrap());
        assert!(same_generation(current, "0.19.1").unwrap());
        assert!(same_generation(current, "0.19.2").unwrap());
        for previous in [
            "0.9.0", "0.10.0", "0.11.0", "0.12.0", "0.13.0", "0.14.0", "0.15.0", "0.16.0",
            "0.17.0", "0.18.0",
        ] {
            assert!(!same_generation(previous, current).unwrap());
            assert!(!same_generation(current, previous).unwrap());
        }
        assert!(!same_generation(current, "1.0.0").unwrap());
        assert!(!same_generation(current, "1.19.0").unwrap());
    }

    #[test]
    fn cross_generation_check_returns_structured_next_generation_and_install_rejects_with_code() {
        let meta = json!({
            "tag_name": "v1.0.0",
            "published_at": "2027-01-01T00:00:00Z",
            "body": "openFOLIO 1.0.0 release notes"
        });
        let release = Release {
            id: "a".repeat(64),
            version: "1.0.0".into(),
            name: "openFOLIO_1.0.0_arm64.dmg".into(),
            size: 123456,
            notes: "openFOLIO 1.0.0 release notes".into(),
            ..Default::default()
        };
        for signed_channel in [false, true] {
            let info =
                build_check_response("0.19.1", Some(&release), &meta, signed_channel).unwrap();
            assert_eq!(info["available"], true);
            assert_eq!(info["nextGeneration"], true);
            assert_eq!(info["current"], "0.19.1");
            assert_eq!(info["latest"], "1.0.0");
            assert_eq!(
                info["releaseUrl"],
                "https://github.com/DK-berry/openFOLIO/releases/tag/v1.0.0"
            );
            assert_eq!(
                info["channel"],
                if signed_channel {
                    "signed"
                } else {
                    "community"
                }
            );
            assert_eq!(info["asset"]["name"], "openFOLIO_1.0.0_arm64.dmg");
            assert_eq!(info["metadataSource"], "github_api");
        }

        let same_gen = Release {
            id: "b".repeat(64),
            version: "0.19.2".into(),
            name: "openFOLIO_0.19.2_arm64.dmg".into(),
            size: 123456,
            ..Default::default()
        };
        let same_meta = json!({
            "tag_name": "v0.19.2",
            "published_at": "2027-01-01T00:00:00Z",
            "body": "patch"
        });
        let patch_info = build_check_response("0.19.1", Some(&same_gen), &same_meta, true).unwrap();
        assert_eq!(patch_info["available"], true);
        assert_eq!(patch_info["nextGeneration"], false);

        let none_info = build_check_response("0.19.1", None, &same_meta, false).unwrap();
        assert_eq!(none_info["available"], false);
        assert_eq!(none_info["nextGeneration"], false);

        let err = ensure_same_generation_for_install("0.19.1", "1.0.0").unwrap_err();
        assert_eq!(error_code(&err.to_string()), "UPDATE_NEXT_GENERATION");
        assert!(ensure_same_generation_for_install("0.19.1", "0.19.2").is_ok());

        let state = State::default();
        *state.release.lock().unwrap() = Some(release);
        let context = tauri::test::mock_context(tauri::test::noop_assets());
        let app = tauri::test::mock_builder().build(context).unwrap();
        let tmp = std::env::temp_dir().join(random());
        fs::create_dir(&tmp).unwrap();
        let install_err = state
            .execute(
                app.handle(),
                &tmp,
                &json!({
                    "op": "install_update",
                    "runId": "a".repeat(64),
                    "installToken": "c".repeat(64)
                }),
                |_| {},
            )
            .unwrap_err();
        assert_eq!(
            error_code(&install_err.to_string()),
            "UPDATE_NEXT_GENERATION"
        );
        fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn digest_and_stream() {
        let bytes = b"package";
        let sha = hex(&Sha256::digest(bytes));
        let m = format!("{sha}  package.exe\r\n");
        assert_eq!(checksum(&m, "package.exe").unwrap(), sha);
        for text in [
            m.repeat(2),
            m.replace("package.exe", "../package.exe"),
            m.replace("  ", " "),
        ] {
            assert!(checksum(&text, "package.exe").is_err())
        }
        let tmp = std::env::temp_dir().join(random());
        let r = Release {
            sha,
            size: 7,
            ..Default::default()
        };
        let cancel = AtomicBool::new(false);
        copy_verified(bytes.as_slice(), &tmp, &r, &cancel, &|v| {
            assert_eq!(v["percent"], 100)
        })
        .unwrap();
        assert_eq!(hash_file(&tmp, 7).unwrap(), r.sha);
        fs::remove_file(&tmp).unwrap();
        assert!(copy_verified(b"changed".as_slice(), &tmp, &r, &cancel, &|_| {}).is_err());
        fs::remove_file(&tmp).unwrap();
        let unknown = Release {
            sha: r.sha.clone(),
            ..Default::default()
        };
        assert_eq!(
            copy_verified(bytes.as_slice(), &tmp, &unknown, &cancel, &|_| {}).unwrap(),
            7
        );
        fs::remove_file(&tmp).unwrap();
        cancel.store(true, Ordering::SeqCst);
        assert!(copy_verified(bytes.as_slice(), &tmp, &r, &cancel, &|_| {}).is_err());
        fs::remove_file(tmp).unwrap();
    }

    #[cfg(feature = "signed-updates")]
    #[test]
    fn signed_payload_and_version_must_match() {
        use std::process::Command;
        use tauri::test::{mock_builder, mock_context, noop_assets};
        use tauri_plugin_updater::UpdaterExt;
        struct Fixture(PathBuf);
        impl Drop for Fixture {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
        let tmp = Fixture(std::env::temp_dir().join(random()));
        fs::create_dir(&tmp.0).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&tmp.0, fs::Permissions::from_mode(0o700)).unwrap();
        }
        let cli =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../node_modules/@tauri-apps/cli/tauri.js");
        let sign = |args: &[&str]| {
            let output = Command::new("node")
                .arg(&cli)
                .arg("signer")
                .args(args)
                .env_remove("TAURI_SIGNING_PRIVATE_KEY")
                .env_remove("TAURI_SIGNING_PRIVATE_KEY_PATH")
                .env_remove("TAURI_SIGNING_PRIVATE_KEY_PASSWORD")
                .current_dir(&tmp.0)
                .output()
                .unwrap();
            assert!(output.status.success(), "test signer failed");
        };
        let bytes = b"synthetic release";
        fs::write(tmp.0.join("example.bin"), bytes).unwrap();
        sign(&["generate", "--ci", "-p", "", "-w", "test.key"]);
        sign(&[
            "sign",
            "-p",
            "",
            "-f",
            "test.key",
            "--app-version",
            "99.0.1",
            "example.bin",
        ]);
        fs::remove_file(tmp.0.join("test.key")).unwrap();
        let pk = fs::read_to_string(tmp.0.join("test.key.pub")).unwrap();
        let sig = fs::read_to_string(tmp.0.join("example.bin.sig")).unwrap();
        let mut context = mock_context(noop_assets());
        context.config_mut().plugins.0.insert(
            "updater".into(),
            json!({"pubkey":pk.trim(),"endpoints":["https://example.org/latest.json"]}),
        );
        let app = mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap();
        let updater = app.updater().unwrap();
        let release = |version: &str| {
            updater.restore_update(json!({"version":version,"url":"https://example.org/example.bin","signature":sig.trim()})).unwrap().unwrap()
        };
        release("99.0.1").verify(bytes).unwrap();
        assert!(release("99.0.1").verify(b"tampered").is_err());
        assert!(release("99.0.2").verify(bytes).is_err());
    }
}
