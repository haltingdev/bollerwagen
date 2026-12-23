//! MCP server (Model Context Protocol) for AI assistants (docs/api.md). Transport "streamable HTTP" without state:
//! every JSON-RPC message comes by POST, the answer is JSON. The tools are the operations of the v1; `tools/list`
//! only shows what the person can really use with this key.

use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::header::ALLOW;
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use percent_encoding::utf8_percent_encode;
use serde::Serialize;
use serde_json::{Value, json};

use super::catalog::{CATALOG, Operation, by_name};
use super::run::{COMPONENT, Context, available, run};
use super::tokens;
use crate::{ApiError, AppState, organisation, settings};

fn error(id: &Value, code: i32, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

fn result(id: &Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn tool(op: &Operation) -> Value {
    let description = [Some(op.summary.as_str()), op.description.as_deref()].into_iter().flatten().collect::<Vec<_>>().join(". ");
    let m = op.method.as_str();
    json!({
        "name": op.name,
        "title": op.summary,
        "description": description,
        "inputSchema": op.schema,
        "annotations": {
            "readOnlyHint": m == "GET",
            "destructiveHint": m == "DELETE" || op.destructive,
            "idempotentHint": matches!(m, "GET" | "PUT" | "DELETE"),
            "openWorldHint": false,
        },
    })
}

/// Files also as an image or an embedded resource, so that assistants can read them directly
fn file_content(body: &Value) -> Option<Value> {
    let (data, kind) = (body["contentBase64"].as_str()?, body["contentType"].as_str()?);
    if kind.starts_with("image/") && kind != "image/heic" {
        return Some(json!({ "type": "image", "data": data, "mimeType": kind }));
    }
    let name = utf8_percent_encode(body["name"].as_str().unwrap_or("datei"), COMPONENT);
    Some(
        json!({ "type": "resource", "resource": { "uri": format!("kita://files/{}/{name}", body["id"]), "mimeType": kind, "blob": data } }),
    )
}

/// JSON with line breaks and an indent of one space, short for assistants
fn pretty(v: &Value) -> String {
    let mut out = Vec::new();
    let mut s = serde_json::Serializer::with_formatter(&mut out, serde_json::ser::PrettyFormatter::with_indent(b" "));
    if v.serialize(&mut s).is_err() {
        return v.to_string();
    }
    String::from_utf8(out).unwrap_or_default()
}

/// Any other method: this server has no stream and no sessions
pub async fn other(State(state): State<AppState>, method: Method, headers: HeaderMap) -> Response {
    let db = state.db().await;
    if let Err(res) = tokens::caller(&state, &db, &headers).await {
        return res;
    }
    let message = match method {
        Method::GET | Method::HEAD => "Dieser MCP-Server antwortet nur auf POST (zustandslos, ohne SSE-Strom)",
        Method::DELETE => "Keine Sitzungen",
        _ => return ApiError::not_found("Nicht gefunden").into_response(),
    };
    let mut res = ApiError::new(405, message).into_response();
    res.headers_mut().insert(ALLOW, HeaderValue::from_static("POST"));
    res
}

/// POST /api/mcp
pub async fn post(State(state): State<AppState>, headers: HeaderMap, body: Bytes) -> Response {
    let db = state.db().await;
    let caller = match tokens::caller(&state, &db, &headers).await {
        Ok(Some(c)) => c,
        Ok(None) => return tokens::missing(&state),
        Err(res) => return res,
    };
    let Ok(payload) = serde_json::from_slice::<Value>(&body) else {
        return (StatusCode::BAD_REQUEST, Json(error(&Value::Null, -32700, "Parse error"))).into_response();
    };
    let batch = payload.is_array();
    let messages = if let Value::Array(a) = payload { a } else { vec![payload] };
    // a batch counts as many calls as it has messages; the request itself is already counted
    if let Err(res) = caller.count(&state, messages.len().saturating_sub(1)) {
        return res;
    }
    let ctx = Context { state: &state, db: &db, user: &caller.user, read_only: caller.read_only, limited: caller.limited };
    let mut replies = Vec::new();
    for m in &messages {
        let method = m["method"].as_str().filter(|_| m["jsonrpc"] == "2.0");
        let Some(method) = method else {
            // answers of the client (without a method) are not needed
            if m.get("id").is_none() || m.get("method").is_some() {
                replies.push(error(&Value::Null, -32600, "Invalid Request"));
            }
            continue;
        };
        match handle(&ctx, method, &m["params"], &m["id"]).await {
            Ok(Some(r)) if m.get("id").is_some() => replies.push(r),
            Ok(_) => {}
            Err(e) => return e.into_response(),
        }
    }
    match (replies.is_empty(), batch) {
        (true, _) => StatusCode::ACCEPTED.into_response(),
        (false, true) => Json(Value::Array(replies)).into_response(),
        (false, false) => Json(replies.swap_remove(0)).into_response(),
    }
}

async fn handle(ctx: &Context<'_>, method: &str, params: &Value, id: &Value) -> Result<Option<Value>, ApiError> {
    Ok(Some(match method {
        "initialize" => {
            let versions = &CATALOG.mcp.versions;
            let version = versions.iter().find(|v| params["protocolVersion"] == **v).unwrap_or(&versions[0]);
            result(
                id,
                json!({
                    "protocolVersion": version,
                    "capabilities": { "tools": { "listChanged": false } },
                    "serverInfo": { "name": "Bollerwagen", "title": organisation::profile(ctx.db).await?["name"], "version": "1" },
                    "instructions": CATALOG.mcp.instructions,
                }),
            )
        }
        "ping" => result(id, json!({})),
        "tools/list" => {
            let off = settings::modules_off(ctx.db).await?;
            let tools: Vec<Value> =
                CATALOG.operations.iter().filter(|o| available(o, ctx.user, &off, ctx.read_only, ctx.limited)).map(tool).collect();
            result(id, json!({ "tools": tools }))
        }
        "tools/call" => call(ctx, params, id).await,
        m if m.starts_with("notifications/") => return Ok(None),
        m => error(id, -32601, &format!("Methode nicht unterstützt: {m}")),
    }))
}

async fn call(ctx: &Context<'_>, params: &Value, id: &Value) -> Value {
    let name = params["name"].as_str().unwrap_or("undefined");
    let Some(op) = by_name(name) else {
        return error(id, -32602, &format!("Unbekanntes Werkzeug: {name}"));
    };
    let empty = json!({});
    let args = params.get("arguments").filter(|a| !a.is_null()).unwrap_or(&empty);
    let mut body = match run(op, args, ctx).await {
        Ok(r) => r.body,
        Err(e) => {
            let text = format!("Fehler {}: {}", e.status(), e.message());
            return result(id, json!({ "isError": true, "content": [{ "type": "text", "text": text }] }));
        }
    };
    let file = file_content(&body);
    if let (Some(_), Some(m)) = (&file, body.as_object_mut()) {
        // not a second time as text: only what is known about the file
        m.shift_remove("contentBase64");
    }
    let content: Vec<Value> = std::iter::once(json!({ "type": "text", "text": pretty(&body) })).chain(file).collect();
    let mut out = json!({ "content": content });
    if body.is_object() {
        out["structuredContent"] = body;
    }
    result(id, out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_and_files() {
        assert_eq!(pretty(&json!({ "a": [1, { "b": [] }], "c": {} })), "{\n \"a\": [\n  1,\n  {\n   \"b\": []\n  }\n ],\n \"c\": {}\n}");
        let f = |kind: &str| file_content(&json!({ "id": 3, "name": "ä b.pdf", "contentType": kind, "contentBase64": "eA==" })).unwrap();
        assert_eq!(f("image/png"), json!({ "type": "image", "data": "eA==", "mimeType": "image/png" }));
        assert_eq!(f("application/pdf")["resource"]["uri"], "kita://files/3/%C3%A4%20b.pdf");
        assert_eq!(f("image/heic")["type"], "resource");
        assert_eq!(file_content(&json!({ "text": "x" })), None);
    }
}
