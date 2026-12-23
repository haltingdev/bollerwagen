//! CSV for spreadsheets: semicolon, UTF-8 with BOM, decimal comma, „ja“/„nein“. Text that begins like a formula gets a
//! leading apostrophe, so that data never runs as a formula.

use serde_json::Value;

pub fn quote(s: &str) -> String {
    if s.contains([';', '"', '\n', '\r']) { format!("\"{}\"", s.replace('"', "\"\"")) } else { s.into() }
}

/// Text from the data
pub fn text(s: &str) -> String {
    if s.starts_with(['=', '+', '-', '@', '\t', '\r']) { quote(&format!("'{s}")) } else { quote(s) }
}

/// Lists and objects as JSON in one cell
pub fn cell(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::Bool(b) => if *b { "ja" } else { "nein" }.into(),
        // a number is not a formula, even with a minus
        Value::Number(n) => n.to_string().replace('.', ","),
        Value::String(s) => text(s),
        other => text(&other.to_string()),
    }
}

/// A table with fixed columns
pub fn table(columns: &[&str], rows: impl Iterator<Item = Vec<String>>) -> String {
    let mut out = String::from("\u{feff}");
    for line in std::iter::once(columns.iter().map(|c| text(c)).collect()).chain(rows) {
        out.push_str(&line.join(";"));
        out.push_str("\r\n");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn cells() {
        for (v, want) in [
            (json!(null), ""),
            (json!(true), "ja"),
            (json!(-1.5), "-1,5"),
            (json!("-1.5"), "'-1.5"),
            (json!("=A1;\"x\""), "\"'=A1;\"\"x\"\"\""),
            (json!("+49 30"), "'+49 30"),
            (json!("@a"), "'@a"),
            (json!("\ta"), "'\ta"),
            (json!("a=b"), "a=b"),
            (json!(["a", 1]), "\"[\"\"a\"\",1]\""),
        ] {
            assert_eq!(cell(&v), want, "{v}");
        }
        assert_eq!(table(&["a", "b"], [vec!["1".into(), "2".into()]].into_iter()), "\u{feff}a;b\r\n1;2\r\n");
    }
}
