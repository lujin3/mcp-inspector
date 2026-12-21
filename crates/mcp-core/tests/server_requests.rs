use mcp_core::{ServerRequestEvent, ServerRequestKind, ServerRequestQueue, ServerRequestResponse};
use serde_json::json;
use tokio::time::{Duration, timeout};
use tokio_util::sync::CancellationToken;

#[tokio::test]
async fn queue_emits_request_and_resolves_accept_once() {
    let queue = ServerRequestQueue::new();
    let mut events = queue.subscribe();
    let request_id = "server-request-1".to_string();
    let request = ServerRequestEvent {
        request_id: request_id.clone(),
        kind: ServerRequestKind::FormElicitation,
        payload: json!({
            "message": "Provide a display name",
            "requestedSchema": {"type": "object", "required": ["name"]}
        }),
    };
    let cancel = CancellationToken::new();
    let wait_queue = queue.clone();
    let wait_id = request_id.clone();
    let waiter = tokio::spawn(async move { wait_queue.wait(wait_id, request, cancel).await });

    let emitted = timeout(Duration::from_secs(1), events.recv())
        .await
        .expect("request event timeout")
        .expect("request event channel closed");
    assert_eq!(emitted.request_id, request_id);
    assert_eq!(emitted.kind, ServerRequestKind::FormElicitation);

    queue
        .respond(
            &request_id,
            ServerRequestResponse::Accept(json!({"name": "Ada"})),
        )
        .await
        .expect("first response should resolve request");
    assert!(
        queue
            .respond(&request_id, ServerRequestResponse::Decline)
            .await
            .is_err()
    );
    assert_eq!(
        waiter.await.expect("waiter join"),
        Some(ServerRequestResponse::Accept(json!({"name": "Ada"})))
    );
}

#[tokio::test]
async fn queue_emits_cancellation_event_when_server_cancels_pending_request() {
    let queue = ServerRequestQueue::new();
    let mut cancellations = queue.subscribe_cancellations();
    let request_cancel = CancellationToken::new();
    let request = ServerRequestEvent {
        request_id: "server-request-cancelled".to_string(),
        kind: ServerRequestKind::FormElicitation,
        payload: json!({"message": "Cancel this request"}),
    };
    let wait_queue = queue.clone();
    let wait_cancel = request_cancel.clone();
    let waiter = tokio::spawn(async move {
        wait_queue
            .wait("server-request-cancelled".to_string(), request, wait_cancel)
            .await
    });

    tokio::task::yield_now().await;
    request_cancel.cancel();

    assert_eq!(waiter.await.expect("waiter join"), None);
    let cancelled = timeout(Duration::from_secs(1), cancellations.recv())
        .await
        .expect("cancellation event timeout")
        .expect("cancellation event channel closed");
    assert_eq!(cancelled.request_id, "server-request-cancelled");
    assert_eq!(queue.pending_count().await, 0);
}

#[tokio::test]
async fn queue_clears_pending_request_when_request_or_session_is_cancelled() {
    let queue = ServerRequestQueue::new();
    let session_cancel = queue.closing_token();
    let request_cancel = CancellationToken::new();
    let request_id = "server-request-2".to_string();
    let request = ServerRequestEvent {
        request_id: request_id.clone(),
        kind: ServerRequestKind::Sampling,
        payload: json!({"messages": []}),
    };
    let wait_queue = queue.clone();
    let wait_cancel = request_cancel.clone();
    let waiter = tokio::spawn(async move {
        wait_queue
            .wait(request_id.clone(), request, wait_cancel)
            .await
    });

    tokio::task::yield_now().await;
    request_cancel.cancel();
    assert_eq!(waiter.await.expect("waiter join"), None);
    assert!(
        queue
            .respond("server-request-2", ServerRequestResponse::Cancel)
            .await
            .is_err()
    );

    let request_id = "server-request-3".to_string();
    let request = ServerRequestEvent {
        request_id: request_id.clone(),
        kind: ServerRequestKind::UrlElicitation,
        payload: json!({"url": "https://example.test/complete"}),
    };
    let wait_queue = queue.clone();
    let waiter = tokio::spawn(async move {
        wait_queue
            .wait(request_id, request, CancellationToken::new())
            .await
    });
    tokio::task::yield_now().await;
    session_cancel.cancel();
    assert_eq!(waiter.await.expect("waiter join"), None);
    assert_eq!(queue.pending_count().await, 0);
}
