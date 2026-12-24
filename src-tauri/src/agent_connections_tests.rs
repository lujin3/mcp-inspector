use super::*;
use serde_json::{Value, json};
use wiremock::{Mock, MockServer, Request, ResponseTemplate, matchers::method};

pub(crate) async fn server(label: &'static str) -> MockServer {
    let s = MockServer::start().await;
    Mock::given(method("POST")).respond_with(move |r:&Request|{
        let v:Value=r.body_json().unwrap();
        let result=match v["method"].as_str().unwrap(){
            "server/discover"=>json!({"resultType":"complete","supportedVersions":["2026-07-28"],"capabilities":{"tools":{}},"ttlMs":0,"cacheScope":"private"}),
            "tools/list"=>json!({"tools":[{"name":label,"inputSchema":{"type":"object"}}]}),
            _=>return ResponseTemplate::new(400)
        };
        ResponseTemplate::new(200).set_body_json(json!({"jsonrpc":"2.0","id":v["id"],"result":result}))
    }).mount(&s).await;
    s
}

#[tokio::test]
async fn switching_manual_a_to_c_preserves_chat_a_and_b() {
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::new(dir.path().into());
    let (a, b, c) = (server("a").await, server("b").await, server("c").await);
    let manual = Arc::new(McpSession::connect(a.uri(), vec![]).await.unwrap());
    *state.session.lock().await = Some(manual.clone());
    for (id, server) in [("a", &a), ("b", &b)] {
        state
            .connect_agent("chat", id, &server.uri(), vec![], false)
            .await
            .unwrap();
    }
    let chat_a = state.agent_session("chat", "a").await.unwrap();
    assert!(!Arc::ptr_eq(&chat_a, &manual));
    assert!(state.agent_session("another", "a").await.is_none());
    state.clear_manual_for_switch().await.unwrap();
    *state.session.lock().await = Some(Arc::new(
        McpSession::connect(c.uri(), vec![]).await.unwrap(),
    ));
    assert!(manual.list_tools().await.is_err());
    for id in ["a", "b"] {
        let live = state.agent_session("chat", id).await.unwrap();
        assert_eq!(live.list_tools().await.unwrap()[0].name, id);
    }
    assert!(Arc::ptr_eq(
        &chat_a,
        &state.agent_session("chat", "a").await.unwrap()
    ));
    assert_eq!(
        state
            .session
            .lock()
            .await
            .as_ref()
            .unwrap()
            .list_tools()
            .await
            .unwrap()[0]
            .name,
        "c"
    );
}

#[tokio::test]
async fn agent_oauth_never_falls_back_to_anonymous_handshake() {
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::new(dir.path().into());
    let a = server("a").await;
    assert!(
        state
            .connect_agent("chat", "a", &a.uri(), vec![], true)
            .await
            .is_err()
    );
    assert!(state.agent_session("chat", "a").await.is_none());
    // OAuth metadata discovery is expected; no MCP JSON-RPC handshake is allowed.
    assert!(
        a.received_requests()
            .await
            .unwrap()
            .iter()
            .all(|r| r.method.as_str() == "GET")
    );
}

