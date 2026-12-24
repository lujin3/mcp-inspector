//! Desktop conversation sessions. Manual switching never mutates this table.
use super::{
    AppState, HeaderPair, normalize_resource, open_session, resolve_grant, validate_oauth_transport,
};
use mcp_core::McpSession;
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};
use tokio::sync::Mutex;

use agent_runtime::{AgentBuilder, BoundSession, Conversation};
use std::num::NonZeroUsize;

type Key = (String, String);
#[derive(Default)]
struct Table {
    chats: HashMap<String, Chat>,
    runs: Vec<agent_runtime::WeakRunControl>,
    next: u64,
    // In-flight handshakes carry a ticket so deletion cannot resurrect a session.
    pending: HashMap<Key, u64>,
    live: HashMap<Key, BoundSession>,
}
#[derive(Default)]
pub(super) struct AgentConnections(Mutex<Table>);

impl AppState {
    pub(super) async fn drain_agent_sessions(&self) -> Vec<Arc<McpSession>> {
        let table = std::mem::take(&mut *self.agent_connections.0.lock().await);
        for chat in table.chats.into_values() {
            chat.control.downgrade().shutdown();
        }
        for run in table.runs {
            run.shutdown();
        }
        table
            .live
            .into_values()
            .map(|binding| {
                binding.session.closing().cancel();
                binding.session
            })
            .collect()
    }
    pub async fn agent_session(&self, conversation: &str, config: &str) -> Option<Arc<McpSession>> {
        self.agent_connections
            .0
            .lock()
            .await
            .live
            .get(&(conversation.into(), config.into()))
            .map(|b| b.session.clone())
    }
    pub async fn agent_conversation(
        &self,
        conversation: &str,
        builder: AgentBuilder,
        budget: NonZeroUsize,
    ) -> Result<Conversation, String> {
        self.lifecycle
            .admit(async {
                let sessions = self
                    .agent_connections
                    .0
                    .lock()
                    .await
                    .live
                    .iter()
                    .filter(|((c, _), _)| c == conversation)
                    .map(|(_, s)| s.clone())
                    .collect();
                let chat = Conversation::from_sessions(builder, sessions, budget).await?;
                let mut table = self.agent_connections.0.lock().await;
                table.runs.retain(|r| r.alive());
                table.runs.push(chat.control().downgrade());
                Ok(chat)
            })
            .await
    }

    async fn invalidate_agent_connections(
        &self,
        conversation: Option<&str>,
        config: &str,
    ) -> Result<(), String> {
        let matches = |(c, id): &Key| id == config && conversation.is_none_or(|wanted| wanted == c);
        let sessions = {
            let mut table = self.agent_connections.0.lock().await;
            table.pending.retain(|key, _| !matches(key));
            let keys: Vec<_> = table.live.keys().filter(|k| matches(k)).cloned().collect();
            keys.into_iter()
                .map(|k| {
                    let session = table.live.remove(&k).unwrap().session;
                    session.closing().cancel();
                    session
                })
                .collect::<Vec<_>>()
        };
        let mut result = Ok(());
        for s in sessions {
            if let Err(e) = s.close().await {
                result = Err(e);
            }
        }
        result
    }
    pub(super) async fn invalidate_agent_config(&self, config: &str) -> Result<(), String> {
        self.invalidate_agent_connections(None, config).await
    }
    pub(super) async fn connect_agent(
        &self,
        conversation: &str,
        config: &str,
        url: &str,
        headers: Vec<HeaderPair>,
        oauth: bool,
    ) -> Result<(), String> {
        self.lifecycle
            .admit(async {
                if conversation.trim().is_empty() || config.trim().is_empty() {
                    return Err("Missing conversation or server configuration ID".into());
                }
                let key = (conversation.to_owned(), config.to_owned());
                let resource = normalize_resource(url)?;
                let grant_id = oauth.then_some(config);
                validate_oauth_transport(&headers, grant_id)?;
                let ticket = {
                    let mut table = self.agent_connections.0.lock().await;
                    if table.chats.contains_key(conversation) || table.live.contains_key(&key) {
                        return Err("Server already connected in conversation".into());
                    }
                    table.next = table
                        .next
                        .checked_add(1)
                        .expect("session generation exhausted");
                    let ticket = table.next;
                    table.pending.insert(key.clone(), ticket);
                    ticket
                };
                let opened = async {
                    let _lease = if oauth {
                        Some(self.oauth_lane.lock().await)
                    } else {
                        None
                    };
                    if self.agent_connections.0.lock().await.pending.get(&key) != Some(&ticket) {
                        return Err("Connection attempt superseded".into());
                    }
                    let grant = resolve_grant(self, &resource, grant_id).await?;
                    let headers = headers.into_iter().map(|h| (h.name, h.value)).collect();
                    open_session(
                        self,
                        mcp_core::SessionRole::Agent,
                        resource,
                        headers,
                        grant,
                        grant_id,
                    )
                    .await
                }
                .await;
                {
                    let mut table = self.agent_connections.0.lock().await;
                    if table.pending.get(&key) == Some(&ticket) {
                        table.pending.remove(&key);
                        table.live.insert(
                            key,
                            BoundSession {
                                config_id: config.into(),
                                generation: ticket,
                                session: Arc::new(opened?),
                            },
                        );
                        return Ok(());
                    }
                }
                if let Ok(session) = opened {
                    session.close().await?;
                }
                Err("Connection attempt superseded".into())
            })
            .await
    }
}

