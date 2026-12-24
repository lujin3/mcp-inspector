use super::{call_count, mcp_fixture};
use agent_runtime::{AgentBuilder, CallStatus, Conversation, StreamUpdate};
use mcp_core::McpSession;
use rig_agent::prelude::*;
use rig_core::providers::{anthropic, openai};
use serde_json::{Value, json};
use std::{num::NonZeroUsize, sync::Arc};
use wiremock::{
    Mock, MockServer, Request, ResponseTemplate,
    matchers::{header, method},
};

const KEY: &str = "stream-test-secret";
const ID: &str = "call_31";
#[derive(Clone, Copy)]
enum Wire {
    OpenAi,
    Anthropic,
}
impl Wire {
    fn builder(self, url: String) -> AgentBuilder {
        match self {
            Self::OpenAi => openai::Client::builder()
                .api_key(KEY)
                .base_url(url)
                .build()
                .unwrap()
                .completions_api()
                .agent("stream-fixture"),
            Self::Anthropic => anthropic::Client::builder()
                .api_key(KEY)
                .base_url(url)
                .build()
                .unwrap()
                .agent("stream-fixture")
                .max_tokens(128),
        }
    }
    fn sse(self, tool: Option<&str>) -> String {
        match self {
            Self::OpenAi => {
                let mut frames = String::new();
                let mut chunk = |delta: Value, reason: Option<&str>| {
                    let data = json!({"id":"r","object":"chat.completion.chunk","model":"stream-fixture","created":1,"choices":[{"index":0,"delta":delta,"finish_reason":reason}]});
                    frames.push_str(&format!("data: {data}\n\n"));
                };
                chunk(json!({"role":"assistant"}), None);
                if let Some(name) = tool {
                    chunk(
                        json!({"tool_calls":[{"index":0,"type":"function","id":ID,"function":{"name":name,"arguments":"{\"index\":"}}]}),
                        None,
                    );
                    chunk(
                        json!({"tool_calls":[{"index":0,"function":{"arguments":"7}"}}]}),
                        None,
                    );
                } else {
                    for part in ["one", " two"] {
                        chunk(json!({"content":part}), None);
                    }
                }
                chunk(
                    json!({}),
                    Some(if tool.is_some() { "tool_calls" } else { "stop" }),
                );
                frames.push_str("data: [DONE]\n\n");
                frames
            }
            Self::Anthropic => {
                let mut frames = String::new();
                let mut event = |v: Value| {
                    frames.push_str(&format!(
                        "event: {}\ndata: {v}\n\n",
                        v["type"].as_str().unwrap()
                    ))
                };
                event(
                    json!({"type":"message_start","message":{"type":"message","id":"m","role":"assistant","content":[],"model":"stream-fixture","usage":{"input_tokens":4,"output_tokens":0}}}),
                );
                let block = match tool {
                    Some(name) => json!({"type":"tool_use","id":ID,"name":name,"input":{}}),
                    None => json!({"type":"text","text":""}),
                };
                event(json!({"type":"content_block_start","index":0,"content_block":block}));
                let deltas = if tool.is_some() {
                    ["{\"index\":", "7}"]
                        .map(|part| json!({"type":"input_json_delta","partial_json":part}))
                } else {
                    ["one", " two"].map(|part| json!({"type":"text_delta","text":part}))
                };
                for delta in deltas {
                    event(json!({"type":"content_block_delta","index":0,"delta":delta}));
                }
                event(json!({"type":"content_block_stop","index":0}));
                event(
                    json!({"type":"message_delta","delta":{"stop_reason":if tool.is_some() {"tool_use"} else {"end_turn"},"stop_sequence":null},"usage":{"output_tokens":4}}),
                );
                event(json!({"type":"message_stop"}));
                frames
            }
        }
    }
}

async fn model(wire: Wire, denied: bool) -> MockServer {
    let model = MockServer::start().await;
    let auth = match wire {
        Wire::OpenAi => header("authorization", format!("Bearer {KEY}")),
        Wire::Anthropic => header("x-api-key", KEY),
    };
    Mock::given(method("POST")).and(auth).respond_with(move |r:&Request|{
        let v:Value=r.body_json().unwrap();
        assert_eq!(v["stream"],true);
        assert_eq!(v["model"],"stream-fixture");
        if denied {
            return ResponseTemplate::new(401).set_body_json(json!({"type":"error","error":{"type":"authentication_error","message":format!("private-response-marker: {KEY}")}}));
        }
        let tool=if v["messages"].as_array().unwrap().len()==1 {
            let def=&v["tools"][0];
            Some(match wire {Wire::OpenAi=>&def["function"]["name"], Wire::Anthropic=>&def["name"]}.as_str().unwrap())
        }else{None};
        ResponseTemplate::new(200).set_body_raw(wire.sse(tool),"text/event-stream")
    }).expect(if denied {1}else{3}).mount(&model).await;
    model
}

