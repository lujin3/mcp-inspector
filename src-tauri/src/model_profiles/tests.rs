use super::*;
use std::sync::{Arc, Mutex};
#[derive(Clone, Default)]
struct Fake(Arc<Mutex<HashMap<String, String>>>, bool);
impl Vault for Fake {
    fn put(&self, k: &str, v: &str) -> Result<(), VaultError> {
        if self.1 {
            return Err(VaultError::Unavailable);
        }
        self.0.lock().unwrap().insert(k.into(), v.into());
        Ok(())
    }
    fn read(&self, k: &str) -> Result<Option<String>, VaultError> {
        Ok(self.0.lock().unwrap().get(k).cloned())
    }
    fn remove(&self, k: &str) -> Result<(), VaultError> {
        if self.1 {
            return Err(VaultError::Unavailable);
        }
        self.0.lock().unwrap().remove(k);
        Ok(())
    }
}
fn spec(url: &str) -> ProfileInput {
    ProfileInput {
        name: "work".into(),
        model: "m".into(),
        provider: Provider::OpenAi,
        endpoint: url.into(),
    }
}
#[test]
fn full_paths_preserve_gateway_prefix() {
    for (suffix, provider) in [
        ("chat/completions", Provider::OpenAi),
        ("responses", Provider::Responses),
        ("messages", Provider::Anthropic),
    ] {
        let (base, inferred) =
            split_endpoint(&format!("https://gateway.example/custom/v1/{suffix}/")).unwrap();
        assert_eq!(base, "https://gateway.example/custom/v1");
        assert!(inferred == Some(provider));
    }
    assert_eq!(
        split_endpoint("https://gateway.example").unwrap().0,
        "https://gateway.example/v1"
    );
    assert!(split_endpoint("https://secret@gateway.example").is_err());
}
#[test]
fn rotation_deletion_and_restart_isolate_keys() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("profiles.json");
    let vault = Fake::default();
    let mut s = Store::new(path.clone(), Box::new(vault.clone()));
    let a = s
        .save(
            None,
            spec("https://a.example/v1"),
            Some("sentinel-A".into()),
        )
        .unwrap()
        .profile;
    let b = s
        .save(
            None,
            spec("https://b.example/v1"),
            Some("sentinel-B".into()),
        )
        .unwrap()
        .profile;
    let mut edited = spec("https://a.example/v1");
    edited.model = "other".into();
    s.save(Some(a.id.clone()), edited, None).unwrap();
    drop(s);
    let mut s = Store::new(path.clone(), Box::new(vault.clone()));
    assert_eq!(s.key(&a.id).unwrap().as_deref(), Some("sentinel-A"));
    assert_eq!(s.list().unwrap().len(), 2);
    s.save(Some(a.id.clone()), spec("https://c.example/v1"), None)
        .unwrap();
    assert!(s.key(&a.id).unwrap().is_none());
    assert_eq!(vault.0.lock().unwrap().len(), 1);
    assert_eq!(s.key(&b.id).unwrap().as_deref(), Some("sentinel-B"));
    s.delete(&b.id).unwrap();
    assert!(vault.0.lock().unwrap().is_empty());
    assert!(!std::fs::read_to_string(path).unwrap().contains("sentinel"));
}
#[test]
fn discovery_only_reuses_credentials_for_the_saved_endpoint() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::new(dir.path().join("profiles.json"), Box::new(Fake::default()));
    let endpoint = "https://gateway.example/tenant-A";
    let id = store
        .save(None, spec(endpoint), Some("old".into()))
        .unwrap()
        .profile
        .id;
    assert_eq!(store.probe_key(endpoint, Some(&id), None).unwrap(), "old");
    for changed in [
        "https://other.example/tenant-A",
        "https://gateway.example/tenant-B",
    ] {
        assert!(store.probe_key(changed, Some(&id), None).is_err());
        assert_eq!(
            store
                .probe_key(changed, Some(&id), Some("new".into()))
                .unwrap(),
            "new"
        );
    }
}
#[test]
fn failed_cleanup_keeps_old_slot_reachable_for_retry() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("profiles.json");
    let vault = Fake::default();
    let mut s = Store::new(path.clone(), Box::new(vault.clone()));
    let id = s
        .save(None, spec("https://a.example"), Some("sentinel-old".into()))
        .unwrap()
        .profile
        .id;
    s.vault = Box::new(Fake(vault.0.clone(), true));
    let saved = s
        .save(
            Some(id.clone()),
            spec("https://b.example"),
            Some("sentinel-new".into()),
        )
        .unwrap();
    assert!(saved.memory_only);
    assert_eq!(s.key(&id).unwrap().as_deref(), Some("sentinel-new"));
    drop(s);
    let mut s = Store::new(path, Box::new(vault.clone()));
    assert!(s.key(&id).unwrap().is_none());
    s.delete(&id).unwrap();
    assert!(vault.0.lock().unwrap().is_empty());
}

