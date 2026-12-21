use mcp_core::{McpSession, inspector_client_config, select_negotiated_session};
use rmcp::model::ProtocolVersion;
use serde_json::json;

#[test]
fn selects_latest_version_from_server_discovery_response() {
    let response = json!({
        "resultType": "complete",
        "supportedVersions": ["2025-11-25", "2026-07-28"],
        "capabilities": {"tools": {}, "extensions": {"io.example/test": {}}},
        "_meta": {"io.modelcontextprotocol/serverInfo": {"name": "fixture-server", "version": "2.0"}},
        "ttlMs": 0,
        "cacheScope": "private"
    });

    let negotiated = select_negotiated_session(
        &response,
        &[ProtocolVersion::V_2025_11_25, ProtocolVersion::V_2026_07_28],
    )
    .expect("compatible discovery response");

    assert_eq!(negotiated.protocol_version, ProtocolVersion::V_2026_07_28);
    assert!(negotiated.capabilities.tools.is_some());
    let server_info = negotiated
        .server_info
        .as_ref()
        .expect("server info metadata");
    assert_eq!(server_info.name, "fixture-server");
    assert_eq!(server_info.version, "2.0");
    assert_eq!(negotiated.client_info.name, "mcp-inspector");
}

#[test]
fn selects_common_legacy_version_from_advertised_versions() {
    let response = json!({
        "resultType": "complete",
        "supportedVersions": ["2025-06-18", "2025-03-26"],
        "capabilities": {"resources": {"subscribe": true}},
        "_meta": {"io.modelcontextprotocol/serverInfo": {"name": "legacy-fixture", "version": "1.0"}},
        "ttlMs": 0,
        "cacheScope": "private"
    });

    let negotiated = select_negotiated_session(
        &response,
        &[ProtocolVersion::V_2025_06_18, ProtocolVersion::V_2026_07_28],
    )
    .expect("common legacy version");

    assert_eq!(negotiated.protocol_version, ProtocolVersion::V_2025_06_18);
    assert!(negotiated.protocol_version.has_initialize());
    assert!(negotiated.capabilities.resources.is_some());
}

#[test]
fn rejects_server_with_no_common_protocol_version() {
    let response = json!({
        "resultType": "complete",
        "supportedVersions": ["2024-11-05"],
        "capabilities": {},
        "_meta": {"io.modelcontextprotocol/serverInfo": {"name": "old-fixture", "version": "1.0"}},
        "ttlMs": 0,
        "cacheScope": "private"
    });
    let error = select_negotiated_session(
        &response,
        &[ProtocolVersion::V_2025_11_25, ProtocolVersion::V_2026_07_28],
    )
    .expect_err("no version overlap must fail");

    assert!(error.contains("compatible protocol version"));
}

#[test]
fn rejects_malformed_discovery_response_without_partial_session() {
    let error = select_negotiated_session(
        &json!({"capabilities": {}, "ttlMs": 0, "cacheScope": "private"}),
        &[ProtocolVersion::V_2026_07_28],
    )
    .expect_err("missing supportedVersions must fail");

    assert!(error.contains("invalid discovery response"));
}

#[test]
fn rejects_discovery_response_with_invalid_capabilities() {
    let error = select_negotiated_session(
        &json!({
            "resultType": "complete",
            "supportedVersions": ["2026-07-28"],
            "capabilities": {"tools": "not-an-object"},
            "_meta": {"io.modelcontextprotocol/serverInfo": {"name": "fixture", "version": "1.0"}},
            "ttlMs": 0,
            "cacheScope": "private"
        }),
        &[ProtocolVersion::V_2026_07_28],
    )
    .expect_err("invalid server capability payload must fail");

    assert!(error.contains("invalid discovery response"));
}

#[test]
fn advertises_only_form_and_url_elicitation_client_capabilities() {
    let config = inspector_client_config();

    assert_eq!(config.client_info.name, "mcp-inspector");
    assert!(!config.protocol_version.has_initialize());
    assert!(config.capabilities.roots.is_none());
    assert!(config.capabilities.sampling.is_none());
    let elicitation = config
        .capabilities
        .elicitation
        .as_ref()
        .expect("elicitation capability");
    assert!(elicitation.form.is_some());
    assert!(elicitation.url.is_some());
    let _ = std::any::TypeId::of::<McpSession>();
}
