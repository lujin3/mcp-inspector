use agent_runtime::Conversation;
use mcp_core::McpSession;
use rig_agent::{completion::PromptError, prelude::*};
use rig_core::providers::openai;
use serde_json::{Value, json};
use std::{num::NonZeroUsize, sync::Arc};
use wiremock::{Mock, MockServer, Request, ResponseTemplate, matchers::method};

async fn fixture(budget: usize, tool_rounds: usize) -> (Conversation, MockServer, MockServer) {
    configured_fixture(budget, tool_rounds, None, None, false).await
}

async fn configured_fixture(
    budget: usize,
    tool_rounds: usize,
    requested_name: Option<&'static str>,
    arguments: Option<Value>,
    close: bool,
) -> (Conversation, MockServer, MockServer) {
    delayed_fixture(
        budget,
        tool_rounds,
        requested_name,
        arguments,
        close,
        false,
        false,
    )
    .await
}

async fn delayed_fixture(
    budget: usize,
    tool_rounds: usize,
    requested_name: Option<&'static str>,
    arguments: Option<Value>,
    close: bool,
    slow_model: bool,
    slow_tool: bool,
) -> (Conversation, MockServer, MockServer) {
    let server = mcp_fixture(slow_tool).await;
    let model = MockServer::start().await;
    Mock::given(method("POST")).respond_with(move |r: &Request| {
        let v: Value = r.body_json().unwrap();
        let turns = v["messages"].as_array().unwrap().iter().filter(|m| m["role"]=="tool").count();
        let function = &v["tools"][0]["function"];
        assert_eq!(function["parameters"]["required"],json!(["index"]));
        let (message, reason) = if turns==0 && v["messages"].to_string().contains("mixed batch") {
            let calls=[("bad",-2),("good",7)].map(|(id,index)|json!({"id":id,"type":"function","function":{"name":function["name"],"arguments":json!({"index":index}).to_string()}}));
            (json!({"role":"assistant","content":null,"tool_calls":calls}),"tool_calls")
        } else if turns < tool_rounds && !v["messages"].to_string().contains("fresh") {
            (json!({"role":"assistant","content":null,"tool_calls":[{"id":format!("call-{turns}"),"type":"function","function":{"name":requested_name.unwrap_or_else(||function["name"].as_str().unwrap()),"arguments":arguments.clone().unwrap_or_else(||json!({"index":turns})).to_string()}}]}),"tool_calls")
        } else {
            (json!({"role":"assistant","content":"answer"}),"stop")
        };
        ResponseTemplate::new(200).set_delay(if slow_model && reason=="tool_calls" {DELAY} else {Duration::ZERO}).set_body_json(json!({"id":"r","object":"chat.completion","created":1,"model":"fixture","choices":[{"index":0,"message":message,"finish_reason":reason}],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}))
    }).mount(&model).await;
    let builder = openai::Client::builder()
        .api_key("fixture")
        .base_url(model.uri())
        .build()
        .unwrap()
        .completions_api()
        .agent("fixture");
    let session = Arc::new(McpSession::connect(server.uri(), vec![]).await.unwrap());
    let chat = Conversation::new(builder, session.clone(), NonZeroUsize::new(budget).unwrap())
        .await
        .unwrap();
    if close {
        session.close().await.unwrap();
    }
    (chat, server, model)
}

async fn call_count(server: &MockServer) -> usize {
    server
        .received_requests()
        .await
        .unwrap()
        .iter()
        .filter(|r| r.body_json::<Value>().unwrap()["method"] == "tools/call")
        .count()
}

#[tokio::test]
async fn direct_followup_keeps_history_without_calling_tools() {
    let (mut chat, server, model) = fixture(3, 0).await;
    assert_eq!(chat.send("first").await.unwrap(), "answer");
    assert_eq!(chat.send("second").await.unwrap(), "answer");
    assert_eq!(chat.send("third").await.unwrap(), "answer");
    let requests = model.received_requests().await.unwrap();
    assert_eq!(requests.len(), 3);
    let body: Value = requests[2].body_json().unwrap();
    let history = body["messages"].as_array().unwrap();
    assert_eq!(history.len(), 5);
    for (m, (role, text)) in history.iter().zip([
        ("user", "first"),
        ("assistant", "answer"),
        ("user", "second"),
        ("assistant", "answer"),
        ("user", "third"),
    ]) {
        assert_eq!(m["role"], role);
        assert!(m["content"].to_string().contains(text));
    }
    assert_eq!(call_count(&server).await, 0);
}

