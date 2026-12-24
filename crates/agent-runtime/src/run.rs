//! Conversation-local generations. Model-issued IDs are presentation data, never lookup keys.
use rig_agent::{
    AgentHook, HookContext,
    agent::hook::{InvalidToolCallAction, InvalidToolCallContext, ToolCall, ToolCallAction},
};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    future::{Future, poll_fn},
    sync::{Arc, Mutex},
    task::Poll,
};
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CallStatus {
    Proposed,
    Dispatched,
    Succeeded,
    Failed,
    Cancelled,
    OutcomeUnknown,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CallRecord {
    pub call_id: String,
    pub binding: String,
    pub tool: String,
    pub server_config_id: Option<String>,
    pub session_generation: Option<u64>,
    pub arguments: Value,
    pub status: CallStatus,
    pub result: Option<Value>,
}
#[derive(Default)]
struct State {
    closed: bool,
    next: u64,
    active: Option<(u64, CancellationToken)>,
    records: BTreeMap<u64, Vec<CallRecord>>,
}

#[derive(Clone, Default)]
pub struct RunControl(Arc<Mutex<State>>, Arc<Mutex<()>>);

/// Non-owning shutdown registration; completed conversations are not retained.
pub struct WeakRunControl(std::sync::Weak<Mutex<State>>, std::sync::Weak<Mutex<()>>);
impl WeakRunControl {
    pub fn alive(&self) -> bool {
        self.0.strong_count() > 0
    }
    pub fn shutdown(&self) {
        if let (Some(state), Some(driver)) = (self.0.upgrade(), self.1.upgrade()) {
            RunControl(state, driver).shutdown();
        }
    }
}
impl RunControl {
    pub fn downgrade(&self) -> WeakRunControl {
        WeakRunControl(Arc::downgrade(&self.0), Arc::downgrade(&self.1))
    }
    fn shutdown(&self) {
        let id = {
            let mut state = self.0.lock().unwrap();
            state.closed = true;
            state.active.as_ref().map(|a| a.0)
        };
        if let Some(id) = id {
            self.end(id);
        }
    }
    pub fn active(&self) -> Option<u64> {
        self.0.lock().unwrap().active.as_ref().map(|a| a.0)
    }
    pub fn records(&self, id: u64) -> Vec<CallRecord> {
        self.0
            .lock()
            .unwrap()
            .records
            .get(&id)
            .cloned()
            .unwrap_or_default()
    }
    pub fn stop(&self, id: u64) -> bool {
        self.end(id)
    }
    fn end(&self, id: u64) -> bool {
        // Synchronize stop with a driver poll which could start the next model request.
        // Separate from the state lock: a driver poll can invoke our hooks inline.
        let _driver = self.1.lock().unwrap();
        let mut state = self.0.lock().unwrap();
        if state.active.as_ref().map(|a| a.0) != Some(id) {
            return false;
        }
        state.active.take().unwrap().1.cancel();
        if let Some(records) = state.records.get_mut(&id) {
            for r in records {
                r.status = match r.status {
                    CallStatus::Proposed => CallStatus::Cancelled,
                    CallStatus::Dispatched => CallStatus::OutcomeUnknown,
                    other => other,
                };
            }
        }
        true
    }
    pub(crate) fn begin(&self) -> Option<Run> {
        let mut state = self.0.lock().unwrap();
        if state.closed {
            return None;
        }
        state.next = state.next.checked_add(1).expect("run generation exhausted");
        let id = state.next;
        let token = CancellationToken::new();
        state.active = Some((id, token.clone()));
        Some(Run {
            control: self.clone(),
            id,
            token,
        })
    }
}
pub(crate) struct Lease(pub Run);
impl Drop for Lease {
    fn drop(&mut self) {
        self.0.control.end(self.0.id);
    }
}
#[derive(Clone)]
pub(crate) struct Run {
    pub control: RunControl,
    pub id: u64,
    pub token: CancellationToken,
}
impl Run {
    pub async fn drive<T>(&self, request: impl Future<Output = T>) -> Option<T> {
        let mut request = std::pin::pin!(request);
        tokio::select! {biased;
            _=self.token.cancelled()=>None,
            result=poll_fn(|cx| {
                let _driver=self.control.1.lock().unwrap();
                if self.token.is_cancelled(){Poll::Ready(None)}else{request.as_mut().poll(cx).map(Some)}
            })=>result
        }
    }
    pub fn finish(&self) -> bool {
        self.control.end(self.id)
    }
    fn propose(&self, id: &str, binding: &str, args: Value) -> Option<usize> {
        let mut s = self.control.0.lock().unwrap();
        if self.token.is_cancelled() {
            return None;
        }
        let records = s.records.entry(self.id).or_default();
        records.push(CallRecord {
            call_id: id.into(),
            binding: binding.into(),
            tool: binding.into(),
            server_config_id: None,
            session_generation: None,
            arguments: args,
            status: CallStatus::Proposed,
            result: None,
        });
        Some(records.len() - 1)
    }
    pub fn update(&self, index: usize, f: impl FnOnce(&mut CallRecord)) {
        let mut s = self.control.0.lock().unwrap();
        if !self.token.is_cancelled() {
            f(&mut s.records.get_mut(&self.id).unwrap()[index]);
        }
    }
    // A queued MCP future may not yet have acquired the session lock. Serialize each
    // poll (not the whole network wait) with stop, so it cannot resume dispatch later.
    pub async fn dispatch<T>(&self, index: usize, request: impl Future<Output = T>) -> Option<T> {
        let mut request = std::pin::pin!(request);
        tokio::select! {biased;
            _=self.token.cancelled()=>None,
            v=poll_fn(|cx|{
                let mut s=self.control.0.lock().unwrap();
                if self.token.is_cancelled(){return Poll::Ready(None)}
                s.records.get_mut(&self.id).unwrap()[index].status=CallStatus::Dispatched;
                request.as_mut().poll(cx).map(Some)
            })=>v
        }
    }
}
impl AgentHook for Run {
    async fn on_tool_call(&self, _: &HookContext, event: ToolCall<'_>) -> ToolCallAction {
        let args = serde_json::from_str(event.args).unwrap_or(Value::Null);
        match self.propose(
            event.tool_call_id.unwrap_or(event.internal_call_id),
            event.tool_name,
            args.clone(),
        ) {
            Some(index) => ToolCallAction::rewrite(json!([index, args])),
            None => ToolCallAction::stop("run_stopped"),
        }
    }
    async fn on_invalid_tool_call(
        &self,
        _: &HookContext,
        event: &InvalidToolCallContext,
    ) -> Option<InvalidToolCallAction> {
        if let Some(i) = self.propose(
            event.tool_call_id.as_deref().unwrap_or(""),
            &event.tool_name,
            event
                .args
                .as_deref()
                .and_then(|s| serde_json::from_str(s).ok())
                .unwrap_or(Value::Null),
        ) {
            self.update(i, |r| {
                r.status = CallStatus::Failed;
                r.result = Some(json!("unknown_binding"));
            });
        }
        Some(InvalidToolCallAction::skip("unknown_binding"))
    }
}