#[tokio::test]
async fn agent_restores_resource_bound_grant_and_sends_bearer_only_to_a() {
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::new(dir.path().into());
    let a = server("a").await;
    let b = server("b").await;
    let resource = normalize_resource(&a.uri()).unwrap();
    let issuer = a.uri();
    let metadata = json!({"issuer":issuer,"authorization_endpoint":format!("{issuer}/authorize"),"token_endpoint":format!("{issuer}/token"),"response_types_supported":["code"],"code_challenge_methods_supported":["S256"]});
    let protected = json!({"resource":resource,"authorization_servers":[issuer]});
    Mock::given(method("GET"))
        .respond_with(move |r: &Request| {
            let payload = if r.url.path().contains("oauth-protected-resource") {
                &protected
            } else {
                &metadata
            };
            ResponseTemplate::new(200).set_body_json(payload)
        })
        .mount(&a)
        .await;
    state.oauth_persistence.save("a",&json!({"resource":resource,"credentials":{"client_id":"fixture","token_response":{"access_token":"fixture-access","token_type":"Bearer"}}}).to_string()).unwrap();
    state
        .connect_agent("chat", "a", &a.uri(), vec![], true)
        .await
        .unwrap();
    let live = state.agent_session("chat", "a").await.unwrap();
    assert_eq!(live.list_tools().await.unwrap()[0].name, "a");
    let requests = a.received_requests().await.unwrap();
    let calls: Vec<_> = requests
        .iter()
        .filter(|r| r.method.as_str() == "POST")
        .collect();
    assert!(calls.len() >= 2);
    assert!(calls.iter().all(|r| {
        r.headers
            .get("authorization")
            .is_some_and(|h| h == "Bearer fixture-access")
    }));
    assert!(
        state
            .connect_agent("other", "a", &b.uri(), vec![], true)
            .await
            .is_err()
    );
    assert!(b.received_requests().await.unwrap().is_empty());
}

#[tokio::test]
async fn paged_bindings_never_move_to_another_server_or_generation() {
    use rig_agent::prelude::*;
    use rig_core::providers::openai;
    use std::sync::Mutex;
    let state = AppState::new(tempfile::tempdir().unwrap().path().into());
    let a = server("a").await;
    let b = server("b").await;
    let replacement = server("replacement").await;
    for s in [&a, &b, &replacement] {
        Mock::given(method("POST")).and(|r:&Request|r.body_json::<Value>().is_ok_and(|v|v["method"]=="tools/list" || v["method"]=="tools/call")).respond_with(|r:&Request|{
            let v:Value=r.body_json().unwrap();
            let result=if v["method"]=="tools/call" {assert_eq!(v["params"]["name"],"lookup");json!({"content":[{"type":"text","text":"ok"}]})}
            else if v["params"]["cursor"]=="p2"{json!({"tools":[{"name":"lookup","inputSchema":{"type":"object"}}]})}
            else {json!({"tools":[{"name":"first","inputSchema":{"type":"object"}}],"nextCursor":"p2"})};
            ResponseTemplate::new(200).set_body_json(json!({"jsonrpc":"2.0","id":v["id"],"result":result}))
        }).with_priority(1).mount(s).await;
    }
    for (id, s) in [("alpha", &a), ("beta", &b)] {
        state
            .connect_agent("chat", id, &s.uri(), vec![], false)
            .await
            .unwrap();
    }
    let model = MockServer::start().await;
    let saved = Mutex::new(None::<String>);
    Mock::given(method("POST")).respond_with(move |r:&Request|{
        let v:Value=r.body_json().unwrap();
        let messages=v["messages"].as_array().unwrap();
        let last=messages.last().unwrap();
        let (msg,reason)=if last["role"]=="tool"{(json!({"role":"assistant","content":"done"}),"stop")}else{
            let tools=v["tools"].as_array().unwrap();
            assert_eq!(tools.len(),4);
            let names:std::collections::HashSet<_>=tools.iter().map(|t|t["function"]["name"].as_str().unwrap()).collect();
            assert_eq!(names.len(),4);
            let prompt=last["content"].to_string();
            let alias=if prompt.contains("old-alias"){saved.lock().unwrap().clone().unwrap()}else{
                let id=if prompt.contains("beta"){"beta"}else{"alpha"};
                let t=tools.iter().find(|t|{let d=t["function"]["description"].as_str().unwrap();d.contains(id)&&d.contains("lookup")}).unwrap();
                let n=t["function"]["name"].as_str().unwrap().to_string();
                if prompt.contains("remember"){*saved.lock().unwrap()=Some(n.clone());} n
            };
            (json!({"role":"assistant","content":null,"tool_calls":[{"id":"id","type":"function","function":{"name":alias,"arguments":"{}"}}]}),"tool_calls")
        };
        ResponseTemplate::new(200).set_body_json(json!({"id":"r","object":"chat.completion","created":1,"model":"fixture","choices":[{"index":0,"message":msg,"finish_reason":reason}],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}))
    }).mount(&model).await;
    let builder = || {
        openai::Client::builder()
            .api_key("fixture")
            .base_url(model.uri())
            .build()
            .unwrap()
            .completions_api()
            .agent("fixture")
    };
    let mut old = state
        .agent_conversation("chat", builder(), 2.try_into().unwrap())
        .await
        .unwrap();
    old.send("remember alpha").await.unwrap();
    old.send("beta").await.unwrap();
    state.invalidate_agent_config("alpha").await.unwrap();
    old.send("deleted alpha").await.unwrap();
    state
        .connect_agent("chat", "alpha", &replacement.uri(), vec![], false)
        .await
        .unwrap();
    old.send("reconnected alpha").await.unwrap();
    let mut new = state
        .agent_conversation("chat", builder(), 2.try_into().unwrap())
        .await
        .unwrap();
    new.send("old-alias").await.unwrap();
    new.send("new alpha").await.unwrap();
    let old_alpha = &old.control().records(1)[0];
    let new_alpha = &new.control().records(2)[0];
    assert_eq!(old_alpha.server_config_id.as_deref(), Some("alpha"));
    assert_eq!(new_alpha.server_config_id, old_alpha.server_config_id);
    assert_ne!(new_alpha.session_generation, old_alpha.session_generation);
    assert_ne!(new_alpha.binding, old_alpha.binding);
    for (s, n) in [(&a, 1), (&b, 1), (&replacement, 1)] {
        let rs = s.received_requests().await.unwrap();
        assert_eq!(
            rs.iter()
                .filter(|r| r
                    .body_json::<Value>()
                    .is_ok_and(|v| v["method"] == "tools/call"))
                .count(),
            n
        );
    }
    for id in [3, 4] {
        assert!(
            old.control().records(id)[0]
                .result
                .as_ref()
                .unwrap()
                .to_string()
                .contains("stale_binding")
        );
    }
    assert!(
        new.control().records(1)[0]
            .result
            .as_ref()
            .unwrap()
            .to_string()
            .contains("unknown_binding")
    );
}

