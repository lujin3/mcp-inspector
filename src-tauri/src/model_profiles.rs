//! Public profile metadata is JSON. Model keys have their own OS service; never
//! use the manual inspector's file-backed OAuth slots for these credentials.
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap},
    path::{Path, PathBuf},
};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Provider {
    OpenAi,
    Responses,
    Anthropic,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ProfileInput {
    name: String,
    provider: Provider,
    model: String,
    endpoint: String,
}
#[derive(Clone, Deserialize, Serialize)]
pub(super) struct Profile {
    id: String,
    #[serde(flatten)]
    settings: ProfileInput,
}
#[derive(Clone, Serialize, Deserialize)]
struct Row {
    // Older profiles passed their base URL verbatim to Rig.
    #[serde(default)]
    normalize_endpoint: bool,
    profile: Profile,
    slot: Option<String>,
    // Cleanup only: key() must never resolve these retired slots.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    retired: Vec<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Saved {
    profile: Profile,
    memory_only: bool,
}
enum VaultError {
    Unavailable,
    Rejected,
}
trait Vault: Send + Sync {
    fn put(&self, k: &str, v: &str) -> Result<(), VaultError>;
    fn read(&self, k: &str) -> Result<Option<String>, VaultError>;
    fn remove(&self, k: &str) -> Result<(), VaultError>;
}
struct OsVault;
fn classify(e: keyring::Error) -> VaultError {
    match e {
        keyring::Error::PlatformFailure(_) | keyring::Error::NoStorageAccess(_) => {
            VaultError::Unavailable
        }
        _ => VaultError::Rejected,
    }
}
impl OsVault {
    fn entry(k: &str) -> Result<keyring::Entry, VaultError> {
        keyring::Entry::new("mcp-inspector.model-api-key", k).map_err(classify)
    }
}
impl Vault for OsVault {
    fn put(&self, k: &str, v: &str) -> Result<(), VaultError> {
        Self::entry(k)?.set_secret(v.as_bytes()).map_err(classify)
    }
    fn read(&self, k: &str) -> Result<Option<String>, VaultError> {
        match Self::entry(k)?.get_secret() {
            Ok(v) => String::from_utf8(v)
                .map(Some)
                .map_err(|_| VaultError::Rejected),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(classify(e)),
        }
    }
    fn remove(&self, k: &str) -> Result<(), VaultError> {
        match Self::entry(k)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(classify(e)),
        }
    }
}

pub(super) struct Store {
    path: PathBuf,
    vault: Box<dyn Vault>,
    memory: HashMap<String, String>,
}
const STORAGE: &str = "Model profile storage unavailable";
const KEY: &str = "Model credential store unavailable or rejected the operation";
fn checked_endpoint(endpoint: &str) -> Result<url::Url, String> {
    let url = url::Url::parse(endpoint.trim()).map_err(|_| "端点地址无效")?;
    if !matches!(url.scheme(), "https" | "http")
        || url.host().is_none()
        || super::has_url_userinfo(&url)
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("端点地址无效，请使用不含凭据、查询参数和片段的 HTTP(S) 地址。".into());
    }
    Ok(url)
}

fn split_endpoint(endpoint: &str) -> Result<(String, Option<Provider>), String> {
    let url = checked_endpoint(endpoint)?;
    let base = url.as_str().trim_end_matches('/');
    for (suffix, provider) in [
        ("/chat/completions", Provider::OpenAi),
        ("/responses", Provider::Responses),
        ("/messages", Provider::Anthropic),
    ] {
        if url.path().trim_end_matches('/').ends_with(suffix) {
            return Ok((
                base.strip_suffix(suffix).unwrap().to_owned(),
                Some(provider),
            ));
        }
    }
    Ok((
        if url.path() == "/" {
            format!("{base}/v1")
        } else {
            base.to_owned()
        },
        None,
    ))
}

