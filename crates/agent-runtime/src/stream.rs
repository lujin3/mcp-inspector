//! Public streaming boundary: never serialize a raw Rig event or provider error.
use super::{CallRecord, Conversation, Lease};
use futures::StreamExt;
use rig_agent::{
    agent::StreamingError,
    completion::PromptError,
    prelude::MultiTurnStreamItem,
    streaming::{StreamedAssistantContent, StreamingPrompt},
    tool::ToolContext,
};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct StreamEvent {
    pub generation: u64,
    pub update: StreamUpdate,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", content = "value", rename_all = "snake_case")]
pub enum StreamUpdate {
    /// Actual catalog size, published before the first model request.
    Started(usize),
    Text(String),
    /// Snapshot, not an append: includes host-resolved server, original tool and status.
    Calls(Vec<CallRecord>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum StreamFailure {
    AuthenticationFailed,
    ModelConnectionFailed,
    TurnLimit,
    Stopped,
}
impl std::fmt::Display for StreamFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::AuthenticationFailed => "authentication_failed",
            Self::ModelConnectionFailed => "model_connection_failed",
            Self::TurnLimit => "turn_limit",
            Self::Stopped => "stopped",
        })
    }
}
impl std::error::Error for StreamFailure {}
impl From<StreamingError> for StreamFailure {
    fn from(error: StreamingError) -> Self {
        let status = match error {
            StreamingError::Completion(e) => e.provider_response_status(),
            StreamingError::Prompt(e) => match *e {
                PromptError::MaxTurnsError { .. } => return Self::TurnLimit,
                PromptError::PromptCancelled { .. } => return Self::Stopped,
                other => other.provider_response_status(),
            },
        };
        match status.map(|s| s.as_u16()) {
            Some(401 | 403) => Self::AuthenticationFailed,
            _ => Self::ModelConnectionFailed,
        }
    }
}

impl Conversation {
    /// Stream one user turn against this conversation's fixed model and tools.
    /// Only commit canonical history after a successful, still-current run.
    pub async fn send_stream(
        &mut self,
        prompt: &str,
        mut emit: impl FnMut(StreamEvent),
    ) -> Result<String, StreamFailure> {
        let lease = Lease(self.control.begin().ok_or(StreamFailure::Stopped)?);
        let run = &lease.0;
        emit(StreamEvent {
            generation: run.id,
            update: StreamUpdate::Started(self.tool_count),
        });
        let mut context = ToolContext::new();
        context.insert(run.clone());
        let request = self
            .agent
            .stream_prompt(prompt)
            .tool_context(context)
            .add_hook(run.clone())
            .history(self.history.clone())
            .max_turns(self.max_turns.get());
        let mut stream = run
            .drive(std::future::IntoFuture::into_future(request))
            .await
            .ok_or(StreamFailure::Stopped)?;
        // Poll under the stop guard, but notify consumers outside the guard so
        // even a synchronous stop from an event handler cannot deadlock.
        let result = loop {
            match run.drive(stream.next()).await {
                None => break Err(StreamFailure::Stopped),
                Some(None) => break Err(StreamFailure::ModelConnectionFailed),
                Some(Some(Err(e))) => break Err(StreamFailure::from(e)),
                Some(Some(Ok(item))) => {
                    let update = match item {
                        MultiTurnStreamItem::StreamAssistantItem(
                            StreamedAssistantContent::Text(t),
                        ) => StreamUpdate::Text(t.text),
                        MultiTurnStreamItem::StreamUserItem(_) => {
                            StreamUpdate::Calls(self.control.records(run.id))
                        }
                        MultiTurnStreamItem::FinalResponse(reply) => break Ok(reply),
                        _ => continue,
                    };
                    emit(StreamEvent {
                        generation: run.id,
                        update,
                    });
                }
            }
        };
        let current = run.finish();
        let records = self.control.records(run.id);
        if !records.is_empty() {
            emit(StreamEvent {
                generation: run.id,
                update: StreamUpdate::Calls(records),
            });
        }
        if !current {
            return Err(StreamFailure::Stopped);
        }
        let reply = result?;
        self.history.extend(reply.messages.unwrap_or_default());
        Ok(reply.output)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn disconnected_endpoint_exposes_only_a_stable_failure_code() {
        use rig_agent::prelude::*;
        use rig_core::providers::openai;
        // Accept and close the socket rather than reserving and releasing a port:
        // this produces a real connection failure without racing another process.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}/private-path", listener.local_addr().unwrap());
        let peer = tokio::spawn(async move {
            drop(listener.accept().await.unwrap());
        });
        let builder = openai::Client::builder()
            .api_key("private-fixture")
            .base_url(endpoint)
            .build()
            .unwrap()
            .completions_api()
            .agent("local");
        let mut chat = Conversation::from_sessions(builder, vec![], 1.try_into().unwrap())
            .await
            .unwrap();
        let error = chat
            .send_stream("private question", |e| {
                assert!(matches!(e.update, StreamUpdate::Started(0)))
            })
            .await
            .unwrap_err();
        peer.await.unwrap();
        assert_eq!(error, StreamFailure::ModelConnectionFailed);
        assert_eq!(
            serde_json::to_string(&error).unwrap(),
            r#""model_connection_failed""#
        );
    }
    #[test]
    fn transport_error_never_exposes_the_provider_body() {
        let error = rig_agent::agent::StreamingError::Completion(
            rig_agent::completion::CompletionError::ProviderError(
                "unsafe-provider-sentinel".into(),
            ),
        );
        assert_eq!(
            StreamFailure::from(error).to_string(),
            "model_connection_failed"
        );
    }
}
