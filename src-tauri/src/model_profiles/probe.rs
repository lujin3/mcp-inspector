use super::{Provider, split_endpoint};
use reqwest::{Client, RequestBuilder, Response, StatusCode};
use serde_json::{Value, json};
use std::{collections::HashSet, time::Duration};

#[cfg(test)]
#[path = "probe/tests.rs"]
mod tests;

fn client() -> Result<Client, String> {
    Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| "无法初始化 HTTP 客户端".into())
}

fn network(err: reqwest::Error) -> String {
    if err.is_timeout() {
        "模型端点请求超时"
    } else {
        "模型端点请求失败"
    }
    .into()
}

fn status_error(status: StatusCode) -> String {
    format!("模型端点返回 HTTP {}", status.as_u16())
}

fn auth(mut request: RequestBuilder, key: &str, provider: Option<Provider>) -> RequestBuilder {
    // 未指定协议时 /models 是共享路径；一次请求携带两种认证，避免鉴权失败后重试。
    if !matches!(provider, Some(Provider::Anthropic)) {
        request = request.bearer_auth(key);
    }
    if matches!(provider, None | Some(Provider::Anthropic)) {
        request = request
            .header("x-api-key", key)
            .header("anthropic-version", "2023-06-01");
    }
    request
}

async fn body(mut response: Response, limit: usize) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(network)? {
        if chunk.len() > limit - bytes.len() {
            return Err("模型端点响应过大".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

async fn json_body(response: Response) -> Result<Value, String> {
    serde_json::from_slice(&body(response, 2 * 1024 * 1024).await?)
        .map_err(|_| "模型端点未返回有效 JSON".into())
}

pub(super) async fn discover(
    endpoint: &str,
    key: &str,
    protocol: Option<Provider>,
) -> Result<Vec<String>, String> {
    let (base, hint) = split_endpoint(endpoint).map_err(|_| "模型端点地址无效")?;
    let request = client()?.get(format!("{}/models", base.trim_end_matches('/')));
    let response = auth(request, key, protocol.or(hint))
        .send()
        .await
        .map_err(network)?;
    if !response.status().is_success() {
        return Err(status_error(response.status()));
    }
    let result = json_body(response).await?;
    let invalid = "模型端点返回的模型列表格式无效";
    let mut seen = HashSet::new();
    let mut ids = Vec::new();
    for entry in result["data"].as_array().ok_or(invalid)? {
        let id = entry["id"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or(invalid)?;
        if seen.insert(id) {
            ids.push(id.to_owned());
        }
    }
    Ok(ids)
}

fn payload(provider: Provider, model: &str) -> (&'static str, Value) {
    let prompt = "Reply only with OK.";
    let messages = json!([{"role":"user","content":prompt}]);
    match provider {
        Provider::OpenAi => (
            "chat/completions",
            json!({"model":model,"stream":false,"messages":messages,"max_completion_tokens":32}),
        ),
        Provider::Responses => (
            "responses",
            json!({"model":model,"stream":false,"input":prompt,"max_output_tokens":32,"store":false}),
        ),
        Provider::Anthropic => (
            "messages",
            json!({"model":model,"stream":false,"messages":messages,"max_tokens":32}),
        ),
    }
}

fn text_block(value: &Value, kind: &str) -> bool {
    value.as_array().is_some_and(|items| {
        items
            .iter()
            .any(|v| v["type"] == kind && v["text"].as_str().is_some_and(|s| !s.trim().is_empty()))
    })
}

fn has_reply(provider: Provider, value: &Value) -> bool {
    match provider {
        Provider::OpenAi => value
            .pointer("/choices/0/message/content")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty()),
        Provider::Anthropic => text_block(&value["content"], "text"),
        Provider::Responses => value["output"].as_array().is_some_and(|items| {
            items
                .iter()
                .any(|v| v["type"] == "message" && text_block(&v["content"], "output_text"))
        }),
    }
}

// A model_not_found response also uses 404. Never interpret arbitrary provider
// text, invalid parameters or an authentication failure as a missing route.
async fn unsupported(response: Response) -> Result<bool, String> {
    match response.status() {
        StatusCode::METHOD_NOT_ALLOWED | StatusCode::NOT_IMPLEMENTED => Ok(true),
        StatusCode::NOT_FOUND => {
            let bytes = body(response, 8192).await?;
            let value = serde_json::from_slice::<Value>(&bytes).unwrap_or(Value::Null);
            Ok(matches!(
                value.pointer("/error/code").and_then(Value::as_str),
                Some("endpoint_not_found" | "unsupported_endpoint" | "route_not_found")
            ) || matches!(
                std::str::from_utf8(&bytes).unwrap_or("").trim(),
                "Not Found" | "404 page not found"
            ) || bytes.is_empty())
        }
        _ => Ok(false),
    }
}

pub(super) async fn test(
    endpoint: &str,
    key: &str,
    protocol: Option<Provider>,
    model: &str,
) -> Result<Provider, String> {
    if model.trim().is_empty() {
        return Err("请选择模型".into());
    }
    let (base, hint) = split_endpoint(endpoint).map_err(|_| "模型端点地址无效")?;
    let fixed = protocol.or(hint);
    let candidates = match fixed.as_ref() {
        Some(p) => std::slice::from_ref(p),
        None => &[Provider::OpenAi, Provider::Responses, Provider::Anthropic][..],
    };
    let client = client()?;
    for (index, &provider) in candidates.iter().enumerate() {
        let (path, payload) = payload(provider, model);
        let request = client
            .post(format!("{}/{path}", base.trim_end_matches('/')))
            .header("content-type", "application/json")
            .body(payload.to_string());
        let response = auth(request, key, Some(provider))
            .send()
            .await
            .map_err(network)?;
        let status = response.status();
        if status.is_success() {
            if has_reply(provider, &json_body(response).await?) {
                return Ok(provider);
            }
            return Err("模型端点未返回有效的对话回复".into());
        }
        if index + 1 == candidates.len() || !unsupported(response).await? {
            return Err(status_error(status));
        }
    }
    Err("未找到支持的对话接口".into())
}
