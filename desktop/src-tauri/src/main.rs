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
    path::{Path, PathBuf},
    process::{Child, ChildStdout, Command, Stdio},
    sync::{mpsc, Mutex},
    thread,
    time::{Duration, Instant},
};
use tauri::{webview::NewWindowResponse, Manager, RunEvent, WebviewWindowBuilder};

const BUILD: &str = env!("OPENFOLIO_BUILD");
const PROVIDER_KEYS: [&str; 3] = ["openai", "gemini", "deepseek"];
const PROVIDERS_ENTRY: &str = "providers";
const BACKUP_ENTRY: &str = "backup";
const VAULT_SERVICE: &str = "org.openfolio.desktop.engine.v1";
const FORBIDDEN_PORT: u16 = 3210;
const MAX_PORT_ALLOC_ATTEMPTS: usize = 16;
const MAX_PORT_RETRY_ATTEMPTS: usize = 3;
const INSTANCE_LOCK_WAIT: Duration = Duration::from_millis(1500);

const COMMON_ENGINE_ENV_ALLOWLIST: &[&str] = &[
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
];

const WINDOWS_ENGINE_ENV_ALLOWLIST: &[&str] = &[
    "PATHEXT",
    "COMSPEC",
    "WINDIR",
    "HOMEDRIVE",
    "HOMEPATH",
    "ProgramFiles(x86)",
    "NVM_SYMLINK",
];

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn engine_env_allowlist(windows: bool) -> Vec<&'static str> {
    let mut vars = COMMON_ENGINE_ENV_ALLOWLIST.to_vec();
    if windows {
        vars.extend_from_slice(WINDOWS_ENGINE_ENV_ALLOWLIST);
    }
    vars
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum VaultStatus {
    Ok,
    Denied,
}

impl VaultStatus {
    fn as_str(self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::Denied => "denied",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StartupError {
    AlreadyRunning,
    PortAllocationFailed,
    PortConflict,
    LibraryPlanFailed,
    EngineSpawnFailed,
    EngineHealthFailed,
    EngineStartFailed,
    SessionFailed,
}

impl StartupError {
    fn code(self) -> &'static str {
        match self {
            Self::AlreadyRunning => "ALREADY_RUNNING",
            Self::PortAllocationFailed => "PORT_ALLOCATION_FAILED",
            Self::PortConflict => "PORT_CONFLICT",
            Self::LibraryPlanFailed => "LIBRARY_PLAN_FAILED",
            Self::EngineSpawnFailed => "ENGINE_SPAWN_FAILED",
            Self::EngineHealthFailed => "ENGINE_HEALTH_FAILED",
            Self::EngineStartFailed => "ENGINE_START_FAILED",
            Self::SessionFailed => "SESSION_FAILED",
        }
    }
}

#[derive(Debug)]
enum InstanceLockError {
    AlreadyRunning,
    UnsafePath,
    Io,
}

// Per-generation advisory file lock held for the lifetime of the desktop shell.
// OS-enforced exclusive locks automatically clear on crash/SIGKILL, while
// generation-scoped names allow side-by-side execution across generations.
struct InstanceLock(fs::File);

impl Drop for InstanceLock {
    fn drop(&mut self) {
        let _ = self.0.unlock();
    }
}

impl InstanceLock {
    fn path(original: &Path, generation: &str) -> PathBuf {
        original.join(format!(".instance-{generation}.lock"))
    }

