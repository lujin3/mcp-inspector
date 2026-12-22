//! Session-scoped event channels must be shared between the running service
//! and `McpSession`, so server notifications (elicitation requests, resource
//! updates) raised by the transport reach the receivers the session exposes.
//!
//! This is a regression test for a connect refactor that created the
//! handshake client with its own channels while `McpSession` stored different
//! ones, silently dropping every server-initiated event.
//!
//! The fixture speaks the 2026-07-28 subscription protocol: the
//! `subscriptions/listen` POST is answered with 202 (the request stays
//! pending), the first notification on the GET event stream is
//! `notifications/subscriptions/acknowledged` carrying the originating
//! request id in `_meta`, and subsequent notifications repeat
//! `notifications/resources/list_changed` with the same subscription id.

use mcp_core::McpSession;
use serde_json::json;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::thread;
use std::time::Duration;

const SESSION_ID: &str = "eventful-fixture-session";

struct EventfulServer {
    _listener: TcpListener,
}

impl EventfulServer {
    fn start() -> String {
        let listener = TcpListener::bind("127.0.0.1:0").expect("loopback listener");
        let addr = listener.local_addr().expect("bound address");
        let url = format!("http://127.0.0.1:{}/mcp", addr.port());
        thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = match stream {
                    Ok(stream) => stream,
                    Err(_) => continue,
                };
                let mut buffer = [0u8; 8192];
                let read = stream.read(&mut buffer).unwrap_or(0);
                let head = String::from_utf8_lossy(&buffer[..read]).to_string();
                if head.contains("\"method\":\"subscriptions/listen\"") {
                    eprintln!("fixture listen request id: {}", request_id(&head));
                    // The 2026-07-28 flow keeps the listen request pending and
                    // delivers the acknowledgment (and later notifications) on
                    // the POST's own SSE response stream.
                    serve_event_stream(&mut stream, request_id(&head));
                } else {
                    eprintln!(
                        "fixture request {} id: {}",
                        head.lines().next().unwrap_or(""),
                        request_id(&head)
                    );
                    serve_request(&mut stream, &head);
                }
            }
        });
        url
    }
}

fn request_id(head: &str) -> u64 {
    head.split("\"id\":")
        .nth(1)
        .and_then(|rest| {
            let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
            digits.parse::<u64>().ok()
        })
        .unwrap_or(1)
}

/// Answer the lifecycle handshake: `server/discover` gets the 2026-07-28
/// discovery result (first request of the modern lifecycle), while a legacy
/// `initialize` request gets the old initialize result shape.
fn serve_request(stream: &mut std::net::TcpStream, head: &str) {
    let id = request_id(head);
    let result = if head.contains("\"method\":\"server/discover\"") {
        json!({
            "resultType": "complete",
            "supportedVersions": ["2026-07-28"],
            "capabilities": {"resources": {"subscribe": true, "listChanged": true}},
            "_meta": {"io.modelcontextprotocol/serverInfo": {"name": "eventful-fixture", "version": "1.0"}},
            "ttlMs": 0,
            "cacheScope": "private"
        })
    } else {
        json!({
            "protocolVersion": "2026-07-28",
            "capabilities": {"resources": {"subscribe": true, "listChanged": true}},
            "serverInfo": {"name": "eventful-fixture", "version": "1.0"}
        })
    };
    let body = json!({"jsonrpc": "2.0", "id": id, "result": result}).to_string();
    let response = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nMcp-Session-Id: {SESSION_ID}\r\nContent-Length: {}\r\n\r\n{}",
        body.len(),
        body
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

/// SSE stream carrying the subscription lifecycle for one `subscriptions/
/// listen` request: first the acknowledgment notification (with the
/// originating request id in `_meta`), then repeating list-changed
/// notifications on the same subscription.
fn serve_event_stream(stream: &mut std::net::TcpStream, subscription_id: u64) {
    let headers =
        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\n\r\n";
    if stream
        .write_all(headers.as_bytes())
        .and_then(|_| stream.flush())
        .is_err()
    {
        return;
    }
    let ack = json!({
        "jsonrpc": "2.0",
        "method": "notifications/subscriptions/acknowledged",
        "params": {
            "_meta": {"io.modelcontextprotocol/subscriptionId": subscription_id},
            "notifications": {"resourcesListChanged": true}
        }
    });
    let event = json!({
        "jsonrpc": "2.0",
        "method": "notifications/resources/list_changed",
        "params": {
            "_meta": {"io.modelcontextprotocol/subscriptionId": subscription_id}
        }
    });
    if stream
        .write_all(format!("event: message\ndata: {ack}\n\n").as_bytes())
        .and_then(|_| stream.flush())
        .is_err()
    {
        return;
    }
    for _ in 0..100 {
        if stream
            .write_all(format!("event: message\ndata: {event}\n\n").as_bytes())
            .and_then(|_| stream.flush())
            .is_err()
        {
            break;
        }
        thread::sleep(Duration::from_millis(100));
    }
}

#[tokio::test]
async fn session_receives_resource_notifications_after_handshake() {
    let url = EventfulServer::start();

    let session = match McpSession::connect(url, Vec::new()).await {
        Ok(session) => session,
        Err(error) => panic!("connection must succeed against plain fixture: {error}"),
    };

    // Subscribe BEFORE the event stream is opened: the 2026-07-28 lifecycle
    // does not open a GET stream on its own, so the watcher below drives it.
    let mut events = session.resource_events();
    session.watch_resource_list().await;

    match tokio::time::timeout(Duration::from_secs(5), events.recv()).await {
        Ok(Ok(mcp_core::ResourceEvent::ListChanged)) => {}
        Ok(Ok(_)) => panic!("expected a ListChanged event on the session channel"),
        Ok(Err(_)) => panic!("session event channel closed without a notification"),
        Err(_) => panic!("timed out waiting for a resource notification on the session channel"),
    }
}
