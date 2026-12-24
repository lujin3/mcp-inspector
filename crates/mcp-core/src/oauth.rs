//! Remote OAuth discovery, client registration and token lifecycle
//! (tasks 2.1, 2.2 and the refresh part of 2.3).
//!
//! Authorization state is intentionally kept behind this module so Tauri only
//! handles opaque sessions and never receives access tokens or verifiers.

use std::{fmt, sync::Arc, time::Duration};

use async_trait::async_trait;
use oauth2::TokenResponse;
use rmcp::transport::{
    AuthClient, OAuthHttpClient,
    auth::{
        AuthError, AuthorizationCallback, AuthorizationManager, AuthorizationMetadata,
        AuthorizationMetadataResolution, AuthorizationRequest, AuthorizationSession,
        CredentialRefreshGuard, CredentialStore, InMemoryCredentialStore, ScopeUpgradeConfig,
        StoredCredentials,
    },
};
use tokio::sync::Mutex;
use url::Url;

const CIMD_SUPPORTED_KEY: &str = "client_id_metadata_document_supported";

#[derive(Clone, PartialEq, Eq)]
pub struct OAuthRegistrationInput {
    pub redirect_uri: String,
    pub client_name: String,
    pub preregistered_client_id: Option<String>,
    pub client_secret: Option<String>,
    pub cimd_metadata_url: Option<String>,
    pub scopes: Vec<String>,
}

impl fmt::Debug for OAuthRegistrationInput {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("OAuthRegistrationInput")
            .field("redirect_uri", &self.redirect_uri)
            .field("client_name", &self.client_name)
            .field("preregistered_client_id", &self.preregistered_client_id)
            .field(
                "client_secret",
                &self.client_secret.as_ref().map(|_| "<redacted>"),
            )
            .field("cimd_metadata_url", &self.cimd_metadata_url)
            .field("scopes", &self.scopes)
            .finish()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OAuthSetupError {
    MetadataNotPublished,
    ManualRegistrationRequired { redirect_uri: String },
    Discovery,
    Registration,
    Authorization,
    Callback,
    TokenExchange,
    MetadataMismatch,
}

impl fmt::Display for OAuthSetupError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::MetadataNotPublished => {
                f.write_str("authorization server did not publish OAuth metadata")
            }
            Self::ManualRegistrationRequired { redirect_uri } => write!(
                f,
                "register redirect URI {redirect_uri} with the authorization server, or configure a client ID"
            ),
            Self::Discovery => f.write_str("OAuth discovery failed"),
            Self::Registration => f.write_str("OAuth client registration failed"),
            Self::Authorization => f.write_str("OAuth authorization could not be started"),
            Self::Callback => f.write_str("OAuth redirect was rejected"),
            Self::TokenExchange => f.write_str("OAuth token exchange failed"),
            Self::MetadataMismatch => {
                f.write_str("OAuth issuer or token endpoint did not match configuration")
            }
        }
    }
}

/// Why an authorized configuration could not open an MCP session.
///
/// The messages are fixed text so the UI can tell "sign in again" apart from a
/// retryable connection failure without ever receiving credential material.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OAuthConnectionError {
    /// No completed authorization, or the authorization server rejected the
    /// refresh token and the stored credentials were discarded.
    NotAuthorized,
    /// The requested URL is not the resource the token was issued for.
    ResourceMismatch,
    /// A refresh failed for a reason other than a definitive rejection.
    TokenUnavailable,
    /// The token was accepted but the MCP protocol handshake itself failed.
    /// Carries the raw (clipped) transport error so the UI can show the
    /// server's actual HTTP/protocol failure — explicit product decision to
    /// surface server errors verbatim.
    HandshakeFailed(String),
}

impl fmt::Display for OAuthConnectionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotAuthorized => {
                f.write_str("OAuth authorization is required for this configuration")
            }
            Self::ResourceMismatch => {
                f.write_str("OAuth authorization belongs to a different resource")
            }
            Self::TokenUnavailable => f.write_str("OAuth authorization is no longer valid"),
            Self::HandshakeFailed(detail) => {
                write!(f, "OAuth-authenticated MCP handshake failed: {detail}")
            }
        }
    }
}

enum Grant {
    /// Waiting for the one-shot callback; holds the PKCE verifier and state.
    Pending(AuthorizationSession),
    /// Waiting for one user-approved incremental authorization callback. The
    /// same client is retained so its manager, credential store and resource
    /// binding remain shared with existing MCP transports.
    UpgradePending(AuthClient<reqwest::Client>),
    /// The callback was exchanged. Every MCP connection clones this client, so
    /// all connections of the configuration share one manager and therefore one
    /// refresh at a time.
    Authorized(AuthClient<reqwest::Client>),
    /// A callback was consumed without producing credentials.
    Revoked,
}

/// Opaque OAuth session; token and verifier data never cross into the Tauri layer.
pub struct OAuthSession {
    agent_generation: std::sync::Mutex<tokio_util::sync::CancellationToken>,
    auth_url: String,
    resource: String,
    authorization: Mutex<Grant>,
    revocation_endpoint: Arc<Mutex<Option<String>>>,
    credentials: SessionCredentialStore,
    client_id: Arc<Mutex<Option<String>>>,
    client_secret: Option<String>,
}

impl OAuthSession {
    pub fn authorization_url(&self) -> &str {
        &self.auth_url
    }

    /// Consume the one-shot callback. Any failure, including a forged or
    /// repeated callback, ends the transaction; the user starts a new one.
    pub async fn complete_callback(&self, callback_url: &str) -> Result<(), OAuthSetupError> {
        self.complete_callback_token(callback_url).await.map(|_| ())
    }

    pub(crate) async fn complete_callback_token(
        &self,
        callback_url: &str,
    ) -> Result<Option<String>, OAuthSetupError> {
        let mut authorization = self.authorization.lock().await;
        let pending = match std::mem::replace(&mut *authorization, Grant::Revoked) {
            Grant::Pending(pending) => pending,
            other => {
                *authorization = other;
                return Err(OAuthSetupError::Callback);
            }
        };
        let token_response = match complete_authorization(&pending, callback_url).await {
            Ok(response) => response,
            Err(error) => {
                *authorization = Grant::Revoked;
                return Err(error);
            }
        };
        let id_token = token_response
            .extra_fields()
            .0
            .get("id_token")
            .and_then(serde_json::Value::as_str)
            .filter(|token| !token.trim().is_empty())
            .map(str::to_owned);
        let http_client = crate::build_http_client_with_headers(&[])
            .map_err(|_| OAuthSetupError::Authorization)?;
        let client_id = pending
            .auth_manager
            .get_credentials()
            .await
            .map(|(client_id, _)| client_id)
            .ok();
        *self.client_id.lock().await = client_id;
        *authorization = Grant::Authorized(AuthClient::new(http_client, pending.auth_manager));
        Ok(id_token)
    }

    /// Begin one bounded incremental authorization transaction after an
    /// `insufficient_scope` challenge. The SDK keeps the existing client,
    /// resource binding, PKCE state and granted scopes in the same manager.
    pub async fn begin_scope_upgrade(
        &self,
        redirect_uri: &str,
        required_scope: &str,
    ) -> Result<String, OAuthSetupError> {
        if authorization_redirect_uri(&self.auth_url).as_deref() != Some(redirect_uri)
            || required_scope.trim().is_empty()
        {
            return Err(OAuthSetupError::Authorization);
        }
        let mut authorization = self.authorization.lock().await;
        let client = match std::mem::replace(&mut *authorization, Grant::Revoked) {
            Grant::Authorized(client) => client,
            other => {
                *authorization = other;
                return Err(OAuthSetupError::Authorization);
            }
        };

        let result = {
            let manager = client.auth_manager.lock().await;
            manager
                .request_scope_upgrade(&required_scope)
                .await
                .map_err(map_auth_error)
        };
        match result {
            Ok(auth_url) => {
                *authorization = Grant::UpgradePending(client);
                Ok(auth_url)
            }
            Err(error) => {
                *authorization = Grant::Authorized(client);
                Err(error)
            }
        }
    }

