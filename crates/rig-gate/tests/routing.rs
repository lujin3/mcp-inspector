use mcp_core::McpSession;
use rig_agent::{
    prelude::*,
    tool::{DynamicTool, ToolExecutionError, ToolOutput},
};
use rig_core::providers::{anthropic, openai};
use serde_json::{json, Value};
use std::sync::Arc;
use wiremock::{
    matchers::{header, method},
    Mock, MockServer, Request, ResponseTemplate,
};

async fn server(label: &'static str, fail: bool) -> MockServer {
    let s = MockServer::start().await;
    Mock::given(method("POST")).respond_with(move |r:&Request|{
        let v:Value=r.body_json().unwrap();
        let result=match v["method"].as_str().unwrap(){
            "server/discover"=>json!({"resultType":"complete","supportedVersions":["2026-07-28"],"capabilities":{"tools":{}},"ttlMs":0,"cacheScope":"private"}),
            "tools/list"=>json!({"tools":[{"name":"search","description":"Lookup","inputSchema":{"type":"object","properties":{"q":{"type":"string"}},"required":["q"]}}]}),
            "tools/call"=>json!({"content":[{"type":"text","text":if fail {format!("{label}-result: fixture lookup failed")} else {format!("{label}-result")}}],"isError":fail}),
            _=>return ResponseTemplate::new(400)
        };
        ResponseTemplate::new(200).set_body_json(json!({"jsonrpc":"2.0","id":v["id"],"result":result}))
    }).mount(&s).await;
    s
}
async fn gate(claude: bool, fail: bool, unauthorized: bool) {
    let a = server("a", false).await;
    let b = server("b", fail).await;
    let mut tools = vec![];
    for (i, s) in [&a, &b].into_iter().enumerate() {
        let session = Arc::new(McpSession::connect(s.uri(), vec![]).await.unwrap());
        for t in session.list_tools().await.unwrap() {
            let session = session.clone();
            let name = t.name;
            tools.push(DynamicTool::new(
                format!("s{i}_{name}"),
                "Lookup",
                t.input_schema.unwrap(),
                move |_, args| {
                    let s = session.clone();
                    let n = name.clone();
                    Box::pin(async move {
                        let v = s
                            .call_tool(n, args.as_object().cloned())
                            .await
                            .map_err(|_| ToolExecutionError::other("MCP failed"))?;
                        if v["isError"] == true {
                            return Err(ToolExecutionError::other(
                                v["content"][0]["text"].as_str().unwrap_or("tool failed"),
                            ));
                        }
                        Ok(ToolOutput::json(v))
                    })
                },
            ));
        }
    }
    let m = MockServer::start().await;
    let (h, key) = if claude {
        ("x-api-key", "gate-key-not-message-content")
    } else {
        ("authorization", "Bearer gate-key-not-message-content")
    };
    Mock::given(method("POST")).and(header(h,key)).respond_with(move |r:&Request|{
        let v:Value=r.body_json().unwrap();assert_eq!(v["model"],"gate-model");
        if unauthorized {return ResponseTemplate::new(401).set_body_json(json!({"error":{"type":"authentication_error","message":"fixture unauthorized"}}));}
        let final_turn=v["messages"].as_array().unwrap().len()>1 && v["messages"].to_string().contains("a-result");
        let names=["s0_search","s1_search"];
        let result=if claude{
            let content=if final_turn{json!([{"type":"text","text":"done"}])}else{json!(names.map(|n|json!({"type":"tool_use","id":format!("id_{n}"),"name":n,"input":{"q":n}})))};
            json!({"type":"message","id":"msg","role":"assistant","model":"gate-model","content":content,"stop_reason":if final_turn{"end_turn"}else{"tool_use"},"usage":{"input_tokens":8,"output_tokens":5}})
        }else{
            let message=if final_turn{json!({"role":"assistant","content":"done"})}else{json!({"role":"assistant","content":null,"tool_calls":names.map(|n|json!({"type":"function","id":format!("id_{n}"),"function":{"name":n,"arguments":json!({"q":n}).to_string()}}))})};
            json!({"id":"response","object":"chat.completion","created":1,"model":"gate-model","choices":[{"index":0,"message":message,"finish_reason":if final_turn{"stop"}else{"tool_calls"}}],"usage":{"prompt_tokens":8,"completion_tokens":5,"total_tokens":13}})
        };
        ResponseTemplate::new(200).set_body_json(result)
    }).expect(if unauthorized{1}else{2}).mount(&m).await;
    let agent = if claude {
        anthropic::Client::builder()
            .api_key("gate-key-not-message-content")
            .base_url(m.uri())
            .build()
            .unwrap()
            .agent("gate-model")
            .max_tokens(256)
            .dynamic_tools(tools)
            .build()
    } else {
        openai::Client::builder()
            .api_key("gate-key-not-message-content")
            .base_url(m.uri())
            .build()
            .unwrap()
            .completions_api()
            .agent("gate-model")
            .max_tokens(256)
            .dynamic_tools(tools)
            .build()
    };
    let answer = agent.prompt("Compare both sources").max_turns(3).await;
    for request in m.received_requests().await.unwrap() {
        assert!(!request.body_json::<Value>().unwrap()["messages"]
            .to_string()
            .contains("gate-key-not-message-content"));
    }
    if unauthorized {
        let error = answer.unwrap_err().to_string();
        assert!(
            error.contains("401") || error.contains("unauthorized"),
            "{error}"
        );
        for s in [&a, &b] {
            assert!(!s.received_requests().await.unwrap().iter().any(|r| {
                r.body_json::<Value>()
                    .is_ok_and(|v| v["method"] == "tools/call")
            }));
        }
        return;
    }
    let answer = answer.unwrap();
    assert_eq!(answer, "done");
    let requests = m.received_requests().await.unwrap();
    let history = requests[1].body_json::<Value>().unwrap()["messages"].to_string();
    assert_eq!(history.contains("fixture lookup failed"), fail);
    for (i, s) in [&a, &b].into_iter().enumerate() {
        let calls: Vec<_> = s
            .received_requests()
            .await
            .unwrap()
            .iter()
            .filter_map(|r| r.body_json::<Value>().ok())
            .filter(|v| v["method"] == "tools/call")
            .collect();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0]["params"]["name"], "search");
        assert_eq!(calls[0]["params"]["arguments"]["q"], format!("s{i}_search"));
        assert!(history.contains(&format!("id_s{i}_search")));
        assert!(history.contains(["a-result", "b-result"][i]));
    }
}
#[tokio::test]
async fn openai_routes_to_both() {
    gate(false, false, false).await;
}
#[tokio::test]
async fn anthropic_routes_to_both() {
    gate(true, false, false).await;
}

#[tokio::test]
async fn tool_error_continues_on_both_protocols() {
    for claude in [true, false] {
        gate(claude, true, false).await;
    }
}
#[tokio::test]
async fn auth_error_never_dispatches() {
    for claude in [true, false] {
        gate(claude, false, true).await;
    }
}