#[tauri::command]
pub(super) async fn connect_agent_mcp(
    state: tauri::State<'_, AppState>,
    conversation_id: String,
    config_id: String,
    url: String,
    headers: Vec<HeaderPair>,
    oauth: bool,
) -> Result<(), String> {
    state
        .connect_agent(&conversation_id, &config_id, &url, headers, oauth)
        .await
}

#[tauri::command]
pub(super) async fn disconnect_agent_mcp(
    state: tauri::State<'_, AppState>,
    conversation_id: String,
    config_id: String,
) -> Result<(), String> {
    state
        .invalidate_agent_connections(Some(&conversation_id), &config_id)
        .await
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ChatServer {
    config_id: String,
    url: String,
    headers: Vec<HeaderPair>,
    oauth: bool,
}

#[derive(serde::Serialize)]
pub(super) struct OpenedChat {
    id: String,
    skipped: Vec<String>,
}

#[tauri::command]
pub(super) async fn probe_agent_mcp(
    state: tauri::State<'_, AppState>,
    server: ChatServer,
) -> Result<(), String> {
    let id = uuid::Uuid::new_v4().to_string();
    let result = state
        .mount_chat_tools(
            &id,
            &server.config_id,
            server.url,
            server.headers,
            server.oauth,
        )
        .await;
    state.release_chat(&id, false).await?;
    result.map(|_| ())
}

#[derive(Clone)]
struct Chat {
    conversation: Arc<Mutex<Conversation>>,
    control: agent_runtime::RunControl,
}

impl AppState {
    async fn mount_chat_tools(
        &self,
        id: &str,
        config: &str,
        url: String,
        headers: Vec<HeaderPair>,
        oauth: bool,
    ) -> Result<(u64, Vec<agent_runtime::DynamicTool>), String> {
        tokio::time::timeout(std::time::Duration::from_secs(8), async {
            self.connect_agent(id, config, &url, headers, oauth).await?;
            let binding = self
                .agent_connections
                .0
                .lock()
                .await
                .live
                .get(&(id.to_owned(), config.to_owned()))
                .cloned()
                .ok_or("Server disconnected")?;
            Ok((binding.generation, binding.load_agent_tools().await?))
        })
        .await
        .map_err(|_| "MCP check timed out".to_string())?
    }

    #[cfg(test)]
    pub(super) async fn start_chat(
        &self,
        profile: &str,
        servers: Vec<ChatServer>,
    ) -> Result<String, String> {
        self.start_chat_with_history(profile, servers, Vec::new(), None)
            .await
            .map(|opened| opened.id)
    }
    pub(super) async fn start_chat_with_history(
        &self,
        profile: &str,
        servers: Vec<ChatServer>,
        history: Vec<(String, String)>,
        expected_endpoint: Option<String>,
    ) -> Result<OpenedChat, String> {
        let id = uuid::Uuid::new_v4().to_string();
        if !history.is_empty() && expected_endpoint.is_none() {
            return Err("history_endpoint_changed".into());
        }
        let builder = self.profile_builder(profile, expected_endpoint).await?;
        let mut skipped = Vec::new();
        let mut seen = HashSet::new();
        if servers.iter().any(|s| !seen.insert(&s.config_id)) {
            return Err("Duplicate server configuration".into());
        }
        let result = async {
            let mut mounted = Vec::new();
            for server in servers {
                match self
                    .mount_chat_tools(
                        &id,
                        &server.config_id,
                        server.url,
                        server.headers,
                        server.oauth,
                    )
                    .await
                {
                    Ok((generation, tools)) => mounted.push((server.config_id, generation, tools)),
                    Err(_) => {
                        let _ = self
                            .invalidate_agent_connections(Some(&id), &server.config_id)
                            .await;
                        skipped.push(server.config_id);
                    }
                }
            }
            self.lifecycle
                .admit(async {
                    let mut table = self.agent_connections.0.lock().await;
                    let mut tools = Vec::new();
                    for (config, generation, catalog) in mounted {
                        if table
                            .live
                            .get(&(id.clone(), config.clone()))
                            .is_some_and(|b| b.generation == generation)
                        {
                            tools.extend(catalog);
                        } else {
                            skipped.push(config);
                        }
                    }
                    let mut chat =
                        Conversation::with_tools(builder, tools, NonZeroUsize::new(8).unwrap());
                    chat.restore_transcript(history);
                    let control = chat.control();
                    table.chats.insert(
                        id.clone(),
                        Chat {
                            conversation: Arc::new(Mutex::new(chat)),
                            control,
                        },
                    );
                    Ok(())
                })
                .await
        }
        .await;
        if let Err(e) = result {
            self.release_chat(&id, false).await?;
            return Err(e);
        }
        Ok(OpenedChat { id, skipped })
    }

    pub(super) async fn send_chat(
        &self,
        id: &str,
        prompt: &str,
        mut emit: impl FnMut(agent_runtime::StreamEvent) -> Result<(), ()>,
    ) -> Result<String, String> {
        let chat = self
            .agent_connections
            .0
            .lock()
            .await
            .chats
            .get(id)
            .cloned()
            .ok_or("Unknown chat")?;
        let mut conversation = chat
            .conversation
            .try_lock()
            .map_err(|_| "Chat already sending")?;
        let mut lost = false;
        let reply = conversation
            .send_stream(prompt, |event| {
                let generation = event.generation;
                if !lost && emit(event).is_err() {
                    lost = true;
                    chat.control.stop(generation);
                }
            })
            .await;
        if lost {
            return Err("Chat event channel disconnected".into());
        }
        reply.map_err(|e| e.to_string())
    }

    pub(super) async fn stop_chat(&self, id: &str, generation: u64) -> bool {
        let control = self
            .agent_connections
            .0
            .lock()
            .await
            .chats
            .get(id)
            .map(|c| c.control.clone());
        control.is_some_and(|control| control.stop(generation))
    }

    pub(super) async fn close_chat(&self, id: &str) -> Result<(), String> {
        self.release_chat(id, true).await
    }

    async fn release_chat(&self, id: &str, require_chat: bool) -> Result<(), String> {
        let sessions = {
            let mut table = self.agent_connections.0.lock().await;
            if let Some(chat) = table.chats.remove(id) {
                chat.control.downgrade().shutdown();
            } else if require_chat {
                return Err("Unknown chat".into());
            }
            table.pending.retain(|(c, _), _| c != id);
            let mut sessions = Vec::new();
            table.live.retain(|(c, _), binding| {
                if c != id {
                    return true;
                }
                binding.session.closing().cancel();
                sessions.push(binding.session.clone());
                false
            });
            sessions
        };
        let mut result = Ok(());
        for session in sessions {
            if session.close().await.is_err() {
                result = Err("MCP session close failed".into());
            }
        }
        result
    }
}
#[tauri::command]
pub(super) async fn start_agent_chat(
    state: tauri::State<'_, AppState>,
    profile_id: String,
    servers: Vec<ChatServer>,
    history: Option<Vec<(String, String)>>,
    expected_endpoint: Option<String>,
) -> Result<OpenedChat, String> {
    state
        .start_chat_with_history(
            &profile_id,
            servers,
            history.unwrap_or_default(),
            expected_endpoint,
        )
        .await
}
#[tauri::command]
pub(super) async fn send_agent_chat(
    state: tauri::State<'_, AppState>,
    chat_id: String,
    prompt: String,
    on_event: tauri::ipc::Channel<agent_runtime::StreamEvent>,
) -> Result<String, String> {
    state
        .send_chat(&chat_id, &prompt, |e| on_event.send(e).map_err(|_| ()))
        .await
}
#[tauri::command]
pub(super) async fn stop_agent_chat(
    state: tauri::State<'_, AppState>,
    chat_id: String,
    generation: u64,
) -> Result<bool, String> {
    Ok(state.stop_chat(&chat_id, generation).await)
}
#[tauri::command]
pub(super) async fn close_agent_chat(
    state: tauri::State<'_, AppState>,
    chat_id: String,
) -> Result<(), String> {
    state.close_chat(&chat_id).await
}