    /// Consume one incremental authorization callback. The pending slot is
    /// consumed regardless of callback validity, while the original grant is
    /// retained when the upgrade fails.
    pub async fn complete_scope_upgrade(
        &self,
        callback_url: &str,
        redirect_uri: &str,
    ) -> Result<(), OAuthSetupError> {
        let mut authorization = self.authorization.lock().await;
        let client = match std::mem::replace(&mut *authorization, Grant::Revoked) {
            Grant::UpgradePending(client) => client,
            other => {
                *authorization = other;
                return Err(OAuthSetupError::Callback);
            }
        };

        let result = async {
            let callback = AuthorizationCallback::from_redirect_url(callback_url)
                .map_err(|_| OAuthSetupError::Callback)?;
            validate_redirect_uri(callback_url, redirect_uri)?;
            let manager = client.auth_manager.lock().await;
            manager
                .exchange_code_for_token_with_issuer(
                    &callback.code,
                    &callback.csrf_token,
                    callback.issuer.as_deref(),
                )
                .await
                .map(|_| ())
                .map_err(|error| match error {
                    AuthError::TokenExchangeFailed(_) => OAuthSetupError::TokenExchange,
                    _ => OAuthSetupError::Callback,
                })
        }
        .await;

        if result.is_ok() {
            self.invalidate_agent_grant();
        }
        *authorization = Grant::Authorized(client);
        result
    }

    /// Open an MCP session whose every request carries the currently valid
    /// token. Expired tokens are refreshed before a request is sent, and a
    /// token the server rejects is refreshed once and the request retried.
    pub async fn connect_mcp(
        &self,
        resource_url: String,
    ) -> Result<crate::McpSession, OAuthConnectionError> {
        self.connect_mcp_for_role(resource_url, crate::SessionRole::Manual)
            .await
    }

    pub async fn connect_mcp_for_role(
        &self,
        resource_url: String,
        role: crate::SessionRole,
    ) -> Result<crate::McpSession, OAuthConnectionError> {
        if resource_url != self.resource {
            return Err(OAuthConnectionError::ResourceMismatch);
        }
        let generation = self.agent_generation.lock().unwrap().child_token();
        let client = self.authorized_client().await?;
        // Resolve the token once up front so a missing or rejected grant is
        // reported as such, rather than as an opaque handshake failure.
        match client.get_access_token().await {
            Ok(_) => {}
            Err(AuthError::AuthorizationRequired) => {
                return Err(OAuthConnectionError::NotAuthorized);
            }
            Err(_) => return Err(OAuthConnectionError::TokenUnavailable),
        }
        crate::McpSession::connect_oauth_for_role(resource_url, client, role, generation)
            .await
            .map_err(OAuthConnectionError::HandshakeFailed)
    }

    pub fn invalidate_agent_grant(&self) {
        std::mem::take(&mut *self.agent_generation.lock().unwrap()).cancel();
    }
    async fn authorized_client(&self) -> Result<AuthClient<reqwest::Client>, OAuthConnectionError> {
        let authorization = self.authorization.lock().await;
        match &*authorization {
            Grant::Authorized(client) => Ok(client.clone()),
            Grant::Pending(_) | Grant::UpgradePending(_) | Grant::Revoked => {
                Err(OAuthConnectionError::NotAuthorized)
            }
        }
    }

    /// Try to revoke the current grant at the authorization server's RFC 7009
    /// endpoint, then discard the local credentials regardless of the remote
    /// outcome. Token material never leaves this module: the transport only
    /// receives already-redacted diagnostics.
    ///
    /// The revocation endpoint must be an HTTPS URL published by the bound
    /// authorization server metadata and on the same origin as the token
    /// endpoint; anything else is reported as `Unsupported` rather than
    /// trusted.
    pub async fn revoke(&self) -> OAuthRevokeStatus {
        let endpoint = self.revocation_endpoint.lock().await.clone();
        let client_id = self.client_id.lock().await.clone().unwrap_or_default();
        let client_secret = self.client_secret.clone();
        let client = {
            let mut authorization = self.authorization.lock().await;
            self.invalidate_agent_grant();
            match std::mem::replace(&mut *authorization, Grant::Revoked) {
                Grant::Authorized(client) | Grant::UpgradePending(client) => Some(client),
                Grant::Pending(_) | Grant::Revoked => None,
            }
        };

        let token = if let Some(client) = client {
            let manager = client.auth_manager.lock().await;
            manager
                .get_credentials()
                .await
                .ok()
                .and_then(|(_, tokens)| {
                    tokens.map(|tokens| match tokens.refresh_token() {
                        Some(refresh) => refresh.secret().to_owned(),
                        None => tokens.access_token().secret().to_owned(),
                    })
                })
        } else {
            None
        };

        // Local state is removed before any remote I/O; remote failures cannot
        // leave a usable token behind or delay local sign-out semantics.
        let local_clear_result = self.credentials.clear().await;
        if local_clear_result.is_err() {
            return OAuthRevokeStatus::Failed;
        }
        let (Some(revocation_url), Some(token)) = (endpoint, token) else {
            return OAuthRevokeStatus::Unsupported;
        };
        revoke_token(
            &revocation_url,
            &token,
            &client_id,
            client_secret.as_deref(),
        )
        .await
    }
}

/// Outbound revocation boundary: implementations send the RFC 7009 request and
/// reduce the result to a redacted status so callers never see token values,
/// HTTP bodies, or raw URLs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OAuthRevokeStatus {
    /// The server revoked the token (or did not know it).
    Revoked,
    /// The endpoint exists but the request failed.
    Failed,
    /// No usable revocation endpoint or credentials are published.
    Unsupported,
}

async fn revoke_token(
    revocation_url: &str,
    token: &str,
    client_id: &str,
    client_secret: Option<&str>,
) -> OAuthRevokeStatus {
    let http = match reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .build()
    {
        Ok(client) => client,
        Err(_) => return OAuthRevokeStatus::Failed,
    };
    let mut form = vec![("token", token.to_owned())];
    if !client_id.is_empty() {
        form.push(("client_id", client_id.to_owned()));
    }
    if let Some(secret) = client_secret {
        form.push(("client_secret", secret.to_owned()));
    }
    let body = match serde_urlencoded::to_string(form) {
        Ok(body) => body,
        Err(_) => return OAuthRevokeStatus::Failed,
    };
    match http
        .post(revocation_url)
        .header(
            reqwest::header::CONTENT_TYPE,
            "application/x-www-form-urlencoded",
        )
        .body(body)
        .send()
        .await
    {
        Ok(response) if response.status().is_success() => OAuthRevokeStatus::Revoked,
        Ok(_) | Err(_) => OAuthRevokeStatus::Failed,
    }
}

impl fmt::Display for OAuthRevokeStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Revoked => f.write_str("revoked"),
            Self::Failed => f.write_str("failed"),
            Self::Unsupported => f.write_str("unsupported"),
        }
    }
}

/// The RFC 7009 endpoint published by the bound authorization server, accepted
/// only when it is HTTPS and same-origin with the token endpoint.
fn revocation_endpoint_from_metadata(metadata: &AuthorizationMetadata) -> Option<String> {
    let endpoint = metadata
        .additional_fields
        .get("revocation_endpoint")?
        .as_str()?
        .trim()
        .to_owned();
    let endpoint_url = Url::parse(&endpoint).ok()?;
    let token_url = Url::parse(&metadata.token_endpoint).ok()?;
    let same_origin = endpoint_url.scheme() == "https"
        && endpoint_url.host_str().is_some_and(|host| {
            host.eq_ignore_ascii_case(token_url.host_str().unwrap_or_default())
        })
        && endpoint_url.port_or_known_default() == token_url.port_or_known_default();
    same_origin.then_some(endpoint)
}

/// Persistent storage boundary for OAuth credentials. Tauri supplies a disk
/// implementation; tests can provide an in-memory fake. Values contain token
/// material and must never be logged or returned across IPC.
pub trait OAuthCredentialPersistence: Send + Sync {
    fn load(&self, config_id: &str) -> Result<Option<String>, String>;
    fn save(&self, config_id: &str, value: &str) -> Result<(), String>;
    fn clear(&self, config_id: &str) -> Result<(), String>;
}

/// Credentials of one authorization. A refresh token the authorization server
/// definitively rejects is discarded, so later requests ask for a new login
/// instead of sending the rejected token again on every call.
#[derive(Clone)]
struct SessionCredentialStore {
    inner: InMemoryCredentialStore,
    refresh_lock: Arc<Mutex<()>>,
    persistence: Option<Arc<dyn OAuthCredentialPersistence>>,
    config_id: Option<String>,
    resource: String,
}

impl Default for SessionCredentialStore {
    fn default() -> Self {
        Self::new(None, None, "")
    }
}

