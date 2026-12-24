use reqwest::{
    Client,
    header::{HeaderMap, HeaderName, HeaderValue},
};
use rmcp::{
    ClientHandler, ClientLifecycleMode, ClientServiceExt,
    model::{
        CallToolRequestParams, ClientCapabilities, ClientConfig, DiscoverResult,
        ElicitRequestParams, ElicitResult, ElicitationAction, ElicitationSchema, Implementation,
        PaginatedRequestParams, ProtocolVersion, ReadResourceRequestParams,
        ResourceUpdatedNotificationParam, ServerCapabilities, ServerNotification,
        SubscriptionFilter,
    },
    service::{NotificationContext, RoleClient, RunningService},
    transport::{
        StreamableHttpClientTransport, streamable_http_client::StreamableHttpClientTransportConfig,
    },
};
mod agent_oauth;
pub mod oauth;
pub mod oauth_loopback;
pub mod oauth_transaction;

use serde::Serialize;
use serde_json::{Map, Value};
use std::{
    collections::{HashMap, HashSet},
    fmt,
    sync::Arc,
};
use tokio::{
    sync::{Mutex, broadcast, oneshot},
    time::{Duration, timeout},
};
use tokio_util::sync::CancellationToken;

/// Prefix of the error `McpSession::connect` returns when the server answers
/// the handshake with a 401 Bearer challenge. Callers use it to detect that
/// automatic OAuth should start; the challenge itself is never echoed, only
/// this sanitized stage marker is.
pub const AUTHORIZATION_REQUIRED_ERROR: &str = "authorization required";

/// Prefix of the error `McpSession::connect` returns when the server answers
/// the handshake with a 401 that carries no usable `WWW-Authenticate`
/// challenge. Distinct from a generic failure: callers may still attempt
/// well-known discovery fallback before concluding authorization cannot
/// start. The response body is never echoed.
pub const AUTHORIZATION_CHALLENGE_MISSING_ERROR: &str = "authorization challenge is missing";

#[derive(Debug, Clone, PartialEq)]
pub struct NegotiatedSession {
    pub protocol_version: ProtocolVersion,
    pub capabilities: ServerCapabilities,
    pub server_info: Option<Implementation>,
    pub client_info: Implementation,
}

pub fn inspector_client_config() -> ClientConfig {
    let capabilities = ClientCapabilities::default();
    ClientConfig::new(
        capabilities,
        Implementation::new("mcp-inspector", env!("CARGO_PKG_VERSION")),
    )
}

