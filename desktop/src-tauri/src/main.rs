#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#[cfg(windows)]
mod job;
mod library;
mod locale;
mod proxy;
mod update;
use std::sync::Arc;

use serde_json::{json, Value};
use std::{
    env, fs,
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{mpsc, Mutex},
    thread,
    time::{Duration, Instant},
};
use tauri::{webview::NewWindowResponse, Manager, RunEvent, WebviewWindowBuilder};

const BUILD: &str = env!("OPENFOLIO_BUILD");
const KEYS: [&str; 4] = ["openai", "gemini", "deepseek", "backup"];
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
struct Engine {
    child: Child,
    input: Arc<Mutex<std::process::ChildStdin>>,
    drained: mpsc::Receiver<()>,
    #[cfg(unix)]
    guard: Option<Child>,
    #[cfg(windows)]
    _job: job::Tree,
}
impl Drop for Engine {
    fn drop(&mut self) {
        // A blocked vault response or saturated pipe must never prevent the
        // process-tree fallback. Bound both writing and waiting for the ACK.
        if matches!(self.child.try_wait(), Ok(None)) {
            let input = self.input.clone();
            let _ = thread::Builder::new().spawn(move || {
                if let Ok(mut pipe) = input.lock() {
                    let _ = writeln!(pipe, "{}", json!({"v":2,"kind":"drain"}));
                }
            });
            if self.drained.recv_timeout(Duration::from_secs(5)).is_ok() {
                let until = Instant::now() + Duration::from_millis(200);
                while Instant::now() < until && matches!(self.child.try_wait(), Ok(None)) {
                    thread::sleep(Duration::from_millis(5));
                }
            }
        }
        #[cfg(unix)]
        if let Some(mut guard) = self.guard.take() {
            drop(guard.stdin.take());
            let _ = guard.wait();
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
fn timing(event: &'static str, ms: u128) -> Value {
    let bucket = [10, 50, 250, 1000, 5000, 30000].partition_point(|limit| *limit < ms);
    json!({"event":event, "bucket":bucket})
}
fn random() -> String {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).expect("OS randomness unavailable");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
fn key(id: &str) -> keyring::Result<keyring::Entry> {
    keyring::Entry::new("org.openfolio.desktop.engine.v1", id)
}
fn save_key(id: &str, data: &Value) -> bool {
    if !KEYS[..3].contains(&id) {
        return false;
    }
    let Ok(entry) = key(id) else { return false };
    if data.is_null() {
        matches!(
            entry.delete_credential(),
            Ok(()) | Err(keyring::Error::NoEntry)
        )
    } else {
        entry.set_password(&data.to_string()).is_ok()
    }
}
fn credentials(test: bool) -> Value {
    let mut map = json!({});
    if test {
        return map;
    }
    for id in KEYS {
        let Ok(entry) = key(id) else { continue };
        match entry.get_password() {
            Ok(raw) => map[id] = serde_json::from_str(&raw).unwrap_or(Value::Null),
            Err(keyring::Error::NoEntry) if id == "backup" => {
                let secret = json!(random());
                if entry.set_password(&secret.to_string()).is_ok() {
                    map[id] = secret
                }
            }
            _ => {}
        }
    }
    map
}
// Retain at most 8191 JSON bytes, discarding excess through the next delimiter.
fn read_control(input: &mut impl BufRead) -> std::io::Result<Option<Value>> {
    let mut line = Vec::new();
    let mut overflow = false;
    loop {
        let chunk = input.fill_buf()?;
        if chunk.is_empty() {
            return Ok(None);
        }
        let end = chunk.iter().position(|b| *b == b'\n');
        let n = end.unwrap_or(chunk.len());
        overflow |= line.len() + n > 8194;
        if !overflow {
            line.extend_from_slice(&chunk[..n]);
        }
        input.consume(n + usize::from(end.is_some()));
        if end.is_none() {
            continue;
        }
        if let Some(raw) = line.strip_prefix(b"OF:").filter(|_| !overflow) {
            if let Ok(msg) = serde_json::from_slice::<Value>(raw) {
                return Ok(Some(msg));
            }
        }
        line.clear();
        overflow = false;
    }
}
#[test]
fn bounded_control_frames() {
    let mut bytes = b"OF:{bad}\nOF:".to_vec();
    bytes.extend(vec![b' '; 8192]);
    bytes.extend_from_slice(b"{}\n");
    bytes.extend_from_slice("OF:{\"msg\":\"测试\"}\nOF:{}".as_bytes());
    let mut input = BufReader::with_capacity(2, bytes.as_slice());
    assert_eq!(read_control(&mut input).unwrap().unwrap()["msg"], "测试");
    assert!(read_control(&mut input).unwrap().is_none());
}
// Only test launches with an explicit scratch directory publish these markers.
// No URLs, secrets, file names or platform error messages cross this boundary.
fn smoke_marker(name: &str, payload: Value) -> std::io::Result<()> {
    if env::var_os("OPENFOLIO_SMOKE").is_none() {
        return Ok(());
    }
    let Some(dir) = env::var_os("OPENFOLIO_DATA_DIR")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
    else {
        return Ok(());
    };
    let tmp = dir.join(format!("{name}.tmp"));
    fs::write(&tmp, payload.to_string())?;
    fs::rename(&tmp, dir.join(format!("{name}.json")))
}
fn smoke_phase(phase: &str, start: Instant) {
    if smoke_marker(
        "phase",
        json!({"phase":phase,"ms":start.elapsed().as_millis()}),
    )
    .is_err()
    {
        eprintln!("smoke marker failed");
    }
}
fn smoke_failure(phase: &str, start: Instant) {
    eprintln!("smoke failed {phase}");
    let _ = smoke_marker(
        "failed",
        json!({"phase":phase,"ms":start.elapsed().as_millis()}),
    );
}

fn error_url(locale: locale::UiLocale) -> tauri::Url {
    let host = if cfg!(windows) {
        "http://tauri.localhost"
    } else {
        "tauri://localhost"
    };
    let lang = if locale.english() { "en" } else { "zh" };
    format!("{host}/error-{lang}.html").parse().unwrap()
}

fn start(
    app: &tauri::AppHandle,
    port: u16,
    token: String,
    started: Instant,
    window_ms: u128,
    original: PathBuf,
    mut locale: locale::UiLocale,
) -> Result<Engine> {
    let root = app.path().resource_dir()?.join("engine");
    if !original.is_absolute() {
        return Err("Absolute data path required".into());
    }
    fs::create_dir_all(&original)?;
    let (library_root, data) = library::plan(&original)?;
    let test =
        env::var_os("OPENFOLIO_DATA_DIR").is_some() && env::var_os("OPENFOLIO_SMOKE").is_some();
    let mut cmd = Command::new(root.join(if cfg!(windows) { "node.exe" } else { "node" }));
    cmd.arg("boot.cjs")
        .env_clear()
        .current_dir(&root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    for name in [
        "HOME",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "SystemRoot",
        "ProgramFiles",
        "ProgramData",
        "TEMP",
        "TMP",
        "TMPDIR",
        "LANG",
        "PATH",
        "OPENFOLIO_UPDATE_REPO",
        "OneDrive",
        "OneDriveCommercial",
        "OneDriveConsumer",
    ] {
        if let Some(value) = env::var_os(name) {
            cmd.env(name, value);
        }
    }
    if !test {
        proxy::apply(&mut cmd, &data);
    }
    cmd.env("OPENFOLIO_ORIGINAL_ROOT", &original)
        .env("OPENFOLIO_LIBRARY_ROOT", &library_root)
        .env("FOLIO_DATA_DIR", &data)
        .env("PORT", port.to_string())
        .env("HOSTNAME", "127.0.0.1")
        .env("NEXT_TELEMETRY_DISABLED", "1")
        .env("FOLIO_ENABLE_SCHEDULES", "1")
        .env("OPENFOLIO_BUILD", BUILD);
    if test {
        cmd.env("OPENFOLIO_SMOKE", "1")
            .env("FOLIO_DISABLE_LLM", "1")
            .env("FOLIO_DISABLE_SCHEDULERS", "1")
            .stderr(Stdio::inherit());
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd.spawn()?;
    let spawn_ms = started.elapsed().as_millis();
    if test {
        smoke_phase("engine", started);
    }
    let input = Arc::new(Mutex::new(child.stdin.take().unwrap()));
    let output = child.stdout.take().unwrap();
    #[cfg(windows)]
    let job = job::Tree::new(&child).inspect_err(|_| {
        let _ = child.kill();
        let _ = child.wait();
    })?;
    let (ack, drained) = mpsc::channel();
    let engine = Engine {
        child,
        drained,
        input: input.clone(),
        #[cfg(unix)]
        guard: None,
        #[cfg(windows)]
        _job: job,
    };
    #[cfg(unix)]
    let mut engine = engine;
    // EOF survives SIGKILL of the GUI. Only this parent holds the write end.
    #[cfg(unix)]
    {
        engine.guard = Some(
            Command::new("/bin/sh")
                .env_clear()
                .args([
                    "-c",
                    r#"read -r unused; kill -KILL -- "-$1""#,
                    "watch",
                    &engine.child.id().to_string(),
                ])
                .stdin(Stdio::piped())
                .spawn()?,
        );
    }
    let handle = app.clone();
    thread::spawn(move || {
        let keys = credentials(test);
        if writeln!(
            &mut *input.lock().unwrap(),
            "{}",
            json!({"OPENFOLIO_SESSION_TOKEN":token,"keys":keys,"uiLocale":locale.state(),
                "timing":timing("native-spawn", spawn_ms-window_ms)})
        )
        .is_err()
        {
            if test {
                smoke_failure("stdin", started);
                handle.exit(1);
            }
            return;
        }
        drop(keys);
        let updates = Arc::new(update::State::default());
        let mut startup = Some(token);
        let origin = format!("http://127.0.0.1:{port}");
        let mut health = None;
        let mut activated = false;
        let mut reader = BufReader::new(output);
        let mut phase = "control";
        while let Ok(Some(msg)) = read_control(&mut reader) {
            match msg["op"].as_str() {
                Some("listening") => {
                    let Some(token) = startup.take() else { break };
                    phase = "health";
                    let listening_ms = started.elapsed().as_millis();
                    if test {
                        smoke_phase(phase, started);
                    }
                    let Ok(client) = reqwest::blocking::Client::builder()
                        .no_proxy()
                        .timeout(Duration::from_secs(if test && cfg!(windows) {
                            35
                        } else {
                            12
                        }))
                        .build()
                    else {
                        break;
                    };
                    if !client
                        .get(format!("{origin}/api/health"))
                        .bearer_auth(&token)
                        .send()
                        .is_ok_and(|r| {
                            r.status().is_success()
                                && r.text()
                                    .ok()
                                    .and_then(|body| serde_json::from_str::<Value>(&body).ok())
                                    .is_some_and(|body| {
                                        body["ok"] == true && body["database"] == "sqlite"
                                    })
                        })
                    {
                        break;
                    }
                    let health_ms = started.elapsed().as_millis();
                    phase = "library";
                    health = Some((listening_ms, health_ms));
                    if writeln!(
                        &mut *input.lock().unwrap(),
                        "{}",
                        json!({"v":2,"kind":"healthy",
                            "timing":timing("native-healthy",health_ms-listening_ms)})
                    )
                    .is_err()
                    {
                        break;
                    }
                }
                Some("activated") => {
                    let Some((listening_ms, health_ms)) = health.take() else {
                        break;
                    };
                    activated = true;
                    if writeln!(
                        &mut *input.lock().unwrap(),
                        "{}",
                        json!({"v":2,"kind":"timing","timing":timing("native-ready",started.elapsed().as_millis())})
                    )
                    .is_err()
                    {
                        break;
                    }
                    if updates.cleanup(&data).is_err() {
                        eprintln!("Update cache cleanup deferred");
                    }
                    phase = "navigate";
                    let Some(win) = handle.get_webview_window("main") else {
                        break;
                    };
                    if win
                        .navigate(format!("{origin}/_launch").parse().unwrap())
                        .is_err()
                    {
                        break;
                    }
                    if test {
                        phase = "publish";
                        let ready = json!({"ms":started.elapsed().as_millis(),"port":port,"pid":msg["pid"],"proxy":msg["proxy"].is_string(),
                            "windowMs":window_ms,"spawnMs":spawn_ms-window_ms,"engineMs":listening_ms-spawn_ms,"healthMs":health_ms-listening_ms});
                        if smoke_marker("ready", ready).is_err() {
                            break;
                        }
                        phase = "pages";
                        smoke_phase(phase, started);
                    }
                }
                Some(op @ ("get_ui_locale" | "set_ui_locale"))
                    if activated && msg["v"] == 2 && msg["seq"].is_u64() =>
                {
                    // Serialize these small writes and acknowledgements in control order.
                    let saved = op == "get_ui_locale"
                        || locale
                            .save(&original, msg["preference"].as_str().unwrap_or_default())
                            .is_ok();
                    let (kind, payload) = if saved {
                        ("result", locale.state())
                    } else {
                        ("error", json!({"code":"LOCALE_SAVE_FAILED"}))
                    };
                    if writeln!(
                        &mut *input.lock().unwrap(),
                        "{}",
                        json!({"v":2,"seq":msg["seq"],"kind":kind,"payload":payload})
                    )
                    .is_err()
                    {
                        break;
                    }
                }
                Some(
                    "choose_library" | "check_update" | "download_update" | "verify_update"
                    | "cancel_update" | "install_update",
                ) if activated && msg["v"] == 2 && msg["seq"].is_u64() => {
                    let (updates, data, input, handle) =
                        (updates.clone(), data.clone(), input.clone(), handle.clone());
                    thread::spawn(move || {
                        let send = |kind: &str, payload: Value| {
                            let _ = writeln!(
                                &mut *input.lock().unwrap(),
                                "{}",
                                json!({"v":2,"seq":msg["seq"],"kind":kind,"payload":payload})
                            );
                        };
                        let result = if msg["op"] == "choose_library" {
                            library::choose(locale.english()).map(|p| json!({"path":p}))
                        } else {
                            updates.execute(&handle, &data, &msg, |p| send("progress", p))
                        };
                        match result {
                            Ok(v) => send("result", v),
                            Err(e) => {
                                send("error", json!({"code":update::error_code(&e.to_string())}))
                            }
                        }
                    });
                }
                Some("vault") => {
                    let ok =
                        !test && save_key(msg["id"].as_str().unwrap_or_default(), &msg["value"]);
                    if writeln!(
                        &mut *input.lock().unwrap(),
                        "{}",
                        json!({"seq":msg["seq"],"ok":ok})
                    )
                    .is_err()
                    {
                        break;
                    }
                }
                Some("done") if test => {
                    handle.exit(0);
                }
                Some("drained") if msg["v"] == 2 => {
                    let _ = ack.send(());
                    return;
                }
                _ => {}
            }
        }
        if test {
            smoke_failure(phase, started);
            handle.exit(1);
            return;
        }
        if let Some(win) = handle.get_webview_window("main") {
            let _ = win.navigate(error_url(locale));
        }
    });
    Ok(engine)
}
fn external(url: &tauri::Url) {
    if !matches!(url.scheme(), "https" | "http") || url.host_str() == Some("127.0.0.1") {
        return;
    }
    #[cfg(target_os = "macos")]
    let mut cmd = Command::new("/usr/bin/open");
    #[cfg(windows)]
    let mut cmd = {
        let mut c = Command::new("rundll32.exe");
        c.arg("url.dll,FileProtocolHandler");
        c
    };
    let _ = cmd.arg(url.as_str()).spawn();
}
fn setup(app: &mut tauri::App, started: Instant) -> Result<()> {
    let original = env::var_os("OPENFOLIO_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or(app.path().config_dir()?.join("openFOLIO"));
    let locale = locale::UiLocale::load(&original);
    let error = error_url(locale);
    let listener = TcpListener::bind(("127.0.0.1", 0))?;
    let port = listener.local_addr()?.port();
    assert_ne!(port, 3210);
    let origin = format!("http://127.0.0.1:{port}");
    let token = random();
    let init = format!(
        r#"if(location.href==='{origin}/_launch'){{
            let start='/triage';
            try {{
                if(document.cookie.split(/;\s*/).includes('of_start=today')) start='/pulse/today';
            }} catch {{}}
            fetch('/_session',{{method:'POST',headers:{{Authorization:'Bearer {token}'}}}})
                .then(r=>location.replace(r.ok?start:'{error}')).catch(()=>location.replace('{error}'));
        }}"#
    );
    let smoke =
        env::var_os("OPENFOLIO_DATA_DIR").is_some() && env::var_os("OPENFOLIO_SMOKE").is_some();
    let handle = app.handle().clone();
    if smoke {
        smoke_phase("window", started);
    }
    let mut config = app.config().app.windows[0].clone();
    if locale.english() {
        config.url = tauri::WebviewUrl::App("index-en.html".into());
    }
    WebviewWindowBuilder::from_config(app, &config)?
        .incognito(smoke)
        .initialization_script(init)
        .initialization_script(if smoke { include_str!("smoke.js") } else { "" })
        .on_navigation(move |url| {
            if url.origin().ascii_serialization() == origin
                || matches!(url.scheme(), "tauri" | "about")
                || url.host_str() == Some("tauri.localhost")
            {
                return true;
            }
            external(url);
            false
        })
        .on_new_window(move |url, _| {
            if url.host_str() == Some("127.0.0.1")
                && url.port() == Some(port)
                && url.scheme() == "http"
            {
                if let Some(window) = handle.get_webview_window("main") {
                    let _ = window.navigate(url);
                }
            } else {
                external(&url);
            }
            NewWindowResponse::Deny
        })
        .build()?;
    drop(listener);
    let window_ms = started.elapsed().as_millis();
    if smoke {
        smoke_phase("spawn", started);
    }
    let engine = match start(
        app.handle(),
        port,
        token,
        started,
        window_ms,
        original,
        locale,
    ) {
        Ok(engine) => Some(engine),
        Err(e) if smoke => return Err(e),
        Err(_) => {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.navigate(error_url(locale));
            }
            None
        }
    };
    app.manage(Mutex::new(engine));
    Ok(())
}
fn main() {
    let started = Instant::now();
    let builder = tauri::Builder::default();
    #[cfg(feature = "signed-updates")]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    let app = builder
        .setup(move |app| {
            setup(app, started).inspect_err(|_| {
                if env::var_os("OPENFOLIO_SMOKE").is_some() {
                    smoke_failure("setup", started);
                }
            })
        })
        .build(tauri::generate_context!())
        .expect("Desktop initialization failed");
    app.run(|handle, event| {
        if let RunEvent::Resumed = event {
            if let Some(engine) = handle
                .state::<Mutex<Option<Engine>>>()
                .lock()
                .unwrap()
                .as_ref()
            {
                let _ = writeln!(
                    &mut *engine.input.lock().unwrap(),
                    "{}",
                    json!({"v":2,"kind":"resumed"})
                );
            }
        }
        if let RunEvent::Exit = event {
            handle
                .state::<Mutex<Option<Engine>>>()
                .lock()
                .unwrap()
                .take();
        }
    });
}
#[test]
fn native_events_are_bucketed() {
    assert_eq!(
        timing("native-spawn", 10),
        json!({"event":"native-spawn","bucket":0})
    );
    assert_eq!(timing("native-healthy", 11)["bucket"], 1);
    assert_eq!(timing("native-ready", u128::MAX)["bucket"], 6);
}

#[test]
fn distinct_sessions() {
    assert_ne!(random(), random());
    assert_eq!(random().len(), 64)
}

#[test]
fn disposable_vault_round_trip() {
    let id = random();
    // An isolated HOME may deliberately lack a login keychain. CI exercises the OS by default.
    let entry = if std::env::var("OPENFOLIO_TEST_ISOLATED_VAULT").as_deref() == Ok("1") {
        keyring::Entry::new_with_credential(Box::<keyring::mock::MockCredential>::default())
    } else {
        keyring::Entry::new("org.openfolio.desktop.test", &id).unwrap()
    };
    let value = random();
    entry.set_password(&value).unwrap();
    let restored = entry.get_password();
    entry.delete_credential().unwrap();
    assert!(restored.is_ok_and(|text| text == value));
    assert!(matches!(entry.get_password(), Err(keyring::Error::NoEntry)));
}

#[test]
fn upgrade_only_proposes_an_unpublished_directory_in_this_generation() {
    let root = std::env::temp_dir().join(random());
    let id = "0123456789abcdef0123456789abcdef";
    let restored = "restored-00000000-0000-4000-8000-000000000000";
    for version in [
        "v0.10", "v0.11", "v0.12", "v0.13", "v0.14", "v0.15", "v0.16", "v0.17", "v0.18",
    ] {
        let previous = root.join(version);
        fs::create_dir_all(previous.join("entry")).unwrap();
        fs::write(previous.join("entry/current"), id).unwrap();
        let data = previous.join(id);
        fs::create_dir_all(data.join(restored)).unwrap();
        fs::write(data.join("active-library"), restored).unwrap();
        fs::write(data.join(restored).join("app.db"), b"previous").unwrap();
    }
    // The engine alone captures a read-only source. The shell must never
    // launch the new engine with a writable path into the old selection.
    let (base, data) = library::plan(&root).unwrap();
    assert_eq!(base, data);
    assert_eq!(base.parent().unwrap(), root.join("v0.19"));
    let name = base.file_name().unwrap().to_str().unwrap();
    assert_eq!(name.len(), 32);
    assert!(name.bytes().all(|c| c.is_ascii_hexdigit()));
    assert!(!root.join("v0.19").exists());
    for version in [
        "v0.10", "v0.11", "v0.12", "v0.13", "v0.14", "v0.15", "v0.16", "v0.17", "v0.18",
    ] {
        let previous = root.join(version);
        assert_eq!(
            fs::read_to_string(previous.join("entry/current")).unwrap(),
            id
        );
        let data = previous.join(id);
        assert_eq!(
            fs::read_to_string(data.join("active-library")).unwrap(),
            restored
        );
        assert_eq!(
            fs::read(data.join(restored).join("app.db")).unwrap(),
            b"previous"
        );
    }
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn restored_library_is_selected_only_with_a_local_database() {
    let root = std::env::temp_dir().join(random());
    fs::create_dir(&root).unwrap();
    fs::write(root.join("active-library"), "../invalid").unwrap();
    let (base, initial) = library::plan(&root).unwrap();
    assert_eq!(initial, base);
    assert_eq!(base.parent().unwrap(), root.join("v0.19"));
    fs::create_dir_all(&base).unwrap();
    fs::create_dir(root.join("v0.19/entry")).unwrap();
    assert!(library::plan(&root).is_err());
    let current = root.join("v0.19/entry/current");
    fs::write(&current, "../invalid").unwrap();
    assert!(library::plan(&root).is_err());
    fs::write(&current, base.file_name().unwrap().to_str().unwrap()).unwrap();
    assert!(library::plan(&root).is_err());
    let marker = base.join("active-library");
    fs::write(&marker, "base").unwrap();
    fs::write(base.join("app.db"), []).unwrap();
    assert_eq!(library::plan(&root).unwrap().1, base);
    let id = "restored-00000000-0000-4000-8000-000000000000";
    fs::write(base.join("next-library"), id).unwrap();
    let restored = base.join(id);
    fs::create_dir(&restored).unwrap();
    assert!(library::plan(&root).is_err());
    // Only a missing pending file with an existing, nonempty current database
    // may reach the engine's locked recovery path. Rust never changes pointers.
    fs::write(base.join("app.db"), b"current").unwrap();
    assert_eq!(library::plan(&root).unwrap().1, restored);
    assert!(!restored.join("app.db").exists());
    assert_eq!(fs::read_to_string(&marker).unwrap(), "base");
    assert_eq!(fs::read_to_string(base.join("next-library")).unwrap(), id);
    fs::remove_file(base.join("app.db")).unwrap();
    assert!(library::plan(&root).is_err());
    fs::write(base.join("app.db"), b"current").unwrap();
    fs::write(restored.join("app.db"), []).unwrap();
    assert_eq!(library::plan(&root).unwrap().1, restored);
    fs::remove_dir_all(&root).unwrap();
}