impl SessionCredentialStore {
    fn new(
        persistence: Option<Arc<dyn OAuthCredentialPersistence>>,
        config_id: Option<String>,
        resource: &str,
    ) -> Self {
        Self {
            inner: InMemoryCredentialStore::default(),
            refresh_lock: Arc::new(Mutex::new(())),
            persistence,
            config_id,
            resource: resource.to_string(),
        }
    }
}

#[derive(serde::Serialize, serde::Deserialize)]
struct PersistedOAuthCredentials {
    resource: String,
    credentials: StoredCredentials,
}

#[async_trait]
impl CredentialStore for SessionCredentialStore {
    async fn load(&self) -> Result<Option<StoredCredentials>, AuthError> {
        if let Some(credentials) = self.inner.load().await? {
            return Ok(Some(credentials));
        }
        let (Some(persistence), Some(config_id)) = (&self.persistence, &self.config_id) else {
            return Ok(None);
        };
        let raw = persistence
            .load(config_id)
            .map_err(AuthError::CredentialStoreError)?;
        let Some(raw) = raw else {
            return Ok(None);
        };
        let persisted: PersistedOAuthCredentials = serde_json::from_str(&raw)
            .map_err(|error| AuthError::CredentialStoreError(error.to_string()))?;
        // Never reuse credentials minted for a different resource URL, even
        // when a configuration was edited while the app was closed.
        if persisted.resource != self.resource {
            return Ok(None);
        }
        self.inner.save(persisted.credentials.clone()).await?;
        Ok(Some(persisted.credentials))
    }

    async fn save(&self, credentials: StoredCredentials) -> Result<(), AuthError> {
        if let (Some(persistence), Some(config_id)) = (&self.persistence, &self.config_id) {
            let payload = serde_json::to_string(&PersistedOAuthCredentials {
                resource: self.resource.clone(),
                credentials: credentials.clone(),
            })
            .map_err(|error| AuthError::CredentialStoreError(error.to_string()))?;
            persistence
                .save(config_id, &payload)
                .map_err(AuthError::CredentialStoreError)?;
        }
        self.inner.save(credentials).await
    }

    async fn clear(&self) -> Result<(), AuthError> {
        self.inner.clear().await?;
        if let (Some(persistence), Some(config_id)) = (&self.persistence, &self.config_id) {
            persistence
                .clear(config_id)
                .map_err(AuthError::CredentialStoreError)?;
        }
        Ok(())
    }

    async fn acquire_refresh_guard(&self) -> Result<Option<CredentialRefreshGuard>, AuthError> {
        Ok(Some(CredentialRefreshGuard::new(
            self.refresh_lock.clone().lock_owned().await,
        )))
    }

    async fn on_refresh_token_rejected(
        &self,
        rejected: &StoredCredentials,
    ) -> Result<(), AuthError> {
        // Only discard the credentials that were actually rejected; a login
        // completed in the meantime keeps its own tokens.
        let still_current = self
            .load()
            .await?
            .is_some_and(|current| refresh_token_of(&current) == refresh_token_of(rejected));
        if still_current {
            self.clear().await?;
        }
        Ok(())
    }
}

fn refresh_token_of(credentials: &StoredCredentials) -> Option<String> {
    let token = serde_json::to_value(credentials.token_response.as_ref()?).ok()?;
    token.get("refresh_token")?.as_str().map(str::to_string)
}

pub fn required_scope_from_challenge(challenge: &str) -> Option<String> {
    let (scheme, parameters) = challenge.split_once(' ')?;
    if !scheme.eq_ignore_ascii_case("Bearer")
        || !parameters.split(',').any(|parameter| {
            parameter
                .trim()
                .split_once('=')
                .map(|(key, value)| {
                    key.eq_ignore_ascii_case("error") && value.trim() == "\"insufficient_scope\""
                })
                .unwrap_or(false)
        })
    {
        return None;
    }
    let scope = parameters.split(',').find_map(|parameter| {
        let (key, value) = parameter.trim().split_once('=')?;
        (key.eq_ignore_ascii_case("scope")).then_some(value.trim())
    })?;
    let scope = scope.strip_prefix('"')?.strip_suffix('"')?;
    (!scope.trim().is_empty()).then(|| scope.trim().to_string())
}

fn authorization_redirect_uri(auth_url: &str) -> Option<String> {
    Url::parse(auth_url)
        .ok()?
        .query_pairs()
        .find(|(key, _)| key == "redirect_uri")
        .map(|(_, value)| value.into_owned())
}

fn validate_redirect_uri(callback_url: &str, redirect_uri: &str) -> Result<(), OAuthSetupError> {
    let callback = Url::parse(callback_url).map_err(|_| OAuthSetupError::Callback)?;
    let redirect = Url::parse(redirect_uri).map_err(|_| OAuthSetupError::Callback)?;
    if callback.scheme() != redirect.scheme()
        || callback.host_str() != redirect.host_str()
        || callback.port_or_known_default() != redirect.port_or_known_default()
        || callback.path() != redirect.path()
    {
        return Err(OAuthSetupError::Callback);
    }
    Ok(())
}

pub fn validate_authorization_metadata_binding(
    metadata: &AuthorizationMetadata,
    expected_issuer: &str,
    expected_token_endpoint: &str,
) -> Result<(), OAuthSetupError> {
    if metadata.issuer.as_deref() == Some(expected_issuer)
        && metadata.token_endpoint == expected_token_endpoint
    {
        Ok(())
    } else {
        Err(OAuthSetupError::MetadataMismatch)
    }
}

pub fn ensure_published_metadata(
    resolution: &AuthorizationMetadataResolution,
) -> Result<(), OAuthSetupError> {
    if resolution.source.is_discovered() {
        Ok(())
    } else {
        Err(OAuthSetupError::MetadataNotPublished)
    }
}

pub fn has_client_identity_source(
    input: &OAuthRegistrationInput,
    metadata: &AuthorizationMetadata,
) -> bool {
    let cimd_supported = metadata
        .additional_fields
        .get(CIMD_SUPPORTED_KEY)
        .and_then(|value| value.as_bool())
        .unwrap_or(false);
    input.preregistered_client_id.is_some()
        || (input.cimd_metadata_url.is_some() && cimd_supported)
        || metadata.registration_endpoint.is_some()
}

pub async fn begin_authorization(
    base_url: &str,
    input: &OAuthRegistrationInput,
) -> Result<OAuthSession, OAuthSetupError> {
    // Corporate MCP gateways routinely resolve to private addresses (for
    // example, an internal DNS entry for `*.wise-paas.com.cn`), which rmcp's
    // default SSRF filter rejects during metadata discovery. Authorization
    // targets are constrained by our own validation (HTTPS or loopback
    // authorization URLs, same-origin or explicitly published metadata), so
    // private resolved addresses are allowed here.
    let mut manager = AuthorizationManager::new_allowing_private_addresses(base_url)
        .await
        .map_err(map_auth_error)?;
    let credential_store = SessionCredentialStore::new(None, None, base_url);
    manager.set_credential_store(credential_store.clone());
    let mut scope_upgrade_config = ScopeUpgradeConfig::default();
    scope_upgrade_config.max_upgrade_attempts = 1;
    manager.set_scope_upgrade_config(scope_upgrade_config);
    start_authorization(manager, base_url, input, None, credential_store, None).await
}

pub async fn begin_authorization_with_metadata_binding(
    base_url: &str,
    input: &OAuthRegistrationInput,
    expected_issuer: &str,
    expected_token_endpoint: &str,
) -> Result<OAuthSession, OAuthSetupError> {
    // Same private-address allowance as `begin_authorization`: corporate
    // gateways may resolve their authorization metadata hosts internally.
    let mut manager = AuthorizationManager::new_allowing_private_addresses(base_url)
        .await
        .map_err(map_auth_error)?;
    let credential_store = SessionCredentialStore::new(None, None, base_url);
    manager.set_credential_store(credential_store.clone());
    let mut scope_upgrade_config = ScopeUpgradeConfig::default();
    scope_upgrade_config.max_upgrade_attempts = 1;
    manager.set_scope_upgrade_config(scope_upgrade_config);
    start_authorization(
        manager,
        base_url,
        input,
        Some((expected_issuer, expected_token_endpoint)),
        credential_store,
        None,
    )
    .await
}

