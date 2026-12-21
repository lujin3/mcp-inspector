//! Loopback redirect receiver for desktop authorization (task 2.2).
//!
//! The listener binds a fixed `127.0.0.1` port before the system browser opens.
//! A busy port is an error, so the redirect URI registered with the server is
//! never replaced silently. Only the first request on the callback path counts.

use std::time::Duration;

use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::timeout,
};

const MAX_REQUEST_HEAD_BYTES: usize = 8 * 1024;
const REQUEST_READ_TIMEOUT: Duration = Duration::from_secs(5);

const SUCCESS_PAGE: &str = "<!doctype html><meta charset=\"utf-8\"><title>Authorization complete</title>\
<p>Authorization finished. You can close this window and return to MCP Inspector.</p>";
const DENIED_PAGE: &str = "<!doctype html><meta charset=\"utf-8\"><title>Authorization stopped</title>\
<p>Authorization was not completed. Return to MCP Inspector to try again.</p>";
const NOT_FOUND_PAGE: &str = "<!doctype html><meta charset=\"utf-8\"><title>Not found</title>";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LoopbackError {
    /// The configured port is already bound. The redirect URI is not changed.
    PortInUse,
    /// The port is zero or the callback path is not an absolute path.
    InvalidConfig,
    /// No callback arrived before the deadline.
    Timeout,
    /// The authorization server returned an `error` parameter instead of a code.
    Denied,
    /// The listener failed while accepting or reading a request.
    Io,
}

pub struct LoopbackCallback {
    listener: TcpListener,
    origin: String,
    path: String,
}

impl LoopbackCallback {
    /// Binds `127.0.0.1:port`. Port zero is rejected because the registered redirect URI must be fixed.
    pub async fn bind(port: u16, path: &str) -> Result<Self, LoopbackError> {
        if port == 0 || !path.starts_with('/') || path.contains(['?', '#']) {
            return Err(LoopbackError::InvalidConfig);
        }
        let listener = TcpListener::bind(("127.0.0.1", port))
            .await
            .map_err(|err| {
                if err.kind() == std::io::ErrorKind::AddrInUse {
                    LoopbackError::PortInUse
                } else {
                    LoopbackError::Io
                }
            })?;
        Ok(Self {
            listener,
            origin: format!("http://127.0.0.1:{port}"),
            path: path.to_string(),
        })
    }

    /// The redirect URI to register with the authorization server and pass to the authorization request.
    pub fn redirect_uri(&self) -> String {
        format!("{}{}", self.origin, self.path)
    }

    /// Waits for the first callback request and returns its full URL, including the query string.
    /// The URL carries `code` and `state`, so callers must not log it.
    pub async fn wait_for_redirect(self, deadline: Duration) -> Result<String, LoopbackError> {
        timeout(deadline, self.accept_redirect())
            .await
            .map_err(|_| LoopbackError::Timeout)?
    }

    async fn accept_redirect(&self) -> Result<String, LoopbackError> {
        loop {
            let (mut stream, _) = self
                .listener
                .accept()
                .await
                .map_err(|_| LoopbackError::Io)?;
            let Some(target) = read_request_target(&mut stream).await else {
                respond(&mut stream, "404 Not Found", NOT_FOUND_PAGE).await;
                continue;
            };
            let (path, _) = target.split_once('?').unwrap_or((target.as_str(), ""));
            if path != self.path {
                respond(&mut stream, "404 Not Found", NOT_FOUND_PAGE).await;
                continue;
            }

            let url = format!("{}{}", self.origin, target);
            let denied = url::Url::parse(&url)
                .map(|parsed| parsed.query_pairs().any(|(key, _)| key == "error"))
                .unwrap_or(true);
            if denied {
                respond(&mut stream, "200 OK", DENIED_PAGE).await;
                return Err(LoopbackError::Denied);
            }
            respond(&mut stream, "200 OK", SUCCESS_PAGE).await;
            return Ok(url);
        }
    }
}

/// Reads the request line of a GET request. Returns `None` for other methods, oversized heads, or stalled clients.
async fn read_request_target(stream: &mut TcpStream) -> Option<String> {
    let head = timeout(REQUEST_READ_TIMEOUT, async {
        let mut head = Vec::new();
        let mut chunk = [0_u8; 1024];
        loop {
            let read = stream.read(&mut chunk).await.ok()?;
            if read == 0 {
                return None;
            }
            head.extend_from_slice(&chunk[..read]);
            if head.windows(4).any(|window| window == b"\r\n\r\n") {
                return Some(head);
            }
            if head.len() > MAX_REQUEST_HEAD_BYTES {
                return None;
            }
        }
    })
    .await
    .ok()??;

    let text = std::str::from_utf8(&head).ok()?;
    let mut parts = text.lines().next()?.split_whitespace();
    if parts.next()? != "GET" {
        return None;
    }
    parts.next().map(str::to_string)
}