    fn acquire_with_retry(
        original: &Path,
        generation: &str,
        timeout: Duration,
    ) -> std::result::Result<Self, InstanceLockError> {
        fs::create_dir_all(original).map_err(|_| InstanceLockError::Io)?;
        if !original
            .symlink_metadata()
            .map_err(|_| InstanceLockError::Io)?
            .is_dir()
        {
            return Err(InstanceLockError::UnsafePath);
        }
        let path = Self::path(original, generation);
        if let Ok(meta) = path.symlink_metadata() {
            if !meta.is_file() {
                return Err(InstanceLockError::UnsafePath);
            }
        }
        let mut options = fs::OpenOptions::new();
        options.create(true).truncate(false).read(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let file = options.open(&path).map_err(|_| InstanceLockError::Io)?;
        let deadline = Instant::now() + timeout;
        loop {
            match file.try_lock() {
                Ok(()) => return Ok(Self(file)),
                Err(fs::TryLockError::WouldBlock) => {
                    if Instant::now() >= deadline {
                        return Err(InstanceLockError::AlreadyRunning);
                    }
                    thread::sleep(Duration::from_millis(50));
                }
                Err(fs::TryLockError::Error(_)) => return Err(InstanceLockError::Io),
            }
        }
    }
}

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

#[derive(Clone)]
struct ActiveOrigin {
    port: u16,
    origin: String,
}

#[derive(Clone)]
struct LaunchConfig {
    original: PathBuf,
    smoke: bool,
    token: String,
}

struct AppRuntime {
    engine: Option<Engine>,
    instance_lock: Option<InstanceLock>,
    launching: bool,
    generation: u64,
}

struct AppState {
    runtime: Arc<Mutex<AppRuntime>>,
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
    keyring::Entry::new(VAULT_SERVICE, id)
}

trait VaultStore {
    fn get(&self, id: &str) -> keyring::Result<String>;
    fn set(&self, id: &str, value: &str) -> keyring::Result<()>;
    fn delete(&self, id: &str) -> keyring::Result<()>;
}

struct OsVault;

impl VaultStore for OsVault {
    fn get(&self, id: &str) -> keyring::Result<String> {
        key(id)?.get_password()
    }
    fn set(&self, id: &str, value: &str) -> keyring::Result<()> {
        key(id)?.set_password(value)
    }
    fn delete(&self, id: &str) -> keyring::Result<()> {
        key(id)?.delete_credential()
    }
}

fn is_vault_denied(err: &keyring::Error) -> bool {
    !matches!(err, keyring::Error::NoEntry)
}

fn parse_providers_bundle(raw: &str) -> serde_json::Map<String, Value> {
    let mut out = serde_json::Map::new();
    if let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(raw) {
        for id in PROVIDER_KEYS {
            if let Some(val) = obj.get(id).filter(|v| !v.is_null()) {
                out.insert(id.to_owned(), val.clone());
            }
        }
    }
    out
}

fn save_provider_key(store: &impl VaultStore, id: &str, data: &Value) -> bool {
    if !PROVIDER_KEYS.contains(&id) {
        return false;
    }
    let mut bundle = match store.get(PROVIDERS_ENTRY) {
        Ok(raw) => parse_providers_bundle(&raw),
        Err(keyring::Error::NoEntry) => {
            // Seed from legacy per-provider entries so saving one key never shadows others.
            let mut seeded = serde_json::Map::new();
            for legacy_id in PROVIDER_KEYS {
                if legacy_id == id {
                    continue;
                }
                match store.get(legacy_id) {
                    Ok(raw) => {
                        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                            if !val.is_null() {
                                seeded.insert(legacy_id.to_owned(), val);
                            }
                        }
                    }
                    Err(keyring::Error::NoEntry) => {}
                    Err(_) => return false,
                }
            }
            seeded
        }
        Err(_) => return false,
    };
    if data.is_null() {
        bundle.remove(id);
        let saved = if bundle.is_empty() {
            matches!(
                store.delete(PROVIDERS_ENTRY),
                Ok(()) | Err(keyring::Error::NoEntry)
            )
        } else {
            store
                .set(PROVIDERS_ENTRY, &Value::Object(bundle).to_string())
                .is_ok()
        };
        if saved {
            // Remove any legacy entry for this cleared key so deleted secrets do not linger.
            let _ = store.delete(id);
        }
        saved
    } else {
        bundle.insert(id.to_owned(), data.clone());
        store
            .set(PROVIDERS_ENTRY, &Value::Object(bundle).to_string())
            .is_ok()
    }
}

fn load_credentials(store: &impl VaultStore) -> (Value, VaultStatus) {
    let mut map = serde_json::Map::new();
    let mut status = VaultStatus::Ok;

    match store.get(PROVIDERS_ENTRY) {
        Ok(raw) => {
            for (id, val) in parse_providers_bundle(&raw) {
                map.insert(id, val);
            }
        }
        Err(keyring::Error::NoEntry) => {
            let mut legacy = serde_json::Map::new();
            for id in PROVIDER_KEYS {
                match store.get(id) {
                    Ok(raw) => {
                        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                            if !val.is_null() {
                                map.insert(id.to_owned(), val.clone());
                                legacy.insert(id.to_owned(), val);
                            }
                        }
                    }
                    Err(keyring::Error::NoEntry) => {}
                    Err(err) if is_vault_denied(&err) => {
                        status = VaultStatus::Denied;
                    }
                    Err(_) => {}
                }
            }
            // Opportunistically consolidate legacy entries into `providers` while
            // keeping legacy items intact for paired rollback to older generations.
            if !legacy.is_empty() && status == VaultStatus::Ok {
                let _ = store.set(PROVIDERS_ENTRY, &Value::Object(legacy).to_string());
            }
        }
        Err(err) if is_vault_denied(&err) => {
            status = VaultStatus::Denied;
        }
        Err(_) => {}
    }

