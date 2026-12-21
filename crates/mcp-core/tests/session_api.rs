use mcp_core::{McpSession, PromptView, ResourceView, ToolView, build_http_client_with_headers};

#[test]
fn exposes_protocol_session_api_without_tauri() {
    let _ = std::any::TypeId::of::<McpSession>();
    let _ = std::any::TypeId::of::<ToolView>();
    let _ = std::any::TypeId::of::<ResourceView>();
    let _ = std::any::TypeId::of::<PromptView>();
}

#[test]
fn accepts_manual_headers_for_http1_client_configuration() {
    let client = build_http_client_with_headers(&[
        (
            "Authorization".to_string(),
            "Bearer manual-token".to_string(),
        ),
        ("X-Request-Mode".to_string(), "compat".to_string()),
    ]);

    assert!(client.is_ok());
}

#[test]
fn rejects_empty_header_names_without_echoing_secret_values() {
    let error = build_http_client_with_headers(&[(String::new(), "secret-token".to_string())])
        .expect_err("empty header name must be rejected");

    assert!(error.contains("header name"));
    assert!(!error.contains("secret-token"));
}

#[test]
fn rejects_invalid_header_values_without_echoing_secret_values() {
    let error = build_http_client_with_headers(&[(
        "Authorization".to_string(),
        "secret-token\nforged".to_string(),
    )])
    .expect_err("invalid header value must be rejected");

    assert!(error.contains("invalid header value"));
    assert!(!error.contains("secret-token"));
}
