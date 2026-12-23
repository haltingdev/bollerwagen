//! Answers of the public API as CSV: nested objects as columns `a.b`, lists as `x; y`. Cells as in `crate::csv`.

use serde_json::{Map, Value};

use crate::csv;

fn flatten(obj: &Map<String, Value>, prefix: &str, out: &mut Map<String, Value>) {
    for (k, v) in obj {
        let key = if prefix.is_empty() { k.clone() } else { format!("{prefix}.{k}") };
        match v {
            Value::Object(o) if prefix.split('.').count() < 3 => flatten(o, &key, out),
            _ => {
                out.insert(key, v.clone());
            }
        }
    }
}

fn plain(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        v => v.to_string(),
    }
}

fn cell(v: Option<&Value>) -> String {
    match v {
        None => String::new(),
        Some(Value::Array(a)) => csv::text(&a.iter().map(plain).collect::<Vec<_>>().join("; ")),
        Some(v) => csv::cell(v),
    }
}

/// Columns in the order in which they first appear
pub fn to_csv(rows: &[Value]) -> String {
    let flat: Vec<Map<String, Value>> = rows
        .iter()
        .map(|r| match r {
            Value::Object(o) => {
                let mut out = Map::new();
                flatten(o, "", &mut out);
                out
            }
            v => Map::from_iter([("wert".to_string(), v.clone())]),
        })
        .collect();
    let mut seen = Map::new();
    for k in flat.iter().flat_map(Map::keys) {
        seen.entry(k).or_insert(Value::Null);
    }
    let cols: Vec<String> = seen.into_iter().map(|(k, _)| k).collect();
    let header = cols.iter().map(|c| csv::text(c)).collect::<Vec<_>>().join(";");
    let mut out = format!("\u{feff}{header}\r\n");
    for r in &flat {
        out.push_str(&cols.iter().map(|c| cell(r.get(c))).collect::<Vec<_>>().join(";"));
        out.push_str("\r\n");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn nested_values_and_empty_cells() {
        let rows = [
            json!({ "b": 1.5, "a": { "x": true, "y": { "z": { "deep": 1 } } }, "l": ["p", { "q": 1 }, null] }),
            json!({ "b": -2, "new": "=1+1", "a": null, "t": "a;\"b\"" }),
            json!("only text"),
        ];
        assert_eq!(
            to_csv(&rows),
            "\u{feff}b;a.x;a.y.z.deep;l;new;a;t;wert\r\n1,5;ja;1;\"p; {\"\"q\"\":1}; null\";;;;\r\n-2;;;;'=1+1;;\"a;\"\"b\"\"\";\r\n;;;;;;;only text\r\n"
        );
        assert_eq!(to_csv(&[]), "\u{feff}\r\n");
    }
}
