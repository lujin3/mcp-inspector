use super::*;
use serde_json::json;
use wiremock::{
    Mock, MockServer, ResponseTemplate,
    matchers::{body_partial_json, header, method, path},
};

#[tokio::test]
async fn models_preserve_prefix_and_empty_is_valid() {
    for (data, expected) in [
        (json!([]), vec![]),
        (json!([{"id":"b"},{"id":"a"},{"id":"b"}]), vec!["b", "a"]),
    ] {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/gateway/v1/models"))
            .and(header("x-api-key", "secret"))
            .and(header("anthropic-version", "2023-06-01"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"data":data})))
            .expect(1)
            .mount(&server)
            .await;
        assert_eq!(
            discover(
                &format!("{}/gateway/v1", server.uri()),
                "secret",
                Some(Provider::Anthropic)
            )
            .await
            .unwrap(),
            expected
        );
    }
}

#[tokio::test]
async fn missing_chat_route_can_fall_back_to_responses() {
    let server = MockServer::start().await;
    Mock::given(path("/v1/chat/completions"))
        .and(method("POST"))
        .and(header("authorization", "Bearer secret"))
        .and(body_partial_json(json!({"model":"chosen","stream":false})))
        .respond_with(ResponseTemplate::new(405))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(path("/v1/responses")).and(body_partial_json(json!({"model":"chosen","stream":false})))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"OK"}]}]}))).expect(1).mount(&server).await;
    assert!(matches!(
        test(&format!("{}/v1", server.uri()), "secret", None, "chosen").await,
        Ok(Provider::Responses)
    ));
}

#[tokio::test]
async fn errors_do_not_leak_or_retry() {
    for status in [400, 401, 403, 404, 429, 500, 307] {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(
                ResponseTemplate::new(status)
                    .insert_header("Location", "/leaked")
                    .set_body_json(json!({"error":{"code":"model_not_found","message":"secret"}})),
            )
            .expect(1)
            .mount(&server)
            .await;
        let err = test(&format!("{}/v1", server.uri()), "secret", None, "chosen")
            .await
            .unwrap_err();
        assert!(!err.contains("secret"));
        assert_eq!(server.received_requests().await.unwrap().len(), 1);
    }
}

#[tokio::test]
async fn pinned_protocol_does_not_fall_back() {
    let server = MockServer::start().await;
    Mock::given(path("/v1/messages"))
        .and(header("x-api-key", "secret"))
        .and(body_partial_json(json!({"model":"chosen","stream":false})))
        .respond_with(ResponseTemplate::new(405))
        .expect(1)
        .mount(&server)
        .await;
    assert!(
        test(
            &format!("{}/v1/messages", server.uri()),
            "secret",
            None,
            "chosen"
        )
        .await
        .is_err()
    );
    assert_eq!(server.received_requests().await.unwrap().len(), 1);
}

#[tokio::test]
async fn redirected_discovery_never_contacts_destination() {
    let origin = MockServer::start().await;
    let destination = MockServer::start().await;
    Mock::given(path("/v1/models"))
        .respond_with(ResponseTemplate::new(302).insert_header("Location", destination.uri()))
        .expect(1)
        .mount(&origin)
        .await;
    assert!(
        discover(&format!("{}/v1", origin.uri()), "secret", None)
            .await
            .is_err()
    );
    assert!(destination.received_requests().await.unwrap().is_empty());
}

#[tokio::test]
async fn http_success_without_a_reply_is_not_a_protocol_match() {
    let origin = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"data":[{"id":"secret"}]})))
        .expect(1)
        .mount(&origin)
        .await;
    let error = test(&format!("{}/v1", origin.uri()), "secret", None, "chosen")
        .await
        .unwrap_err();
    assert!(!error.contains("secret"));
}
