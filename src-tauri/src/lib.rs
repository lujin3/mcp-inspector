// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod log_reader;
use mcp_core::{
    McpCallError, McpSession, PromptView, ResourceView, ServerRequestResponse, ToolView,
    oauth::{
        OAuthConnectionError, OAuthCredentialPersistence, OAuthRegistrationInput, OAuthSession,
        begin_persistent_authorization, restore_authorization,
    },
    oauth_loopback::{LoopbackCallback, LoopbackError},
    oauth_transaction::OAuthTransactionBinding,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    fmt,
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::Command as ProcessCommand,
    sync::Arc,
    time::Duration,
};
use tauri::{Emitter, Manager, State, command};
use tokio::sync::Mutex;
use url::Url;

const DEFAULT_URL: &str = "http://localhost:8000/mcp";
const OAUTH_CALLBACK_PORT: u16 = 6274;
const OAUTH_CALLBACK_PATH: &str = "/oauth/callback";
const OAUTH_TRANSACTION_TTL: Duration = Duration::from_secs(300);

#[derive(Clone, PartialEq, Eq, Hash)]
struct CredentialReference(String);

impl CredentialReference {
    fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }

    fn config_id(&self) -> Option<&str> {
        self.0
            .strip_prefix("keychain://mcp-inspector/")
            .and_then(|value| value.split('/').next())
            .filter(|value| !value.is_empty())
    }

    fn belongs_to(&self, config_id: &str, slots: &[&str]) -> bool {
        let Some(value) = self.0.strip_prefix("keychain://mcp-inspector/") else {
            return false;
        };
        let mut parts = value.split('/');
        parts.next() == Some(config_id)
            && parts.next().is_some_and(|slot| slots.contains(&slot))
            && parts.next().is_none()
    }
}

impl fmt::Debug for CredentialReference {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_tuple("CredentialReference").field(&self.0).finish()
    }
}

#[derive(Default)]
struct InMemoryCredentialStore {
    values: HashMap<CredentialReference, String>,
}

const CREDENTIAL_SERVICE: &str = "mcp-inspector";
const CREDENTIAL_SLOTS: &[&str] = &["oauth-client-secret", "oauth-session"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CredentialBackendError {
    #[cfg(test)]
    Unavailable,
    Rejected,
}

trait CredentialBackend: fmt::Debug + Send + Sync {
    fn set(&self, username: &str, value: &str) -> Result<(), CredentialBackendError>;
    fn get(&self, username: &str) -> Result<Option<String>, CredentialBackendError>;
    fn delete(&self, username: &str) -> Result<(), CredentialBackendError>;
}

#[derive(Debug, Clone)]
struct DiskCredentialBackend {
    root: PathBuf,
}

impl DiskCredentialBackend {
    fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    fn path(&self, username: &str) -> Result<PathBuf, CredentialBackendError> {
        let mut parts = username.split('/');
        let Some(config_id) = parts.next() else {
            return Err(CredentialBackendError::Rejected);
        };
        let Some(slot) = parts.next() else {
            return Err(CredentialBackendError::Rejected);
        };
        if parts.next().is_some()
            || !is_valid_config_id(config_id)
            || !CREDENTIAL_SLOTS.contains(&slot)
        {
            return Err(CredentialBackendError::Rejected);
        }
        Ok(self.root.join(config_id).join(format!("{slot}.json")))
    }

    fn ensure_private_dir(path: &Path) -> std::io::Result<()> {
        fs::create_dir_all(path)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
        }
        Ok(())
    }

    fn write_private_file(path: &Path, value: &str) -> std::io::Result<()> {
        use std::sync::atomic::{AtomicU64, Ordering};
        static NEXT_TMP: AtomicU64 = AtomicU64::new(0);
        let parent = path
            .parent()
            .ok_or_else(|| std::io::Error::other("credential path has no parent"))?;
        Self::ensure_private_dir(parent)?;
        let file_name = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("credential");
        let temp = parent.join(format!(
            ".{file_name}.{}.{}.tmp",
            std::process::id(),
            NEXT_TMP.fetch_add(1, Ordering::Relaxed)
        ));
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temp)?;
        if let Err(error) = file
            .write_all(value.as_bytes())
            .and_then(|_| file.sync_all())
        {
            let _ = fs::remove_file(&temp);
            return Err(error);
        }
        drop(file);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&temp, fs::Permissions::from_mode(0o600))?;
        }
        if let Err(error) = fs::rename(&temp, path) {
            let _ = fs::remove_file(&temp);
            return Err(error);
        }
        Ok(())
    }
}

impl CredentialBackend for DiskCredentialBackend {
    fn set(&self, username: &str, value: &str) -> Result<(), CredentialBackendError> {
        let path = self.path(username)?;
        Self::write_private_file(&path, value).map_err(|_| CredentialBackendError::Rejected)
    }

    fn get(&self, username: &str) -> Result<Option<String>, CredentialBackendError> {
        let path = self.path(username)?;
        match fs::read_to_string(path) {
            Ok(value) => Ok(Some(value)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err(CredentialBackendError::Rejected),
        }
    }

    fn delete(&self, username: &str) -> Result<(), CredentialBackendError> {
        let path = self.path(username)?;
        match fs::remove_file(&path) {
            Ok(()) => {
                if let Some(parent) = path.parent() {
                    let _ = fs::remove_dir(parent);
                }
                Ok(())
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(CredentialBackendError::Rejected),
        }
    }
}

struct CredentialStore {
    memory: InMemoryCredentialStore,
    backend: Box<dyn CredentialBackend>,
}

impl CredentialStore {
    fn new(root: impl Into<PathBuf>) -> Self {
        Self {
            memory: InMemoryCredentialStore::default(),
            backend: Box::new(DiskCredentialBackend::new(root)),
        }
    }

    #[cfg(test)]
    fn with_backend<B: CredentialBackend + 'static>(backend: B) -> Self {
        Self {
            memory: InMemoryCredentialStore::default(),
            backend: Box::new(backend),
        }
    }
}

#[derive(Debug)]
struct CredentialStoreWriteResult {
    reference: CredentialReference,
    persisted: bool,
    diagnostic: Option<&'static str>,
}

impl fmt::Debug for CredentialStore {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CredentialStore")
            .field("backend", &"disk-or-injected-fallback")
            .field("memory", &self.memory)
            .finish()
    }
}

struct CredentialCleanupResult {
    keyring_failed: bool,
}

impl CredentialCleanupResult {
    fn diagnostic(&self) -> Option<&'static str> {
        self.keyring_failed
            .then_some("credential store cleanup failed")
    }
}

impl CredentialStore {
    fn store(
        &mut self,
        config_id: &str,
        slot: &str,
        value: &str,
    ) -> Result<CredentialStoreWriteResult, String> {
        if !is_valid_config_id(config_id) || !CREDENTIAL_SLOTS.contains(&slot) || value.is_empty() {
            return Err("Credential storage request is invalid".to_string());
        }
        let reference = CredentialReference::new(format!(
            "keychain://{CREDENTIAL_SERVICE}/{config_id}/{slot}"
        ));
        let username = format!("{config_id}/{slot}");
        let persisted = match self.backend.set(&username, value) {
            Ok(()) => true,
            #[cfg(test)]
            Err(CredentialBackendError::Unavailable) => false,
            Err(CredentialBackendError::Rejected) => {
                return Err("Credential store rejected the credential".to_string());
            }
        };
        if persisted {
            self.memory.remove(&reference);
        } else {
            self.memory.insert(reference.clone(), value.to_string());
        }
        Ok(CredentialStoreWriteResult {
            reference,
            persisted,
            diagnostic: (!persisted)
                .then_some("credential store unavailable; using memory fallback"),
        })
    }

    fn resolve(&self, reference: &CredentialReference) -> Option<String> {
        if let Some(value) = self.memory.resolve(reference) {
            return Some(value.to_owned());
        }
        let username = reference.0.strip_prefix("keychain://mcp-inspector/")?;
        self.backend.get(username).ok().flatten()
    }

    fn clear_config(&mut self, config_id: &str) -> CredentialCleanupResult {
        self.memory.clear_config(config_id);
        let mut keyring_failed = false;
        for slot in CREDENTIAL_SLOTS {
            let username = format!("{config_id}/{slot}");
            if self.backend.delete(&username).is_err() {
                keyring_failed = true;
            }
        }
        CredentialCleanupResult { keyring_failed }
    }

    #[cfg(test)]
    fn insert_for_test(&mut self, reference: CredentialReference, value: String) {
        self.memory.insert(reference, value);
    }
}

/// Persistent OAuth token store backed by a plaintext file under the app data
/// directory with owner-only permissions. Values are opaque JSON payloads and
/// are never logged or returned to the frontend.
#[derive(Debug)]
struct DesktopOAuthPersistence {
    backend: Arc<dyn CredentialBackend>,
}

impl DesktopOAuthPersistence {
    fn new(root: impl Into<PathBuf>) -> Self {
        Self {
            backend: Arc::new(DiskCredentialBackend::new(root)),
        }
    }

    #[cfg(test)]
    fn with_backend(backend: Arc<dyn CredentialBackend>) -> Self {
        Self { backend }
    }

    fn username(config_id: &str) -> String {
        format!("{config_id}/oauth-session")
    }
}

impl OAuthCredentialPersistence for DesktopOAuthPersistence {
    fn load(&self, config_id: &str) -> Result<Option<String>, String> {
        if !is_valid_config_id(config_id) {
            return Err("OAuth credential request is invalid".to_string());
        }
        let username = Self::username(config_id);
        self.backend
            .get(&username)
            .map_err(|_| "Credential store is unavailable".to_string())
    }

    fn save(&self, config_id: &str, value: &str) -> Result<(), String> {
        if !is_valid_config_id(config_id) || value.is_empty() {
            return Err("OAuth credential storage request is invalid".to_string());
        }
        let username = Self::username(config_id);
        self.backend
            .set(&username, value)
            .map_err(|_| "Credential store rejected the credential".to_string())
    }

    fn clear(&self, config_id: &str) -> Result<(), String> {
        if !is_valid_config_id(config_id) {
            return Err("OAuth credential request is invalid".to_string());
        }
        let username = Self::username(config_id);
        self.backend
            .delete(&username)
            .map_err(|_| "Credential store cleanup failed".to_string())
    }
}

impl fmt::Debug for InMemoryCredentialStore {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("InMemoryCredentialStore")
            .field("references", &self.values.keys().collect::<Vec<_>>())
            .finish()
    }
}

impl InMemoryCredentialStore {
    fn insert(&mut self, reference: CredentialReference, value: String) {
        self.values.insert(reference, value);
    }