impl Store {
    fn probe_key(
        &self,
        endpoint: &str,
        id: Option<&str>,
        draft: Option<String>,
    ) -> Result<String, String> {
        let url = checked_endpoint(endpoint)?;
        if let Some(key) = draft.filter(|k| !k.trim().is_empty()) {
            return Ok(key);
        }
        let id = id.ok_or("请输入 API 密钥。")?;
        let rows = self.load()?;
        let row = rows.get(id).ok_or("找不到模型配置。")?;
        if row.profile.settings.endpoint != url.as_str() {
            return Err("端点已更改，请重新输入 API 密钥。".into());
        }
        self.row_key(id, row)?
            .ok_or_else(|| "请输入 API 密钥。".into())
    }
    pub(super) fn desktop(dir: &Path) -> Self {
        Self::new(
            dir.join("model-profiles").join("profiles.json"),
            Box::new(OsVault),
        )
    }
    fn new(path: PathBuf, vault: Box<dyn Vault>) -> Self {
        Self {
            path,
            vault,
            memory: Default::default(),
        }
    }
    fn load(&self) -> Result<BTreeMap<String, Row>, String> {
        match std::fs::read(&self.path) {
            Ok(v) => serde_json::from_slice(&v).map_err(|_| STORAGE.into()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Default::default()),
            Err(_) => Err(STORAGE.into()),
        }
    }
    fn commit(&self, rows: &BTreeMap<String, Row>) -> Result<(), String> {
        let data = serde_json::to_string(rows).map_err(|_| STORAGE)?;
        super::DiskCredentialBackend::write_private_file(&self.path, &data)
            .map_err(|_| STORAGE.into())
    }
    fn list(&self) -> Result<Vec<Profile>, String> {
        Ok(self.load()?.into_values().map(|r| r.profile).collect())
    }
    // Only the Rust model client may resolve a key. There is no IPC getter.
    #[cfg(test)]
    pub(super) fn key(&self, id: &str) -> Result<Option<String>, String> {
        let rows = self.load()?;
        let row = rows.get(id).ok_or("Unknown model profile")?;
        self.row_key(id, row)
    }
    fn row_key(&self, id: &str, row: &Row) -> Result<Option<String>, String> {
        if let Some(v) = self.memory.get(id) {
            return Ok(Some(v.clone()));
        }
        match &row.slot {
            Some(k) => self.vault.read(k).map_err(|_| KEY.into()),
            None => Ok(None),
        }
    }
    fn builder_for_endpoint(
        &self,
        id: &str,
        expected_endpoint: Option<&str>,
    ) -> Result<agent_runtime::AgentBuilder, String> {
        use rig_agent::prelude::*;
        use rig_core::providers::{anthropic, openai};
        const CLIENT: &str = "Could not initialize model client";
        let rows = self.load()?;
        let row = rows.get(id).ok_or("Unknown model profile")?;
        if expected_endpoint.is_some_and(|endpoint| endpoint != row.profile.settings.endpoint) {
            return Err("history_endpoint_changed".into());
        }
        let key = self.row_key(id, row)?.ok_or("Model API key unavailable")?;
        let profile = &row.profile.settings;
        // x-api-key is not a standard Authorization header: never replay a model
        // request (credentials or conversation body) to a redirect destination.
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| CLIENT)?;
        let base = if row.normalize_endpoint {
            split_endpoint(&profile.endpoint)?.0
        } else {
            profile.endpoint.clone()
        };
        let endpoint = base.trim_end_matches('/');
        Ok(match profile.provider {
            Provider::OpenAi => openai::Client::builder()
                .api_key(key.as_str())
                .base_url(endpoint)
                .http_client(http)
                .build()
                .map_err(|_| CLIENT)?
                .completions_api()
                .agent(&profile.model),
            Provider::Responses => openai::Client::builder()
                .api_key(key.as_str())
                .base_url(endpoint)
                .http_client(http)
                .build()
                .map_err(|_| CLIENT)?
                .agent(&profile.model),
            Provider::Anthropic => anthropic::Client::builder()
                .api_key(key.as_str())
                .base_url(endpoint)
                .http_client(http)
                .build()
                .map_err(|_| CLIENT)?
                .agent(&profile.model)
                .max_tokens(4096),
        })
    }
    fn save(
        &mut self,
        id: Option<String>,
        mut input: ProfileInput,
        key: Option<String>,
    ) -> Result<Saved, String> {
        let url = checked_endpoint(&input.endpoint)?;
        input.endpoint = url.to_string();
        input.name = input.name.trim().into();
        input.model = input.model.trim().into();
        if input.name.is_empty()
            || input.model.is_empty()
            || key.as_ref().is_some_and(|k| k.trim().is_empty())
        {
            return Err("Invalid model profile".into());
        }
        let mut rows = self.load()?;
        if id.as_ref().is_some_and(|id| !rows.contains_key(id)) {
            return Err("Unknown model profile".into());
        }
        let id = id.unwrap_or_else(|| Uuid::new_v4().to_string());
        let old = rows.get(&id);
        let changed = old.is_some_and(|r| r.profile.settings.endpoint != input.endpoint);
        let rotate = changed || key.is_some();
        let old_slot = old.and_then(|r| r.slot.clone());
        let mut retired = old.map(|r| r.retired.clone()).unwrap_or_default();
        if rotate {
            retired.extend(old_slot.iter().cloned());
        }
        let mut slot = old_slot;
        let mut volatile = None;
        if rotate {
            slot = None;
        }
        if let Some(key) = key {
            let candidate = Uuid::new_v4().to_string();
            match self.vault.put(&candidate, &key) {
                Ok(()) => slot = Some(candidate),
                Err(VaultError::Unavailable) => volatile = Some(key),
                Err(VaultError::Rejected) => return Err(KEY.into()),
            }
        }
        let profile = Profile {
            id: id.clone(),
            settings: input,
        };
        rows.insert(
            id.clone(),
            Row {
                normalize_endpoint: true,
                profile: profile.clone(),
                slot: slot.clone(),
                retired,
            },
        );
        if let Err(e) = self.commit(&rows) {
            if rotate {
                if let Some(k) = &slot {
                    let _ = self.vault.remove(k);
                }
            }
            return Err(e);
        }
        if rotate {
            self.memory.remove(&id);
        }
        if let Some(k) = volatile {
            self.memory.insert(id.clone(), k);
        }
        // The first commit made old slots unreachable for reads. Keep failures
        // on disk so a later save or delete can retry after a vault outage.
        let row = rows.get_mut(&id).expect("just inserted");
        let previous = row.retired.len();
        row.retired.retain(|k| self.vault.remove(k).is_err());
        if row.retired.len() != previous {
            self.commit(&rows)?;
        }
        Ok(Saved {
            profile,
            memory_only: self.memory.contains_key(&id),
        })
    }
    fn delete(&mut self, id: &str) -> Result<(), String> {
        let mut rows = self.load()?;
        let row = rows.remove(id).ok_or("Unknown model profile")?;
        for k in row.retired.into_iter().chain(row.slot) {
            self.vault.remove(&k).map_err(|_| KEY)?;
        }
        self.commit(&rows)?;
        self.memory.remove(id);
        Ok(())
    }
}