    match store.get(BACKUP_ENTRY) {
        Ok(raw) => {
            map.insert(
                BACKUP_ENTRY.to_owned(),
                serde_json::from_str(&raw).unwrap_or(Value::Null),
            );
        }
        Err(keyring::Error::NoEntry) => {
            let secret = json!(random());
            match store.set(BACKUP_ENTRY, &secret.to_string()) {
                Ok(()) => {
                    map.insert(BACKUP_ENTRY.to_owned(), secret);
                }
                Err(_) => {
                    status = VaultStatus::Denied;
                }
            }
        }
        Err(err) if is_vault_denied(&err) => {
            status = VaultStatus::Denied;
        }
        Err(_) => {}
    }

    (Value::Object(map), status)
}

fn save_key(id: &str, data: &Value) -> bool {
    save_provider_key(&OsVault, id, data)
}

fn credentials(test: bool) -> (Value, VaultStatus) {
    if test {
        return (json!({}), VaultStatus::Ok);
    }
    load_credentials(&OsVault)
}

fn pick_non_reserved_port<F, L>(mut bind_next: F) -> Result<(u16, L)>
where
    F: FnMut() -> std::io::Result<(u16, L)>,
{
    let mut rejected = Vec::new();
    for _ in 0..MAX_PORT_ALLOC_ATTEMPTS {
        let (port, listener) = bind_next()?;
        if port != FORBIDDEN_PORT && port != 0 {
            return Ok((port, listener));
        }
        // Hold any forbidden binding until the loop finishes so the OS does not hand it right back.
        rejected.push(listener);
    }
    Err("port allocation failed".into())
}

fn allocate_loopback_port() -> Result<(u16, TcpListener)> {
    pick_non_reserved_port(|| {
        let listener = TcpListener::bind(("127.0.0.1", 0))?;
        let port = listener.local_addr()?.port();
        Ok((port, listener))
    })
}