#[tokio::test]
async fn sequential_tool_results_keep_their_ids() {
    let (mut chat, server, model) = fixture(3, 2).await;
    assert_eq!(chat.send("search").await.unwrap(), "answer");
    let requests = model.received_requests().await.unwrap();
    assert_eq!(requests.len(), 3);
    let history: Value = requests[2].body_json().unwrap();
    let results: Vec<_> = history["messages"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|m| m["role"] == "tool")
        .collect();
    assert_eq!(results.len(), 2);
    for (index, result) in results.iter().enumerate() {
        assert_eq!(result["tool_call_id"], format!("call-{index}"));
        assert!(
            result["content"]
                .to_string()
                .contains(&format!("result-{index}"))
        );
    }
    assert_eq!(call_count(&server).await, 2);
}

#[tokio::test]
async fn continued_tool_requests_stop_at_budget() {
    let (mut chat, _server, model) = fixture(2, 10).await;
    assert!(matches!(
        chat.send("search").await,
        Err(PromptError::MaxTurnsError { max_turns: 2, .. })
    ));
    assert_eq!(model.received_requests().await.unwrap().len(), 2);
}

async fn assert_rejected(name: Option<&'static str>, args: Value, close: bool, code: &str) {
    let (mut chat, server, model) = configured_fixture(2, 1, name, Some(args), close).await;
    let reply = chat.send("lookup").await;
    assert_eq!(call_count(&server).await, 0);
    assert_eq!(reply.unwrap(), "answer");
    let requests = model.received_requests().await.unwrap();
    assert_eq!(requests.len(), 2);
    let request: Value = requests[1].body_json().unwrap();
    let result = request["messages"].as_array().unwrap().last().unwrap();
    assert_eq!(result["role"], "tool");
    assert_eq!(result["tool_call_id"], "call-0");
    assert!(result["content"].to_string().contains(code), "{result}");
}

#[tokio::test]
async fn original_name_is_not_a_runtime_binding() {
    assert_rejected(Some("lookup"), json!({"index":0}), false, "unknown_binding").await;
}
#[tokio::test]
async fn closed_session_binding_is_rejected() {
    assert_rejected(None, json!({"index":0}), true, "stale_binding").await;
}
#[tokio::test]
async fn forged_route_is_rejected_even_for_open_schema() {
    let other = MockServer::start().await;
    assert_rejected(
        None,
        json!({"index":0,"serverUrl":other.uri()}),
        false,
        "invalid_route",
    )
    .await;
    assert!(other.received_requests().await.unwrap().is_empty());
}
#[tokio::test]
async fn invalid_tool_arguments_do_not_reach_server() {
    for args in [json!({}), json!({"index":"0"})] {
        assert_rejected(None, args, false, "invalid_arguments").await;
    }
}

use std::time::Duration;
const DELAY: Duration = Duration::from_millis(400);

async fn check_stop(in_tool: bool) {
    let (mut chat, server, model) =
        delayed_fixture(4, 2, None, None, false, !in_tool, in_tool).await;
    let control = chat.control();
    let mut old = Box::pin(chat.send("old"));
    let id = tokio::select! {
        r=&mut old => panic!("old run finished prematurely: {r:?}"),
        id=tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                if if in_tool {call_count(&server).await==1} else {!model.received_requests().await.unwrap().is_empty()} {break control.active().unwrap();}
                tokio::task::yield_now().await;
            }
        }) => id.unwrap(),
    };
    assert!(control.stop(id));
    assert!(matches!(
        old.await,
        Err(PromptError::PromptCancelled { .. })
    ));
    let mut fresh = Box::pin(chat.send("fresh"));
    // Poll once to start the replacement generation; an old stop must not touch it.
    tokio::select! {biased;
        result=&mut fresh=>panic!("unexpected immediate model reply: {result:?}"),
        _=std::future::ready(())=>{}
    }
    assert_ne!(control.active().unwrap(), id);
    assert!(!control.stop(id));
    assert_eq!(fresh.await.unwrap(), "answer");
    tokio::time::sleep(DELAY).await;
    let req = model.received_requests().await.unwrap();
    assert_eq!(req.len(), 2);
    assert!(
        !req[1].body_json::<Value>().unwrap()["messages"]
            .to_string()
            .contains("old")
    );
    assert_eq!(call_count(&server).await, usize::from(in_tool));
    let records = control.records(id);
    if in_tool {
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].call_id, "call-0");
        assert_eq!(records[0].tool, "lookup");
        assert_eq!(records[0].arguments, json!({"index":0}));
        assert_eq!(records[0].status, agent_runtime::CallStatus::OutcomeUnknown);
    } else {
        assert!(records.is_empty());
    }
}
#[tokio::test]
async fn stop_pending_model_before_late_tool_proposal() {
    check_stop(false).await
}
#[tokio::test]
async fn stop_dispatched_tool_without_replay_or_followup() {
    check_stop(true).await
}