/// Begin an authorization whose completed credentials are persisted for the
/// configuration and restored after an application restart.
pub async fn begin_persistent_authorization(
    base_url: &str,
    input: &OAuthRegistrationInput,
    config_id: &str,
    persistence: Arc<dyn OAuthCredentialPersistence>,
) -> Result<OAuthSession, OAuthSetupError> {
    let mut manager = AuthorizationManager::new_allowing_private_addresses(base_url)
        .await
        .map_err(map_auth_error)?;
    let credential_store = SessionCredentialStore::new(
        Some(persistence),
        Some(config_id.to_string()),
        base_url,
    );
    manager.set_credential_store(credential_store.clone());
    let mut scope_upgrade_config = ScopeUpgradeConfig::default();
    scope_upgrade_config.max_upgrade_attempts = 1;
    manager.set_scope_upgrade_config(scope_upgrade_config);
    start_authorization(manager, base_url, input, None, credential_store, None).await
}

/// Rebuild an authorized session from persisted credentials. Returns `None`
/// when no usable grant exists for this configuration and resource.
pub async fn restore_authorization(
    base_url: &str,
    config_id: &str,
    persistence: Arc<dyn OAuthCredentialPersistence>,
) -> Result<Option<OAuthSession>, OAuthSetupError> {
    let mut manager = AuthorizationManager::new_allowing_private_addresses(base_url)
        .await
        .map_err(map_auth_error)?;
    let credential_store = SessionCredentialStore::new(
        Some(persistence),
        Some(config_id.to_string()),
        base_url,
    );
    manager.set_credential_store(credential_store.clone());
    let mut scope_upgrade_config = ScopeUpgradeConfig::default();
    scope_upgrade_config.max_upgrade_attempts = 1;
    manager.set_scope_upgrade_config(scope_upgrade_config);
    let resolution = manager.resolve_metadata().await.map_err(map_auth_error)?;
    let revocation_endpoint = revocation_endpoint_from_metadata(&resolution.metadata);
    manager.set_metadata(resolution.metadata);
    if !manager
        .initialize_from_store()
        .await
        .map_err(map_auth_error)?
    {
        return Ok(None);
    }
    let client_id = manager
        .get_credentials()
        .await
        .ok()
        .map(|(id, _)| id)
        .filter(|id| !id.is_empty());
    let http_client = crate::build_http_client_with_headers(&[])
        .map_err(|_| OAuthSetupError::Authorization)?;
    Ok(Some(OAuthSession {
        agent_generation: Default::default(),
        auth_url: String::new(),
        resource: base_url.to_string(),
        authorization: Mutex::new(Grant::Authorized(AuthClient::new(http_client, manager))),
        revocation_endpoint: Arc::new(Mutex::new(revocation_endpoint)),
        credentials: credential_store,
        client_id: Arc::new(Mutex::new(client_id)),
        client_secret: None,
    }))
}

/// Like [`begin_authorization`], with every OAuth HTTP request routed through
/// `oauth_http_client` instead of the SDK's default client.
pub async fn begin_authorization_with_oauth_client(
    base_url: &str,
    input: &OAuthRegistrationInput,
    oauth_http_client: Arc<dyn OAuthHttpClient>,
) -> Result<OAuthSession, OAuthSetupError> {
    let mut manager =
        AuthorizationManager::new_with_oauth_http_client(base_url, oauth_http_client.clone())
            .await
            .map_err(map_auth_error)?;
    let credential_store = SessionCredentialStore::new(None, None, base_url);
    manager.set_credential_store(credential_store.clone());
    let mut scope_upgrade_config = ScopeUpgradeConfig::default();
    scope_upgrade_config.max_upgrade_attempts = 1;
    manager.set_scope_upgrade_config(scope_upgrade_config);
    start_authorization(
        manager,
        base_url,
        input,
        None,
        credential_store,
        Some(oauth_http_client),
    )
    .await
}

async fn start_authorization(
    mut manager: AuthorizationManager,
    base_url: &str,
    input: &OAuthRegistrationInput,
    expected_metadata: Option<(&str, &str)>,
    credential_store: SessionCredentialStore,
    oauth_http_client: Option<Arc<dyn OAuthHttpClient>>,
) -> Result<OAuthSession, OAuthSetupError> {
    let resolution = manager.resolve_metadata().await.map_err(map_auth_error)?;
    ensure_published_metadata(&resolution)?;
    if let Some((expected_issuer, expected_token_endpoint)) = expected_metadata {
        validate_authorization_metadata_binding(
            &resolution.metadata,
            expected_issuer,
            expected_token_endpoint,
        )?;
    }
    if !has_client_identity_source(input, &resolution.metadata) {
        return Err(OAuthSetupError::ManualRegistrationRequired {
            redirect_uri: input.redirect_uri.clone(),
        });
    }
    let revocation_endpoint = revocation_endpoint_from_metadata(&resolution.metadata);
    let selected_scopes = manager.select_scopes(
        None,
        &input.scopes.iter().map(String::as_str).collect::<Vec<_>>(),
    );
    let metadata = resolution.metadata;
    // rmcp stores the protected resource metadata's `resource` value inside
    // the manager. Some gateways publish only their origin there even though
    // the actual MCP resource is a path plus query (for example, a tenant
    // selector). Keep the validated authorization metadata, but use a fresh
    // manager so rmcp falls back to the complete MCP URL for RFC 8707's
    // resource indicator during authorization and token exchange.
    let mut clean_manager = if let Some(oauth_http_client) = oauth_http_client {
        AuthorizationManager::new_with_oauth_http_client(base_url, oauth_http_client)
            .await
            .map_err(map_auth_error)?
    } else {
        AuthorizationManager::new_allowing_private_addresses(base_url)
            .await
            .map_err(map_auth_error)?
    };
    clean_manager.set_credential_store(credential_store.clone());
    let mut scope_upgrade_config = ScopeUpgradeConfig::default();
    scope_upgrade_config.max_upgrade_attempts = 1;
    clean_manager.set_scope_upgrade_config(scope_upgrade_config);
    clean_manager.set_metadata(metadata);
    manager = clean_manager;
    let mut request = AuthorizationRequest::new(input.redirect_uri.clone())
        .with_client_name(input.client_name.clone())
        .with_scopes(selected_scopes);
    if let Some(client_id) = &input.preregistered_client_id {
        request = request.with_preregistered_client(client_id.clone());
    }
    if let Some(secret) = &input.client_secret {
        request = request.with_client_secret(secret.clone());
    }
    if let Some(metadata_url) = &input.cimd_metadata_url {
        request = request.with_client_metadata_url(metadata_url.clone());
    }
    let pending = AuthorizationSession::new(manager, request)
        .await
        .map_err(|(_, error)| map_auth_error(error))?;
    let auth_url = pending.get_authorization_url().to_string();
    Ok(OAuthSession {
        agent_generation: Default::default(),
        auth_url,
        resource: base_url.to_string(),
        authorization: tokio::sync::Mutex::new(Grant::Pending(pending)),
        revocation_endpoint: Arc::new(Mutex::new(revocation_endpoint)),
        credentials: credential_store,
        client_id: Arc::new(Mutex::new(None)),
        client_secret: input.client_secret.clone(),
    })
}

async fn complete_authorization(
    session: &AuthorizationSession,
    callback_url: &str,
) -> Result<rmcp::transport::auth::OAuthTokenResponse, OAuthSetupError> {
    session
        .handle_callback_url(callback_url)
        .await
        .map_err(|error| match error {
            AuthError::TokenExchangeFailed(_) => OAuthSetupError::TokenExchange,
            _ => OAuthSetupError::Callback,
        })
}

fn map_auth_error(error: AuthError) -> OAuthSetupError {
    match error {
        AuthError::RegistrationFailed(_) => OAuthSetupError::Registration,
        AuthError::DiscoveryRequestFailed { .. }
        | AuthError::ProtectedResourceMetadataInvalid { .. }
        | AuthError::AuthorizationServersUnavailable { .. }
        | AuthError::MetadataError(_)
        | AuthError::AuthorizationServerMismatch { .. }
        | AuthError::AuthorizationServerMissingIssuer { .. } => OAuthSetupError::Discovery,
        _ => OAuthSetupError::Authorization,
    }
}

#[cfg(test)]
mod tests {
    use std::{
        collections::HashSet,
        sync::{
            Arc, Mutex as StdMutex,
            atomic::{AtomicBool, AtomicUsize, Ordering},
        },
        time::Duration,
    };