fn should_retry_port_bind(bind_conflict: bool, activated: bool, retry_index: usize) -> bool {
    bind_conflict && !activated && retry_index < MAX_PORT_RETRY_ATTEMPTS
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

fn error_url(locale: locale::UiLocale, error: StartupError) -> tauri::Url {
    let host = if cfg!(windows) {
        "http://tauri.localhost"
    } else {
        "tauri://localhost"
    };
    let lang = if locale.english() { "en" } else { "zh" };
    format!("{host}/error-{lang}.html?code={}", error.code())
        .parse()
        .unwrap()
}

fn is_local_retry_url(url: &tauri::Url) -> bool {
    let app_origin = (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
        || (matches!(url.scheme(), "http" | "https") && url.host_str() == Some("tauri.localhost"));
    app_origin
        && matches!(url.path(), "/index.html" | "/index-en.html")
        && url.query() == Some("retry=1")
}

fn navigate_error(handle: &tauri::AppHandle, locale: locale::UiLocale, error: StartupError) {
    if let Some(win) = handle.get_webview_window("main") {
        let _ = win.navigate(error_url(locale, error));
    }
}

#[allow(clippy::too_many_arguments)]
fn spawn_engine(
    app: &tauri::AppHandle,
    port: u16,
    original: &Path,
    library_root: &Path,
    data: &Path,
    vault_status: VaultStatus,
    test: bool,
    started: Instant,
) -> Result<(Engine, ChildStdout, mpsc::Sender<()>, u128)> {
    let root = app.path().resource_dir()?.join("engine");
    let mut cmd = Command::new(root.join(if cfg!(windows) { "node.exe" } else { "node" }));
    cmd.arg("boot.cjs")
        .env_clear()
        .current_dir(&root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    for name in engine_env_allowlist(cfg!(windows)) {
        if let Some(value) = env::var_os(name) {
            cmd.env(name, value);
        }
    }
    if !test {
        proxy::apply(&mut cmd, data);
    }
    cmd.env("OPENFOLIO_ORIGINAL_ROOT", original)
        .env("OPENFOLIO_LIBRARY_ROOT", library_root)
        .env("FOLIO_DATA_DIR", data)
        .env("OPENFOLIO_VAULT_STATUS", vault_status.as_str())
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
        input,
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
    Ok((engine, output, ack, spawn_ms))
}

fn spawn_launch(
    handle: tauri::AppHandle,
    config: LaunchConfig,
    runtime: Arc<Mutex<AppRuntime>>,
    active_origin: Arc<Mutex<Option<ActiveOrigin>>>,
    started: Instant,
    window_ms: u128,
) {
    let (my_gen, need_lock) = {
        let mut state = runtime.lock().unwrap();
        if state.launching || state.engine.is_some() {
            return;
        }
        state.launching = true;
        state.generation += 1;
        (
            state.generation,
            !config.smoke && state.instance_lock.is_none(),
        )
    };

    thread::spawn(move || {
        let mut locale = locale::UiLocale::load(&config.original);
        let abort_with = |current_locale: locale::UiLocale, phase: &str, err: StartupError| {
            let active = {
                let mut state = runtime.lock().unwrap();
                if state.generation != my_gen {
                    false
                } else {
                    state.launching = false;
                    true
                }
            };
            if !active {
                return;
            }
            if config.smoke {
                smoke_failure(phase, started);
                handle.exit(1);
            } else {
                navigate_error(&handle, current_locale, err);
            }
        };

        if !config.original.is_absolute() {
            abort_with(locale, "library", StartupError::LibraryPlanFailed);
            return;
        }

        if need_lock {
            let generation_dir = library::current_generation_dir();
            match InstanceLock::acquire_with_retry(
                &config.original,
                &generation_dir,
                INSTANCE_LOCK_WAIT,
            ) {
                Ok(lock) => {
                    let mut state = runtime.lock().unwrap();
                    if state.generation != my_gen {
                        drop(lock);
                        return;
                    }
                    state.instance_lock = Some(lock);
                }
                Err(InstanceLockError::AlreadyRunning) => {
                    abort_with(locale, "instance", StartupError::AlreadyRunning);
                    return;
                }
                Err(_) => {
                    abort_with(locale, "instance", StartupError::LibraryPlanFailed);
                    return;
                }
            }
        }

        if fs::create_dir_all(&config.original).is_err() {
            abort_with(locale, "library", StartupError::LibraryPlanFailed);
            return;
        }
        let Ok((library_root, data)) = library::plan(&config.original) else {
            abort_with(locale, "library", StartupError::LibraryPlanFailed);
            return;
        };

        // Load OS vault credentials once before the port-retry loop so retries
        // never trigger repeated Keychain authorization prompts.
        let (keys, vault_status) = credentials(config.smoke);

        for attempt in 0..=MAX_PORT_RETRY_ATTEMPTS {
            if runtime.lock().unwrap().generation != my_gen {
                return;
            }
            let Ok((port, listener)) = allocate_loopback_port() else {
                abort_with(locale, "port", StartupError::PortAllocationFailed);
                return;
            };
            let origin = format!("http://127.0.0.1:{port}");
            *active_origin.lock().unwrap() = Some(ActiveOrigin {
                port,
                origin: origin.clone(),
            });
            drop(listener);

            let Ok((engine, output, ack, spawn_ms)) = spawn_engine(
                &handle,
                port,
                &config.original,
                &library_root,
                &data,
                vault_status,
                config.smoke,
                started,
            ) else {
                abort_with(locale, "spawn", StartupError::EngineSpawnFailed);
                return;
            };

            let input = engine.input.clone();
            {
                let mut state = runtime.lock().unwrap();
                if state.generation != my_gen {
                    drop(state);
                    drop(engine);
                    return;
                }
                state.engine = Some(engine);
            }

            if writeln!(
                &mut *input.lock().unwrap(),
                "{}",
                json!({
                    "OPENFOLIO_SESSION_TOKEN": config.token,
                    "keys": keys,
                    "uiLocale": locale.state(),
                    "timing": timing("native-spawn", spawn_ms.saturating_sub(window_ms))
                })
            )
            .is_err()
            {
                let old = runtime.lock().unwrap().engine.take();
                drop(old);
                abort_with(locale, "stdin", StartupError::EngineSpawnFailed);
                return;
            }

            let updates = Arc::new(update::State::default());
            let mut startup = Some(config.token.clone());
            let mut health = None;
            let mut activated = false;
            let mut bind_conflict = false;
            let mut drained = false;
            let mut reader = BufReader::new(output);
            let mut phase = "control";

            while let Ok(Some(msg)) = read_control(&mut reader) {
                match msg["op"].as_str() {
                    Some("bind_error") if startup.is_some() => {
                        bind_conflict = true;
                        phase = "bind";
                        break;
                    }
                    Some("listening") => {
                        let Some(token) = startup.take() else { break };
                        phase = "health";
                        let listening_ms = started.elapsed().as_millis();
                        if config.smoke {
                            smoke_phase(phase, started);
                        }
                        let Ok(client) = reqwest::blocking::Client::builder()
                            .no_proxy()
                            .timeout(Duration::from_secs(if config.smoke && cfg!(windows) {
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
                            json!({
                                "v": 2,
                                "kind": "healthy",
                                "timing": timing("native-healthy", health_ms.saturating_sub(listening_ms))
                            })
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
                        {
                            let mut state = runtime.lock().unwrap();
                            if state.generation == my_gen {
                                state.launching = false;
                            }
                        }
                        if writeln!(
                            &mut *input.lock().unwrap(),
                            "{}",
                            json!({
                                "v": 2,
                                "kind": "timing",
                                "timing": timing("native-ready", started.elapsed().as_millis())
                            })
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
                        if config.smoke {
                            phase = "publish";
                            let ready = json!({
                                "ms": started.elapsed().as_millis(),
                                "port": port,
                                "pid": msg["pid"],
                                "proxy": msg["proxy"].is_string(),
                                "windowMs": window_ms,
                                "spawnMs": spawn_ms.saturating_sub(window_ms),
                                "engineMs": listening_ms.saturating_sub(spawn_ms),
                                "healthMs": health_ms.saturating_sub(listening_ms)
                            });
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
                                .save(
                                    &config.original,
                                    msg["preference"].as_str().unwrap_or_default(),
                                )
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
                                Err(e) => send(
                                    "error",
                                    json!({"code":update::error_code(&e.to_string())}),
                                ),
                            }
                        });
                    }
                    Some("vault") => {
                        let ok = !config.smoke
                            && save_key(msg["id"].as_str().unwrap_or_default(), &msg["value"]);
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
                    Some("done") if config.smoke => {
                        handle.exit(0);
                    }
                    Some("drained") if msg["v"] == 2 => {
                        let _ = ack.send(());
                        drained = true;
                        break;
                    }
                    _ => {}
                }
            }

            if drained {
                return;
            }

            let old = {
                let mut state = runtime.lock().unwrap();
                if state.generation != my_gen {
                    return;
                }
                state.engine.take()
            };
            drop(old);

            if should_retry_port_bind(bind_conflict, activated, attempt) {
                continue;
            }

            let err = if bind_conflict {
                StartupError::PortConflict
            } else if phase == "health" {
                StartupError::EngineHealthFailed
            } else {
                StartupError::EngineStartFailed
            };
            abort_with(locale, phase, err);
            return;
        }
    });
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
    let session_error = error_url(locale, StartupError::SessionFailed);
    let token = random();
    let smoke =
        env::var_os("OPENFOLIO_DATA_DIR").is_some() && env::var_os("OPENFOLIO_SMOKE").is_some();
    let init = format!(
        r#"if(location.hostname==='127.0.0.1'&&location.pathname==='/_launch'){{
            let start='/triage';
            try {{
                if(document.cookie.split(/;\s*/).includes('of_start=today')) start='/pulse/today';
            }} catch {{}}
            fetch('/_session',{{method:'POST',headers:{{Authorization:'Bearer {token}'}}}})
                .then(r=>location.replace(r.ok?start:'{session_error}')).catch(()=>location.replace('{session_error}'));
        }}"#
    );
    let active_origin: Arc<Mutex<Option<ActiveOrigin>>> = Arc::new(Mutex::new(None));
    let runtime = Arc::new(Mutex::new(AppRuntime {
        engine: None,
        instance_lock: None,
        launching: false,
        generation: 0,
    }));
    let config = LaunchConfig {
        original,
        smoke,
        token,
    };

    if smoke {
        smoke_phase("window", started);
    }
    let mut window_config = app.config().app.windows[0].clone();
    if locale.english() {
        window_config.url = tauri::WebviewUrl::App("index-en.html".into());
    }

    let nav_origin = active_origin.clone();
    let nav_runtime = runtime.clone();
    let nav_config = config.clone();
    let nav_handle = app.handle().clone();
    let popup_origin = active_origin.clone();
    let popup_handle = app.handle().clone();

    WebviewWindowBuilder::from_config(app, &window_config)?
        .incognito(smoke)
        .initialization_script(init)
        .initialization_script(if smoke { include_str!("smoke.js") } else { "" })
        .on_navigation(move |url| {
            if !nav_config.smoke && is_local_retry_url(url) {
                spawn_launch(
                    nav_handle.clone(),
                    nav_config.clone(),
                    nav_runtime.clone(),
                    nav_origin.clone(),
                    Instant::now(),
                    0,
                );
                return true;
            }
            let allowed_local = nav_origin
                .lock()
                .unwrap()
                .as_ref()
                .is_some_and(|a| url.origin().ascii_serialization() == a.origin);
            if allowed_local
                || matches!(url.scheme(), "tauri" | "about")
                || url.host_str() == Some("tauri.localhost")
            {
                return true;
            }
            external(url);
            false
        })
        .on_new_window(move |url, _| {
            let matches_origin = popup_origin.lock().unwrap().as_ref().is_some_and(|a| {
                url.host_str() == Some("127.0.0.1")
                    && url.port() == Some(a.port)
                    && url.scheme() == "http"
            });
            if matches_origin {
                if let Some(window) = popup_handle.get_webview_window("main") {
                    let _ = window.navigate(url);
                }
            } else {
                external(&url);
            }
            NewWindowResponse::Deny
        })
        .build()?;

    let window_ms = started.elapsed().as_millis();
    if smoke {
        smoke_phase("spawn", started);
    }

    app.manage(AppState {
        runtime: runtime.clone(),
    });
    spawn_launch(
        app.handle().clone(),
        config,
        runtime,
        active_origin,
        started,
        window_ms,
    );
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
            let input = handle
                .state::<AppState>()
                .runtime
                .lock()
                .unwrap()
                .engine
                .as_ref()
                .map(|engine| engine.input.clone());
            if let Some(input) = input {
                let _ = writeln!(
                    &mut *input.lock().unwrap(),
                    "{}",
                    json!({"v":2,"kind":"resumed"})
                );
            }
        }
        if let RunEvent::Exit = event {
            let (engine, instance_lock) = {
                let app_state = handle.state::<AppState>();
                let mut state = app_state.runtime.lock().unwrap();
                state.generation += 1;
                (state.engine.take(), state.instance_lock.take())
            };
            // Always drain the engine completely before releasing the single-instance lock.
            drop(engine);
            drop(instance_lock);
        }
    });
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
fn vault_consolidates_providers_reads_legacy_and_tracks_denied_status() {
    use std::collections::{HashMap, HashSet};

    #[derive(Default)]
    struct FakeVault {
        entries: Mutex<HashMap<String, String>>,
        denied_get: Mutex<HashSet<String>>,
        denied_set: Mutex<HashSet<String>>,
        reads: Mutex<Vec<String>>,
    }

    impl VaultStore for FakeVault {
        fn get(&self, id: &str) -> keyring::Result<String> {
            self.reads.lock().unwrap().push(id.to_owned());
            if self.denied_get.lock().unwrap().contains(id) {
                return Err(keyring::Error::PlatformFailure(Box::new(
                    std::io::Error::new(std::io::ErrorKind::PermissionDenied, "denied"),
                )));
            }
            self.entries
                .lock()
                .unwrap()
                .get(id)
                .cloned()
                .ok_or(keyring::Error::NoEntry)
        }
        fn set(&self, id: &str, value: &str) -> keyring::Result<()> {
            if self.denied_set.lock().unwrap().contains(id) {
                return Err(keyring::Error::PlatformFailure(Box::new(
                    std::io::Error::new(std::io::ErrorKind::PermissionDenied, "denied"),
                )));
            }
            self.entries
                .lock()
                .unwrap()
                .insert(id.to_owned(), value.to_owned());
            Ok(())
        }
        fn delete(&self, id: &str) -> keyring::Result<()> {
            self.entries
                .lock()
                .unwrap()
                .remove(id)
                .map(|_| ())
                .ok_or(keyring::Error::NoEntry)
        }
    }

    // 1. Fresh vault: NoEntry is NOT denied; backup key is generated automatically.
    let fresh = FakeVault::default();
    let (keys, status) = load_credentials(&fresh);
    assert_eq!(status, VaultStatus::Ok);
    assert_eq!(status.as_str(), "ok");
    assert_eq!(keys["backup"].as_str().unwrap().len(), 64);
    assert!(keys.get("openai").is_none());

    // 2. Legacy upgrade: reads openai/deepseek from old entries, consolidates into `providers`,
    //    and preserves legacy entries for rollback. Subsequent reads only touch `providers` + `backup`.
    let legacy = FakeVault::default();
    let openai = json!({"apiKey":"sk-openai","keyBaseUrl":"https://api.openai.com/v1"});
    let deepseek = json!({"apiKey":"sk-deepseek","keyBaseUrl":"https://api.deepseek.com/v1"});
    legacy.set("openai", &openai.to_string()).unwrap();
    legacy.set("deepseek", &deepseek.to_string()).unwrap();
    legacy
        .set("backup", &json!("b".repeat(64)).to_string())
        .unwrap();

    let (loaded, status) = load_credentials(&legacy);
    assert_eq!(status, VaultStatus::Ok);
    assert_eq!(loaded["openai"], openai);
    assert_eq!(loaded["deepseek"], deepseek);
    assert_eq!(loaded["backup"], "b".repeat(64));
    assert!(legacy.entries.lock().unwrap().contains_key(PROVIDERS_ENTRY));
    assert!(legacy.entries.lock().unwrap().contains_key("openai"));

    legacy.reads.lock().unwrap().clear();
    let (reloaded, status) = load_credentials(&legacy);
    assert_eq!(status, VaultStatus::Ok);
    assert_eq!(reloaded["openai"], openai);
    assert_eq!(reloaded["deepseek"], deepseek);
    assert_eq!(
        *legacy.reads.lock().unwrap(),
        vec![PROVIDERS_ENTRY.to_owned(), BACKUP_ENTRY.to_owned()]
    );

    // 3. Saving and clearing through `save_provider_key` updates consolidated `providers`,
    //    preserves siblings, rejects unknown/backup IDs, and purges legacy entry on clear.
    let gemini =
        json!({"apiKey":"sk-gemini","keyBaseUrl":"https://generativelanguage.googleapis.com"});
    assert!(!save_provider_key(&legacy, "backup", &gemini));
    assert!(!save_provider_key(&legacy, "unknown", &gemini));
    assert!(save_provider_key(&legacy, "gemini", &gemini));
    assert!(save_provider_key(&legacy, "openai", &Value::Null));
    assert!(!legacy.entries.lock().unwrap().contains_key("openai"));
    let (after_edit, status) = load_credentials(&legacy);
    assert_eq!(status, VaultStatus::Ok);
    assert!(after_edit.get("openai").is_none());
    assert_eq!(after_edit["deepseek"], deepseek);
    assert_eq!(after_edit["gemini"], gemini);

    // 4. Saving one provider before `providers` exists seeds existing legacy siblings.
    let seed_vault = FakeVault::default();
    seed_vault.set("deepseek", &deepseek.to_string()).unwrap();
    assert!(save_provider_key(&seed_vault, "openai", &openai));
    let (seeded_loaded, status) = load_credentials(&seed_vault);
    assert_eq!(status, VaultStatus::Ok);
    assert_eq!(seeded_loaded["openai"], openai);
    assert_eq!(seeded_loaded["deepseek"], deepseek);

    // 5. Denied on `providers` reports `denied` without spamming legacy reads.
    let denied_providers = FakeVault::default();
    denied_providers
        .denied_get
        .lock()
        .unwrap()
        .insert(PROVIDERS_ENTRY.to_owned());
    denied_providers
        .set("backup", &json!("c".repeat(64)).to_string())
        .unwrap();
    let (partial, status) = load_credentials(&denied_providers);
    assert_eq!(status, VaultStatus::Denied);
    assert_eq!(status.as_str(), "denied");
    assert_eq!(partial["backup"], "c".repeat(64));
    assert_eq!(
        *denied_providers.reads.lock().unwrap(),
        vec![PROVIDERS_ENTRY.to_owned(), BACKUP_ENTRY.to_owned()]
    );

    // 6. Denied on `backup` also reports `denied`.
    let denied_backup = FakeVault::default();
    denied_backup
        .denied_get
        .lock()
        .unwrap()
        .insert(BACKUP_ENTRY.to_owned());
    let (_, status) = load_credentials(&denied_backup);
    assert_eq!(status, VaultStatus::Denied);

    // 7. Denied when storing newly generated `backup` reports `denied`.
    let denied_backup_write = FakeVault::default();
    denied_backup_write
        .denied_set
        .lock()
        .unwrap()
        .insert(BACKUP_ENTRY.to_owned());
    let (keys, status) = load_credentials(&denied_backup_write);
    assert_eq!(status, VaultStatus::Denied);
    assert!(keys.get("backup").is_none());
}

#[test]
fn windows_engine_env_allowlist_includes_cli_discovery_vars() {
    let win = engine_env_allowlist(true);
    let unix = engine_env_allowlist(false);
    for required in [
        "PATHEXT",
        "COMSPEC",
        "WINDIR",
        "HOMEDRIVE",
        "HOMEPATH",
        "ProgramFiles(x86)",
        "NVM_SYMLINK",
    ] {
        assert!(win.contains(&required), "missing Windows var {required}");
        assert!(!unix.contains(&required), "unexpected Unix var {required}");
    }
    assert!(win.contains(&"PATH"));
    assert!(unix.contains(&"PATH"));
}

#[test]
fn single_instance_lock_isolates_same_generation_without_blocking_other_generations() {
    let root = std::env::temp_dir().join(random());
    fs::create_dir(&root).unwrap();

    let lock_v019 = InstanceLock::acquire_with_retry(&root, "v0.19", Duration::ZERO).unwrap();
    // Second instance of the same generation must be rejected immediately.
    assert!(matches!(
        InstanceLock::acquire_with_retry(&root, "v0.19", Duration::ZERO),
        Err(InstanceLockError::AlreadyRunning)
    ));
    // Side-by-side next generation (v1.0) must acquire cleanly without blocking.
    let lock_v10 = InstanceLock::acquire_with_retry(&root, "v1.0", Duration::ZERO).unwrap();
    assert!(matches!(
        InstanceLock::acquire_with_retry(&root, "v1.0", Duration::ZERO),
        Err(InstanceLockError::AlreadyRunning)
    ));

    // Releasing v0.19 in a background thread lets a restarting instance acquire within retry window.
    let releaser = thread::spawn(move || {
        thread::sleep(Duration::from_millis(80));
        drop(lock_v019);
    });
    let reacquired =
        InstanceLock::acquire_with_retry(&root, "v0.19", Duration::from_millis(1000)).unwrap();
    releaser.join().unwrap();

    drop(reacquired);
    drop(lock_v10);
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn port_allocation_avoids_3210_without_panicking_and_bounds_retries() {
    let mut ports = [3210u16, 3210, 41234].into_iter();
    let (picked, ()) = pick_non_reserved_port(|| Ok((ports.next().unwrap(), ()))).unwrap();
    assert_eq!(picked, 41234);

    let mut calls = 0usize;
    let err = pick_non_reserved_port(|| {
        calls += 1;
        Ok((3210u16, ()))
    })
    .unwrap_err();
    assert_eq!(calls, MAX_PORT_ALLOC_ATTEMPTS);
    assert_eq!(err.to_string(), "port allocation failed");

    let (real_port, listener) = allocate_loopback_port().unwrap();
    assert_ne!(real_port, 0);
    assert_ne!(real_port, FORBIDDEN_PORT);
    drop(listener);

    assert!(should_retry_port_bind(true, false, 0));
    assert!(should_retry_port_bind(true, false, 1));
    assert!(should_retry_port_bind(true, false, 2));
    assert!(!should_retry_port_bind(true, false, 3));
    assert!(!should_retry_port_bind(false, false, 0));
    assert!(!should_retry_port_bind(true, true, 0));
}

#[test]
fn error_urls_and_retry_urls_stay_strictly_bounded() {
    let zh = locale::UiLocale::load(Path::new("/nonexistent"));
    let url = error_url(zh, StartupError::PortConflict);
    assert_eq!(url.query(), Some("code=PORT_CONFLICT"));
    assert!(is_local_retry_url(
        &"tauri://localhost/index.html?retry=1".parse().unwrap()
    ));
    assert!(is_local_retry_url(
        &"http://tauri.localhost/index-en.html?retry=1"
            .parse()
            .unwrap()
    ));
    assert!(!is_local_retry_url(
        &"https://example.org/index.html?retry=1".parse().unwrap()
    ));
    assert!(!is_local_retry_url(
        &"tauri://localhost/error-zh.html?retry=1".parse().unwrap()
    ));
}

#[test]
fn upgrade_only_proposes_an_unpublished_directory_in_this_generation() {
    let root = std::env::temp_dir().join(random());
    let generation = library::current_generation_dir();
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
    assert_eq!(base.parent().unwrap(), root.join(&generation));
    let name = base.file_name().unwrap().to_str().unwrap();
    assert_eq!(name.len(), 32);
    assert!(name.bytes().all(|c| c.is_ascii_hexdigit()));
    assert!(!root.join(&generation).exists());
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
    let generation = library::current_generation_dir();
    fs::create_dir(&root).unwrap();
    fs::write(root.join("active-library"), "../invalid").unwrap();
    let (base, initial) = library::plan(&root).unwrap();
    assert_eq!(initial, base);
    assert_eq!(base.parent().unwrap(), root.join(&generation));
    fs::create_dir_all(&base).unwrap();
    fs::create_dir(root.join(&generation).join("entry")).unwrap();
    assert!(library::plan(&root).is_err());
    let current = root.join(&generation).join("entry/current");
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