#[tokio::test]
async fn agent_declines_server_input_on_originating_connection_without_ui() {
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::new(dir.path().into());
    let a = server("a").await;
    let b = server("b").await;
    Mock::given(method("POST")).and(|r:&Request|r.body_json::<Value>().is_ok_and(|v|v["method"]=="tools/call")).respond_with(|r:&Request|{
        let v:Value=r.body_json().unwrap();
        let result=if v["params"]["requestState"]=="resume" {
            assert_eq!(v["params"]["inputResponses"]["input-1"]["action"],"decline");
            json!({"content":[{"type":"text","text":"continued"}]})
        } else {
            json!({"resultType":"input_required","requestState":"resume","inputRequests":{"input-1":{"method":"elicitation/create","params":{"message":"private prompt","requestedSchema":{"type":"object","properties":{}}}}}})
        };
        ResponseTemplate::new(200).set_body_json(json!({"jsonrpc":"2.0","id":v["id"],"result":result}))
    }).with_priority(1).mount(&a).await;
    for (id, s) in [("a", &a), ("b", &b)] {
        state
            .connect_agent("chat", id, &s.uri(), vec![], false)
            .await
            .unwrap();
    }
    let origin = state.agent_session("chat", "a").await.unwrap();
    let mut ui = origin.server_request_events();
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(2),
        origin.call_agent_tool("lookup".into(), Default::default()),
    )
    .await
    .expect("Agent waited for user input")
    .unwrap();
    assert_eq!(result["content"][0]["text"], "continued");
    let records = origin.rejected_server_requests();
    assert_eq!(records.len(), 1);
    assert_eq!(records[0].request_id, "input-1");
    assert_eq!(records[0].method, "elicitation/create");
    assert_eq!(records[0].reason, "unsupported_on_agent_connection");
    assert!(
        state
            .agent_session("chat", "b")
            .await
            .unwrap()
            .rejected_server_requests()
            .is_empty()
    );
    assert!(matches!(
        ui.try_recv(),
        Err(tokio::sync::broadcast::error::TryRecvError::Empty)
    ));
    assert!(
        b.received_requests()
            .await
            .unwrap()
            .iter()
            .all(|r| r.body_json::<Value>().unwrap()["method"] == "server/discover")
    );
}