async fn respond(stream: &mut TcpStream, status: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::{TcpListener, TcpStream},
    };

    use super::{LoopbackCallback, LoopbackError};

    /// Reserves an ephemeral port and releases it so the test can bind a fixed callback port.
    async fn free_port() -> u16 {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        listener.local_addr().unwrap().port()
    }

    async fn send_raw(port: u16, request: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut response = Vec::new();
        stream.read_to_end(&mut response).await.unwrap();
        String::from_utf8(response).unwrap()
    }

    #[tokio::test]
    async fn returns_the_callback_url_and_shows_a_page_that_does_not_echo_the_query() {
        let port = free_port().await;
        let callback = LoopbackCallback::bind(port, "/oauth/callback")
            .await
            .unwrap();
        assert_eq!(
            callback.redirect_uri(),
            format!("http://127.0.0.1:{port}/oauth/callback")
        );
        let redirect = tokio::spawn(callback.wait_for_redirect(Duration::from_secs(5)));

        let response = send_raw(
            port,
            "GET /oauth/callback?code=secret-code&state=secret-state HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        )
        .await;

        assert!(response.starts_with("HTTP/1.1 200 OK"));
        assert!(response.contains("Authorization finished"));
        assert!(!response.contains("secret-code") && !response.contains("secret-state"));
        assert_eq!(
            redirect.await.unwrap().unwrap(),
            format!("http://127.0.0.1:{port}/oauth/callback?code=secret-code&state=secret-state")
        );
    }

    #[tokio::test]
    async fn reports_denial_when_the_redirect_carries_an_error_parameter() {
        let port = free_port().await;
        let callback = LoopbackCallback::bind(port, "/oauth/callback")
            .await
            .unwrap();
        let redirect = tokio::spawn(callback.wait_for_redirect(Duration::from_secs(5)));

        let response = send_raw(
            port,
            "GET /oauth/callback?error=access_denied&error_description=user+said+no HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        )
        .await;

        assert!(response.contains("Authorization was not completed"));
        assert!(!response.contains("user+said+no"));
        assert_eq!(redirect.await.unwrap().unwrap_err(), LoopbackError::Denied);
    }

    #[tokio::test]
    async fn ignores_other_paths_and_methods_until_the_callback_arrives() {
        let port = free_port().await;
        let callback = LoopbackCallback::bind(port, "/oauth/callback")
            .await
            .unwrap();
        let redirect = tokio::spawn(callback.wait_for_redirect(Duration::from_secs(5)));

        assert!(
            send_raw(port, "GET /other HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
                .await
                .starts_with("HTTP/1.1 404")
        );
        assert!(
            send_raw(port, "POST /oauth/callback?code=x HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 0\r\n\r\n")
                .await
                .starts_with("HTTP/1.1 404")
        );
        let response = send_raw(
            port,
            "GET /oauth/callback?code=y&state=s HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        )
        .await;
        assert!(response.starts_with("HTTP/1.1 200"));

        let url = redirect.await.unwrap().unwrap();
        assert!(url.ends_with("/oauth/callback?code=y&state=s"));
    }

    #[tokio::test]
    async fn rejects_port_zero_and_paths_that_cannot_form_a_fixed_redirect_uri() {
        assert_eq!(
            LoopbackCallback::bind(0, "/oauth/callback")
                .await
                .err()
                .unwrap(),
            LoopbackError::InvalidConfig
        );
        assert_eq!(
            LoopbackCallback::bind(6274, "oauth/callback")
                .await
                .err()
                .unwrap(),
            LoopbackError::InvalidConfig
        );
        assert_eq!(
            LoopbackCallback::bind(6274, "/oauth/callback?x")
                .await
                .err()
                .unwrap(),
            LoopbackError::InvalidConfig
        );
    }

    #[tokio::test]
    async fn reports_a_busy_port_instead_of_switching_to_another_redirect_uri() {
        let port = free_port().await;
        let first = LoopbackCallback::bind(port, "/oauth/callback")
            .await
            .unwrap();

        assert_eq!(
            LoopbackCallback::bind(port, "/oauth/callback")
                .await
                .err()
                .unwrap(),
            LoopbackError::PortInUse
        );
        assert_eq!(
            first.redirect_uri(),
            format!("http://127.0.0.1:{port}/oauth/callback")
        );
    }

    #[tokio::test]
    async fn times_out_when_no_callback_arrives_before_the_deadline() {
        let port = free_port().await;
        let callback = LoopbackCallback::bind(port, "/oauth/callback")
            .await
            .unwrap();

        assert_eq!(
            callback
                .wait_for_redirect(Duration::from_millis(50))
                .await
                .err()
                .unwrap(),
            LoopbackError::Timeout
        );
    }
}