#[tokio::test]
async fn tool_failure_contract_matches_model_and_inspection_record() {
    use agent_runtime::CallStatus;
    for (index, close, kind, status) in [
        (-1, false, "protocol_error", CallStatus::Failed),
        (-2, false, "tool_error", CallStatus::Failed),
        (-3, false, "outcome_unknown", CallStatus::OutcomeUnknown),
        (0, true, "connection_failed", CallStatus::Failed),
    ] {
        let (mut chat, server, model) =
            configured_fixture(2, 1, None, Some(json!({"index":index})), close).await;
        assert_eq!(chat.send("lookup").await.unwrap(), "answer");
        let records = chat.control().records(1);
        assert_eq!(records.len(), 1);
        let record = &records[0];
        assert_eq!(record.status, status);
        let failure = record.result.as_ref().unwrap();
        assert_eq!(failure["kind"], kind);
        if index == -1 {
            assert_eq!(failure["code"], -32602);
            assert_eq!(failure["message"], "invalid item");
        }
        if index == -2 {
            assert_eq!(failure["content"][0]["text"], "item unavailable");
        }
        let requests = model.received_requests().await.unwrap();
        assert_eq!(requests.len(), 2);
        let body: Value = requests[1].body_json().unwrap();
        let tool = body["messages"].as_array().unwrap().last().unwrap();
        assert_eq!(tool["tool_call_id"], record.call_id);
        assert_eq!(
            serde_json::from_str::<Value>(tool["content"].as_str().unwrap()).unwrap(),
            *failure
        );
        assert_eq!(call_count(&server).await, usize::from(!close));
    }
}

#[tokio::test]
async fn mixed_batch_keeps_failure_and_success_separate() {
    let (mut chat, server, model) = fixture(2, 1).await;
    assert_eq!(chat.send("mixed batch").await.unwrap(), "answer");
    let records = serde_json::to_value(chat.control().records(1)).unwrap();
    let records = records.as_array().unwrap();
    assert_eq!(records.len(), 2);
    let requests = model.received_requests().await.unwrap();
    assert_eq!(requests.len(), 2);
    let request: Value = requests[1].body_json().unwrap();
    for (id, status, marker) in [
        ("bad", "failed", "item unavailable"),
        ("good", "succeeded", "result-7"),
    ] {
        let record = records.iter().find(|v| v["callId"] == id).unwrap();
        assert_eq!(record["status"], status);
        assert!(record["result"].to_string().contains(marker));
        let msg = request["messages"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| m["tool_call_id"] == id)
            .unwrap();
        assert!(msg["content"].to_string().contains(marker));
    }
    assert_eq!(call_count(&server).await, 2);
}

async fn mcp_fixture(slow_tool: bool) -> MockServer {
    let server = MockServer::start().await;
    Mock::given(method("POST")).respond_with(move |r: &Request| {
        let v: Value = r.body_json().unwrap();
        let result = match v["method"].as_str().unwrap() {
            "server/discover" => json!({"resultType":"complete","supportedVersions":["2026-07-28"],"capabilities":{"tools":{}},"ttlMs":0,"cacheScope":"private"}),
            "tools/list" => json!({"tools":[{"name":"lookup","description":"test lookup","inputSchema":{"type":"object","properties":{"index":{"type":"integer"}},"required":["index"]}}]}),
            "tools/call" => {
                assert_eq!(v["params"]["name"], "lookup");
                match v["params"]["arguments"]["index"].as_i64() {
                    Some(-1)=>return ResponseTemplate::new(200).set_body_json(json!({"jsonrpc":"2.0","id":v["id"],"error":{"code":-32602,"message":"invalid item"}})),
                    Some(-2)=>return ResponseTemplate::new(200).set_body_json(json!({"jsonrpc":"2.0","id":v["id"],"result":{"isError":true,"content":[{"type":"text","text":"item unavailable"}]}})),
                    Some(-3)=>return ResponseTemplate::new(200).set_body_raw("{","application/json"),
                    _=>{}
                }
                json!({"content":[{"type":"text","text":format!("result-{}",v["params"]["arguments"]["index"])}]})
            }
            _ => return ResponseTemplate::new(400),
        };
        ResponseTemplate::new(200).set_delay(if slow_tool && v["method"]=="tools/call" { DELAY } else {Duration::ZERO}).set_body_json(json!({"jsonrpc":"2.0","id":v["id"],"result":result}))
    }).mount(&server).await;
    server
}

#[path = "protocol/stream.rs"]
mod stream;