async fn check_roundtrip(wire: Wire) {
    let mcp = mcp_fixture(false).await;
    let session = Arc::new(McpSession::connect(mcp.uri(), vec![]).await.unwrap());
    let model = model(wire, false).await;
    let mut chat = Conversation::new(
        wire.builder(model.uri()),
        session,
        NonZeroUsize::new(3).unwrap(),
    )
    .await
    .unwrap();
    let mut generations = Vec::new();
    for prompt in ["find seven", "repeat please"] {
        let mut parts = Vec::new();
        let mut completed = false;
        let mut generation = None;
        let result = chat
            .send_stream(prompt, |event| {
                assert_eq!(
                    *generation.get_or_insert(event.generation),
                    event.generation
                );
                match event.update {
                    StreamUpdate::Text(text) if !text.is_empty() => parts.push(text),
                    StreamUpdate::Calls(records) => {
                        for record in records {
                            if record.status == CallStatus::Succeeded {
                                assert_eq!(record.call_id, ID);
                                assert_eq!(record.tool, "lookup");
                                assert_eq!(record.arguments, json!({"index":7}));
                                assert!(record.result.unwrap().to_string().contains("result-7"));
                                completed = true;
                            }
                        }
                    }
                    _ => {}
                }
            })
            .await
            .unwrap();
        assert_eq!(parts, ["one", " two"]);
        assert_eq!(result, "one two");
        assert_eq!(completed, prompt == "find seven");
        generations.push(generation.unwrap());
    }
    assert_ne!(generations[0], generations[1]);
    assert_eq!(call_count(&mcp).await, 1);
    let requests = model.received_requests().await.unwrap();
    for (i, r) in requests.iter().enumerate().skip(1) {
        let v: Value = r.body_json().unwrap();
        let msgs = v["messages"].as_array().unwrap();
        assert_eq!(msgs.len(), if i == 1 { 3 } else { 5 });
        assert!(msgs[0]["content"].to_string().contains("find seven"));
        assert_eq!(msgs[1]["role"], "assistant");
        match wire {
            Wire::OpenAi => {
                assert_eq!(msgs[1]["tool_calls"][0]["id"], ID);
                assert_eq!(msgs[2]["role"], "tool");
                assert_eq!(msgs[2]["tool_call_id"], ID);
            }
            Wire::Anthropic => {
                assert!(
                    msgs[1]["content"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|b| b["type"] == "tool_use" && b["id"] == ID)
                );
                assert_eq!(msgs[2]["role"], "user");
                assert_eq!(msgs[2]["content"][0]["type"], "tool_result");
                assert_eq!(msgs[2]["content"][0]["tool_use_id"], ID);
            }
        }
        assert!(msgs[2]["content"].to_string().contains("result-7"));
        if i == 2 {
            assert_eq!(msgs[3]["role"], "assistant");
            assert!(msgs[3]["content"].to_string().contains("one two"));
            assert_eq!(msgs[4]["role"], "user");
            assert!(msgs[4]["content"].to_string().contains("repeat please"));
        }
    }
}

#[tokio::test]
async fn openai_sse_tool_and_history() {
    check_roundtrip(Wire::OpenAi).await
}
#[tokio::test]
async fn anthropic_sse_tool_and_history() {
    check_roundtrip(Wire::Anthropic).await
}
#[tokio::test]
async fn authentication_errors_do_not_echo_credentials_or_response_bodies() {
    for wire in [Wire::OpenAi, Wire::Anthropic] {
        let model = model(wire, true).await;
        let mut chat = Conversation::from_sessions(
            wire.builder(model.uri()),
            vec![],
            NonZeroUsize::new(1).unwrap(),
        )
        .await
        .unwrap();
        let mut text = String::new();
        let error = chat
            .send_stream("private-prompt-marker", |event| {
                if let StreamUpdate::Text(part) = event.update {
                    text.push_str(&part)
                }
            })
            .await
            .unwrap_err();
        assert_eq!(error.to_string(), "authentication_failed");
        let report = format!("{error} {error:?} {text}");
        for secret in [KEY, "private-response-marker", "private-prompt-marker"] {
            assert!(
                !report.contains(secret),
                "stream failure leaked a private value"
            );
        }
    }
}