#[tokio::test]
async fn agent_fails_unsupported_roots_and_sampling_without_waiting_or_replay() {
    use mcp_core::AgentCallFailure;
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::new(dir.path().into());
    let a = server("a").await;
    Mock::given(method("POST")).and(|r:&Request|r.body_json::<Value>().is_ok_and(|v|v["method"]=="tools/call")).respond_with(|r:&Request|{
        let v:Value=r.body_json().unwrap();
        let method=v["params"]["name"].as_str().unwrap();
        let params=if method=="roots/list"{json!({})}else{json!({"messages":[],"maxTokens":16})};
        ResponseTemplate::new(200).set_body_json(json!({"jsonrpc":"2.0","id":v["id"],"result":{
            "resultType":"input_required","inputRequests":{"input":{"method":method,"params":params}}
        }}))
    }).with_priority(1).mount(&a).await;
    state
        .connect_agent("chat", "a", &a.uri(), vec![], false)
        .await
        .unwrap();
    let s = state.agent_session("chat", "a").await.unwrap();
    for method in ["roots/list", "sampling/createMessage"] {
        let result = tokio::time::timeout(
            std::time::Duration::from_secs(2),
            s.call_agent_tool(method.into(), Default::default()),
        )
        .await
        .unwrap();
        assert!(
            matches!(
                result,
                Err(AgentCallFailure::ProtocolError { code: -32601, .. })
            ),
            "{result:?}"
        );
        assert_eq!(s.rejected_server_requests().last().unwrap().method, method);
    }
    assert_eq!(
        a.received_requests()
            .await
            .unwrap()
            .iter()
            .filter(|r| r
                .body_json::<Value>()
                .is_ok_and(|v| v["method"] == "tools/call"))
            .count(),
        2
    );
}

#[tokio::test]
async fn pending_callback_blocks_next_oauth_connection_but_not_plain_connections() {
    use std::time::Duration;
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::new(dir.path().into());
    let (oauth, plain) = (server("a").await, server("b").await);
    let callback = state.oauth_lane.clone().lock_owned().await;
    let uri = oauth.uri();
    let mut waiting = Box::pin(state.connect_agent("chat", "a", &uri, vec![], true));
    assert!(
        tokio::time::timeout(Duration::from_millis(50), &mut waiting)
            .await
            .is_err()
    );
    assert!(oauth.received_requests().await.unwrap().is_empty());
    state
        .connect_agent("chat", "b", &plain.uri(), vec![], false)
        .await
        .unwrap();
    drop(callback);
    assert!(
        tokio::time::timeout(Duration::from_secs(3), waiting)
            .await
            .unwrap()
            .is_err()
    );
    assert!(!oauth.received_requests().await.unwrap().is_empty());
}