pub fn select_negotiated_session(
    response: &Value,
    client_preference: &[ProtocolVersion],
) -> Result<NegotiatedSession, String> {
    let discovery: DiscoverResult = serde_json::from_value(response.clone())
        .map_err(|_| "invalid discovery response".to_string())?;
    let preferred_versions = client_preference.iter().rev().cloned().collect::<Vec<_>>();
    let protocol_version =
        rmcp::select_protocol_version(&preferred_versions, &discovery.supported_versions)
            .ok_or_else(|| "no compatible protocol version".to_string())?;
    let server_info = discovery.server_info();
    Ok(NegotiatedSession {
        protocol_version,
        capabilities: discovery.capabilities,
        server_info,
        client_info: Implementation::new("mcp-inspector", env!("CARGO_PKG_VERSION")),
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum McpCallError {
    InsufficientScope { required_scope: Option<String> },
    Failed,
}

impl fmt::Display for McpCallError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InsufficientScope { required_scope } => {
                if let Some(scope) = required_scope {
                    write!(
                        f,
                        "MCP operation requires additional authorization scope: {scope}"
                    )
                } else {
                    f.write_str("MCP operation requires additional authorization")
                }
            }
            Self::Failed => f.write_str("MCP tool call failed"),
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ResourceEvent {
    ListChanged,
    ListWatchEnded,
    Updated { uri: String },
    Ended { uri: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ServerRequestKind {
    Sampling,
    FormElicitation,
    UrlElicitation,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ServerRequestEvent {
    pub request_id: String,
    pub kind: ServerRequestKind,
    pub payload: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ServerRequestCancelledEvent {
    pub request_id: String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum ServerRequestResponse {
    Accept(Value),
    Decline,
    Cancel,
}

struct PendingServerRequest {
    token: u64,
    sender: oneshot::Sender<ServerRequestResponse>,
}

/// Selected by the desktop entry point before the handshake, never by the peer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionRole {
    Manual,
    Agent,
}

#[derive(Clone, Debug, Serialize)]
pub struct RejectedServerRequest {
    pub request_id: String,
    pub method: &'static str,
    pub reason: &'static str,
}

#[derive(Clone)]
pub struct ServerRequestQueue {
    role: SessionRole,
    rejected: Arc<std::sync::Mutex<std::collections::VecDeque<RejectedServerRequest>>>,
    pending: Arc<Mutex<HashMap<String, PendingServerRequest>>>,
    events: broadcast::Sender<ServerRequestEvent>,
    cancellations: broadcast::Sender<ServerRequestCancelledEvent>,
    closing: CancellationToken,
    next_token: Arc<Mutex<u64>>,
}

impl ServerRequestQueue {
    pub fn new() -> Self {
        Self::new_with_closing(CancellationToken::new())
    }

    pub fn new_with_closing(closing: CancellationToken) -> Self {
        Self::for_role(closing, SessionRole::Manual)
    }

    fn reject_agent_request(&self, id: &rmcp::model::RequestId, method: &'static str) -> bool {
        if self.role != SessionRole::Agent {
            return false;
        }
        let mut records = self.rejected.lock().unwrap();
        if records.len() == 64 {
            records.pop_front();
        }
        records.push_back(RejectedServerRequest {
            request_id: id.to_string().chars().take(128).collect(),
            method,
            reason: "unsupported_on_agent_connection",
        });
        true
    }

    fn for_role(closing: CancellationToken, role: SessionRole) -> Self {
        let (events, _) = broadcast::channel(64);
        let (cancellations, _) = broadcast::channel(64);
        Self {
            pending: Arc::new(Mutex::new(HashMap::new())),
            events,
            cancellations,
            closing,
            role,
            rejected: Default::default(),
            next_token: Arc::new(Mutex::new(0)),
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<ServerRequestEvent> {
        self.events.subscribe()
    }

    pub fn subscribe_cancellations(&self) -> broadcast::Receiver<ServerRequestCancelledEvent> {
        self.cancellations.subscribe()
    }

    pub fn closing_token(&self) -> CancellationToken {
        self.closing.clone()
    }

    pub async fn wait(
        &self,
        request_id: String,
        event: ServerRequestEvent,
        request_cancel: CancellationToken,
    ) -> Option<ServerRequestResponse> {
        let (sender, receiver) = oneshot::channel();
        let mut next_token = self.next_token.lock().await;
        let token = *next_token;
        *next_token = next_token.wrapping_add(1);
        drop(next_token);
        {
            let mut pending = self.pending.lock().await;
            if pending.contains_key(&request_id) {
                return None;
            }
            pending.insert(request_id.clone(), PendingServerRequest { token, sender });
        }
        let _ = self.events.send(event);
        let (result, request_was_cancelled) = tokio::select! {
            biased;
            response = receiver => (response.ok(), false),
            _ = request_cancel.cancelled() => (None, true),
            _ = self.closing.cancelled() => (None, false),
        };
        let mut pending = self.pending.lock().await;
        if pending
            .get(&request_id)
            .is_some_and(|entry| entry.token == token)
        {
            pending.remove(&request_id);
        }
        drop(pending);
        if request_was_cancelled {
            let _ = self
                .cancellations
                .send(ServerRequestCancelledEvent { request_id });
        }
        result
    }

    pub async fn respond(
        &self,
        request_id: &str,
        response: ServerRequestResponse,
    ) -> Result<(), String> {
        let pending = self
            .pending
            .lock()
            .await
            .remove(request_id)
            .ok_or_else(|| "server request is no longer pending".to_string())?;
        pending
            .sender
            .send(response)
            .map_err(|_| "server request is no longer pending".to_string())
    }

    pub async fn clear(&self) {
        self.closing.cancel();
        self.pending.lock().await.clear();
    }

    pub async fn pending_count(&self) -> usize {
        self.pending.lock().await.len()
    }
}

impl Default for ServerRequestQueue {
    fn default() -> Self {
        Self::new()
    }
}

struct InspectorClient {
    config: ClientConfig,
    resource_events: broadcast::Sender<ResourceEvent>,
    server_requests: ServerRequestQueue,
}

fn validate_elicitation_content(schema: &ElicitationSchema, value: &Value) -> Result<(), String> {
    let schema =
        serde_json::to_value(schema).map_err(|_| "elicitation schema is invalid".to_string())?;
    let object = value
        .as_object()
        .ok_or_else(|| "elicitation content must be an object".to_string())?;
    let properties = schema
        .get("properties")
        .and_then(Value::as_object)
        .ok_or_else(|| "elicitation schema has no properties".to_string())?;
    if let Some(required) = schema.get("required").and_then(Value::as_array) {
        for name in required.iter().filter_map(Value::as_str) {
            if !object.contains_key(name) {
                return Err(format!("required field {name} is missing"));
            }
        }
    }
    for name in object.keys() {
        if !properties.contains_key(name) {
            return Err(format!("unknown elicitation field {name}"));
        }
    }
    for (name, property) in properties {
        let Some(value) = object.get(name) else {
            continue;
        };
        let property = property
            .as_object()
            .ok_or_else(|| format!("invalid schema for {name}"))?;
        let type_name = property
            .get("type")
            .and_then(Value::as_str)
            .ok_or_else(|| format!("schema for {name} has no primitive type"))?;
        let valid_type = match type_name {
            "string" => value.is_string(),
            "number" => value.as_f64().is_some_and(f64::is_finite),
            "integer" => value.as_i64().is_some() || value.as_u64().is_some(),
            "boolean" => value.is_boolean(),
            _ => false,
        };
        if !valid_type {
            return Err(format!("field {name} has invalid type"));
        }
        if let Some(options) = property.get("enum").and_then(Value::as_array) {
            if !options.iter().any(|option| option == value) {
                return Err(format!("field {name} is not an allowed value"));
            }
        }
        if let Some(number) = value.as_f64() {
            if property
                .get("minimum")
                .and_then(Value::as_f64)
                .is_some_and(|minimum| number < minimum)
                || property
                    .get("maximum")
                    .and_then(Value::as_f64)
                    .is_some_and(|maximum| number > maximum)
            {
                return Err(format!("field {name} is outside the allowed range"));
            }
        }
    }
    Ok(())
}

fn unsupported_agent_request() -> rmcp::model::ErrorData {
    rmcp::model::ErrorData::new(
        rmcp::model::ErrorCode::METHOD_NOT_FOUND,
        "Unsupported on Agent connection",
        None,
    )
}

impl ClientHandler for InspectorClient {
    fn get_info(&self) -> ClientConfig {
        self.config.clone()
    }

    async fn on_resource_list_changed(&self, _: NotificationContext<RoleClient>) {
        let _ = self.resource_events.send(ResourceEvent::ListChanged);
    }

    async fn on_resource_updated(
        &self,
        params: ResourceUpdatedNotificationParam,
        _: NotificationContext<RoleClient>,
    ) {
        let _ = self
            .resource_events
            .send(ResourceEvent::Updated { uri: params.uri });
    }

    #[allow(deprecated)]
    async fn list_roots(
        &self,
        ctx: rmcp::service::RequestContext<RoleClient>,
    ) -> Result<rmcp::model::ListRootsResult, rmcp::model::ErrorData> {
        if self
            .server_requests
            .reject_agent_request(&ctx.id, "roots/list")
        {
            return Err(unsupported_agent_request());
        }
        Ok(Default::default())
    }

    #[allow(deprecated)]
    async fn create_message(
        &self,
        _: rmcp::model::CreateMessageRequestParams,
        ctx: rmcp::service::RequestContext<RoleClient>,
    ) -> Result<rmcp::model::CreateMessageResult, rmcp::model::ErrorData> {
        if self
            .server_requests
            .reject_agent_request(&ctx.id, "sampling/createMessage")
        {
            return Err(unsupported_agent_request());
        }
        Err(rmcp::model::ErrorData::method_not_found::<
            rmcp::model::CreateMessageRequestMethod,
        >())
    }

    async fn on_custom_request(
        &self,
        req: rmcp::model::CustomRequest,
        ctx: rmcp::service::RequestContext<RoleClient>,
    ) -> Result<rmcp::model::CustomResult, rmcp::model::ErrorData> {
        if self.server_requests.reject_agent_request(&ctx.id, "custom") {
            return Err(unsupported_agent_request());
        }
        Err(rmcp::model::ErrorData::new(
            rmcp::model::ErrorCode::METHOD_NOT_FOUND,
            req.method,
            None,
        ))
    }

    async fn create_elicitation(
        &self,
        request: ElicitRequestParams,
        context: rmcp::service::RequestContext<RoleClient>,
    ) -> Result<ElicitResult, rmcp::model::ErrorData> {
        if self
            .server_requests
            .reject_agent_request(&context.id, "elicitation/create")
        {
            return Ok(ElicitResult::new(ElicitationAction::Decline));
        }
        let (kind, payload, schema) = match request {
            ElicitRequestParams::FormElicitationParams {
                message,
                requested_schema,
                ..
            } => (
                ServerRequestKind::FormElicitation,
                serde_json::json!({ "message": message, "requestedSchema": &requested_schema }),
                Some(requested_schema),
            ),
            ElicitRequestParams::UrlElicitationParams {
                message,
                url,
                elicitation_id,
                ..
            } => (
                ServerRequestKind::UrlElicitation,
                serde_json::json!({ "message": message, "url": url, "elicitationId": elicitation_id }),
                None,
            ),
            _ => {
                return Err(rmcp::model::ErrorData::invalid_request(
                    "unsupported elicitation mode",
                    None,
                ));
            }
        };
        let request_id = context.id.to_string();
        let response = self
            .server_requests
            .wait(
                request_id.clone(),
                ServerRequestEvent {
                    request_id,
                    kind,
                    payload,
                },
                context.ct.clone(),
            )
            .await;
        match response {
            Some(ServerRequestResponse::Accept(value)) => {
                if let Some(schema) = schema.as_ref() {
                    validate_elicitation_content(schema, &value)
                        .map_err(|message| rmcp::model::ErrorData::invalid_params(message, None))?;
                }
                Ok(ElicitResult::new(ElicitationAction::Accept).with_content(value))
            }
            Some(ServerRequestResponse::Decline) => {
                Ok(ElicitResult::new(ElicitationAction::Decline))
            }
            Some(ServerRequestResponse::Cancel) | None => {
                Ok(ElicitResult::new(ElicitationAction::Cancel))
            }
        }
    }
}

pub struct McpSession {
    agent_grant: Option<CancellationToken>,
    client: Mutex<Option<RunningService<RoleClient, InspectorClient>>>,
    negotiated: NegotiatedSession,
    subscriptions: Mutex<SubscriptionRegistry>,
    resource_events: broadcast::Sender<ResourceEvent>,
    server_requests: ServerRequestQueue,
    closing: CancellationToken,
}

#[derive(Default)]
struct SubscriptionRegistry {
    active: HashMap<String, ActiveSubscription>,
    legacy: HashSet<String>,
}

struct ActiveSubscription {
    cancellation: CancellationToken,
    task: tokio::task::JoinHandle<()>,
}

impl SubscriptionRegistry {
    fn insert(
        &mut self,
        uri: &str,
        cancellation: CancellationToken,
        task: tokio::task::JoinHandle<()>,
    ) -> Result<(), String> {
        if self.contains(uri) {
            task.abort();
            return Err("resource is already subscribed".to_string());
        }
        self.active
            .insert(uri.to_string(), ActiveSubscription { cancellation, task });
        Ok(())
    }

    fn contains(&self, uri: &str) -> bool {
        self.active
            .get(uri)
            .is_some_and(|entry| !entry.task.is_finished())
            || self.legacy.contains(uri)
    }

    async fn cancel(&mut self, uri: &str) -> bool {
        let Some(subscription) = self.active.remove(uri) else {
            return false;
        };
        subscription.cancellation.cancel();
        let _ = subscription.task.await;
        true
    }

    async fn cancel_all(&mut self) {
        self.legacy.clear();
        let subscriptions = std::mem::take(&mut self.active);
        for (_, subscription) in subscriptions {
            subscription.cancellation.cancel();
            let _ = subscription.task.await;
        }
    }
}

#[derive(Default)]
struct PageCursorTracker {
    seen: HashSet<String>,
}

impl PageCursorTracker {
    fn next(&mut self, next: Option<String>, kind: &str) -> Result<Option<String>, String> {
        let Some(next) = next else {
            return Ok(None);
        };
        if next.is_empty() {
            return Err(format!("{kind} pagination returned an empty cursor"));
        }
        if !self.seen.insert(next.clone()) {
            return Err(format!("{kind} pagination cursor repeated"));
        }
        Ok(Some(next))
    }
}

/// Runs the lifecycle handshake (discover with legacy initialize fallback)
/// against the given transport and returns the running service. The caller
/// supplies the session-scoped event channels so server-initiated events
/// (resource notifications, elicitation requests) raised during or after the
/// handshake are visible on the channels `McpSession` exposes.
async fn handshake_service<T, E, A>(
    transport: T,
    resource_events: broadcast::Sender<ResourceEvent>,
    server_requests: ServerRequestQueue,
) -> Result<RunningService<RoleClient, InspectorClient>, rmcp::service::ClientInitializeError>
where
    T: rmcp::transport::IntoTransport<RoleClient, E, A>,
    E: std::error::Error + Send + Sync + 'static,
{
    let config = inspector_client_config();
    let client = InspectorClient {
        config,
        resource_events,
        server_requests,
    };
    client
        .serve_with_lifecycle(
            transport,
            ClientLifecycleMode::Auto {
                preferred_versions: ProtocolVersion::KNOWN_VERSIONS
                    .iter()
                    .rev()
                    .cloned()
                    .collect(),
                legacy_version: Some(ProtocolVersion::LATEST_WITH_INITIALIZE),
            },
        )
        .await
}

/// True when the handshake failed because the server answered with a 401
/// carrying a Bearer challenge — the trigger for automatic OAuth.
fn challenge_is_bearer(error: &rmcp::service::ClientInitializeError) -> bool {
    error.auth_challenge().is_some_and(|challenge| {
        challenge
            .split_once(' ')
            .is_some_and(|(scheme, _)| scheme.eq_ignore_ascii_case("Bearer"))
    })
}

/// True when the handshake failed with a 401 that carried no
/// `WWW-Authenticate` header. rmcp surfaces such a response as an
/// "unexpected server response: HTTP 401" transport error (there is no
/// structured variant for the unchallenged shape); the check matches that
/// marker anywhere in the rendered error.
fn challenge_is_missing_401(error: &rmcp::service::ClientInitializeError) -> bool {
    error
        .to_string()
        .contains("unexpected server response: HTTP 401")
}

/// Renders a sanitized stage marker with the raw underlying error detail
/// appended for diagnosis (explicit product decision to surface server
/// errors verbatim). The detail is capped so a huge error page cannot flood
/// the UI log. rmcp's `LegacyFallbackFailed` only summarizes "both failed"
/// in its Display; the two nested errors (discover, legacy initialize) are
/// unpacked so the actual HTTP failure of each stage is visible.
fn error_with_detail(stage: &str, error: &rmcp::service::ClientInitializeError) -> String {
    const MAX_DETAIL_CHARS: usize = 512;
    fn clip(detail: &str) -> String {
        let trimmed = detail.trim();
        if trimmed.chars().count() > MAX_DETAIL_CHARS {
            let prefix: String = trimmed.chars().take(MAX_DETAIL_CHARS).collect();
            format!("{prefix}…")
        } else {
            trimmed.to_string()
        }
    }
    let detail = match error {
        rmcp::service::ClientInitializeError::LegacyFallbackFailed { discover, fallback } => {
            format!(
                "discover and legacy initialize both failed (discover: {}; initialize: {})",
                clip(&discover.to_string()),
                clip(&fallback.to_string()),
            )
        }
        other => clip(&other.to_string()),
    };
    format!("{stage}: {detail}")
}

impl McpSession {
    pub async fn connect(url: String, headers: Vec<(String, String)>) -> Result<Self, String> {
        Self::connect_for_role(url, headers, SessionRole::Manual).await
    }

    pub async fn connect_for_role(
        url: String,
        headers: Vec<(String, String)>,
        role: SessionRole,
    ) -> Result<Self, String> {
        let http_client = build_http_client_with_headers(&headers)?;
        let transport = StreamableHttpClientTransport::with_client(
            http_client,
            StreamableHttpClientTransportConfig::with_uri(url),
        );
        let config = inspector_client_config();
        let client_info = config.client_info.clone();
        let (resource_events, _) = broadcast::channel(64);
        let closing = CancellationToken::new();
        let server_requests = ServerRequestQueue::for_role(closing.clone(), role);
        let service =
            handshake_service(transport, resource_events.clone(), server_requests.clone())
                .await
                .map_err(|error| {
                    if challenge_is_bearer(&error) {
                        error_with_detail(AUTHORIZATION_REQUIRED_ERROR, &error)
                    } else if challenge_is_missing_401(&error) {
                        error_with_detail(AUTHORIZATION_CHALLENGE_MISSING_ERROR, &error)
                    } else {
                        error_with_detail("protocol negotiation failed", &error)
                    }
                })?;
        let peer_info = service
            .peer_info()
            .ok_or_else(|| "protocol negotiation failed".to_string())?;
        let negotiated = NegotiatedSession {
            protocol_version: peer_info.protocol_version.clone(),
            capabilities: peer_info.capabilities.clone(),
            server_info: peer_info.server_info.clone(),
            client_info,
        };
        Ok(Self {
            agent_grant: None,
            client: Mutex::new(Some(service)),
            negotiated,
            subscriptions: Mutex::new(SubscriptionRegistry::default()),
            resource_events,
            server_requests,
            closing,
        })
    }

    pub async fn connect_oauth_client(
        url: String,
        client: rmcp::transport::AuthClient<Client>,
    ) -> Result<Self, String> {
        Self::connect_oauth_for_role(url, client, SessionRole::Manual, CancellationToken::new())
            .await
    }

    pub(crate) async fn connect_oauth_for_role(
        url: String,
        client: rmcp::transport::AuthClient<Client>,
        role: SessionRole,
        generation: CancellationToken,
    ) -> Result<Self, String> {
        if role == SessionRole::Agent {
            Self::open_oauth_transport(
                url,
                agent_oauth::AgentOAuth(client, generation.clone()),
                role,
                Some(generation),
            )
            .await
        } else {
            Self::open_oauth_transport(url, client, role, None).await
        }
    }

    async fn open_oauth_transport<
        C: rmcp::transport::streamable_http_client::StreamableHttpClient + Sync,
    >(
        url: String,
        client: C,
        role: SessionRole,
        agent_grant: Option<CancellationToken>,
    ) -> Result<Self, String> {
        let transport = StreamableHttpClientTransport::with_client(
            client,
            StreamableHttpClientTransportConfig::with_uri(url)
                .reinit_on_expired_session(role == SessionRole::Manual),
        );
        let config = inspector_client_config();
        let client_info = config.client_info.clone();
        let (resource_events, _) = broadcast::channel(64);
        let closing = CancellationToken::new();
        let server_requests = ServerRequestQueue::for_role(closing.clone(), role);
        let service =
            handshake_service(transport, resource_events.clone(), server_requests.clone())
                .await
                .map_err(|error| {
                    error_with_detail("OAuth-authenticated protocol negotiation failed", &error)
                })?;
        let peer_info = service.peer_info().ok_or_else(|| {
            "OAuth-authenticated protocol negotiation failed: server did not report its information"
                .to_string()
        })?;
        let negotiated = NegotiatedSession {
            protocol_version: peer_info.protocol_version.clone(),
            capabilities: peer_info.capabilities.clone(),
            server_info: peer_info.server_info.clone(),
            client_info,
        };
        Ok(Self {
            agent_grant,
            client: Mutex::new(Some(service)),
            negotiated,
            subscriptions: Mutex::new(SubscriptionRegistry::default()),
            resource_events,
            server_requests,
            closing,
        })
    }

    pub fn agent_grant_invalid(&self) -> bool {
        self.agent_grant.as_ref().is_some_and(|g| g.is_cancelled())
    }

    pub fn negotiated(&self) -> &NegotiatedSession {
        &self.negotiated
    }

    pub async fn close(&self) -> Result<(), String> {
        self.closing.cancel();
        self.server_requests.clear().await;
        self.subscriptions.lock().await.cancel_all().await;
        let mut client = self.client.lock().await;
        let Some(mut service) = client.take() else {
            return Ok(());
        };
        service
            .close()
            .await
            .map(|_| ())
            .map_err(|_| "failed to close MCP session".to_string())
    }

    pub async fn list_tools(&self) -> Result<Vec<ToolView>, String> {
        let client = self.client.lock().await;
        let service = client
            .as_ref()
            .ok_or_else(|| "MCP session is closed".to_string())?;
        let tools = service
            .list_all_tools()
            .await
            .map_err(|err| err.to_string())?;
        Ok(tools.into_iter().map(ToolView::from).collect())
    }

    pub async fn list_resources_page(
        &self,
        cursor: Option<String>,
    ) -> Result<ResourceListPage, String> {
        if self.negotiated.capabilities.resources.is_none() {
            return Err("server does not support resources".to_string());
        }
        let client = self.client.lock().await;
        let service = client
            .as_ref()
            .ok_or_else(|| "MCP session is closed".to_string())?;
        let params =
            cursor.map(|cursor| PaginatedRequestParams::default().with_cursor(Some(cursor)));
        let page = service
            .list_resources(params)
            .await
            .map_err(|err| err.to_string())?;
        Ok(ResourceListPage {
            resources: page.resources.into_iter().map(ResourceView::from).collect(),
            next_cursor: page.next_cursor,
        })
    }

    pub async fn list_resources(&self) -> Result<Vec<ResourceView>, String> {
        let mut cursor = None;
        let mut cursor_tracker = PageCursorTracker::default();
        let mut resources = Vec::new();
        loop {
            let page = self.list_resources_page(cursor.clone()).await?;
            resources.extend(page.resources);
            cursor = cursor_tracker.next(page.next_cursor, "resource")?;
            if cursor.is_none() {
                break;
            }
        }
        Ok(resources)
    }

    pub async fn list_resource_templates_page(
        &self,
        cursor: Option<String>,
    ) -> Result<ResourceTemplateListPage, String> {
        if self.negotiated.capabilities.resources.is_none() {
            return Err("server does not support resources".to_string());
        }
        let client = self.client.lock().await;
        let service = client
            .as_ref()
            .ok_or_else(|| "MCP session is closed".to_string())?;
        let params =
            cursor.map(|cursor| PaginatedRequestParams::default().with_cursor(Some(cursor)));
        let page = service
            .list_resource_templates(params)
            .await
            .map_err(|err| err.to_string())?;
        Ok(ResourceTemplateListPage {
            resource_templates: page
                .resource_templates
                .into_iter()
                .map(ResourceTemplateView::from)
                .collect(),
            next_cursor: page.next_cursor,
        })
    }

    pub async fn list_resource_templates(&self) -> Result<Vec<ResourceTemplateView>, String> {
        let mut cursor = None;
        let mut cursor_tracker = PageCursorTracker::default();
        let mut templates = Vec::new();
        loop {
            let page = self.list_resource_templates_page(cursor.clone()).await?;
            templates.extend(page.resource_templates);
            cursor = cursor_tracker.next(page.next_cursor, "resource template")?;
            if cursor.is_none() {
                break;
            }
        }
        Ok(templates)
    }

    pub async fn read_resource(&self, uri: String) -> Result<Value, String> {
        if self.negotiated.capabilities.resources.is_none() {
            return Err("server does not support resources".to_string());
        }
        let client = self.client.lock().await;
        let service = client
            .as_ref()
            .ok_or_else(|| "MCP session is closed".to_string())?;
        let result = service
            .read_resource(ReadResourceRequestParams::new(uri))
            .await
            .map_err(|err| err.to_string())?;
        serde_json::to_value(result)
            .map_err(|_| "resource response could not be serialized".to_string())
    }

    pub fn resource_events(&self) -> broadcast::Receiver<ResourceEvent> {
        self.resource_events.subscribe()
    }

    /// Bounded session-local diagnostics, without prompts, URLs or submitted content.
    pub fn rejected_server_requests(&self) -> Vec<RejectedServerRequest> {
        self.server_requests
            .rejected
            .lock()
            .unwrap()
            .iter()
            .cloned()
            .collect()
    }

    pub fn server_request_events(&self) -> broadcast::Receiver<ServerRequestEvent> {
        self.server_requests.subscribe()
    }

    pub fn server_request_cancellation_events(
        &self,
    ) -> broadcast::Receiver<ServerRequestCancelledEvent> {
        self.server_requests.subscribe_cancellations()
    }

    pub async fn respond_server_request(
        &self,
        request_id: &str,
        response: ServerRequestResponse,
    ) -> Result<(), String> {
        self.server_requests.respond(request_id, response).await
    }

    pub fn closing(&self) -> CancellationToken {
        self.closing.clone()
    }

    pub async fn watch_resource_list(&self) {
        if self.negotiated.protocol_version == ProtocolVersion::LATEST
            && self
                .negotiated
                .capabilities
                .resources
                .as_ref()
                .is_some_and(|resources| resources.list_changed == Some(true))
            && self.open_resource_stream(String::new()).await.is_err()
            && !self.closing.is_cancelled()
        {
            let _ = self.resource_events.send(ResourceEvent::ListWatchEnded);
        }
    }

    #[allow(deprecated)]
    pub async fn subscribe_resource(&self, uri: String) -> Result<(), String> {
        if uri.is_empty()
            || !self
                .negotiated
                .capabilities
                .resources
                .as_ref()
                .is_some_and(|resources| resources.subscribe == Some(true))
        {
            return Err(
                "server does not support resource subscriptions or the URI is empty".to_string(),
            );
        }
        if self.negotiated.protocol_version == ProtocolVersion::LATEST {
            return self.open_resource_stream(uri).await;
        }
        let mut subscriptions = self.subscriptions.lock().await;
        if subscriptions.contains(&uri) {
            return Err("resource is already subscribed".to_string());
        }
        let client = self.client.lock().await;
        let service = client.as_ref().ok_or("MCP session is closed")?;
        tokio::select! {
            biased;
            _ = self.closing.cancelled() => return Err("MCP session is closed".to_string()),
            result = service.subscribe(rmcp::model::SubscribeRequestParams::new(uri.clone())) => {
                result.map_err(|_| "resource subscription failed".to_string())?;
            }
        }
        subscriptions.legacy.insert(uri);
        Ok(())
    }

    async fn open_resource_stream(&self, uri: String) -> Result<(), String> {
        let mut subscriptions = self.subscriptions.lock().await;
        if subscriptions.contains(&uri) {
            return Err("resource stream is already active".to_string());
        }
        let client = self.client.lock().await;
        let service = client.as_ref().ok_or("MCP session is closed")?;
        let list_watch = uri.is_empty();
        let filter = if list_watch {
            SubscriptionFilter::builder()
                .resources_list_changed()
                .build()
        } else {
            SubscriptionFilter::builder()
                .resource_subscription(uri.clone())
                .build()
        };
        let mut subscription = tokio::select! {
            biased;
            _ = self.closing.cancelled() => return Err("MCP session is closed".to_string()),
            result = timeout(Duration::from_secs(10), service.peer().listen(filter.clone())) => {
                result.ok().and_then(Result::ok).ok_or("resource subscription failed")?
            }
        };
        if subscription.acknowledged() != &filter {
            let _ = subscription.cancel().await;
            return Err("server declined the resource subscription".to_string());
        }
        drop(client);
        let cancellation = CancellationToken::new();
        let task_cancellation = cancellation.clone();
        let events = self.resource_events.clone();
        let event_uri = uri.clone();
        let task = tokio::spawn(async move {
            loop {
                tokio::select! {
                    biased;
                    _ = task_cancellation.cancelled() => {
                        let _ = subscription.cancel().await;
                        break;
                    }
                    notification = subscription.next() => match notification {
                        Ok(Some(ServerNotification::ResourceUpdatedNotification(notification))) => {
                            let _ = events.send(ResourceEvent::Updated { uri: notification.params.uri });
                        }
                        Ok(Some(ServerNotification::ResourceListChangedNotification(_))) => {
                            let _ = events.send(ResourceEvent::ListChanged);
                        }
                        Ok(Some(_)) => {}
                        Ok(None) | Err(_) => {
                            let event = if list_watch { ResourceEvent::ListWatchEnded } else { ResourceEvent::Ended { uri: event_uri } };
                            let _ = events.send(event);
                            break;
                        }
                    }
                }
            }
        });
        subscriptions.insert(&uri, cancellation, task)
    }

    #[allow(deprecated)]
    pub async fn unsubscribe_resource(&self, uri: &str) -> Result<bool, String> {
        if uri.is_empty() {
            return Ok(false);
        }
        let mut subscriptions = self.subscriptions.lock().await;
        if !subscriptions.legacy.contains(uri) {
            return Ok(subscriptions.cancel(uri).await);
        }
        let client = self.client.lock().await;
        let service = client.as_ref().ok_or("MCP session is closed")?;
        service
            .unsubscribe(rmcp::model::UnsubscribeRequestParams::new(uri))
            .await
            .map_err(|_| "resource unsubscription failed".to_string())?;
        subscriptions.legacy.remove(uri);
        Ok(true)
    }

    pub async fn list_prompts_page(
        &self,
        cursor: Option<String>,
    ) -> Result<PromptListPage, String> {
        if self.negotiated.capabilities.prompts.is_none() {
            return Err("server does not support prompts".to_string());
        }
        let client = self.client.lock().await;
        let service = client
            .as_ref()
            .ok_or_else(|| "MCP session is closed".to_string())?;
        let params =
            cursor.map(|cursor| PaginatedRequestParams::default().with_cursor(Some(cursor)));
        let page = service
            .list_prompts(params)
            .await
            .map_err(|err| err.to_string())?;
        Ok(PromptListPage {
            prompts: page.prompts.into_iter().map(PromptView::from).collect(),
            next_cursor: page.next_cursor,
        })
    }

    pub async fn list_prompts(&self) -> Result<Vec<PromptView>, String> {
        let mut cursor = None;
        let mut cursor_tracker = PageCursorTracker::default();
        let mut prompts = Vec::new();
        loop {
            let page = self.list_prompts_page(cursor.clone()).await?;
            prompts.extend(page.prompts);
            cursor = cursor_tracker.next(page.next_cursor, "prompt")?;
            if cursor.is_none() {
                break;
            }
        }
        Ok(prompts)
    }

    pub async fn get_prompt(
        &self,
        name: String,
        arguments: Map<String, Value>,
    ) -> Result<PromptResultView, String> {
        if self.negotiated.capabilities.prompts.is_none() {
            return Err("server does not support prompts".to_string());
        }
        let client = self.client.lock().await;
        let service = client
            .as_ref()
            .ok_or_else(|| "MCP session is closed".to_string())?;
        let mut params = rmcp::model::GetPromptRequestParams::new(name);
        if !arguments.is_empty() {
            params = params.with_arguments(arguments);
        }
        let result = service
            .get_prompt(params)
            .await
            .map_err(|err| err.to_string())?;
        Ok(PromptResultView {
            description: result.description,
            messages: result.messages,
        })
    }

    pub async fn complete_prompt_argument(
        &self,
        prompt_name: String,
        argument_name: String,
        value: String,
        context: Option<HashMap<String, String>>,
    ) -> Result<PromptCompletionView, String> {
        if self.negotiated.capabilities.completions.is_none() {
            return Err("server does not support prompt completions".to_string());
        }
        let client = self.client.lock().await;
        let service = client
            .as_ref()
            .ok_or_else(|| "MCP session is closed".to_string())?;
        let completion = service
            .complete_prompt_argument(
                prompt_name,
                argument_name,
                value,
                context.map(rmcp::model::CompletionContext::with_arguments),
            )
            .await
            .map_err(|err| err.to_string())?;
        Ok(PromptCompletionView {
            values: completion.values,
            total: completion.total,
            has_more: completion.has_more,
        })
    }

    pub async fn call_tool(
        &self,
        name: String,
        arguments: Option<Map<String, Value>>,
    ) -> Result<Value, McpCallError> {
        let result = self.request_tool(name, arguments).await.map_err(|error| {
            let required_scope = error
                .as_ref()
                .and_then(|e| e.auth_challenge())
                .and_then(crate::oauth::required_scope_from_challenge);
            if required_scope.is_some() {
                McpCallError::InsufficientScope { required_scope }
            } else {
                McpCallError::Failed
            }
        })?;
        serde_json::to_value(result).map_err(|_| McpCallError::Failed)
    }

    /// None means no live client was available before dispatch. After dispatch,
    /// transport loss is not evidence that the server did not execute the tool.
    async fn request_tool(
        &self,
        name: String,
        arguments: Option<Map<String, Value>>,
    ) -> Result<rmcp::model::CallToolResult, Option<rmcp::ServiceError>> {
        let mut params = CallToolRequestParams::new(name);
        if let Some(arguments) = arguments {
            params = params.with_arguments(arguments);
        }
        let client = self.client.lock().await;
        // Invalidation may have happened while this call was queued behind another.
        if self.closing.is_cancelled() {
            return Err(None);
        }
        let service = client.as_ref().ok_or(None)?;
        service.call_tool(params).await.map_err(Some)
    }

    pub async fn call_agent_tool(
        &self,
        name: String,
        arguments: Map<String, Value>,
    ) -> Result<Value, AgentCallFailure> {
        if self.agent_grant_invalid() {
            return Err(AgentCallFailure::AuthorizationChanged);
        }
        let result = self
            .request_tool(name, Some(arguments))
            .await
            .map_err(|e| match e {
                _ if self.agent_grant_invalid() => AgentCallFailure::AuthorizationChanged,
                None => AgentCallFailure::ConnectionFailed,
                Some(rmcp::ServiceError::McpError(e)) => AgentCallFailure::ProtocolError {
                    code: e.code.0,
                    message: e.message.into_owned(),
                },
                Some(rmcp::ServiceError::TransportSend(ref e))
                    if connect_failed(e.error.as_ref()) =>
                {
                    AgentCallFailure::ConnectionFailed
                }
                _ => AgentCallFailure::OutcomeUnknown,
            })?;
        let value = serde_json::to_value(result).map_err(|_| AgentCallFailure::OutcomeUnknown)?;
        if value["isError"] == true {
            return Err(AgentCallFailure::ToolError {
                content: value["content"].clone(),
                structured_content: value.get("structuredContent").cloned(),
            });
        }
        Ok(value)
    }
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AgentCallFailure {
    AuthorizationChanged,
    ProtocolError {
        code: i32,
        message: String,
    },
    ToolError {
        content: Value,
        #[serde(rename = "structuredContent", skip_serializing_if = "Option::is_none")]
        structured_content: Option<Value>,
    },
    ConnectionFailed,
    OutcomeUnknown,
}

fn connect_failed(mut error: &(dyn std::error::Error + 'static)) -> bool {
    use rmcp::transport::streamable_http_client::StreamableHttpError;
    loop {
        if error
            .downcast_ref::<reqwest::Error>()
            .is_some_and(reqwest::Error::is_connect)
            || matches!(error.downcast_ref::<StreamableHttpError<reqwest::Error>>(), Some(StreamableHttpError::Client(e)) if e.is_connect())
        {
            return true;
        }
        let Some(next) = error.source() else {
            return false;
        };
        error = next;
    }
}

#[derive(Serialize)]
pub struct ToolView {
    pub name: String,
    pub description: Option<String>,
    pub title: Option<String>,
    pub input_schema: Option<Value>,
    pub output_schema: Option<Value>,
    pub annotations: Option<Value>,
    pub icons: Option<Value>,
}

impl From<rmcp::model::Tool> for ToolView {
    fn from(tool: rmcp::model::Tool) -> Self {
        Self {
            name: tool.name.into_owned(),
            description: tool.description.map(|desc| desc.into_owned()),
            title: tool.title,
            input_schema: Some(Value::Object(tool.input_schema.as_ref().clone())),
            output_schema: tool
                .output_schema
                .map(|schema| Value::Object(schema.as_ref().clone())),
            annotations: tool
                .annotations
                .and_then(|value| serde_json::to_value(value).ok()),
            icons: tool
                .icons
                .and_then(|value| serde_json::to_value(value).ok()),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceListPage {
    pub resources: Vec<ResourceView>,
    pub next_cursor: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceTemplateListPage {
    pub resource_templates: Vec<ResourceTemplateView>,
    pub next_cursor: Option<String>,
}

#[derive(Serialize)]
pub struct ResourceView {
    pub uri: String,
    pub name: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub mime_type: Option<String>,
}

impl From<rmcp::model::Resource> for ResourceView {
    fn from(resource: rmcp::model::Resource) -> Self {
        Self {
            uri: resource.uri.clone(),
            name: resource.name.clone(),
            title: resource.title.clone(),
            description: resource.description.clone(),
            mime_type: resource.mime_type.clone(),
        }
    }
}

#[derive(Serialize)]
pub struct ResourceTemplateView {
    pub uri_template: String,
    pub name: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub mime_type: Option<String>,
}

impl From<rmcp::model::ResourceTemplate> for ResourceTemplateView {
    fn from(template: rmcp::model::ResourceTemplate) -> Self {
        Self {
            uri_template: template.uri_template,
            name: template.name,
            title: template.title,
            description: template.description,
            mime_type: template.mime_type,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptListPage {
    pub prompts: Vec<PromptView>,
    pub next_cursor: Option<String>,
}

#[derive(Serialize)]
pub struct PromptArgumentView {
    pub name: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub required: bool,
}

#[derive(Serialize)]
pub struct PromptView {
    pub name: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub arguments: Vec<PromptArgumentView>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptResultView {
    pub description: Option<String>,
    pub messages: Vec<rmcp::model::PromptMessage>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptCompletionView {
    pub values: Vec<String>,
    pub total: Option<u32>,
    pub has_more: Option<bool>,
}

impl From<rmcp::model::Prompt> for PromptView {
    fn from(prompt: rmcp::model::Prompt) -> Self {
        Self {
            name: prompt.name,
            title: prompt.title,
            description: prompt.description,
            arguments: prompt
                .arguments
                .unwrap_or_default()
                .into_iter()
                .map(|argument| PromptArgumentView {
                    name: argument.name,
                    title: argument.title,
                    description: argument.description,
                    required: argument.required.unwrap_or(false),
                })
                .collect(),
        }
    }
}

#[cfg(test)]
mod pagination_tests {
    use super::PageCursorTracker;

    #[test]
    fn rejects_empty_and_repeated_resource_cursors_instead_of_truncating() {
        let mut tracker = PageCursorTracker::default();
        assert_eq!(tracker.next(None, "resource"), Ok(None));
        assert_eq!(
            tracker.next(Some("page-2".to_string()), "resource"),
            Ok(Some("page-2".to_string()))
        );
        assert_eq!(
            tracker.next(Some("page-2".to_string()), "resource"),
            Err("resource pagination cursor repeated".to_string())
        );
        assert_eq!(
            tracker.next(Some(String::new()), "resource"),
            Err("resource pagination returned an empty cursor".to_string())
        );
    }
}

#[cfg(test)]
mod subscription_registry_tests {
    use super::SubscriptionRegistry;
    use tokio::sync::oneshot;
    use tokio_util::sync::CancellationToken;

    #[tokio::test]
    async fn unsubscribe_cancels_and_removes_only_the_requested_resource() {
        let mut registry = SubscriptionRegistry::default();
        let (first_cancelled, first_receiver) = oneshot::channel();
        let first_token = CancellationToken::new();
        let first_child = first_token.child_token();
        let first_task = tokio::spawn(async move {
            first_child.cancelled().await;
            let _ = first_cancelled.send(());
        });
        registry
            .insert("file:///first", first_token, first_task)
            .unwrap();

        let (second_cancelled, second_receiver) = oneshot::channel();
        let second_token = CancellationToken::new();
        let second_child = second_token.child_token();
        let second_task = tokio::spawn(async move {
            second_child.cancelled().await;
            let _ = second_cancelled.send(());
        });
        registry
            .insert("file:///second", second_token, second_task)
            .unwrap();

        assert!(registry.cancel("file:///first").await);
        assert!(first_receiver.await.is_ok());
        assert!(registry.contains("file:///second"));
        assert!(!registry.cancel("file:///first").await);
        registry.cancel_all().await;
        assert!(second_receiver.await.is_ok());
        assert!(!registry.contains("file:///second"));
    }

    #[tokio::test]
    async fn rejects_duplicate_uri_without_replacing_the_existing_subscription() {
        let mut registry = SubscriptionRegistry::default();
        let token = CancellationToken::new();
        let child = token.child_token();
        let task = tokio::spawn(async move {
            child.cancelled().await;
        });
        registry.insert("file:///same", token, task).unwrap();

        let duplicate_token = CancellationToken::new();
        let duplicate_child = duplicate_token.child_token();
        let duplicate_task = tokio::spawn(async move {
            duplicate_child.cancelled().await;
        });
        assert!(
            registry
                .insert("file:///same", duplicate_token.clone(), duplicate_task)
                .is_err()
        );
        assert!(registry.contains("file:///same"));
        assert!(!duplicate_token.is_cancelled());
        registry.cancel_all().await;
    }
}

pub fn build_http_client_with_headers(headers: &[(String, String)]) -> Result<Client, String> {
    let mut builder = Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .user_agent("MCP-Inspector/1.0 (Windows; Tauri)")
        .http1_only()
        .tcp_nodelay(true)
        .pool_idle_timeout(std::time::Duration::from_secs(30))
        .pool_max_idle_per_host(5);

    let mut header_map = HeaderMap::new();
    for (name, value) in headers {
        let name = name.trim();
        let value = value.trim();
        if name.is_empty() {
            return Err("header name may not be empty".to_string());
        }
        let header_name = HeaderName::from_bytes(name.as_bytes())
            .map_err(|_| format!("invalid header name: {name}"))?;
        let header_value =
            HeaderValue::from_str(value).map_err(|_| format!("invalid header value for {name}"))?;
        header_map.append(header_name, header_value);
    }

    if !header_map.is_empty() {
        builder = builder.default_headers(header_map);
    }

    builder
        .build()
        .map_err(|err| format!("Failed to create HTTP client: {err}"))
}