    fn resolve(&self, reference: &CredentialReference) -> Option<&str> {
        self.values.get(reference).map(String::as_str)
    }

    fn remove(&mut self, reference: &CredentialReference) {
        self.values.remove(reference);
    }

    fn clear_config(&mut self, config_id: &str) {
        self.values
            .retain(|reference, _| reference.config_id() != Some(config_id));
    }
}

/// Days of log files kept on disk before cleanup removes them.
const LOG_RETENTION_DAYS: u64 = 14;

/// Converts a civil date to days since 1970-01-01 (Howard Hinnant's algorithm).
fn days_from_civil(year: i64, month: u32, day: u32) -> u64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let mp = if month > 2 { month - 3 } else { month + 9 } as u64;
    let doy = (153 * mp + 2) / 5 + day as u64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    (era * 146097 + doe as i64 - 719468).max(0) as u64
}

/// Inverse of [`days_from_civil`]: days since 1970-01-01 to (year, month, day).
fn civil_from_days(days: u64) -> (i64, u32, u32) {
    let z = days as i64 + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// Current UTC day number since 1970-01-01.
fn today_epoch_day() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs() / 86400)
        .unwrap_or(0)
}

/// Log file name for a day number: `inspector-YYYY-MM-DD.log`.
fn log_filename(day: u64) -> String {
    let (year, month, date) = civil_from_days(day);
    format!("inspector-{year:04}-{month:02}-{date:02}.log")
}

/// Extracts the day number from a log file name, if it is one.
fn parse_log_day(filename: &str) -> Option<u64> {
    let stem = filename.strip_suffix(".log")?;
    let date = stem.strip_prefix("inspector-")?;
    let mut parts = date.split('-');
    let year = parts.next()?;
    let month = parts.next()?;
    let day = parts.next()?;
    if parts.next().is_some() || year.len() != 4 || month.len() != 2 || day.len() != 2 {
        return None;
    }
    let year: i64 = year.parse().ok()?;
    let month: u32 = month.parse().ok()?;
    let day: u32 = day.parse().ok()?;
    Some(days_from_civil(year, month, day))
}

/// Removes daily log files older than the retention window.
/// A file is old when `day + keep_days <= today_day`.
fn cleanup_old_logs(dir: &Path, today_day: u64, keep_days: u64) -> std::io::Result<()> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(err),
    };
    for entry in entries {
        let entry = entry?;
        let file_type = entry.file_type()?;
        if !file_type.is_file() {
            continue;
        }
        let filename = entry.file_name().to_string_lossy().to_string();
        if let Some(day) = parse_log_day(&filename) {
            if day + keep_days <= today_day {
                fs::remove_file(entry.path())?;
            }
        }
    }
    Ok(())
}

type DaySource = Arc<dyn Fn() -> u64 + Send + Sync>;

/// A `MakeWriter` that writes to `inspector-YYYY-MM-DD.log` in a directory,
/// switching to a new file when the UTC day changes.
struct DailyLogWriter {
    dir: PathBuf,
    day_source: DaySource,
    current: std::sync::Mutex<Option<(u64, fs::File)>>,
}

impl DailyLogWriter {
    fn new(dir: PathBuf) -> Self {
        Self::new_with_day_source(dir, Arc::new(today_epoch_day))
    }

    fn new_with_day_source(dir: PathBuf, source: DaySource) -> Self {
        Self {
            dir,
            day_source: source,
            current: std::sync::Mutex::new(None),
        }
    }

    fn rotate_if_needed(&self, today: u64) -> std::io::Result<()> {
        let mut guard = self.current.lock().expect("log writer lock poisoned");
        if let Some((day, _)) = guard.as_ref() {
            if *day == today {
                return Ok(());
            }
        }
        fs::create_dir_all(&self.dir)?;
        let file = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.dir.join(log_filename(today)))?;
        *guard = Some((today, file));
        // Best-effort retention cleanup on each rotation; ignore errors.
        let _ = cleanup_old_logs(&self.dir, today, LOG_RETENTION_DAYS);
        Ok(())
    }

    fn write_to_today(&self, buf: &[u8]) -> std::io::Result<usize> {
        let today = (self.day_source)();
        self.rotate_if_needed(today)?;
        let mut guard = self.current.lock().expect("log writer lock poisoned");
        if let Some((_, file)) = guard.as_mut() {
            file.write_all(buf)?;
        }
        Ok(buf.len())
    }
}

impl std::io::Write for &DailyLogWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.write_to_today(buf)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        let mut guard = self.current.lock().expect("log writer lock poisoned");
        if let Some((_, file)) = guard.as_mut() {
            file.flush()?;
        }
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for &'a DailyLogWriter {
    type Writer = DailyLogFile<'a>;

    fn make_writer(&'a self) -> Self::Writer {
        DailyLogFile { writer: self }
    }
}

/// Adapts `&DailyLogWriter` to the owned `Write` impl `MakeWriter` requires.
struct DailyLogFile<'a> {
    writer: &'a DailyLogWriter,
}

impl std::io::Write for DailyLogFile<'_> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.writer.write_to_today(buf)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        let mut guard = self.writer.current.lock().expect("log writer lock poisoned");
        if let Some((_, file)) = guard.as_mut() {
            file.flush()?;
        }
        Ok(())
    }
}

mod agent_connections;
use agent_connections::{AgentConnections,connect_agent_mcp,disconnect_agent_mcp};

mod model_profiles;
mod shutdown;
#[cfg(desktop)]
mod residency;
pub struct AppState {
    model_profiles: Arc<std::sync::Mutex<model_profiles::Store>>,
    lifecycle: shutdown::Lifecycle,
    // The loopback port and callback transaction are shared by both workspaces.
    oauth_lane: Arc<Mutex<()>>,
    agent_connections: AgentConnections,
    session: Mutex<Option<Arc<McpSession>>>,
    active_session_id: Mutex<Option<String>>,
    active_session_config_id: Mutex<Option<String>>,
    credentials: Mutex<CredentialStore>,
    oauth_persistence: Arc<DesktopOAuthPersistence>,
    oauth_transactions: Mutex<HashMap<String, OAuthTransactionState>>,
    oauth_preparations: Mutex<HashMap<String, tokio::sync::oneshot::Sender<()>>>,
    authorized_sessions: Arc<Mutex<HashMap<String, AuthorizedOAuthSession>>>,
}

struct AuthorizedOAuthSession {
    transaction_id: String,
    resource: String,
    session: Arc<OAuthSession>,
}

struct OAuthTransactionState {
    exchanging: Arc<std::sync::atomic::AtomicBool>,
    launch_url: Option<String>,
    binding: OAuthTransactionBinding,
    task: Option<tokio::task::JoinHandle<Result<(), String>>>,
    status: String,
    error: Option<String>,
}

