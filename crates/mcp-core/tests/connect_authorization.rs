//! Authorization-triggering behavior of the Streamable HTTP connect entry point.
//!
//! A 401 Bearer challenge during the initial handshake must surface as a
//! structured `AuthorizationRequired` signal (with the sanitized challenge
//! category) instead of the generic "protocol negotiation failed" string, so
//! the desktop layer can start the automatic OAuth flow.

use mcp_core::McpSession;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::thread;

/// Minimal one-shot loopback Streamable HTTP server: every POST gets a 401
/// with a Bearer challenge, no JSON-RPC is ever served.
struct ChallengeServer;

impl ChallengeServer {
    /// Returns (url, challenge) where every request is rejected.
    fn start(challenge: &'static str) -> String {
        Self::start_with_body(Some(challenge), "Unauthorized, key missing")
    }

    /// Returns (url, challenge-or-none) with a custom 401 body. Passing
    /// `None` for the challenge yields a bare 401 with no WWW-Authenticate
    /// header — the non-compliant shape some gateways send.
    fn start_with_body(challenge: Option<&'static str>, body: &'static str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").expect("loopback listener");
        let url = format!(
            "http://127.0.0.1:{}/mcp",
            listener.local_addr().expect("bound address").port()
        );
        thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = match stream {
                    Ok(stream) => stream,
                    Err(_) => continue,
                };
                let mut buffer = [0u8; 4096];
                let read = stream.read(&mut buffer).unwrap_or(0);
                let _head = String::from_utf8_lossy(&buffer[..read]);
                let challenge_header = challenge
                    .map(|value| format!("WWW-Authenticate: {value}\r\n"))
                    .unwrap_or_default();
                let response = format!(
                    "HTTP/1.1 401 Unauthorized\r\n{challenge_header}Content-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(response.as_bytes());
                let _ = stream.flush();
            }
        });
        url
    }
}

#[tokio::test]
async fn connect_reports_structured_authorization_required_for_401_challenge() {
    let url = ChallengeServer::start(
        "Bearer resource_metadata=\"https://as.example/.well-known/oauth-protected-resource\"",
    );

    let error = match McpSession::connect(url, Vec::new()).await {
        Err(error) => error,
        Ok(_) => panic!("401 challenge must fail the connection"),
    };

    let message = error.to_string();
    assert!(
        message.contains("authorization required"),
        "unexpected error: {message}"
    );
    // The raw challenge (issuers, URLs) is not echoed into the error string.
    assert!(!message.contains("as.example"));
}

#[tokio::test]
async fn connect_keeps_generic_failure_without_challenge() {
    // 401 without a Bearer challenge cannot drive OAuth; the connection must
    // stop with the generic stage marker, preserving the server's raw
    // response for diagnosis.
    let url = ChallengeServer::start("Basic realm=\"protected\"");

    let error = match McpSession::connect(url, Vec::new()).await {
        Err(error) => error,
        Ok(_) => panic!("401 without a challenge must fail the connection"),
    };

    let message = error.to_string();
    assert!(
        message.contains("protocol negotiation failed"),
        "unexpected error: {message}"
    );
    // The raw rmcp error detail is preserved for diagnosis.
    assert!(
        message.contains("Auth required"),
        "detail must be visible: {message}"
    );
}

#[tokio::test]
async fn connect_signals_missing_challenge_for_bare_401() {
    // Some gateways answer 401 with no WWW-Authenticate header at all. The
    // connection must surface a dedicated signal — not the generic
    // negotiation failure — so the desktop layer can attempt well-known
    // discovery fallback; the server's original error body is preserved for
    // diagnosis (explicit product decision to show raw server errors).
    let url = ChallengeServer::start_with_body(None, "Unauthorized, key missing");

    let error = match McpSession::connect(url, Vec::new()).await {
        Err(error) => error,
        Ok(_) => panic!("bare 401 must fail the connection"),
    };

    let message = error.to_string();
    assert!(
        message.contains(mcp_core::AUTHORIZATION_CHALLENGE_MISSING_ERROR),
        "unexpected error: {message}"
    );
    assert!(
        message.contains("HTTP 401"),
        "status must be visible: {message}"
    );
}
