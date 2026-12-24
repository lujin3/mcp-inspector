//! A conversation, independent of the manual inspector session.
mod run;
mod stream;
use mcp_core::McpSession;
use rig_agent::tool::ToolContext;
use rig_agent::{
    Agent,
    completion::PromptError,
    prelude::*,
    tool::{ToolExecutionError, ToolOutput},
};
use rig_core::message::Message;
pub use run::{CallRecord, CallStatus, RunControl, WeakRunControl};
use run::{Lease, Run};
use std::{
    num::NonZeroUsize,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
};
pub use stream::{StreamEvent, StreamFailure, StreamUpdate};

static NEXT_CATALOG: AtomicU64 = AtomicU64::new(1);

pub use rig_agent::{AgentBuilder, tool::DynamicTool};
#[derive(Clone)]
pub struct BoundSession {
    pub config_id: String,
    pub generation: u64,
    pub session: Arc<McpSession>,
}

// These top-level keys describe the dispatch envelope, not tool input.
// Business arguments (including resource URLs) never participate in routing.
fn is_route_key(key: &str) -> bool {
    matches!(
        key.replace(['_', '-'], "").to_ascii_lowercase().as_str(),
        "server"
            | "serverid"
            | "serverconfigid"
            | "serveraddress"
            | "serverurl"
            | "mcpserver"
            | "mcpserverid"
            | "mcpserverurl"
            | "sessiongeneration"
    )
}

pub struct Conversation {
    tool_count: usize,
    agent: Agent,
    control: RunControl,
    history: Vec<Message>,
    max_turns: NonZeroUsize,
}

impl BoundSession {
    pub async fn load_agent_tools(self) -> Result<Vec<DynamicTool>, String> {
        let mut tools = Vec::new();
        let catalog = NEXT_CATALOG.fetch_add(1, Ordering::Relaxed);
        let BoundSession {
            config_id,
            generation,
            session,
        } = self;
        if session.negotiated().capabilities.tools.is_some() {
            for tool in session.list_tools().await? {
                let session = Arc::clone(&session);
                let name = tool.name;
                let config_id = config_id.clone();
                let schema = tool
                    .input_schema
                    .ok_or_else(|| format!("Missing input schema for {name}"))?;
                let validator = Arc::new(
                    jsonschema::validator_for(&schema)
                        .map_err(|_| format!("Invalid input schema for {name}"))?,
                );
                tools.push(DynamicTool::new(
                    format!("mcp_{catalog}_{}", tools.len()),
                    format!("[{config_id}] {name}: {}", tool.description.unwrap_or_default()),
                    schema,
                    move |context, envelope| {
                        let run = context.get::<Run>().cloned();
                        let validator = Arc::clone(&validator);
                        let session = Arc::clone(&session);
                        let name = name.clone();
                        let config_id=config_id.clone();
                        Box::pin(async move {
                            let run =
                                run.ok_or_else(|| ToolExecutionError::other("missing_run"))?;
                            let index = envelope[0]
                                .as_u64()
                                .ok_or_else(|| ToolExecutionError::other("missing_call"))?
                                as usize;
                            let args = &envelope[1];
                            run.update(index, |r| {r.tool = name.clone(); r.server_config_id=Some(config_id); r.session_generation=Some(generation);});
                            let outcome = async {
                                if session.agent_grant_invalid(){return Err(serde_json::json!({"kind":"authorization_changed"}));}
                                if session.closing().is_cancelled() {
                                    return Err(serde_json::json!({"kind":"connection_failed","reason":"stale_binding"}));
                                }
                                if args
                                    .as_object()
                                    .is_some_and(|a| a.keys().any(|k| is_route_key(k)))
                                {
                                    return Err(serde_json::json!({"kind":"invalid_route"}));
                                }
                                if !validator.is_valid(args) {
                                    return Err(serde_json::json!({"kind":"invalid_arguments"}));
                                }
                                let args = args.as_object().ok_or_else(|| {
                                    serde_json::json!({"kind":"invalid_arguments"})
                                })?;
                                let result = run.dispatch(index,session.call_agent_tool(name,args.clone())).await
                                    .ok_or_else(|| serde_json::json!({"kind":"run_stopped"}))?
                                    .map_err(|e| serde_json::json!(e))?;
                                Ok(result)
                            }
                            .await;
                            run.update(index, |r| match &outcome {
                                Ok(value) => {
                                    r.status = CallStatus::Succeeded;
                                    r.result = Some(value.clone());
                                }
                                Err(error) => {
                                    r.status = if error["kind"]=="outcome_unknown" {CallStatus::OutcomeUnknown} else {CallStatus::Failed};
                                    r.result = Some(error.clone());
                                }
                            });
                            outcome.map(ToolOutput::json).map_err(|e|ToolExecutionError::other(e.to_string()))
                        })
                    },
                ));
            }
        }
        Ok(tools)
    }
}

impl Conversation {
    /// Restore only user/assistant text, never tool dispatches or live handles.
    pub fn restore_transcript(&mut self, turns: Vec<(String, String)>) {
        for (question, answer) in turns {
            self.history.push(Message::user(question));
            self.history.push(Message::assistant(answer));
        }
    }

    /// Snapshot the tools of the already connected session; never reconnect on dispatch.
    pub async fn new(
        builder: AgentBuilder,
        session: Arc<McpSession>,
        max_turns: NonZeroUsize,
    ) -> Result<Self, String> {
        Self::from_sessions(
            builder,
            vec![BoundSession {
                config_id: "default".into(),
                generation: 1,
                session,
            }],
            max_turns,
        )
        .await
    }

    pub async fn from_sessions(
        builder: AgentBuilder,
        sessions: Vec<BoundSession>,
        max_turns: NonZeroUsize,
    ) -> Result<Self, String> {
        let mut tools = Vec::new();
        for binding in sessions {
            tools.extend(binding.load_agent_tools().await?);
        }
        Ok(Self::with_tools(builder, tools, max_turns))
    }

    pub fn with_tools(
        builder: AgentBuilder,
        tools: Vec<DynamicTool>,
        max_turns: NonZeroUsize,
    ) -> Self {
        Self {
            tool_count: tools.len(),
            control: RunControl::default(),
            agent: builder.dynamic_tools(tools).build(),
            history: Vec::new(),
            max_turns,
        }
    }

    pub fn control(&self) -> RunControl {
        self.control.clone()
    }

    /// Each user message gets a new, finite model-call budget.
    pub async fn send(&mut self, prompt: &str) -> Result<String, PromptError> {
        let lease = Lease(
            self.control
                .begin()
                .ok_or_else(|| PromptError::PromptCancelled {
                    chat_history: self.history.clone(),
                    reason: "application_exiting".into(),
                })?,
        );
        let run = &lease.0;
        let mut context = ToolContext::new();
        context.insert(run.clone());
        let request = self
            .agent
            .prompt(prompt)
            .tool_context(context)
            .add_hook(run.clone())
            .history(self.history.clone())
            .max_turns(self.max_turns.get())
            .extended_details();
        let reply = run
            .drive(std::future::IntoFuture::into_future(request))
            .await;
        if !run.finish() {
            return Err(PromptError::PromptCancelled {
                chat_history: self.history.clone(),
                reason: "run_stopped".into(),
            });
        }
        let reply = reply.expect("completed run")?;
        if let Some(history) = reply.messages {
            // Rig returns the transcript for this run, not the supplied prefix.
            self.history.extend(history);
        }
        Ok(reply.output)
    }
}