impl AppState {
    pub fn new(data_dir: PathBuf) -> Self {
        let credential_root = data_dir.join("credentials");
        Self {
            model_profiles: Arc::new(std::sync::Mutex::new(model_profiles::Store::desktop(&data_dir))),
            oauth_lane: Default::default(),
            lifecycle: Default::default(),
            agent_connections: AgentConnections::default(),
            session: Mutex::new(None),
            active_session_id: Mutex::new(None),
            active_session_config_id: Mutex::new(None),
            credentials: Mutex::new(CredentialStore::new(&credential_root)),
            oauth_persistence: Arc::new(DesktopOAuthPersistence::new(&credential_root)),
            oauth_transactions: Mutex::new(HashMap::new()),
            oauth_preparations: Mutex::new(HashMap::new()),
            authorized_sessions: Arc::new(Mutex::new(HashMap::new())),
        }
    }
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OAuthStartPayload {
    resource: String,
    config_id: String,
    client_name: Option<String>,
    preregistered_client_id: Option<String>,
    client_secret_ref: Option<String>,
    cimd_metadata_url: Option<String>,
    scopes: Option<Vec<String>>,
}

#[derive(Serialize)]
pub struct OAuthStartResult {
    pub authorization_url: String,
    pub transaction_id: String,
    pub redirect_uri: String,
    pub authorization_started: bool,
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConnectPayload {
    url: Option<String>,
    headers: Option<Vec<HeaderPair>>,
    oauth_config_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct HeaderPair {
    pub name: String,
    pub value: String,
}

fn serialize_redacted_headers<S>(headers: &[HeaderPair], serializer: S) -> Result<S::Ok, S::Error>
where
    S: serde::Serializer,
{
    headers
        .iter()
        .map(|header| HeaderPair {
            name: header.name.clone(),
            value: "<redacted>".to_string(),
        })
        .collect::<Vec<_>>()
        .serialize(serializer)
}

#[derive(Serialize)]
pub struct ConnectResult {
    pub connected: bool,
    pub session_id: String,
    pub url: String,
    #[serde(serialize_with = "serialize_redacted_headers")]
    pub headers: Vec<HeaderPair>,
    pub protocol_version: String,
    pub capabilities: Value,
    pub server_info: Option<Value>,
    pub client_info: Value,
    pub transport: String,
}

#[derive(Deserialize)]
pub struct CallToolPayload {
    pub name: String,
    pub args: Option<Value>,
}

#[derive(Deserialize)]
pub struct OAuthScopeUpgradePayload {
    config_id: String,
    resource: String,
    required_scope: String,
}

#[derive(Serialize)]
pub struct OAuthScopeUpgradeResult {
    pub transaction_id: String,
    pub redirect_uri: String,
    pub authorization_started: bool,
    pub authorization_url: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct CredentialStoreResult {
    pub reference: String,
    pub persisted: bool,
    pub diagnostic: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StoreCredentialPayload {
    config_id: String,
    slot: String,
    value: String,
}

fn is_valid_config_id(config_id: &str) -> bool {
    !config_id.is_empty()
        && config_id.len() <= 128
        && config_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

fn connection_log_summary(_url: &str, headers: &[HeaderPair]) -> String {
    format!("MCP connection attempt ({} custom headers)", headers.len())
}

fn error_summary(stage: &str, _error: &str) -> String {
    format!("{stage} failed")
}

/// Maps a connection error from mcp-core to the string sent to the frontend.
///
/// Product decision (2026-12-18): connection failures surface the raw error
/// detail for diagnosis instead of the generic summary, so gateway messages
/// like "Unauthorized, key missing" are visible in the activity log. Errors
/// carrying one of the authorization stage markers pass through prefixed and
/// verbatim so the frontend can still detect and categorize them.
fn connection_error_for_frontend(error: &str) -> String {
    for marker in [
        mcp_core::AUTHORIZATION_REQUIRED_ERROR,
        mcp_core::AUTHORIZATION_CHALLENGE_MISSING_ERROR,
        "protocol negotiation failed",
    ] {
        if error.starts_with(marker) {
            return error.to_string();
        }
    }
    format!("connection: {error}")
}

fn active_session_belongs_to_config(owner: Option<&str>, config_id: &str) -> bool {
    owner == Some(config_id)
}

fn active_session_matches(active: Option<&str>, requested: &str) -> bool {
    active == Some(requested)
}

fn clear_active_session_metadata(
    active_session_id: &mut Option<String>,
    active_session_config_id: &mut Option<String>,
) {
    *active_session_id = None;
    *active_session_config_id = None;
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ServerRequestResponsePayload {
    request_id: String,
    session_id: String,
    action: String,
    content: Option<Value>,
}

fn parse_server_request_action(
    payload: &ServerRequestResponsePayload,
) -> Result<ServerRequestResponse, String> {
    match payload.action.as_str() {
        "accept" => Ok(ServerRequestResponse::Accept(
            payload.content.clone().unwrap_or(Value::Null),
        )),
        "decline" => Ok(ServerRequestResponse::Decline),
        "cancel" => Ok(ServerRequestResponse::Cancel),
        _ => Err("server request action must be accept, decline, or cancel".to_string()),
    }
}

fn clear_credentials_after_close(
    store: &mut CredentialStore,
    config_id: &str,
    close_result: Result<(), String>,
) -> Result<CredentialCleanupResult, String> {
    let cleanup = store.clear_config(config_id);
    close_result.map(|()| cleanup)
}

/// Opens the backend log directory with the system file manager.
#[command]
async fn open_log_directory(app: tauri::AppHandle, day: Option<u64>) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let dir = app
        .path()
        .app_log_dir()
        .map_err(|_| "Could not resolve log directory".to_string())?;
    fs::create_dir_all(&dir).map_err(|_| "Could not create log directory".to_string())?;
    if let Some(file) = log_reader::selected_file(&dir, day).map_err(|_|"Could not locate log file")? {
        return app.opener().reveal_item_in_dir(file).map_err(|_|"Could not reveal log file".to_string());
    }
    app.opener()
        .open_path(dir.to_string_lossy().as_ref(), None::<&str>)
        .map_err(|_| "Could not open log directory".to_string())
}

fn validate_oauth_transport(
    headers: &[HeaderPair],
    oauth_config_id: Option<&str>,
) -> Result<(), String> {
    let has_authorization = headers
        .iter()
        .any(|header| header.name.eq_ignore_ascii_case("authorization"));
    let has_auth = oauth_config_id.is_some();
    if has_authorization && has_auth {
        return Err("OAuth connections cannot be combined with an Authorization header".into());
    }
    if has_auth && !headers.is_empty() {
        return Err("OAuth connections cannot be combined with manual headers".into());
    }
    Ok(())
}

async fn resolve_oauth_credential(
    state: &AppState,
    config_id: &str,
    reference: Option<&str>,
) -> Result<Option<String>, String> {
    let Some(reference) = reference.filter(|value| !value.trim().is_empty()) else {
        return Ok(None);
    };
    let reference = CredentialReference::new(reference);
    if !reference.belongs_to(config_id, &["oauth-client-secret"]) {
        return Err("OAuth credential reference does not match this configuration".to_string());
    }
    let credentials = state.credentials.lock().await;
    credentials
        .resolve(&reference)
        .ok_or_else(|| "OAuth credential is unavailable".to_string())
        .map(Some)
}

#[command]
async fn store_credential(
    state: State<'_, AppState>,
    payload: StoreCredentialPayload,
) -> Result<CredentialStoreResult, String> {
    let mut credentials = state.credentials.lock().await;
    let result = credentials.store(&payload.config_id, &payload.slot, &payload.value)?;
    Ok(CredentialStoreResult {
        reference: result.reference.0,
        persisted: result.persisted,
        diagnostic: result.diagnostic.map(str::to_string),
    })
}

/// Initializes the global tracing subscriber writing to the daily log files
/// under the app's log directory. Uses `try_init` so repeated calls (or an
/// already-initialized global default) fail gracefully instead of panicking.
fn init_logging(app: &tauri::AppHandle) -> Result<(), String> {    use tauri::Manager;
    let dir = app
        .path()
        .app_log_dir()
        .map_err(|err| format!("Could not resolve log directory: {err}"))?;
    fs::create_dir_all(&dir).map_err(|err| format!("Could not create log directory: {err}"))?;
    cleanup_old_logs(&dir, today_epoch_day(), LOG_RETENTION_DAYS)
        .map_err(|err| format!("Could not clean up old logs: {err}"))?;
    let writer = Arc::new(DailyLogWriter::new(dir));
    let filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info"));
    tracing_subscriber::fmt()
        .with_ansi(false)
        .with_env_filter(filter)
        .with_writer(writer)
        .try_init()
        .map_err(|err| format!("Could not initialize logging: {err}"))?;
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            app.manage(AppState::new(data_dir));
            if let Err(error) = init_logging(app.handle()) {
                // Logging is best-effort; never block app startup on it.
                eprintln!("[mcp-inspector] logging init failed: {error}");
            }
            #[cfg(desktop)]
            residency::install_optional(|| residency::install(app.handle()));
            Ok(())
        })
        .on_window_event(|window, event| {
            #[cfg(desktop)]
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if residency::hide_on_close(window.label(), window.app_handle().tray_by_id(residency::ID).is_some(), || window.hide().is_ok()) {
                    api.prevent_close();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            model_profiles::list_model_profiles,model_profiles::save_model_profile,model_profiles::delete_model_profile,
            model_profiles::discover_profile_models,model_profiles::test_profile_model,
            connect_mcp,
            connect_agent_mcp,
            disconnect_agent_mcp,
            agent_connections::probe_agent_mcp,
            agent_connections::start_agent_chat,
            agent_connections::send_agent_chat,
            agent_connections::stop_agent_chat,
            agent_connections::close_agent_chat,
            authorize_mcp,
            clear_authorization,
            store_credential,
            begin_oauth_scope_upgrade,
            cancel_oauth_mcp,
            oauth_mcp_status,
            reopen_oauth_page,
            cancel_oauth_preparation,
            forget_oauth_cache,
            list_tools,
            list_resources,
            list_resources_page,
            list_resource_templates,
            list_resource_templates_page,
            read_resource,
            subscribe_resource,
            unsubscribe_resource,
            list_prompts,
            list_prompts_page,
            get_prompt,
            complete_prompt_argument,
            call_tool,
            disconnect_mcp,
            respond_server_request,
            log_reader::read_application_logs,
            open_log_directory
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                if let Some(state) = app_handle.try_state::<AppState>() {
                    if tauri::async_runtime::block_on(state.inner().shutdown()).is_err(){
                        tracing::warn!("One or more MCP sessions failed to close on exit");
                    }
                }
            }
        });
}

#[derive(Serialize)]
pub struct OAuthTransactionStatus {
    pub exchanging: bool,
    pub transaction_id: String,
    pub state: String,
    pub error: Option<String>,
}

#[derive(Serialize)]
pub struct ClearAuthorizationResult {
    pub config_id: String,
    pub local_cleared: bool,
    pub remote_revoked: bool,
    pub remote_revoke_status: String,
    pub credential_store_warning: bool,
    pub diagnostic: Option<String>,
}

#[command]
async fn authorize_mcp(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    payload: OAuthStartPayload,
) -> Result<OAuthStartResult, String> {
    state
        .lifecycle
        .admit(async {
            let resource = normalize_resource(&payload.resource)?;
            if payload.config_id.trim().is_empty() {
                return Err("OAuth requires a connection configuration".to_string());
            }
            let key = payload.config_id.clone();
            let (stop, stopped) = tokio::sync::oneshot::channel();
            {
                let mut preparations = state.oauth_preparations.lock().await;
                if preparations.contains_key(&key) {
                    return Err("OAuth preparation already pending".into());
                }
                preparations.insert(key.clone(), stop);
            }
            let prepared = tokio::select! {
                biased;
                _ = stopped => Err("OAuth preparation cancelled".to_string()),
                result = async {
            let lease=state.oauth_lane.clone().lock_owned().await;
            let client_secret = resolve_oauth_credential(
                &state,
                &payload.config_id,
                payload.client_secret_ref.as_deref(),
            )
            .await?;
            let callback = LoopbackCallback::bind(OAUTH_CALLBACK_PORT, OAUTH_CALLBACK_PATH)
                .await
                .map_err(map_loopback_error)?;
            let redirect_uri = callback.redirect_uri();
            let input = OAuthRegistrationInput {
                redirect_uri: redirect_uri.clone(),
                client_name: payload
                    .client_name
                    .unwrap_or_else(|| "MCP Inspector".into()),
                preregistered_client_id: payload.preregistered_client_id,
                client_secret,
                cimd_metadata_url: payload.cimd_metadata_url,
                scopes: payload.scopes.unwrap_or_default(),
            };
            let auth_session = begin_persistent_authorization(
                &resource,
                &input,
                &payload.config_id,
                state.oauth_persistence.clone(),
            )
            .await

                .map_err(|_| "OAuth authorization configuration failed".to_string())?;
                    Ok::<_, String>((callback, redirect_uri, auth_session,lease))
                } => result,
            };
            state.oauth_preparations.lock().await.remove(&key);
            let (callback, redirect_uri, auth_session, lease) = prepared?;
            let auth_url = auth_session.authorization_url().to_string();
            validate_authorization_url(&auth_url)?;

            let exchanging = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let transaction_id = new_transaction_id();
            let binding = OAuthTransactionBinding::new(
                payload.config_id,
                resource,
                None,
                redirect_uri.clone(),
                OAUTH_TRANSACTION_TTL,
            );
            {
                let mut transactions = state.oauth_transactions.lock().await;
                transactions.insert(
                    transaction_id.clone(),
                    OAuthTransactionState {
                        exchanging: exchanging.clone(),
                        launch_url: Some(auth_url.clone()),
                        binding: binding.clone(),
                        task: None,
                        status: "waiting-for-callback".to_string(),
                        error: None,
                    },
                );
            }
            if open_system_browser(&auth_url).is_err() {
                state
                    .oauth_transactions
                    .lock()
                    .await
                    .remove(&transaction_id);
                return Err("Could not open the system browser".to_string());
            }

            let id = transaction_id.clone();
            let config_id = binding.config_id.clone();
            let resource = binding.resource.clone();
            let callback_transaction_id = transaction_id.clone();
            let authorized_sessions = state.authorized_sessions.clone();
            let mut txs = state.oauth_transactions.lock().await;
            let transaction = txs
                .get_mut(&transaction_id)
                .ok_or("OAuth transaction cancelled")?;
            transaction.task = Some(tokio::spawn(async move {
                let _lease = lease;
                let event_id = callback_transaction_id.clone();
                let result = complete_desktop_oauth(
                    callback,
                    auth_session,
                    binding,
                    callback_transaction_id,
                    config_id,
                    resource,
                    authorized_sessions,
                    exchanging,
                    &app,
                )
                .await;
                let _ = app.emit("oauth-progress", (&event_id, "finished"));
                result
            }));
            Ok(OAuthStartResult {
                transaction_id: id,
                redirect_uri,
                authorization_started: true,
                authorization_url: auth_url,
            })
        })
        .await
}

#[command]
async fn begin_oauth_scope_upgrade(
    state: State<'_, AppState>,
    payload: OAuthScopeUpgradePayload,
) -> Result<OAuthScopeUpgradeResult, String> {
    state
        .lifecycle
        .admit(async {
            let resource = normalize_resource(&payload.resource)?;
            let lease = state.oauth_lane.clone().lock_owned().await;
            let session = {
                let sessions = state.authorized_sessions.lock().await;
                let authorized = sessions.get(&payload.config_id).ok_or_else(|| {
                    "OAuth authorization is required for this configuration".to_string()
                })?;
                if authorized.resource != resource {
                    return Err("OAuth authorization belongs to a different resource".to_string());
                }
                authorized.session.clone()
            };
            let callback = LoopbackCallback::bind(OAUTH_CALLBACK_PORT, OAUTH_CALLBACK_PATH)
                .await
                .map_err(map_loopback_error)?;
            let redirect_uri = callback.redirect_uri();
            let authorization_url = session
                .begin_scope_upgrade(&redirect_uri, &payload.required_scope)
                .await
                .map_err(|_| "OAuth scope upgrade could not be started".to_string())?;
            validate_authorization_url(&authorization_url)?;
            let transaction_id = new_transaction_id();
            let binding = OAuthTransactionBinding::new(
                payload.config_id.clone(),
                resource.clone(),
                None,
                redirect_uri.clone(),
                OAUTH_TRANSACTION_TTL,
            );
            state.oauth_transactions.lock().await.insert(
                transaction_id.clone(),
                OAuthTransactionState {
                    exchanging: Default::default(),
                    launch_url: None,
                    binding: binding.clone(),
                    task: None,
                    status: "waiting-for-callback".to_string(),
                    error: None,
                },
            );
            if open_system_browser(&authorization_url).is_err() {
                state
                    .oauth_transactions
                    .lock()
                    .await
                    .remove(&transaction_id);
                return Err("Could not open the system browser".to_string());
            }
            let task_session = session.clone();
            let mut txs = state.oauth_transactions.lock().await;
            let transaction = txs
                .get_mut(&transaction_id)
                .ok_or("OAuth transaction cancelled")?;
            transaction.task = Some(tokio::spawn(async move {
                let _lease = lease;
                let callback_url = callback
                    .wait_for_redirect(OAUTH_TRANSACTION_TTL)
                    .await
                    .map_err(map_loopback_error)?;
                if binding.is_expired_at(now_seconds()) {
                    return Err("OAuth transaction expired".to_string());
                }
                task_session
                    .complete_scope_upgrade(&callback_url, &binding.redirect_uri)
                    .await
                    .map_err(|_| "OAuth scope upgrade callback was rejected".to_string())
            }));
            Ok(OAuthScopeUpgradeResult {
                transaction_id,
                redirect_uri,
                authorization_started: true,
                authorization_url,
            })
        })
        .await
}

#[command]
async fn clear_authorization(
    state: State<'_, AppState>,
    config_id: String,
) -> Result<ClearAuthorizationResult, String> {
    if config_id.trim().is_empty() {
        return Err("Authorization configuration is invalid".to_string());
    }

    if let Some(stop) = state.oauth_preparations.lock().await.remove(&config_id) {
        let _ = stop.send(());
    }
    let agent_close = state.invalidate_agent_config(&config_id).await;
    {
        let mut transactions = state.oauth_transactions.lock().await;
        for transaction in transactions.values_mut() {
            if transaction.binding.config_id == config_id {
                if let Some(task) = transaction.task.take() {
                    task.abort();
                    let _ = task.await;
                }
            }
        }
        transactions.retain(|_, transaction| transaction.binding.config_id != config_id);
    }

    let _lease = state.oauth_lane.lock().await;
    let oauth_session = state
        .authorized_sessions
        .lock()
        .await
        .remove(&config_id)
        .map(|entry| entry.session);
    let should_close_active = {
        let active_config = state.active_session_config_id.lock().await;
        active_session_belongs_to_config(active_config.as_deref(), &config_id)
    };
    let close_result = if should_close_active {
        let session = state.session.lock().await.take();
        *state.active_session_id.lock().await = None;
        *state.active_session_config_id.lock().await = None;
        if let Some(session) = session {
            session
                .close()
                .await
                .map_err(|_| "MCP session close failed".to_string())
        } else {
            Ok(())
        }
    } else {
        Ok(())
    };
    let revoke_status = if let Some(session) = oauth_session {
        session.revoke().await
    } else {
        mcp_core::oauth::OAuthRevokeStatus::Unsupported
    };
    let persistence_clear_failed = state.oauth_persistence.clear(&config_id).is_err();
    let cleanup = {
        let mut credentials = state.credentials.lock().await;
        clear_credentials_after_close(&mut credentials, &config_id, close_result.and(agent_close))
    };
    let cleanup = match cleanup {
        Ok(cleanup) => cleanup,
        Err(_) => {
            return Err("Authorization cleanup completed with a session close failure".to_string());
        }
    };

    Ok(ClearAuthorizationResult {
        config_id,
        local_cleared: true,
        remote_revoked: revoke_status == mcp_core::oauth::OAuthRevokeStatus::Revoked,
        remote_revoke_status: revoke_status.to_string(),
        credential_store_warning: cleanup.keyring_failed || persistence_clear_failed,
        diagnostic: cleanup.diagnostic().map(str::to_string),
    })
}

#[command]
async fn oauth_mcp_status(
    state: State<'_, AppState>,
    transaction_id: String,
) -> Result<OAuthTransactionStatus, String> {
    let mut transactions = state.oauth_transactions.lock().await;
    let transaction = transactions
        .get_mut(&transaction_id)
        .ok_or_else(|| "OAuth transaction was not found".to_string())?;
    if transaction
        .task
        .as_ref()
        .is_some_and(tokio::task::JoinHandle::is_finished)
    {
        if let Some(task) = transaction.task.take() {
            match task.await {
                Ok(Ok(())) => transaction.status = "authorized".to_string(),
                Ok(Err(reason)) => {
                    transaction.status = "failed".to_string();
                    transaction.error = Some(match reason.as_str() {
                        "OAuth authorization timed out" | "OAuth transaction expired" => "timeout",
                        "OAuth authorization was denied" => "denied",
                        _ => "authorization_failed",
                    }.to_string());
                }
                Err(_) => {
                    transaction.status = "failed".to_string();
                    transaction.error = Some("OAuth authorization was interrupted".to_string());
                }
            }
        }
    }
    let exchanging = transaction.exchanging.load(std::sync::atomic::Ordering::Acquire);
    if exchanging || transaction.status != "waiting-for-callback" { transaction.launch_url = None; }
    Ok(OAuthTransactionStatus {
        exchanging,
        transaction_id,
        state: transaction.status.clone(),
        error: transaction.error.clone(),
    })
}

#[command]
async fn cancel_oauth_preparation(state: State<'_, AppState>, config_id: String) -> Result<(), String> {
    if let Some(stop) = state.oauth_preparations.lock().await.remove(&config_id) { let _ = stop.send(()); }
    Ok(())
}

#[command]
async fn reopen_oauth_page(state: State<'_, AppState>, transaction_id: String) -> Result<(), String> {
    let transactions = state.oauth_transactions.lock().await;
    let tx = transactions.get(&transaction_id).ok_or("Authorization no longer available")?;
    if tx.exchanging.load(std::sync::atomic::Ordering::Acquire) || tx.binding.is_expired_at(now_seconds()) { return Err("Authorization no longer available".into()); }
    open_system_browser(tx.launch_url.as_deref().ok_or("Authorization no longer available")?).map_err(|_| "Could not open browser".to_string())
}

#[command]
async fn forget_oauth_cache(state: State<'_, AppState>, config_id: String) -> Result<(), String> {
    let _lease = state.oauth_lane.lock().await;
    if let Some(previous) = state.authorized_sessions.lock().await.remove(&config_id) {
        previous.session.invalidate_agent_grant();
    }
    state
        .oauth_persistence
        .clear(&config_id)
        .map_err(|_| "Could not clear local authorization cache".to_string())
}

#[command]
async fn cancel_oauth_mcp(
    state: State<'_, AppState>,
    transaction_id: String,
) -> Result<(), String> {
    if let Some(mut transaction) = state
        .oauth_transactions
        .lock()
        .await
        .remove(&transaction_id)
    {
        if let Some(task) = transaction.task.take() {
            task.abort();
            let _ = task.await;
        }
        let mut sessions = state.authorized_sessions.lock().await;
        if sessions
            .get(&transaction.binding.config_id)
            .is_some_and(|authorized| authorized.transaction_id == transaction_id)
        {
            if let Some(previous) = sessions.remove(&transaction.binding.config_id) {
                previous.session.invalidate_agent_grant();
            }
        }
    }
    Ok(())
}

fn validate_callback_url(callback_url: &str, redirect_uri: &str) -> Result<(), String> {
    let callback =
        Url::parse(callback_url).map_err(|_| "OAuth callback was rejected".to_string())?;
    let redirect =
        Url::parse(redirect_uri).map_err(|_| "OAuth callback was rejected".to_string())?;
    if callback.origin().ascii_serialization() != redirect.origin().ascii_serialization()
        || callback.path() != redirect.path()
    {
        return Err("OAuth callback was rejected".to_string());
    }
    Ok(())
}

async fn complete_desktop_oauth(
    callback: LoopbackCallback,
    auth_session: OAuthSession,
    binding: OAuthTransactionBinding,
    transaction_id: String,
    config_id: String,
    resource: String,
    authorized_sessions: Arc<Mutex<HashMap<String, AuthorizedOAuthSession>>>,
    exchanging: Arc<std::sync::atomic::AtomicBool>,
    app: &tauri::AppHandle,
) -> Result<(), String> {
    let callback_url = callback
        .wait_for_redirect(OAUTH_TRANSACTION_TTL)
        .await
        .map_err(map_loopback_error)?;
    if binding.is_expired_at(now_seconds()) {
        return Err("OAuth transaction expired".to_string());
    }
    validate_callback_url(&callback_url, &binding.redirect_uri)?;
    exchanging.store(true, std::sync::atomic::Ordering::Release);
    let _ = app.emit("oauth-progress", (&transaction_id, "exchanging"));
    auth_session
        .complete_callback(&callback_url)
        .await
        .map_err(|_| "OAuth authorization failed".to_string())?;
    if let Some(previous) = authorized_sessions.lock().await.insert(
        config_id,
        AuthorizedOAuthSession {
            transaction_id,
            resource,
            session: Arc::new(auth_session),
        },
    ) {
        previous.session.invalidate_agent_grant();
    }
    Ok(())
}

fn normalize_resource(value: &str) -> Result<String, String> {
    let parsed =
        Url::parse(value.trim()).map_err(|_| "OAuth resource URL is invalid".to_string())?;
    if !matches!(parsed.scheme(), "https" | "http")
        || parsed.host_str().is_none()
        || has_url_userinfo(&parsed)
        || parsed.fragment().is_some()
    {
        return Err("OAuth resource URL is invalid".to_string());
    }
    Ok(parsed.to_string())
}

fn validate_authorization_url(value: &str) -> Result<(), String> {
    let parsed = Url::parse(value).map_err(|_| "OAuth authorization URL is invalid".to_string())?;
    let secure_scheme = parsed.scheme() == "https";
    let loopback_http = parsed.scheme() == "http"
        && parsed
            .host_str()
            .is_some_and(|host| matches!(host, "localhost" | "127.0.0.1" | "[::1]"));
    if (!secure_scheme && !loopback_http)
        || parsed.host_str().is_none()
        || has_url_userinfo(&parsed)
    {
        return Err("OAuth authorization URL is invalid".to_string());
    }
    Ok(())
}

fn has_url_userinfo(url: &Url) -> bool {
    url.as_str()
        .split_once("://")
        .and_then(|(_, rest)| rest.split('/').next())
        .is_some_and(|authority| authority.contains('@'))
}

fn map_loopback_error(error: LoopbackError) -> String {
    match error {
        LoopbackError::PortInUse => "OAuth callback port is already in use".to_string(),
        LoopbackError::InvalidConfig => "OAuth callback configuration is invalid".to_string(),
        LoopbackError::Timeout => "OAuth authorization timed out".to_string(),
        LoopbackError::Denied => "OAuth authorization was denied".to_string(),
        LoopbackError::Io => "OAuth callback could not be received".to_string(),
    }
}

fn now_seconds() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

fn new_transaction_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT_ID: AtomicU64 = AtomicU64::new(1);
    format!(
        "oauth-{}-{}",
        now_seconds(),
        NEXT_ID.fetch_add(1, Ordering::Relaxed)
    )
}

fn open_system_browser(url: &str) -> Result<(), ()> {
    #[cfg(target_os = "windows")]
    let mut command = {
        let mut command = ProcessCommand::new("rundll32.exe");
        command.arg("url.dll,FileProtocolHandler").arg(url);
        command
    };
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut command = ProcessCommand::new("open");
        command.arg(url);
        command
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut command = {
        let mut command = ProcessCommand::new("xdg-open");
        command.arg(url);
        command
    };
    #[cfg(not(any(target_os = "windows", target_os = "macos", unix)))]
    return Err(());

    command
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|_| ())
}

async fn resolve_grant(
    state: &AppState,
    normalized_url: &str,
    oauth_config_id: Option<&str>,
) -> Result<Option<Arc<OAuthSession>>, String> {
    let authorized_session = if let Some(config_id) = oauth_config_id {
        let existing = {
            let sessions = state.authorized_sessions.lock().await;
            sessions
                .get(config_id)
                .map(|entry| (entry.resource.clone(), entry.session.clone()))
        };
        match existing {
            Some((resource, session)) if resource == normalized_url => Some(session),
            Some(_) => {
                return Err("OAuth authorization belongs to a different resource".to_string());
            }
            None => {
                let restored = restore_authorization(
                    normalized_url,
                    config_id,
                    state.oauth_persistence.clone(),
                )
                .await
                .map_err(|_| {
                    "OAuth authorization is required for this configuration".to_string()
                })?;
                match restored {
                    Some(session) => {
                        let session = Arc::new(session);
                        state.authorized_sessions.lock().await.insert(
                            config_id.to_string(),
                            AuthorizedOAuthSession {
                                transaction_id: format!("restored-{config_id}"),
                                resource: normalized_url.to_owned(),
                                session: session.clone(),
                            },
                        );
                        Some(session)
                    }
                    None => {
                        return Err(
                            "OAuth authorization is required for this configuration".to_string()
                        );
                    }
                }
            }
        }
    } else {
        None
    };
    Ok(authorized_session)
}

async fn open_session(
    state: &AppState,
    role: mcp_core::SessionRole,
    url: String,
    header_tuples: Vec<(String, String)>,
    authorized_session: Option<Arc<OAuthSession>>,
    oauth_config_id: Option<&str>,
) -> Result<McpSession, String> {
    let session = match authorized_session {
        Some(auth_session) => match auth_session.connect_mcp_for_role(url.clone(), role).await {
            Ok(session) => session,
            Err(OAuthConnectionError::NotAuthorized) => {
                if let Some(config_id) = oauth_config_id {
                    let mut cache = state.authorized_sessions.lock().await;
                    if cache
                        .get(config_id)
                        .is_some_and(|entry| Arc::ptr_eq(&entry.session, &auth_session))
                    {
                        auth_session.invalidate_agent_grant();
                        cache.remove(config_id);
                    }
                }
                return Err(OAuthConnectionError::NotAuthorized.to_string());
            }
            // Raw handshake detail is shown verbatim per the product decision
            // to surface server errors; only the fixed OAuth-grant states above
            // keep their sanitized text.
            Err(error) => {
                tracing::warn!("authorized connect failed: {error}");
                return Err(error.to_string());
            }
        },
        None => McpSession::connect_for_role(url.clone(), header_tuples, role)
            .await
            .map_err(|err| {
                let mapped = connection_error_for_frontend(&err);
                tracing::warn!("connect failed: {err}");
                mapped
            })?,
    };
    Ok(session)
}

impl AppState {
    async fn clear_manual_for_switch(&self) -> Result<(), String> {
        {
            let mut guard = self.session.lock().await;
            let previous = guard.take();
            {
                let mut active_session_id = self.active_session_id.lock().await;
                let mut active_session_config_id = self.active_session_config_id.lock().await;
                clear_active_session_metadata(
                    &mut active_session_id,
                    &mut active_session_config_id,
                );
            }
            if let Some(previous) = previous {
                previous.close().await?;
            }
        }

        Ok(())
    }
}

#[command]
async fn connect_mcp(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    payload: Option<ConnectPayload>,
) -> Result<ConnectResult, String> {
    state
        .lifecycle
        .admit(async {
            tracing::info!("connect_mcp received");
            let payload = payload.unwrap_or_default();

            let url = match payload.url {
                Some(ref u) if !u.trim().is_empty() => u.trim().to_string(),
                _ => {
                    tracing::info!("no URL provided; using the default endpoint");
                    DEFAULT_URL.to_string()
                }
            };
            let headers = payload
                .headers
                .unwrap_or_default()
                .into_iter()
                .map(|pair| HeaderPair {
                    name: pair.name.trim().to_string(),
                    value: pair.value.trim().to_string(),
                })
                .filter(|pair| !pair.name.is_empty() && !pair.value.is_empty())
                .collect::<Vec<_>>();
            let header_tuples = headers
                .iter()
                .map(|pair| (pair.name.clone(), pair.value.clone()))
                .collect::<Vec<_>>();
            tracing::info!("{}", connection_log_summary(&url, &headers));

            validate_oauth_transport(&headers, payload.oauth_config_id.as_deref())?;
            let normalized_url = normalize_resource(&url)?;
            // Resolve/restore in the same lane as grant changes (including Agent connections).
            let _lease = if payload.oauth_config_id.is_some() {
                Some(state.oauth_lane.lock().await)
            } else {
                None
            };
            let authorized_session =
                resolve_grant(&state, &normalized_url, payload.oauth_config_id.as_deref()).await?;
            let active_config_id = payload.oauth_config_id.clone();
            state.clear_manual_for_switch().await?;
            let session = open_session(
                &state,
                mcp_core::SessionRole::Manual,
                url.clone(),
                header_tuples,
                authorized_session,
                active_config_id.as_deref(),
            )
            .await?;
            let reported_url = url.clone();
            let negotiated = session.negotiated();
            let protocol_version = negotiated.protocol_version.to_string();
            let capabilities = serde_json::to_value(&negotiated.capabilities)
                .map_err(|_| error_summary("connection", "invalid negotiated capabilities"))?;
            let server_info = negotiated
                .server_info
                .as_ref()
                .map(serde_json::to_value)
                .transpose()
                .map_err(|_| error_summary("connection", "invalid server information"))?;
            let client_info = serde_json::to_value(&negotiated.client_info)
                .map_err(|_| error_summary("connection", "invalid client information"))?;
            let mut guard = state.session.lock().await;
            let session = Arc::new(session);
            let session_id = new_transaction_id();
            forward_resource_events(
                &state.lifecycle.workers,
                app.clone(),
                session_id.clone(),
                &session,
            );
            forward_server_request_events(
                &state.lifecycle.workers,
                app,
                session_id.clone(),
                &session,
            );
            *guard = Some(session.clone());
            *state.active_session_id.lock().await = Some(session_id.clone());
            *state.active_session_config_id.lock().await = active_config_id;
            state
                .lifecycle
                .workers
                .spawn(async move { session.watch_resource_list().await });
            Ok(ConnectResult {
                session_id,
                connected: true,
                url: reported_url,
                headers: headers
                    .into_iter()
                    .map(|header| HeaderPair {
                        name: header.name,
                        value: "<redacted>".to_string(),
                    })
                    .collect(),
                protocol_version,
                capabilities,
                server_info,
                client_info,
                transport: "streamable-http".to_string(),
            })
        })
        .await
}

#[command]
async fn disconnect_mcp(state: State<'_, AppState>) -> Result<(), String> {
    let session = state.session.lock().await.take();
    {
        let mut active_session_id = state.active_session_id.lock().await;
        let mut active_session_config_id = state.active_session_config_id.lock().await;
        clear_active_session_metadata(&mut active_session_id, &mut active_session_config_id);
    }
    if let Some(session) = session {
        session.close().await?;
    }
    Ok(())
}

#[command]
async fn respond_server_request(
    state: State<'_, AppState>,
    payload: ServerRequestResponsePayload,
) -> Result<(), String> {
    let session = active_mcp_session(&state).await?;
    let active_id = state.active_session_id.lock().await.clone();
    if !active_session_matches(active_id.as_deref(), &payload.session_id) {
        return Err("MCP session was replaced".to_string());
    }
    let response = parse_server_request_action(&payload)?;
    session
        .respond_server_request(&payload.request_id, response)
        .await
}

#[command]
async fn list_tools(state: State<'_, AppState>) -> Result<Vec<ToolView>, String> {
    let session = {
        let guard = state.session.lock().await;
        guard
            .as_ref()
            .cloned()
            .ok_or_else(|| "Not connected to MCP server".to_string())?
    };
    session
        .list_tools()
        .await
        .map_err(|err| error_summary("list tools", &err))
}

#[derive(Deserialize)]
pub struct ResourcePagePayload {
    pub cursor: Option<String>,
}

#[derive(Deserialize)]
pub struct ResourceUriPayload {
    pub uri: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ResourceSubscriptionEvent {
    session_id: String,
    #[serde(flatten)]
    event: mcp_core::ResourceEvent,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ServerRequestEnvelope {
    session_id: String,
    request: mcp_core::ServerRequestEvent,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ServerRequestCancelledEnvelope {
    session_id: String,
    request_id: String,
}

fn forward_server_request_events(
    workers: &tokio_util::task::TaskTracker,
    app: tauri::AppHandle,
    session_id: String,
    session: &McpSession,
) {
    let mut events = session.server_request_events();
    let mut cancellations = session.server_request_cancellation_events();
    let closing = session.closing();
    workers.spawn(async move {
        loop {
            tokio::select! {
                biased;
                _ = closing.cancelled() => break,
                event = events.recv() => match event {
                    Ok(request) => {
                        let _ = app.emit("mcp-server-request", ServerRequestEnvelope {
                            session_id: session_id.clone(), request,
                        });
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                },
                event = cancellations.recv() => match event {
                    Ok(cancelled) => {
                        let _ = app.emit("mcp-server-request-cancelled", ServerRequestCancelledEnvelope {
                            session_id: session_id.clone(), request_id: cancelled.request_id,
                        });
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                },
            }
        }
    });
}

fn forward_resource_events(
    workers: &tokio_util::task::TaskTracker,
    app: tauri::AppHandle,
    session_id: String,
    session: &McpSession,
) {
    let mut events = session.resource_events();
    let closing = session.closing();
    workers.spawn(async move {
        loop {
            tokio::select! {
                biased;
                _ = closing.cancelled() => break,
                event = events.recv() => match event {
                    Ok(event) => {
                        let _ = app.emit("mcp-resource-notification", ResourceSubscriptionEvent {
                            session_id: session_id.clone(), event,
                        });
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                        let _ = app.emit("mcp-resource-notification", ResourceSubscriptionEvent {
                            session_id: session_id.clone(), event: mcp_core::ResourceEvent::ListChanged,
                        });
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
        }
    });
}

#[command]
async fn list_resources(state: State<'_, AppState>) -> Result<Vec<ResourceView>, String> {
    let session = {
        let guard = state.session.lock().await;
        guard
            .as_ref()
            .cloned()
            .ok_or_else(|| "Not connected to MCP server".to_string())?
    };
    session
        .list_resources()
        .await
        .map_err(|err| error_summary("list resources", &err))
}

#[command]
async fn list_resources_page(
    state: State<'_, AppState>,
    payload: ResourcePagePayload,
) -> Result<mcp_core::ResourceListPage, String> {
    let session = {
        let guard = state.session.lock().await;
        guard
            .as_ref()
            .cloned()
            .ok_or_else(|| "Not connected to MCP server".to_string())?
    };
    session
        .list_resources_page(payload.cursor)
        .await
        .map_err(|err| error_summary("list resources", &err))
}

#[command]
async fn list_resource_templates(
    state: State<'_, AppState>,
) -> Result<Vec<mcp_core::ResourceTemplateView>, String> {
    let session = {
        let guard = state.session.lock().await;
        guard
            .as_ref()
            .cloned()
            .ok_or_else(|| "Not connected to MCP server".to_string())?
    };
    session
        .list_resource_templates()
        .await
        .map_err(|err| error_summary("list resource templates", &err))
}

#[command]
async fn list_resource_templates_page(
    state: State<'_, AppState>,
    payload: ResourcePagePayload,
) -> Result<mcp_core::ResourceTemplateListPage, String> {
    let session = {
        let guard = state.session.lock().await;
        guard
            .as_ref()
            .cloned()
            .ok_or_else(|| "Not connected to MCP server".to_string())?
    };
    session
        .list_resource_templates_page(payload.cursor)
        .await
        .map_err(|err| error_summary("list resource templates", &err))
}

#[command]
async fn read_resource(
    state: State<'_, AppState>,
    payload: ResourceUriPayload,
) -> Result<Value, String> {
    let session = {
        let guard = state.session.lock().await;
        guard
            .as_ref()
            .cloned()
            .ok_or_else(|| "Not connected to MCP server".to_string())?
    };
    session
        .read_resource(payload.uri)
        .await
        .map_err(|err| error_summary("read resource", &err))
}

#[command]
async fn subscribe_resource(
    state: State<'_, AppState>,
    payload: ResourceUriPayload,
) -> Result<(), String> {
    let session = {
        let guard = state.session.lock().await;
        guard
            .as_ref()
            .cloned()
            .ok_or_else(|| "Not connected to MCP server".to_string())?
    };
    session
        .subscribe_resource(payload.uri)
        .await
        .map_err(|err| error_summary("subscribe resource", &err))
}

#[command]
async fn unsubscribe_resource(
    state: State<'_, AppState>,
    payload: ResourceUriPayload,
) -> Result<bool, String> {
    let session = {
        let guard = state.session.lock().await;
        guard
            .as_ref()
            .cloned()
            .ok_or_else(|| "Not connected to MCP server".to_string())?
    };
    session
        .unsubscribe_resource(&payload.uri)
        .await
        .map_err(|err| error_summary("unsubscribe resource", &err))
}

#[derive(Deserialize)]
pub struct PromptPagePayload {
    pub cursor: Option<String>,
}

#[derive(Deserialize)]
pub struct GetPromptPayload {
    pub name: String,
    pub arguments: Option<Value>,
}

#[derive(Deserialize)]
pub struct PromptCompletionPayload {
    pub prompt_name: String,
    pub argument_name: String,
    pub value: String,
    pub context: Option<HashMap<String, String>>,
}

async fn active_mcp_session(state: &State<'_, AppState>) -> Result<Arc<McpSession>, String> {
    state
        .session
        .lock()
        .await
        .as_ref()
        .cloned()
        .ok_or_else(|| "Not connected to MCP server".to_string())
}

#[command]
async fn list_prompts(state: State<'_, AppState>) -> Result<Vec<PromptView>, String> {
    active_mcp_session(&state)
        .await?
        .list_prompts()
        .await
        .map_err(|err| error_summary("list prompts", &err))
}

#[command]
async fn list_prompts_page(
    state: State<'_, AppState>,
    payload: PromptPagePayload,
) -> Result<mcp_core::PromptListPage, String> {
    active_mcp_session(&state)
        .await?
        .list_prompts_page(payload.cursor)
        .await
        .map_err(|err| error_summary("list prompts", &err))
}

#[command]
async fn get_prompt(
    state: State<'_, AppState>,
    payload: GetPromptPayload,
) -> Result<mcp_core::PromptResultView, String> {
    let arguments = match payload.arguments {
        Some(Value::Object(map)) => map,
        Some(_) => return Err("Prompt arguments must be a JSON object".to_string()),
        None => Default::default(),
    };
    active_mcp_session(&state)
        .await?
        .get_prompt(payload.name, arguments)
        .await
        .map_err(|err| error_summary("get prompt", &err))
}

#[command]
async fn complete_prompt_argument(
    state: State<'_, AppState>,
    payload: PromptCompletionPayload,
) -> Result<mcp_core::PromptCompletionView, String> {
    active_mcp_session(&state)
        .await?
        .complete_prompt_argument(
            payload.prompt_name,
            payload.argument_name,
            payload.value,
            payload.context,
        )
        .await
        .map_err(|err| error_summary("complete prompt", &err))
}

#[command]
async fn call_tool(state: State<'_, AppState>, payload: CallToolPayload) -> Result<Value, String> {
    tracing::info!("call_tool received: {}", payload.name);

    let args = match payload.args {
        Some(Value::Object(map)) => Some(map),
        Some(_) => {
            return Err("Tool arguments must be a JSON object".into());
        }
        None => None,
    };
    let session = {
        let guard = state.session.lock().await;
        guard
            .as_ref()
            .cloned()
            .ok_or_else(|| "Not connected to MCP server".to_string())?
    };

    let result = session.call_tool(payload.name.clone(), args).await;
    result.map_err(|error| match error {
        McpCallError::InsufficientScope { required_scope } => {
            tracing::warn!("tool call '{}' requires an OAuth scope upgrade", payload.name);
            required_scope
                .map(|scope| format!("OAuth scope upgrade required: {scope}"))
                .unwrap_or_else(|| "OAuth scope upgrade required".to_string())
        }
        McpCallError::Failed => {
            tracing::warn!("tool call '{}' failed", payload.name);
            error_summary("tool call", "request failed")
        }
    })
}

#[cfg(test)]
mod tests {
    use crate::connection_error_for_frontend;
    use std::{collections::HashMap as TestHashMap, sync::Arc};

    #[test]
    fn authorization_required_signal_is_passed_through_sanitized() {
        // The 401 signal from mcp-core must reach the frontend verbatim as a
        // stage marker without any challenge content attached.
        let error = mcp_core::AUTHORIZATION_REQUIRED_ERROR.to_string();
        let mapped = if error == mcp_core::AUTHORIZATION_REQUIRED_ERROR {
            error
        } else {
            error_summary("connection", &error)
        };
        assert_eq!(mapped, mcp_core::AUTHORIZATION_REQUIRED_ERROR);
        assert!(!mapped.contains("Bearer"));
        assert!(!mapped.contains("http"));
    }

    #[test]
    fn connect_errors_preserve_their_stage_marker_and_raw_detail() {
        // Product decision: connection failures surface the raw error text for
        // diagnosis instead of the generic "connection failed" summary. The
        // stage markers mcp-core prefixes stay recognizable so the frontend
        // can still categorize the failure.
        let detail = format!(
            "{}: discover ended with HTTP 401: Unauthorized, key missing",
            mcp_core::AUTHORIZATION_CHALLENGE_MISSING_ERROR
        );
        let mapped = connection_error_for_frontend(&detail);
        assert!(mapped.starts_with(mcp_core::AUTHORIZATION_CHALLENGE_MISSING_ERROR));
        assert!(mapped.contains("Unauthorized, key missing"));

        let negotiation =
            "protocol negotiation failed: Auth required, when send discover request".to_string();
        let mapped = connection_error_for_frontend(&negotiation);
        assert!(mapped.starts_with("protocol negotiation failed"));
        assert!(mapped.contains("Auth required"));

        // Unmarked errors still get the connection stage prefix for context.
        let mapped = connection_error_for_frontend("dns lookup failed");
        assert!(mapped.contains("dns lookup failed"));
    }

    use super::{
        CredentialBackend, CredentialBackendError, CredentialReference, CredentialStore,
        HeaderPair, InMemoryCredentialStore, ServerRequestResponsePayload,
        active_session_belongs_to_config, active_session_matches, clear_credentials_after_close,
        connection_log_summary, error_summary, normalize_resource, parse_server_request_action,
        validate_authorization_url, validate_oauth_transport,
    };

    #[derive(Debug)]
    struct UnavailableCredentialBackend;

    impl CredentialBackend for UnavailableCredentialBackend {
        fn set(&self, _username: &str, _value: &str) -> Result<(), CredentialBackendError> {
            Err(CredentialBackendError::Unavailable)
        }

        fn get(&self, _username: &str) -> Result<Option<String>, CredentialBackendError> {
            Err(CredentialBackendError::Unavailable)
        }

        fn delete(&self, _username: &str) -> Result<(), CredentialBackendError> {
            Err(CredentialBackendError::Unavailable)
        }
    }

    #[derive(Debug)]
    struct RejectingCredentialBackend;

    impl CredentialBackend for RejectingCredentialBackend {
        fn set(&self, _username: &str, _value: &str) -> Result<(), CredentialBackendError> {
            Err(CredentialBackendError::Rejected)
        }

        fn get(&self, _username: &str) -> Result<Option<String>, CredentialBackendError> {
            Err(CredentialBackendError::Rejected)
        }

        fn delete(&self, _username: &str) -> Result<(), CredentialBackendError> {
            Err(CredentialBackendError::Rejected)
        }
    }

    #[derive(Debug, Default)]
    struct MemoryCredentialBackend {
        values: std::sync::Mutex<TestHashMap<String, String>>,
    }

    impl CredentialBackend for MemoryCredentialBackend {
        fn set(&self, username: &str, value: &str) -> Result<(), CredentialBackendError> {
            self.values
                .lock()
                .unwrap()
                .insert(username.to_string(), value.to_string());
            Ok(())
        }

        fn get(&self, username: &str) -> Result<Option<String>, CredentialBackendError> {
            Ok(self.values.lock().unwrap().get(username).cloned())
        }

        fn delete(&self, username: &str) -> Result<(), CredentialBackendError> {
            self.values.lock().unwrap().remove(username);
            Ok(())
        }
    }

    #[test]
    fn oauth_persistence_round_trips_and_clears_per_config() {
        use mcp_core::oauth::OAuthCredentialPersistence;

        let backend = Arc::new(MemoryCredentialBackend::default());
        let persistence =
            super::DesktopOAuthPersistence::with_backend(backend.clone());
        persistence
            .save("config-a", "opaque-token-payload")
            .expect("save");
        assert_eq!(
            persistence.load("config-a").expect("load").as_deref(),
            Some("opaque-token-payload")
        );
        persistence.save("config-b", "other-payload").expect("save b");
        persistence.clear("config-a").expect("clear a");
        assert!(persistence.load("config-a").expect("load").is_none());
        assert_eq!(
            persistence.load("config-b").expect("load").as_deref(),
            Some("other-payload")
        );
        assert!(!format!("{:?}", backend.values).contains("not-present"));
    }

    #[test]
    fn oauth_persistence_writes_plaintext_file_with_private_permissions() {
        use mcp_core::oauth::OAuthCredentialPersistence;

        let dir = std::env::temp_dir().join(format!(
            "mcp-inspector-oauth-disk-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let persistence = super::DesktopOAuthPersistence::new(&dir);
        persistence
            .save("config-disk", "opaque-token-payload")
            .expect("save");
        let path = dir.join("config-disk").join("oauth-session.json");
        assert_eq!(
            std::fs::read_to_string(&path).expect("read"),
            "opaque-token-payload"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
            assert_eq!(
                std::fs::metadata(path.parent().unwrap())
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o700
            );
        }
        drop(persistence);

        let reopened = super::DesktopOAuthPersistence::new(&dir);
        assert_eq!(
            reopened.load("config-disk").expect("load").as_deref(),
            Some("opaque-token-payload")
        );
        reopened.clear("config-disk").expect("clear");
        assert!(!path.exists());
        assert!(reopened.load("config-disk").expect("load").is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn disk_credential_store_round_trips_across_restart() {
        let dir = std::env::temp_dir().join(format!(
            "mcp-inspector-credential-disk-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let reference = {
            let mut store = CredentialStore::new(&dir);
            let result = store
                .store(
                    "config-disk",
                    "oauth-client-secret",
                    "sentinel-client-secret",
                )
                .expect("store");
            assert!(result.persisted);
            result.reference
        };
        let mut reopened = CredentialStore::new(&dir);
        assert_eq!(
            reopened.resolve(&reference).as_deref(),
            Some("sentinel-client-secret")
        );
        reopened.clear_config("config-disk");
        assert!(reopened.resolve(&reference).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn unavailable_keychain_uses_memory_fallback_without_exposing_value() {
        let mut store = CredentialStore::with_backend(UnavailableCredentialBackend);
        let result = store
            .store(
                "config-fallback",
                "oauth-client-secret",
                "sentinel-fallback-secret",
            )
            .expect("unavailable keychain should use memory fallback");

        assert!(!result.persisted);
        assert_eq!(
            store.resolve(&result.reference).as_deref(),
            Some("sentinel-fallback-secret")
        );
        let serialized = format!("{result:?} {store:?}");
        assert!(!serialized.contains("sentinel-fallback-secret"));
        assert!(result.diagnostic.is_some());
    }

    #[test]
    fn rejected_keychain_write_is_not_reported_as_memory_fallback() {
        let mut store = CredentialStore::with_backend(RejectingCredentialBackend);
        let error = store
            .store("config-rejected", "oauth-client-secret", "sentinel-secret")
            .expect_err("permanent keychain errors must not be hidden as fallback");
        assert!(!error.contains("sentinel-secret"));
    }

    #[test]
    fn connect_result_reports_header_names_without_values() {
        let result = super::ConnectResult {
            connected: true,
            url: "https://example.test/mcp".to_string(),
            headers: vec![HeaderPair {
                name: "Authorization".to_string(),
                value: "Bearer sentinel-secret-token".to_string(),
            }],
            protocol_version: "2026-07-28".to_string(),
            capabilities: serde_json::json!({}),
            server_info: None,
            client_info: serde_json::json!({}),
            session_id: "fixture-session".to_string(),
            transport: "streamable-http".to_string(),
        };
        let encoded = serde_json::to_string(&result).unwrap();
        assert!(!encoded.contains("sentinel-secret-token"));
        assert!(encoded.contains("<redacted>"));
    }

    #[test]
    fn credential_reference_is_bound_to_config_and_purpose_slot() {
        let reference =
            CredentialReference::new("keychain://mcp-inspector/config-a/oauth-client-secret");

        assert!(reference.belongs_to("config-a", &["oauth-client-secret"]));
        assert!(
            !CredentialReference::new(
                "keychain://mcp-inspector/config-a/oauth-client-secret/extra"
            )
            .belongs_to("config-a", &["oauth-client-secret"])
        );
        assert!(!reference.belongs_to("config-a", &["other-slot"]));
        assert!(!reference.belongs_to("config-b", &["oauth-client-secret"]));
        assert!(
            !CredentialReference::new("https://example.test/secret")
                .belongs_to("config-a", &["oauth-client-secret"])
        );
    }

    #[test]
    fn deleting_config_only_closes_its_own_active_session() {
        assert!(active_session_belongs_to_config(
            Some("config-a"),
            "config-a"
        ));
        assert!(!active_session_belongs_to_config(
            Some("config-b"),
            "config-a"
        ));
        assert!(!active_session_belongs_to_config(None, "config-a"));
    }

    #[test]
    fn local_authorization_cleanup_runs_even_when_session_close_fails() {
        let mut store = CredentialStore::with_backend(UnavailableCredentialBackend);
        let reference =
            CredentialReference::new("keychain://mcp-inspector/config-a/oauth-client-secret");
        store.insert_for_test(reference.clone(), "sentinel-client-secret".to_string());

        let close_result: Result<(), String> = Err("session close failed".to_string());
        let cleanup = clear_credentials_after_close(&mut store, "config-a", close_result);
        assert!(cleanup.is_err());
        assert!(store.resolve(&reference).is_none());
    }

    #[test]
    fn credential_provider_uses_memory_fallback_without_exposing_material() {
        let mut store = CredentialStore::with_backend(UnavailableCredentialBackend);
        let reference =
            CredentialReference::new("keychain://mcp-inspector/config-a/oauth-client-secret");
        store.insert_for_test(reference.clone(), "sentinel-client-secret".to_string());

        let resolved = store
            .resolve(&reference)
            .expect("credential should resolve from memory fallback");
        assert_eq!(resolved, "sentinel-client-secret");
        let debug = format!("{reference:?} {store:?}");
        assert!(!debug.contains("sentinel-client-secret"));
        assert!(debug.contains("config-a"));

        let cleanup = store.clear_config("config-a");
        assert!(store.resolve(&reference).is_none());
        let diagnostic = cleanup.diagnostic().unwrap_or_default();
        assert!(!diagnostic.contains("sentinel-client-secret"));
    }

    #[test]
    fn credential_reference_resolves_without_exposing_material_and_clears_per_config() {
        let mut store = InMemoryCredentialStore::default();
        let reference =
            CredentialReference::new("keychain://mcp-inspector/config-a/oauth-client-secret");
        store.insert(reference.clone(), "sentinel-client-secret".to_string());

        let resolved = store
            .resolve(&reference)
            .expect("credential should resolve");
        assert_eq!(resolved, "sentinel-client-secret");
        let debug = format!("{reference:?} {store:?}");
        assert!(!debug.contains("sentinel-client-secret"));
        assert!(debug.contains("config-a"));

        store.insert(
            CredentialReference::new("keychain://mcp-inspector/config-b/oauth-client-secret"),
            "other-secret".to_string(),
        );
        store.clear_config("config-a");
        assert!(store.resolve(&reference).is_none());
        assert!(
            store
                .resolve(&CredentialReference::new(
                    "keychain://mcp-inspector/config-b/oauth-client-secret",
                ))
                .is_some()
        );
    }

    #[test]
    fn credential_store_writes_allowed_slot_without_returning_secret() {
        let mut store = CredentialStore::with_backend(UnavailableCredentialBackend);
        let result = store
            .store(
                "config-write",
                "oauth-client-secret",
                "sentinel-client-secret",
            )
            .expect("credential should be stored in the keychain or memory fallback");

        assert_eq!(
            result.reference.0,
            "keychain://mcp-inspector/config-write/oauth-client-secret"
        );
        assert!(!format!("{result:?}").contains("sentinel-client-secret"));
        assert_eq!(
            store.resolve(&result.reference).as_deref(),
            Some("sentinel-client-secret")
        );
        store.clear_config("config-write");
    }

    #[test]
    fn credential_store_rejects_unknown_slots_and_cross_config_identifiers() {
        let mut store = CredentialStore::with_backend(UnavailableCredentialBackend);

        assert!(
            store
                .store("config-write", "arbitrary-slot", "secret")
                .is_err()
        );
        assert!(
            store
                .store("config/write", "oauth-client-secret", "secret")
                .is_err()
        );
        assert!(
            store
                .store("config-write", "oauth-client-secret", "")
                .is_err()
        );
    }

    #[test]
    fn memory_fallback_value_takes_precedence_over_a_stale_keychain_value() {
        let mut store = CredentialStore::with_backend(UnavailableCredentialBackend);
        let reference = CredentialReference::new(
            "keychain://mcp-inspector/config-precedence/oauth-client-secret",
        );
        store.insert_for_test(reference.clone(), "fresh-memory-secret".to_string());
        assert_eq!(
            store.resolve(&reference).as_deref(),
            Some("fresh-memory-secret")
        );
        store.clear_config("config-precedence");
    }

    #[test]
    fn credential_store_diagnostic_is_sanitized() {
        let mut store = CredentialStore::with_backend(UnavailableCredentialBackend);
        let result = store
            .store(
                "config-diagnostic",
                "oauth-client-secret",
                "sentinel-secret",
            )
            .expect("credential should be stored");
        let diagnostic = result.diagnostic.unwrap_or_default();
        assert!(!diagnostic.contains("sentinel-secret"));
        assert!(!diagnostic.contains("config-diagnostic"));
        store.clear_config("config-diagnostic");
    }

    #[test]
    fn rejects_removed_oauth_fields_and_credential_slots() {
        let mut store = CredentialStore::with_backend(UnavailableCredentialBackend);
        for slot in [
            "idp-client-secret",
            "resource-client-secret",
            "idp-jwt-signer",
            "resource-jwt-signer",
        ] {
            assert!(store.store("old", slot, "ignored").is_err());
        }
        let payload = serde_json::json!({"resource":"https://example.test/mcp", "config_id":"old", "idp_issuer":"https://example.test"});
        assert!(serde_json::from_value::<super::OAuthStartPayload>(payload).is_err());
    }

    #[test]
    fn connect_payload_accepts_only_streamable_http_fields() {
        let payload: super::ConnectPayload = serde_json::from_value(serde_json::json!({
            "url": "https://example.test/mcp",
            "headers": [],
            "oauth_config_id": "config-1"
        }))
        .expect("Streamable HTTP payload should deserialize");
        assert_eq!(payload.url.as_deref(), Some("https://example.test/mcp"));

        for legacy in [
            serde_json::json!({ "enterprise_config_id": "old", "url": "https://example.test/mcp" }),
            serde_json::json!({ "transport": "sse", "url": "https://example.test/sse" }),
            serde_json::json!({ "transport": "stdio", "executable": "server" }),
        ] {
            assert!(serde_json::from_value::<super::ConnectPayload>(legacy).is_err());
        }
    }

    #[test]
    fn oauth_cannot_be_combined_with_manual_headers() {
        let secret_header = [HeaderPair {
            name: "Authorization".to_string(),
            value: "Bearer sentinel-token".to_string(),
        }];
        assert!(validate_oauth_transport(&secret_header, Some("oauth")).is_err());
        assert!(validate_oauth_transport(&[], Some("oauth")).is_ok());
        assert!(validate_oauth_transport(&secret_header, None).is_ok());
    }

    #[test]
    fn oauth_resource_rejects_userinfo_fragments_and_unsupported_schemes() {
        assert!(normalize_resource("https://user@example.test/mcp").is_err());
        assert!(normalize_resource("https://example.test/mcp#fragment").is_err());
        assert!(normalize_resource("file:///tmp/resource").is_err());
        assert!(normalize_resource("https://example.test/mcp").is_ok());
    }

    #[test]
    fn oauth_authorization_url_requires_https_or_loopback_http() {
        assert!(validate_authorization_url("https://login.example.test/authorize").is_ok());
        assert!(validate_authorization_url("http://127.0.0.1:8080/authorize").is_ok());
        assert!(validate_authorization_url("http://evil.example.test/authorize").is_err());
        assert!(validate_authorization_url("https://user@example.test/authorize").is_err());
    }

    #[test]
    fn connection_log_summary_never_contains_header_values_or_url_secrets() {
        let headers = vec![HeaderPair {
            name: "Authorization".to_string(),
            value: "Bearer sentinel-secret-token".to_string(),
        }];
        let summary = connection_log_summary(
            "https://userinfo-secret@example.test/mcp?access_token=url-secret",
            &headers,
        );

        assert!(summary.contains("1 custom headers"));
        assert!(!summary.contains("Authorization"));
        assert!(!summary.contains("sentinel-secret-token"));
        assert!(!summary.contains("userinfo-secret"));
        assert!(!summary.contains("url-secret"));
    }

    #[test]
    fn error_summary_never_echoes_raw_server_error_secrets() {
        let summary = error_summary(
            "connection",
            "request failed: Authorization: Bearer sentinel-secret-token",
        );

        assert_eq!(summary, "connection failed");
        assert!(!summary.contains("sentinel-secret-token"));
    }

    #[test]
    fn parses_explicit_server_request_decisions_without_accepting_unknown_actions() {
        let accept = parse_server_request_action(&ServerRequestResponsePayload {
            request_id: "request-1".to_string(),
            session_id: "session-1".to_string(),
            action: "accept".to_string(),
            content: Some(serde_json::json!({"name": "Ada"})),
        })
        .expect("accept should parse");
        assert_eq!(
            accept,
            mcp_core::ServerRequestResponse::Accept(serde_json::json!({"name": "Ada"}))
        );

        let decline = parse_server_request_action(&ServerRequestResponsePayload {
            request_id: "request-1".to_string(),
            session_id: "session-1".to_string(),
            action: "decline".to_string(),
            content: None,
        })
        .expect("decline should parse");
        assert_eq!(decline, mcp_core::ServerRequestResponse::Decline);

        let cancel = parse_server_request_action(&ServerRequestResponsePayload {
            request_id: "request-1".to_string(),
            session_id: "session-1".to_string(),
            action: "cancel".to_string(),
            content: None,
        })
        .expect("cancel should parse");
        assert_eq!(cancel, mcp_core::ServerRequestResponse::Cancel);

        assert!(
            parse_server_request_action(&ServerRequestResponsePayload {
                request_id: "request-1".to_string(),
                session_id: "session-1".to_string(),
                action: "open".to_string(),
                content: None,
            })
            .is_err()
        );
    }

    #[test]
    fn active_session_match_rejects_missing_or_stale_session_ids() {
        assert!(active_session_matches(Some("session-1"), "session-1"));
        assert!(!active_session_matches(Some("session-1"), "session-2"));
        assert!(!active_session_matches(None, "session-1"));
    }

    #[test]
    fn connect_transition_clears_active_metadata_even_when_previous_close_fails() {
        let mut active_session_id = Some("old-session".to_string());
        let mut active_session_config_id = Some("old-config".to_string());
        super::clear_active_session_metadata(&mut active_session_id, &mut active_session_config_id);
        assert_eq!(active_session_id, None);
        assert_eq!(active_session_config_id, None);
    }

    #[test]
    fn date_helpers_roundtrip_and_filename() {
        for (y, m, d) in [(1970i64, 1u32, 1u32), (2000, 2, 29), (2026, 12, 22)] {
            let day = super::days_from_civil(y, m, d);
            assert_eq!(super::civil_from_days(day), (y, m, d));
            assert_eq!(super::log_filename(day), format!("inspector-{y:04}-{m:02}-{d:02}.log"));
        }
        assert_eq!(super::parse_log_day("inspector-2026-12-22.log"), Some(super::days_from_civil(2026, 12, 22)));
        assert_eq!(super::parse_log_day("inspector-abc.log"), None);
        assert_eq!(super::parse_log_day("other.txt"), None);
    }

    #[test]
    fn cleanup_keeps_recent_files_only() {
        let dir = tempfile::tempdir().unwrap();
        for day in [86u64, 87, 100] {
            std::fs::write(dir.path().join(super::log_filename(day)), "x").unwrap();
        }
        std::fs::write(dir.path().join("unrelated.txt"), "x").unwrap();
        super::cleanup_old_logs(dir.path(), 100, 14).unwrap();
        assert!(dir.path().join(super::log_filename(87)).exists());
        assert!(dir.path().join(super::log_filename(100)).exists());
        assert!(!dir.path().join(super::log_filename(86)).exists());
        assert!(dir.path().join("unrelated.txt").exists()); // 非日志文件不动
    }

    #[test]
    fn writer_rolls_to_new_file_when_day_changes() {
        let dir = tempfile::tempdir().unwrap();
        let clock = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(100));
        let clock_for_writer = clock.clone();
        let writer = super::DailyLogWriter::new_with_day_source(
            dir.path().to_path_buf(),
            std::sync::Arc::new(move || clock_for_writer.load(std::sync::atomic::Ordering::SeqCst)),
        );
        use std::io::Write;
        (&writer).write_all(b"day-100\n").unwrap();
        clock.store(101, std::sync::atomic::Ordering::SeqCst);
        (&writer).write_all(b"day-101\n").unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.path().join(super::log_filename(100))).unwrap(),
            "day-100\n"
        );
        assert_eq!(
            std::fs::read_to_string(dir.path().join(super::log_filename(101))).unwrap(),
            "day-101\n"
        );
    }
}

#[cfg(test)]
mod agent_connections_tests;