#[tokio::test]
async fn exit_stops_runs_closes_all_sessions_and_joins_oauth() {
    use rig_agent::prelude::*;
    use rig_core::providers::openai;
    use std::time::Duration;
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::new(dir.path().into());
    let a = server("a").await;
    let b = server("b").await;
    let manual = Arc::new(McpSession::connect(a.uri(), vec![]).await.unwrap());
    *state.session.lock().await = Some(manual.clone());
    *state.active_session_id.lock().await = Some("manual".into());
    for (id, s) in [("a", &a), ("b", &b)] {
        state
            .connect_agent("chat", id, &s.uri(), vec![], false)
            .await
            .unwrap();
    }
    let held = state.agent_session("chat", "a").await.unwrap();
    let model = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(500).set_delay(Duration::from_secs(10)))
        .mount(&model)
        .await;
    let builder = openai::Client::builder()
        .api_key("fixture")
        .base_url(model.uri())
        .build()
        .unwrap()
        .completions_api()
        .agent("fixture");
    let mut chat = state
        .agent_conversation("chat", builder, 2.try_into().unwrap())
        .await
        .unwrap();
    let (prepare, prepared) = tokio::sync::oneshot::channel();
    state
        .oauth_preparations
        .lock()
        .await
        .insert("a".into(), prepare);
    let (done, terminated) = tokio::sync::oneshot::channel::<()>();
    state.oauth_transactions.lock().await.insert(
        "tx".into(),
        OAuthTransactionState {
            binding: OAuthTransactionBinding::new(
                "a",
                a.uri(),
                None,
                "http://localhost/",
                OAUTH_TRANSACTION_TTL,
            ),
            exchanging: Default::default(),
            launch_url: None,
            status: "waiting".into(),
            error: None,
            task: Some(tokio::spawn(async move {
                let _done = done;
                std::future::pending().await
            })),
        },
    );
    let (worker_done, worker_joined) = tokio::sync::oneshot::channel();
    let closing = manual.closing();
    state.lifecycle.workers.spawn(async move {
        closing.cancelled().await;
        let _ = worker_done.send(());
    });
    let mut running = Box::pin(chat.send("pending"));
    tokio::select! {r=&mut running=>panic!("premature: {r:?}"),ready=tokio::time::timeout(Duration::from_secs(2),async{while model.received_requests().await.unwrap().is_empty(){tokio::task::yield_now().await;}})=>ready.expect("model request was not dispatched")}
    tokio::time::timeout(Duration::from_secs(2), state.shutdown())
        .await
        .unwrap()
        .unwrap();
    assert!(running.await.is_err());
    assert!(chat.send("after exit").await.is_err());
    assert_eq!(model.received_requests().await.unwrap().len(), 1);
    assert!(held.list_tools().await.is_err() && manual.list_tools().await.is_err());
    assert!(state.session.lock().await.is_none() && state.active_session_id.lock().await.is_none());
    for id in ["a", "b"] {
        assert!(state.agent_session("chat", id).await.is_none());
    }
    assert!(
        state
            .connect_agent("chat", "c", &a.uri(), vec![], false)
            .await
            .is_err()
    );
    worker_joined.await.unwrap();
    prepared.await.unwrap();
    assert!(terminated.await.is_err());
    assert!(state.oauth_transactions.lock().await.is_empty());
    state.shutdown().await.unwrap();
}

#[tokio::test]
async fn exit_while_connection_waits_for_oauth_lane_does_not_start_handshake() {
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::new(dir.path().into());
    let origin = server("queued").await;
    let lane = state.oauth_lane.lock().await;
    let uri = origin.uri();
    let mut connecting = Box::pin(state.connect_agent("chat", "queued", &uri, vec![], true));
    tokio::select! {biased; r=&mut connecting=>panic!("unexpected connection: {r:?}"),_=std::future::ready(())=>{}}
    let (closed, rejected) = tokio::time::timeout(std::time::Duration::from_secs(2), async {
        tokio::join!(state.shutdown(), connecting)
    })
    .await
    .unwrap();
    closed.unwrap();
    assert!(rejected.is_err());
    drop(lane);
    assert!(state.agent_session("chat", "queued").await.is_none());
    assert!(origin.received_requests().await.unwrap().is_empty());
}
