//! OpenAPI 3.1 description of the public API, made from the catalogue

use serde_json::{Map, Value, json};

use super::catalog::{CATALOG, Operation};
use crate::permissions;
use crate::webhooks::EVENT_TYPES;

/// Schema of the input without the path parameters
fn without(schema: &Value, params: &[&str]) -> Value {
    let mut s = schema.clone();
    if let Some(p) = s["properties"].as_object_mut() {
        p.retain(|k, _| !params.contains(&k.as_str()));
    }
    if let Some(m) = s.as_object_mut() {
        let mut required = m.get("required").and_then(Value::as_array).cloned().unwrap_or_default();
        required.retain(|r| !params.iter().any(|p| r == p));
        if required.is_empty() {
            m.shift_remove("required");
        } else {
            m.insert("required".into(), Value::Array(required));
        }
    }
    s
}

fn operation(op: &Operation) -> Value {
    let names: Vec<&str> = op.params().collect();
    let property = |n: &str| op.schema["properties"].get(n).cloned();
    let mut parameters: Vec<Value> = names
        .iter()
        .map(|n| json!({ "name": n, "in": "path", "required": true, "schema": property(n).unwrap_or_else(|| json!({ "type": "string" })) }))
        .collect();
    let rest = without(&op.schema, &names);
    let query = op.reads() || op.method == "DELETE";
    if query {
        let required = |n: &str| rest["required"].as_array().is_some_and(|r| r.iter().any(|x| x == n));
        for (name, s) in rest["properties"].as_object().into_iter().flatten() {
            let mut p = json!({ "name": name, "in": "query", "required": required(name), "schema": s });
            if let Some(d) = s.get("description") {
                p["description"] = d.clone();
            }
            parameters.push(p);
        }
    }
    let needs: Option<Vec<String>> =
        op.permissions.as_ref().map(|l| l.iter().map(|p| format!("`{p}` ({})", permissions::label(p).unwrap_or(p))).collect());
    let description = [
        op.description.clone(),
        needs.map(|p| format!("Benötigt: {}.", p.join(" oder "))),
        op.module.as_ref().map(|m| format!("Nur wenn der Bereich `{m}` eingeschaltet ist.")),
    ];
    let mut out = json!({
        "operationId": op.name, "tags": [op.tag], "summary": op.summary,
        "description": description.into_iter().flatten().collect::<Vec<_>>().join("\n\n"),
        "parameters": parameters,
    });
    if !query {
        out["requestBody"] = json!({ "required": true, "content": { "application/json": { "schema": rest } } });
    }
    let response = op.response.clone().unwrap_or_else(|| json!({}));
    // only lists are available as CSV; without a schema the answer may be one
    let list = op.response.as_ref().is_none_or(|r| r["type"] == "array");
    let mut content = json!({ "application/json": { "schema": response } });
    if op.reads() && list {
        content["text/csv"] = json!({ "schema": { "type": "string" } });
    }
    if op.ics {
        content["text/calendar"] = json!({ "schema": { "type": "string" } });
    }
    let mut responses = json!({ "2XX": { "description": "Erfolg (201 beim Anlegen)", "content": content } });
    if !op.reads() {
        responses["204"] = json!({ "description": "Erfolg ohne Inhalt" });
    }
    for status in ["400", "401", "403", "404", "429", "4XX"] {
        responses[status] = json!({ "$ref": "#/components/responses/Error" });
    }
    out["responses"] = responses;
    out
}

pub fn document(server_url: &str, kita: &str) -> Value {
    let mut paths = Map::new();
    for op in &CATALOG.operations {
        paths.entry(&op.path).or_insert_with(|| json!({}))[op.method.to_lowercase()] = operation(op);
    }
    let events: Vec<String> = EVENT_TYPES.iter().map(|e| format!("`{}`", e.0)).collect();
    let description = [
        "Öffentliche API der Kita-App. Anmeldung mit einem persönlichen Zugangsschlüssel (Mein Konto → Zugangsschlüssel):",
        "`Authorization: Bearer kk_…`. Ein Schlüssel handelt als die Person, der er gehört, mit höchstens ihren Rechten,",
        "eingeschränkt auf die beim Anlegen gewählten Rechte.",
        "",
        "Alternativ OAuth 2.1 (Metadaten unter /.well-known/oauth-authorization-server), z. B. für KI-Assistenten.",
        "",
        "Listen gibt es auch als CSV für Tabellenprogramme: `?format=csv` oder `Accept: text/csv` (Semikolon, UTF-8 mit BOM).",
        "",
        &format!("Webhooks melden Ereignisse: {}.", events.join(", ")),
    ]
    .join("\n");
    json!({
        "openapi": "3.1.0",
        "info": { "title": format!("{kita} – API"), "version": "1", "description": description },
        "servers": [{ "url": server_url }],
        "security": [{ "bearer": [] }],
        "paths": paths,
        "components": {
            "securitySchemes": { "bearer": { "type": "http", "scheme": "bearer", "description": "Zugangsschlüssel (kk_…)" } },
            "responses": {
                "Error": {
                    "description": "Fehler",
                    "content": { "application/json": { "schema": { "type": "object", "properties": { "error": { "type": "string" } }, "required": ["error"] } } },
                },
            },
        },
    })
}