#[test]
fn unavailable_vault_keeps_key_only_for_this_process() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("profiles.json");
    let vault = Fake(Default::default(), true);
    let mut s = Store::new(path.clone(), Box::new(vault.clone()));
    let log = dir.path().join("test.log");
    let file = std::fs::File::create(&log).unwrap();
    let subscriber = tracing_subscriber::fmt()
        .with_max_level(tracing::Level::TRACE)
        .with_writer(move || file.try_clone().unwrap())
        .finish();
    let saved = tracing::subscriber::with_default(subscriber, || {
        tracing::info!("capture active");
        s.save(
            None,
            spec("https://a.example"),
            Some("sentinel-memory".into()),
        )
        .unwrap()
    });
    let diagnostics = std::fs::read_to_string(log).unwrap();
    assert!(diagnostics.contains("capture active"));
    assert!(!diagnostics.contains("sentinel-memory"));
    assert!(saved.memory_only);
    assert_eq!(
        s.key(&saved.profile.id).unwrap().as_deref(),
        Some("sentinel-memory")
    );
    assert!(!serde_json::to_string(&saved).unwrap().contains("sentinel"));
    assert!(!std::fs::read_to_string(&path).unwrap().contains("sentinel"));
    drop(s);
    let s = Store::new(path, Box::new(vault));
    assert!(s.key(&saved.profile.id).unwrap().is_none());
}

#[tokio::test]
async fn model_transport_selects_profile_and_refuses_redirects() {
    use wiremock::{
        Mock, MockServer, ResponseTemplate,
        matchers::{body_partial_json, header, method, path},
    };
    let dir = tempfile::tempdir().unwrap();
    let state = crate::AppState::new(dir.path().into());
    let target = MockServer::start().await;
    let mut profiles = Vec::new();
    *state.model_profiles.lock().unwrap() =
        Store::new(dir.path().join("test.json"), Box::new(Fake::default()));
    for (provider, model, key, route, auth, value) in [
        (
            Provider::OpenAi,
            "model-a",
            "key-a",
            "/v1/chat/completions",
            "authorization",
            "Bearer key-a",
        ),
        (
            Provider::Responses,
            "model-r",
            "key-r",
            "/v1/responses",
            "authorization",
            "Bearer key-r",
        ),
        (
            Provider::Anthropic,
            "model-b",
            "key-b",
            "/v1/messages",
            "x-api-key",
            "key-b",
        ),
    ] {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path(route))
            .and(header(auth, value))
            .and(body_partial_json(
                serde_json::json!({"model":model,"stream":true}),
            ))
            .respond_with(ResponseTemplate::new(307).insert_header("location", target.uri()))
            .expect(1)
            .mount(&server)
            .await;
        let mut profile = spec(&format!("{}/v1", server.uri()));
        profile.provider = provider;
        profile.model = model.into();
        let id = state
            .model_profiles
            .lock()
            .unwrap()
            .save(None, profile, Some(key.into()))
            .unwrap()
            .profile
            .id;
        profiles.push((id, server));
    }
    for (id, server) in profiles {
        let mut chat = state
            .agent_conversation_for_profile("chat", &id, 1.try_into().unwrap())
            .await
            .unwrap();
        let error = chat
            .send_stream("hello", |e| {
                assert!(matches!(e.update, agent_runtime::StreamUpdate::Started(0)))
            })
            .await
            .unwrap_err();
        assert_eq!(error, agent_runtime::StreamFailure::ModelConnectionFailed);
        server.verify().await;
    }
    assert!(target.received_requests().await.unwrap().is_empty());
    assert!(
        state
            .agent_conversation_for_profile("chat", "missing", 1.try_into().unwrap())
            .await
            .is_err()
    );
}