    use http::Method;
    use rmcp::transport::OAuthHttpClient;
    use rmcp::transport::auth::{OAuthHttpClientError, OAuthHttpClientFuture, OAuthHttpRequest};
    use serde_json::json;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::{TcpListener, TcpStream},
    };
    use url::Url;

    use super::{
        OAuthConnectionError, OAuthRegistrationInput, OAuthSession,
        begin_authorization_with_oauth_client, required_scope_from_challenge,
        revocation_endpoint_from_metadata, validate_authorization_metadata_binding,
    };

    const REDIRECT_URI: &str = "http://127.0.0.1:6274/oauth/callback";

    fn registration_input() -> OAuthRegistrationInput {
        OAuthRegistrationInput {
            redirect_uri: REDIRECT_URI.to_string(),
            client_name: "MCP Inspector".to_string(),
            preregistered_client_id: None,
            client_secret: None,
            cimd_metadata_url: None,
            scopes: vec!["mcp:tools".to_string()],
        }
    }

    /// Answers the authorization server's discovery, registration and token
    /// requests in process. Every grant (code exchange or refresh) issues a new
    /// numbered token pair and rotates the refresh token.
    #[derive(Default)]
    struct FakeAuthorizationServer {
        token_prefix: String,
        expires_in: u64,
        grants: AtomicUsize,
        code_exchanges: AtomicUsize,
        refresh_requests: AtomicUsize,
        reject_refresh: AtomicBool,
        code_exchange_forms: StdMutex<Vec<String>>,
        protected_resource: StdMutex<Option<String>>,
        protected_resource_scope: StdMutex<Option<String>>,
    }

    impl FakeAuthorizationServer {
        fn code_exchanges(&self) -> usize {
            self.code_exchanges.load(Ordering::SeqCst)
        }

        fn refresh_requests(&self) -> usize {
            self.refresh_requests.load(Ordering::SeqCst)
        }

        fn set_protected_resource(&self, resource: &str) {
            *self.protected_resource.lock().unwrap() = Some(resource.to_string());
        }

        fn set_protected_resource_scope(&self, scope: &str) {
            *self.protected_resource_scope.lock().unwrap() = Some(scope.to_string());
        }

        fn code_exchange_forms(&self) -> Vec<String> {
            self.code_exchange_forms.lock().unwrap().clone()
        }

        fn token(&self, form: &str) -> (u16, serde_json::Value) {
            let field = |name: &str| {
                form.split('&')
                    .find_map(|pair| pair.strip_prefix(&format!("{name}=")))
                    .unwrap_or_default()
                    .to_string()
            };
            if field("grant_type") == "refresh_token" {
                self.refresh_requests.fetch_add(1, Ordering::SeqCst);
                if self.reject_refresh.load(Ordering::SeqCst) {
                    return (
                        400,
                        json!({"error": "invalid_grant", "error_description": "refresh token was revoked"}),
                    );
                }
            } else {
                self.code_exchange_forms
                    .lock()
                    .unwrap()
                    .push(form.to_string());
                self.code_exchanges.fetch_add(1, Ordering::SeqCst);
            }
            let grant = self.grants.fetch_add(1, Ordering::SeqCst) + 1;
            let expires_in = if self.expires_in == 0 { 3600 } else { self.expires_in };
            (
                200,
                json!({
                    "access_token": format!("{}access-{grant}", self.token_prefix),
                    "token_type": "Bearer",
                    "expires_in": expires_in,
                    "refresh_token": format!("refresh-{grant}"),
                    "scope": "mcp:tools",
                }),
            )
        }

        fn respond(
            &self,
            status: u16,
            body: &serde_json::Value,
        ) -> Result<http::Response<Vec<u8>>, OAuthHttpClientError> {
            http::Response::builder()
                .status(status)
                .header("content-type", "application/json")
                .body(body.to_string().into_bytes())
                .map_err(|error| Box::new(error) as OAuthHttpClientError)
        }
    }

    impl OAuthHttpClient for FakeAuthorizationServer {
        fn execute(&self, request: OAuthHttpRequest) -> OAuthHttpClientFuture<'_> {
            Box::pin(async move {
                let OAuthHttpRequest { request, .. } = request;
                let uri = request.uri().to_string();
                let body = String::from_utf8_lossy(request.body()).to_string();
                if request.method() == Method::POST && uri.ends_with("/token") {
                    let (status, payload) = self.token(&body);
                    return self.respond(status, &payload);
                }
                if request.method() == Method::POST && uri.ends_with("/register") {
                    return self.respond(
                        200,
                        &json!({
                            "client_id": "fake-client",
                            "redirect_uris": [REDIRECT_URI],
                            "grant_types": ["authorization_code", "refresh_token"],
                            "response_types": ["code"],
                            "token_endpoint_auth_method": "none",
                        }),
                    );
                }
                if uri.contains("/.well-known/oauth-protected-resource") {
                    // RFC 9728: the resource names its authorization server,
                    // which may be a different origin than the resource.
                    let (origin_and_path, rest) = uri
                        .split_once("/.well-known/oauth-protected-resource")
                        .expect("checked above");
                    let resource = self
                        .protected_resource
                        .lock()
                        .unwrap()
                        .clone()
                        .unwrap_or_else(|| {
                            if rest.is_empty() {
                                format!("{origin_and_path}/")
                            } else {
                                format!("{origin_and_path}{rest}")
                            }
                        });
                    let mut metadata = json!({
                        "resource": resource,
                        "authorization_servers": ["https://as.example"],
                    });
                    if let Some(scope) = self.protected_resource_scope.lock().unwrap().clone() {
                        metadata["scopes_supported"] = json!([scope]);
                    } else {
                        metadata["scopes_supported"] = json!(["mcp:tools"]);
                    }
                    return self.respond(200, &metadata);
                }
                if uri.contains("/.well-known/oauth-authorization-server") {
                    return self.respond(
                        200,
                        &json!({
                            "issuer": "https://as.example",
                            "authorization_endpoint": "https://as.example/authorize",
                            "token_endpoint": "https://as.example/token",
                            "registration_endpoint": "https://as.example/register",
                            "scopes_supported": ["mcp:tools"],
                            "response_types_supported": ["code"],
                            "code_challenge_methods_supported": ["S256"],
                        }),
                    );
                }
                self.respond(404, &json!({}))
            })
        }
    }

    /// A minimal Streamable HTTP server on loopback that only serves requests
    /// bearing a bearer token it has not been told to reject.
    struct FakeMcpServer {
        url: String,
        seen_tokens: Arc<StdMutex<Vec<String>>>,
        rejected_tokens: Arc<StdMutex<HashSet<String>>>,
        fail_handshake: Arc<AtomicBool>,
    }

    impl FakeMcpServer {
        async fn start() -> Self {
            let listener = TcpListener::bind("127.0.0.1:0")
                .await
                .expect("loopback listener");
            let url = format!(
                "http://127.0.0.1:{}/mcp",
                listener.local_addr().expect("bound address").port()
            );
            let server = Self {
                url,
                seen_tokens: Arc::new(StdMutex::new(Vec::new())),
                rejected_tokens: Arc::new(StdMutex::new(HashSet::new())),
                fail_handshake: Arc::new(AtomicBool::new(false)),
            };
            tokio::spawn(serve(
                listener,
                server.seen_tokens.clone(),
                server.rejected_tokens.clone(),
                server.fail_handshake.clone(),
            ));
            server
        }

        /// Make every authorized POST fail with a 500 so the MCP handshake
        /// itself (not the OAuth token exchange) is what breaks.
        fn fail_handshake(&self) {
            self.fail_handshake.store(true, Ordering::SeqCst);
        }

        fn reject(&self, token: &str) {
            self.rejected_tokens
                .lock()
                .unwrap()
                .insert(token.to_string());
        }

        fn seen_tokens(&self) -> Vec<String> {
            self.seen_tokens.lock().unwrap().clone()
        }
    }

    async fn serve(
        listener: TcpListener,
        seen_tokens: Arc<StdMutex<Vec<String>>>,
        rejected_tokens: Arc<StdMutex<HashSet<String>>>,
        fail_handshake: Arc<AtomicBool>,
    ) {
        while let Ok((mut stream, _)) = listener.accept().await {
            let Some((head, body)) = read_request(&mut stream).await else {
                continue;
            };
            let bearer = head.lines().find_map(|line| {
                line.strip_prefix("authorization: Bearer ")
                    .map(str::to_string)
            });
            // The resource is protected: a request without a token, or with
            // one the server has rejected, gets a 401 challenge.
            let challenge = [("www-authenticate", "Bearer error=\"invalid_token\"")];
            match bearer {
                None => {
                    respond(&mut stream, 401, &challenge, "{}").await;
                    continue;
                }
                Some(token) => {
                    seen_tokens.lock().unwrap().push(token.clone());
                    if rejected_tokens.lock().unwrap().contains(&token) {
                        respond(&mut stream, 401, &challenge, "{}").await;
                        continue;
                    }
                }
            }
            if fail_handshake.load(Ordering::SeqCst) {
                respond(
                    &mut stream,
                    500,
                    &[],
                    "{\"error\":\"gateway exploded during handshake\"}",
                )
                .await;
                continue;
            }
            let id = body.split("\"id\":").nth(1).and_then(|rest| {
                rest.trim_start()
                    .chars()
                    .take_while(char::is_ascii_digit)
                    .collect::<String>()
                    .parse::<u64>()
                    .ok()
            });
            match (
                head.starts_with("POST "),
                body.contains("\"method\":\"tools/list\""),
                id,
            ) {
                (true, _, Some(id)) if body.contains("\"tools/call\"") => {
                    respond(&mut stream,200,&[],&json!({"jsonrpc":"2.0","id":id,"result":{"content":[]}}).to_string()).await;
                }
                (true, true, Some(id)) => {
                    respond(
                        &mut stream,
                        200,
                        &[],
                        &format!("{{\"jsonrpc\":\"2.0\",\"id\":{id},\"result\":{{\"tools\":[]}}}}"),
                    )
                    .await;
                }
                (true, _, Some(_)) if body.contains("\"method\":\"initialize\"") => {
                    respond(
                        &mut stream,
                        200,
                        &[],
                        &format!(
                            "{{\"jsonrpc\":\"2.0\",\"id\":{},\"result\":{{\"protocolVersion\":\"2025-06-18\",\"capabilities\":{{}},\"serverInfo\":{{\"name\":\"fake\",\"version\":\"1.0\"}}}}}}",
                            id.unwrap_or_default()
                        ),
                    )
                    .await;
                }
                (true, _, Some(_)) if body.contains("\"method\":\"server/discover\"") => {
                    respond(
                        &mut stream,
                        200,
                        &[],
                        &format!(
                            "{{\"jsonrpc\":\"2.0\",\"id\":{},\"error\":{{\"code\":-32601,\"message\":\"Method not found\"}}}}",
                            id.unwrap_or_default()
                        ),
                    )
                    .await;
                }
                (true, _, _) => respond(&mut stream, 202, &[], "").await,
                (false, _, _) => respond(&mut stream, 405, &[("allow", "POST")], "{}").await,
            }
        }
    }

    async fn read_request(stream: &mut TcpStream) -> Option<(String, String)> {
        let mut buffer = Vec::new();
        let header_end = loop {
            if let Some(position) = buffer.windows(4).position(|window| window == b"\r\n\r\n") {
                break position;
            }
            let mut chunk = [0u8; 4096];
            let read = stream.read(&mut chunk).await.ok()?;
            if read == 0 {
                return None;
            }
            buffer.extend_from_slice(&chunk[..read]);
            if buffer.len() > 1 << 20 {
                return None;
            }
        };
        let head = String::from_utf8_lossy(&buffer[..header_end]).to_string();
        let content_length = head
            .lines()
            .find_map(|line| {
                line.to_ascii_lowercase()
                    .strip_prefix("content-length:")?
                    .trim()
                    .parse::<usize>()
                    .ok()
            })
            .unwrap_or(0);
        let mut body = buffer[header_end + 4..].to_vec();
        while body.len() < content_length {
            let mut chunk = [0u8; 4096];
            let read = stream.read(&mut chunk).await.ok()?;
            if read == 0 {
                return None;
            }
            body.extend_from_slice(&chunk[..read]);
        }
        Some((head, String::from_utf8_lossy(&body).to_string()))
    }

    async fn respond(stream: &mut TcpStream, status: u16, headers: &[(&str, &str)], body: &str) {
        let mut response = format!(
            "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n",
            body.len()
        );
        for (name, value) in headers {
            response.push_str(&format!("{name}: {value}\r\n"));
        }
        response.push_str("\r\n");
        response.push_str(body);
        let _ = stream.write_all(response.as_bytes()).await;
        let _ = stream.shutdown().await;
    }

    fn state_of(session: &OAuthSession) -> String {
        Url::parse(session.authorization_url())
            .expect("authorization URL")
            .query_pairs()
            .find(|(key, _)| key == "state")
            .map(|(_, value)| value.into_owned())
            .expect("state parameter")
    }

    async fn authorized_session(
        oauth: Arc<FakeAuthorizationServer>,
        resource: &str,
    ) -> OAuthSession {
        let session = begin_authorization_with_oauth_client(resource, &registration_input(), oauth)
            .await
            .expect("discovery and registration");
        let state = state_of(&session);
        session
            .complete_callback(&format!("{REDIRECT_URI}?code=code-1&state={state}"))
            .await
            .expect("callback exchange");
        session
    }

    #[derive(Default)]
    struct FakeOAuthPersistence {
        values: StdMutex<std::collections::HashMap<String, String>>,
    }

    impl super::OAuthCredentialPersistence for FakeOAuthPersistence {
        fn load(&self, config_id: &str) -> Result<Option<String>, String> {
            Ok(self.values.lock().unwrap().get(config_id).cloned())
        }

        fn save(&self, config_id: &str, value: &str) -> Result<(), String> {
            self.values
                .lock()
                .unwrap()
                .insert(config_id.to_string(), value.to_string());
            Ok(())
        }

        fn clear(&self, config_id: &str) -> Result<(), String> {
            self.values.lock().unwrap().remove(config_id);
            Ok(())
        }
    }

    #[tokio::test]
    async fn persisted_credentials_survive_store_recreation_and_bind_to_resource() {
        use rmcp::transport::auth::CredentialStore;

        let persistence = Arc::new(FakeOAuthPersistence::default());
        let credentials =
            rmcp::transport::auth::StoredCredentials::new("client".into(), None, vec![], None);
        let first = super::SessionCredentialStore::new(
            Some(persistence.clone()),
            Some("config-1".into()),
            "https://resource.example/mcp",
        );
        first.save(credentials.clone()).await.expect("save");

        let restored = super::SessionCredentialStore::new(
            Some(persistence.clone()),
            Some("config-1".into()),
            "https://resource.example/mcp",
        );
        let loaded = restored.load().await.expect("load").expect("stored");
        assert_eq!(loaded.client_id, "client");

        let other_resource = super::SessionCredentialStore::new(
            Some(persistence.clone()),
            Some("config-1".into()),
            "https://other-resource.example/mcp",
        );
        assert!(other_resource.load().await.expect("load").is_none());

        restored.clear().await.expect("clear");
        assert!(persistence.values.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn oauth_resource_indicator_keeps_the_complete_mcp_url_when_metadata_uses_origin() {
        let oauth = Arc::new(FakeAuthorizationServer::default());
        let resource = "http://127.0.0.1:6274/hermes/mcp?Org-Str-Id=tenant-1";
        oauth.set_protected_resource("http://127.0.0.1:6274");
        oauth.set_protected_resource_scope("tenant:tools");

        let session =
            begin_authorization_with_oauth_client(resource, &registration_input(), oauth.clone())
                .await
                .expect("discovery and registration");
        let authorization_query: std::collections::HashMap<_, _> =
            Url::parse(session.authorization_url())
                .expect("authorization URL")
                .query_pairs()
                .into_owned()
                .collect();
        assert_eq!(
            authorization_query.get("resource"),
            Some(&resource.to_string())
        );
        assert_eq!(authorization_query.get("scope"), Some(&"tenant:tools".to_string()));

        let state = state_of(&session);
        session
            .complete_callback(&format!("{REDIRECT_URI}?code=code-1&state={state}"))
            .await
            .expect("callback exchange");
        let exchange = oauth
            .code_exchange_forms()
            .into_iter()
            .next()
            .expect("authorization code exchange");
        let exchange_form: std::collections::HashMap<String, String> =
            serde_urlencoded::from_str(&exchange).expect("token request form");
        assert_eq!(exchange_form.get("resource"), Some(&resource.to_string()));
    }

    #[test]
    fn revocation_endpoint_must_be_https_and_same_origin_as_token_endpoint() {
        let mut metadata = rmcp::transport::auth::AuthorizationMetadata::default();
        metadata.token_endpoint = "https://as.example/token".into();
        metadata.additional_fields.insert(
            "revocation_endpoint".into(),
            json!("https://as.example/revoke"),
        );
        assert_eq!(
            revocation_endpoint_from_metadata(&metadata).as_deref(),
            Some("https://as.example/revoke"),
        );

        metadata.additional_fields.insert(
            "revocation_endpoint".into(),
            json!("https://attacker.example/collect"),
        );
        assert_eq!(revocation_endpoint_from_metadata(&metadata), None);

        metadata.additional_fields.insert(
            "revocation_endpoint".into(),
            json!("http://as.example/revoke"),
        );
        assert_eq!(revocation_endpoint_from_metadata(&metadata), None);
    }

    #[tokio::test]
    async fn failed_remote_revocation_still_clears_local_authorization() {
        let server = FakeMcpServer::start().await;
        let oauth = Arc::new(FakeAuthorizationServer::default());
        let session = authorized_session(oauth, &server.url).await;
        session
            .revocation_endpoint
            .lock()
            .await
            .replace("https://127.0.0.1:1/revoke".into());

        assert_eq!(session.revoke().await, super::OAuthRevokeStatus::Failed);
        assert_eq!(
            session.connect_mcp(server.url.clone()).await.err(),
            Some(OAuthConnectionError::NotAuthorized),
        );
    }

    #[tokio::test]
    async fn revoke_without_endpoint_clears_local_grant_and_prevents_reconnect() {
        let server = FakeMcpServer::start().await;
        let session =
            authorized_session(Arc::new(FakeAuthorizationServer::default()), &server.url).await;
        assert_eq!(
            session.revoke().await,
            super::OAuthRevokeStatus::Unsupported
        );
        assert_eq!(
            session.connect_mcp(server.url.clone()).await.err(),
            Some(OAuthConnectionError::NotAuthorized),
        );
    }

    #[tokio::test]
    async fn expired_tokens_are_refreshed_once_for_concurrent_requests_and_rotated() {
        let server = FakeMcpServer::start().await;
        let oauth = Arc::new(FakeAuthorizationServer {
            expires_in: 1,
            ..Default::default()
        });
        let session = authorized_session(oauth.clone(), &server.url).await;
        let mcp = session
            .connect_mcp(server.url.clone())
            .await
            .expect("OAuth connection");

        mcp.list_tools().await.expect("tools with the first token");
        assert!(server.seen_tokens().iter().all(|token| token == "access-1"));
        assert_eq!(oauth.refresh_requests(), 0);

        tokio::time::sleep(Duration::from_millis(1100)).await;
        let (first, second, third) =
            tokio::join!(mcp.list_tools(), mcp.list_tools(), mcp.list_tools());
        first.expect("first concurrent request");
        second.expect("second concurrent request");
        third.expect("third concurrent request");

        assert_eq!(
            oauth.refresh_requests(),
            1,
            "one refresh is shared by concurrent requests"
        );
        assert!(
            server.seen_tokens().iter().any(|token| token == "access-2"),
            "requests after expiry carry the refreshed token"
        );
        mcp.close().await.expect("close");
    }

    #[tokio::test]
    async fn handshake_failure_after_authorization_keeps_the_raw_error_detail() {
        let server = FakeMcpServer::start().await;
        server.fail_handshake();
        let oauth = Arc::new(FakeAuthorizationServer::default());
        let session = authorized_session(oauth, &server.url).await;

        let error = session
            .connect_mcp(server.url.clone())
            .await
            .map(|_| ())
            .unwrap_err();
        // The failure is distinguishable from a dead token: the raw handshake
        // error (HTTP status/body from the MCP server) must survive.
        assert!(matches!(error, OAuthConnectionError::HandshakeFailed(_)));
        let detail = match error {
            OAuthConnectionError::HandshakeFailed(detail) => detail,
            other => panic!("expected HandshakeFailed, got {other:?}"),
        };
        assert!(
            detail.contains("HTTP 500") || detail.contains("500"),
            "raw server status must be in the detail, got: {detail}"
        );
    }

    #[tokio::test]
    async fn server_rejected_token_is_refreshed_once_and_the_request_retried() {
        let server = FakeMcpServer::start().await;
        server.reject("access-1");
        let oauth = Arc::new(FakeAuthorizationServer::default());
        let session = authorized_session(oauth.clone(), &server.url).await;

        let mcp = session
            .connect_mcp(server.url.clone())
            .await
            .expect("OAuth connection after a rejected token");
        mcp.list_tools()
            .await
            .expect("tools with the refreshed token");

        assert_eq!(oauth.refresh_requests(), 1);
        let tokens = server.seen_tokens();
        assert_eq!(
            tokens.first().map(String::as_str),
            Some("access-1"),
            "the stored token is sent first"
        );
        assert!(
            tokens.iter().any(|token| token == "access-2"),
            "the request is retried with the refreshed token"
        );
        mcp.close().await.expect("close");
    }

    #[tokio::test]
    async fn rejected_refresh_token_ends_the_authorization_instead_of_refreshing_again() {
        let server = FakeMcpServer::start().await;
        let oauth = Arc::new(FakeAuthorizationServer {
            expires_in: 1,
            ..Default::default()
        });
        let session = authorized_session(oauth.clone(), &server.url).await;
        let mcp = session
            .connect_mcp(server.url.clone())
            .await
            .expect("OAuth connection");
        oauth.reject_refresh.store(true, Ordering::SeqCst);

        tokio::time::sleep(Duration::from_millis(1100)).await;
        assert!(
            mcp.list_tools().await.is_err(),
            "a request needing a rejected refresh fails"
        );
        assert!(
            mcp.list_tools().await.is_err(),
            "and keeps failing without retrying the refresh"
        );
        assert_eq!(
            oauth.refresh_requests(),
            1,
            "the rejected refresh token is sent exactly once"
        );

        assert_eq!(
            session
                .connect_mcp(server.url.clone())
                .await
                .map(|_| ())
                .unwrap_err(),
            OAuthConnectionError::NotAuthorized,
            "a new connection reports that signing in again is required"
        );
        assert_eq!(oauth.refresh_requests(), 1);
        mcp.close().await.ok();
    }

    #[tokio::test]
    async fn separate_authorization_sessions_do_not_reuse_each_others_tokens() {
        let server = FakeMcpServer::start().await;
        let first_oauth = Arc::new(FakeAuthorizationServer {
            token_prefix: "first-".to_string(),
            ..Default::default()
        });
        let second_oauth = Arc::new(FakeAuthorizationServer {
            token_prefix: "second-".to_string(),
            ..Default::default()
        });
        let first = authorized_session(first_oauth, &server.url).await;
        let second = authorized_session(second_oauth, &server.url).await;

        first
            .connect_mcp(server.url.clone())
            .await
            .expect("first configuration connection")
            .list_tools()
            .await
            .expect("first configuration request");
        second
            .connect_mcp(server.url.clone())
            .await
            .expect("second configuration connection")
            .list_tools()
            .await
            .expect("second configuration request");

        let tokens = server.seen_tokens();
        assert!(tokens.iter().any(|token| token == "first-access-1"));
        assert!(tokens.iter().any(|token| token == "second-access-1"));
        assert!(!tokens.iter().any(|token| token == "access-1"));
    }

    #[tokio::test]
    async fn authorization_is_bound_to_its_resource() {
        let server = FakeMcpServer::start().await;
        let session =
            authorized_session(Arc::new(FakeAuthorizationServer::default()), &server.url).await;

        assert_eq!(
            session
                .connect_mcp("http://127.0.0.1:1/another-resource".to_string())
                .await
                .map(|_| ())
                .unwrap_err(),
            OAuthConnectionError::ResourceMismatch
        );
    }

    #[tokio::test]
    async fn forged_or_repeated_callback_does_not_exchange_a_code() {
        let server = FakeMcpServer::start().await;
        let oauth = Arc::new(FakeAuthorizationServer::default());
        let session = begin_authorization_with_oauth_client(
            &server.url,
            &registration_input(),
            oauth.clone(),
        )
        .await
        .expect("discovery and registration");
        let state = state_of(&session);

        assert!(
            session
                .complete_callback(&format!("{REDIRECT_URI}?code=code-1&state=forged"))
                .await
                .is_err()
        );
        assert!(
            session
                .complete_callback(&format!("{REDIRECT_URI}?code=code-1&state={state}"))
                .await
                .is_err(),
            "the transaction ended with the forged callback"
        );
        assert_eq!(
            oauth.code_exchanges(),
            0,
            "no code is exchanged for an unbound callback"
        );
        assert_eq!(
            session
                .connect_mcp(server.url.clone())
                .await
                .map(|_| ())
                .unwrap_err(),
            OAuthConnectionError::NotAuthorized
        );
    }

    #[tokio::test]
    async fn code_exchange_uses_pkce_and_names_the_resource() {
        let server = FakeMcpServer::start().await;
        let oauth = Arc::new(FakeAuthorizationServer::default());
        let session = begin_authorization_with_oauth_client(
            &server.url,
            &registration_input(),
            oauth.clone(),
        )
        .await
        .expect("discovery and registration");

        session
            .complete_callback(&format!(
                "{REDIRECT_URI}?code=code-1&state={}",
                state_of(&session)
            ))
            .await
            .expect("callback exchange");

        assert_eq!(
            oauth.code_exchanges(),
            1,
            "the authorization code is exchanged exactly once"
        );
        let form = oauth.code_exchange_forms.lock().unwrap().join("");
        assert!(form.contains("grant_type=authorization_code"));
        assert!(form.contains("code=code-1"));
        assert!(form.contains("code_verifier="), "PKCE verifier is sent");
        assert!(
            form.contains("resource="),
            "RFC 8707 resource indicator is sent"
        );
        assert_eq!(oauth.refresh_requests(), 0);
    }

    #[tokio::test]
    async fn incremental_authorization_rejects_redirect_uri_mismatch() {
        let server = FakeMcpServer::start().await;
        let session =
            authorized_session(Arc::new(FakeAuthorizationServer::default()), &server.url).await;

        assert!(
            session
                .begin_scope_upgrade("http://127.0.0.1:6275/oauth/callback", "mcp:extra",)
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn scope_upgrade_is_bounded_to_one_pending_transaction() {
        let server = FakeMcpServer::start().await;
        let session =
            authorized_session(Arc::new(FakeAuthorizationServer::default()), &server.url).await;

        session
            .begin_scope_upgrade(REDIRECT_URI, "mcp:extra")
            .await
            .expect("first scope upgrade");
        assert!(
            session
                .begin_scope_upgrade(REDIRECT_URI, "mcp:extra",)
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn agent_does_not_replay_tool_after_rejected_token() {
        let server = FakeMcpServer::start().await;
        let oauth = Arc::new(FakeAuthorizationServer::default());
        let grant = authorized_session(oauth.clone(), &server.url).await;
        let agent = grant
            .connect_mcp_for_role(server.url.clone(), crate::SessionRole::Agent)
            .await
            .unwrap();
        server.reject("access-1");
        let count = server.seen_tokens().len();
        for _ in 0..2 {
            let result = tokio::time::timeout(
                std::time::Duration::from_secs(2),
                agent.call_agent_tool("write".into(), Default::default()),
            )
            .await
            .unwrap();
            assert!(matches!(
                result,
                Err(crate::AgentCallFailure::AuthorizationChanged)
            ));
        }
        assert_eq!(oauth.refresh_requests(), 0);
        assert_eq!(server.seen_tokens().len(), count + 1);
    }

    #[tokio::test]
    async fn grant_change_invalidates_only_agent_generation() {
        let server = FakeMcpServer::start().await;
        let grant = authorized_session(Default::default(), &server.url).await;
        let manual = grant.connect_mcp(server.url.clone()).await.unwrap();
        let agent = grant
            .connect_mcp_for_role(server.url.clone(), crate::SessionRole::Agent)
            .await
            .unwrap();
        let upgrade = Url::parse(
            &grant
                .begin_scope_upgrade(REDIRECT_URI, "mcp:tools mcp:extra")
                .await
                .unwrap(),
        )
        .unwrap();
        let callback = format!(
            "{REDIRECT_URI}?code=upgrade&state={}",
            state_of_url(&upgrade)
        );
        grant
            .complete_scope_upgrade(&callback, REDIRECT_URI)
            .await
            .unwrap();
        let count = server.seen_tokens().len();
        assert!(matches!(
            agent
                .call_agent_tool("write".into(), Default::default())
                .await,
            Err(crate::AgentCallFailure::AuthorizationChanged)
        ));
        assert_eq!(server.seen_tokens().len(), count);
        manual.list_tools().await.unwrap();
        let next = grant
            .connect_mcp_for_role(server.url.clone(), crate::SessionRole::Agent)
            .await
            .unwrap();
        grant.revoke().await;
        let count = server.seen_tokens().len();
        assert!(matches!(
            next.call_agent_tool("write".into(), Default::default())
                .await,
            Err(crate::AgentCallFailure::AuthorizationChanged)
        ));
        assert_eq!(server.seen_tokens().len(), count);
    }

    #[tokio::test]
    async fn incremental_authorization_preserves_binding_and_consumes_callback_once() {
        let server = FakeMcpServer::start().await;
        let oauth = Arc::new(FakeAuthorizationServer::default());
        let session = authorized_session(oauth.clone(), &server.url).await;
        let original = Url::parse(session.authorization_url()).expect("authorization URL");
        let original_state = state_of(&session);

        let upgrade = Url::parse(
            &session
                .begin_scope_upgrade(REDIRECT_URI, "mcp:tools mcp:extra")
                .await
                .expect("scope upgrade URL"),
        )
        .expect("scope upgrade URL parses");
        assert_eq!(
            upgrade
                .query_pairs()
                .find(|(key, _)| key == "scope")
                .map(|(_, value)| value.into_owned()),
            Some("mcp:tools mcp:extra".to_string())
        );
        assert_eq!(
            upgrade
                .query_pairs()
                .find(|(key, _)| key == "client_id")
                .map(|(_, value)| value.into_owned()),
            original
                .query_pairs()
                .find(|(key, _)| key == "client_id")
                .map(|(_, value)| value.into_owned())
        );
        assert_eq!(
            upgrade
                .query_pairs()
                .find(|(key, _)| key == "redirect_uri")
                .map(|(_, value)| value.into_owned()),
            Some(REDIRECT_URI.to_string())
        );
        assert_ne!(state_of_url(&upgrade), original_state);
        assert_eq!(
            upgrade
                .query_pairs()
                .find(|(key, _)| key == "code_challenge_method")
                .map(|(_, value)| value.into_owned()),
            Some("S256".to_string())
        );

        let upgrade_state = state_of_url(&upgrade);
        session
            .complete_scope_upgrade(
                &format!("{REDIRECT_URI}?code=code-2&state={upgrade_state}"),
                REDIRECT_URI,
            )
            .await
            .expect("scope upgrade callback");
        assert!(
            session
                .complete_scope_upgrade(
                    &format!("{REDIRECT_URI}?code=code-2&state={upgrade_state}"),
                    REDIRECT_URI,
                )
                .await
                .is_err()
        );
        assert_eq!(oauth.code_exchanges(), 2);
    }

    #[test]
    fn configured_issuer_and_token_endpoint_must_match_discovery() {
        let mut metadata = rmcp::transport::auth::AuthorizationMetadata::default();
        metadata.issuer = Some("https://idp.example".into());
        metadata.token_endpoint = "https://idp.example/token".into();
        assert!(
            validate_authorization_metadata_binding(
                &metadata,
                "https://idp.example",
                "https://idp.example/token",
            )
            .is_ok()
        );
        assert!(
            validate_authorization_metadata_binding(
                &metadata,
                "https://attacker.example",
                "https://idp.example/token",
            )
            .is_err()
        );
        assert!(
            validate_authorization_metadata_binding(
                &metadata,
                "https://idp.example",
                "https://attacker.example/token",
            )
            .is_err()
        );
    }

    #[test]
    fn insufficient_scope_parser_rejects_other_challenges_and_redacts_header_data() {
        assert_eq!(
            required_scope_from_challenge(r#"Bearer error="invalid_token", scope="secret""#),
            None
        );
        assert_eq!(
            required_scope_from_challenge(r#"Basic error="insufficient_scope", scope="secret""#),
            None
        );
        assert_eq!(
            required_scope_from_challenge(
                r#"Bearer error="insufficient_scope", scope="mcp:tools mcp:extra""#,
            ),
            Some("mcp:tools mcp:extra".to_string())
        );
    }

    fn state_of_url(url: &Url) -> String {
        url.query_pairs()
            .find(|(key, _)| key == "state")
            .map(|(_, value)| value.into_owned())
            .expect("state parameter")
    }
}