impl super::AppState {
    pub async fn agent_conversation_for_profile(
        &self,
        conversation: &str,
        profile_id: &str,
        budget: std::num::NonZeroUsize,
    ) -> Result<agent_runtime::Conversation, String> {
        let builder = self.profile_builder(profile_id, None).await?;
        self.agent_conversation(conversation, builder, budget).await
    }

    pub(super) async fn profile_builder(
        &self,
        profile_id: &str,
        expected_endpoint: Option<String>,
    ) -> Result<agent_runtime::AgentBuilder, String> {
        let profiles = self.model_profiles.clone();
        let id = profile_id.to_owned();

        tokio::task::spawn_blocking(move || {
            profiles
                .lock()
                .map_err(|_| STORAGE)?
                .builder_for_endpoint(&id, expected_endpoint.as_deref())
        })
        .await
        .map_err(|_| STORAGE)?
    }
}

// Tauri's async commands delegate blocking filesystem and OS keyring calls.
async fn access<T: Send + 'static>(
    app: tauri::AppHandle,
    f: impl FnOnce(&mut Store) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<super::AppState>();
        let mut store = state.model_profiles.lock().map_err(|_| STORAGE)?;
        f(&mut store)
    })
    .await
    .map_err(|_| STORAGE)?
}
#[tauri::command]
pub(super) async fn list_model_profiles(app: tauri::AppHandle) -> Result<Vec<Profile>, String> {
    access(app, |s| s.list()).await
}
#[tauri::command]
pub(super) async fn save_model_profile(
    app: tauri::AppHandle,
    id: Option<String>,
    profile: ProfileInput,
    api_key: Option<String>,
) -> Result<Saved, String> {
    access(app, move |s| s.save(id, profile, api_key)).await
}
#[tauri::command]
pub(super) async fn delete_model_profile(app: tauri::AppHandle, id: String) -> Result<(), String> {
    access(app, move |s| s.delete(&id)).await
}
mod probe;

async fn resolve_probe_key(
    app: tauri::AppHandle,
    id: Option<String>,
    endpoint: &str,
    api_key: Option<String>,
) -> Result<String, String> {
    let endpoint = endpoint.to_owned();
    access(app, move |store| {
        store.probe_key(&endpoint, id.as_deref(), api_key)
    })
    .await
}

#[tauri::command]
pub(super) async fn discover_profile_models(
    app: tauri::AppHandle,
    id: Option<String>,
    endpoint: String,
    api_key: Option<String>,
    protocol: Option<Provider>,
) -> Result<Vec<String>, String> {
    let key = resolve_probe_key(app, id, &endpoint, api_key).await?;
    probe::discover(&endpoint, &key, protocol).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ProbeResult {
    provider: Provider,
    elapsed_ms: u64,
}

#[tauri::command]
pub(super) async fn test_profile_model(
    app: tauri::AppHandle,
    id: Option<String>,
    endpoint: String,
    api_key: Option<String>,
    protocol: Option<Provider>,
    model: String,
) -> Result<ProbeResult, String> {
    let model = model.trim();
    if model.is_empty() {
        return Err("请选择或输入模型名。".into());
    }
    let key = resolve_probe_key(app, id, &endpoint, api_key).await?;
    let start = std::time::Instant::now();
    let provider = probe::test(&endpoint, &key, protocol, model).await?;
    Ok(ProbeResult {
        provider,
        elapsed_ms: start.elapsed().as_millis() as u64,
    })
}

#[cfg(test)]
mod tests;
