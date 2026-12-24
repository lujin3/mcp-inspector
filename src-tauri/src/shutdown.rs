//! Prevent late handshakes/callbacks from repopulating state after exit.
use super::AppState;
use tokio::sync::RwLock;
use tokio_util::{sync::CancellationToken, task::TaskTracker};

#[derive(Default)]
pub(super) struct Lifecycle {
    exiting: CancellationToken,
    admissions: RwLock<()>,
    pub(super) workers: TaskTracker,
}

impl Lifecycle {
    pub(super) async fn admit<T>(
        &self,
        work: impl Future<Output = Result<T, String>>,
    ) -> Result<T, String> {
        let _admission = self.admissions.read().await;
        tokio::select! {biased;
            _=self.exiting.cancelled()=>Err("Application is exiting".into()),
            value=work=>value
        }
    }
}

impl AppState {
    pub(super) async fn shutdown(&self) -> Result<(), String> {
        self.lifecycle.exiting.cancel();
        // Wait until every admitted startup has finished or dropped its future.
        let _exclusive = self.lifecycle.admissions.write().await;
        let mut sessions = self.drain_agent_sessions().await;
        if let Some(manual) = self.session.lock().await.take() {
            manual.closing().cancel();
            sessions.push(manual);
        }
        *self.active_session_id.lock().await = None;
        *self.active_session_config_id.lock().await = None;
        for (_, stop) in self.oauth_preparations.lock().await.drain() {
            let _ = stop.send(());
        }
        let transactions = std::mem::take(&mut *self.oauth_transactions.lock().await);
        let callbacks: Vec<_> = transactions
            .into_values()
            .filter_map(|tx| tx.task)
            .collect();
        for task in &callbacks {
            task.abort();
        }
        for task in callbacks {
            let _ = task.await;
        }
        self.authorized_sessions.lock().await.clear(); // persisted grants survive a normal exit
        let mut result = Ok(());
        for session in sessions {
            if session.close().await.is_err() {
                result = Err("MCP session close failed".into());
            }
        }
        self.lifecycle.workers.close();
        self.lifecycle.workers.wait().await;
        result
    }
}