#[tokio::test]
async fn chat_ipc_streams_and_closes_only_its_own_sessions() {
    use wiremock::{Mock, MockServer, ResponseTemplate, matchers::method};
    let dir = tempfile::tempdir().unwrap();
    let state = crate::AppState::new(dir.path().into());
    let model = MockServer::start().await;
    let mut stream = String::new();
    for (delta, finish) in [
        (serde_json::json!({"content":"one"}), None),
        (serde_json::json!({"content":" two"}), None),
        (serde_json::json!({}), Some("stop")),
    ] {
        let frame = serde_json::json!({"id":"r","object":"chat.completion.chunk","model":"m","created":1,"choices":[{"index":0,"delta":delta,"finish_reason":finish}]});
        stream.push_str(&format!("data: {frame}\n\n"));
    }
    stream.push_str("data: [DONE]\n\n");
    Mock::given(method("POST"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_delay(std::time::Duration::from_millis(150))
                .set_body_raw(stream, "text/event-stream"),
        )
        .mount(&model)
        .await;
    let mut store = Store::new(dir.path().join("profiles.json"), Box::new(Fake::default()));
    let profile = store
        .save(None, spec(&model.uri()), Some("fixture".into()))
        .unwrap()
        .profile
        .id;
    *state.model_profiles.lock().unwrap() = store;
    let server = crate::agent_connections_tests::server("search").await;
    let payload = || {
        serde_json::from_value(
            serde_json::json!({"configId":"a","url":server.uri(),"headers":[],"oauth":false}),
        )
        .unwrap()
    };
    let manual = Arc::new(
        mcp_core::McpSession::connect(server.uri(), vec![])
            .await
            .unwrap(),
    );
    *state.session.lock().await = Some(manual.clone());
    assert!(
        state
            .start_chat(&profile, vec![payload(), payload()])
            .await
            .is_err()
    );
    let offline = serde_json::from_value(serde_json::json!({
        "configId":"offline","url":model.uri(),"headers":[],"oauth":false
    })).unwrap();
    let a = state.start_chat(&profile, vec![offline,payload()]).await.unwrap();
    let b = state.start_chat(&profile, vec![payload()]).await.unwrap();
    assert_ne!(a, b);
    let binding = state.agent_session(&a, "a").await.unwrap();
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut tx = Some(tx);
    let pending = state.send_chat(&a, "stop before answer", |e| {
        if let agent_runtime::StreamUpdate::Started(count) = e.update {
            assert!(count > 0);
            tx.take().unwrap().send(e.generation).unwrap();
        }
        Ok(())
    });
    let stop = async {
        let generation = rx.await.unwrap();
        assert!(!state.stop_chat(&b, generation).await);
        assert!(!state.stop_chat(&a, generation + 1).await);
        assert!(state.stop_chat(&a, generation).await);
        assert!(!state.stop_chat(&a, generation).await);
    };
    let (ended, ()) = tokio::join!(pending, stop);
    assert_eq!(ended.unwrap_err(), "stopped");
    let hidden = std::cell::Cell::new(false);
    let mut chunks = Vec::new();
    let answer = state
        .send_chat(&a, "hello", |e| {
            if matches!(e.update, agent_runtime::StreamUpdate::Started(_)) {
                assert!(crate::residency::hide_on_close("main", true, || {
                    hidden.set(true);
                    true
                }));
            }
            if let agent_runtime::StreamUpdate::Text(t) = e.update {
                assert!(hidden.get());
                assert!(!manual.closing().is_cancelled() && !binding.closing().is_cancelled());
                chunks.push(t);
            }
            Ok(())
        })
        .await
        .unwrap();
    assert_eq!(answer, "one two");
    assert_eq!(chunks, ["one", " two"]);
    state.close_chat(&a).await.unwrap();
    assert!(binding.closing().is_cancelled());
    assert!(state.agent_session(&a, "a").await.is_none());
    assert!(state.send_chat(&a, "late", |_| Ok(())).await.is_err());
    assert!(
        !state
            .agent_session(&b, "a")
            .await
            .unwrap()
            .closing()
            .is_cancelled()
    );
    assert!(!manual.closing().is_cancelled());
    state.close_chat(&b).await.unwrap();
    assert!(state.drain_agent_sessions().await.is_empty());
}
