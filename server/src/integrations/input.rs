//! Checks the input of an operation. The checks come from `operations.json`; `operations_vectors.json` holds values
//! with the result expected for them.

use serde::{Deserialize, Deserializer};
use serde_json::{Map, Number, Value, json};

use super::catalog::{Operation, ordered};
use crate::dates;
use crate::validate::{coerce_json, is_email};

#[derive(Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "snake_case")]
enum Kind {
    String,
    Number,
    Boolean,
    Enum,
    /// only `true` (a confirmation)
    True,
    Array,
    Object,
    /// object whose other fields depend on `kind`
    Kinds,
    /// `true`, `"true"`, `"1"` are true, everything else is false
    Flag,
    /// `true`/`false`, also as text
    BooleanText,
}

#[derive(Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "snake_case")]
enum Format {
    Date,
    Monday,
    Month,
    Time,
    Email,
    Nonzero,
}

/// One value of the input; without `opt` and `default` it is required
#[derive(Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Check {
    t: Kind,
    #[serde(default)]
    opt: bool,
    #[serde(default)]
    null: bool,
    /// also `null` is a default
    #[serde(default, deserialize_with = "present")]
    default: Option<Value>,
    #[serde(default)]
    trim: bool,
    min: Option<f64>,
    max: Option<f64>,
    format: Option<Format>,
    /// numbers may come as text
    #[serde(default)]
    coerce: bool,
    #[serde(default)]
    int: bool,
    #[serde(default)]
    values: Vec<String>,
    item: Option<Box<Check>>,
    #[serde(default, deserialize_with = "ordered")]
    fields: Vec<(String, Check)>,
    #[serde(default, deserialize_with = "kinds")]
    kinds: Vec<(String, Vec<(String, Check)>)>,
}

fn present<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(d).map(Some)
}

#[derive(Deserialize)]
struct Fields(#[serde(deserialize_with = "ordered")] Vec<(String, Check)>);

/// Value of the deciding field, and the fields that go with it
type Kinds = Vec<(String, Vec<(String, Check)>)>;

fn kinds<'de, D: Deserializer<'de>>(d: D) -> Result<Kinds, D::Error> {
    Ok(ordered::<D, Fields>(d)?.into_iter().map(|(k, f)| (k, f.0)).collect())
}

/// What is wrong, and where
#[derive(Debug)]
pub struct Issue {
    path: Vec<Value>,
    message: String,
}

impl Issue {
    pub fn to_json(&self) -> Value {
        json!({ "path": self.path, "message": self.message })
    }
}

/// `field.0: message; …`
pub fn describe(issues: &[Issue]) -> String {
    let line = |i: &Issue| {
        let path: Vec<String> = i.path.iter().map(|p| p.as_str().map_or_else(|| p.to_string(), String::from)).collect();
        format!("{}: {}", if path.is_empty() { "Eingabe".into() } else { path.join(".") }, i.message)
    };
    issues.iter().map(line).collect::<Vec<_>>().join("; ")
}

/// Whole numbers without a decimal point (`8`, not `8.0`)
pub fn number(n: &Number) -> Number {
    match n.as_f64() {
        Some(f) if n.is_f64() && f.fract() == 0.0 && f.abs() < 9e15 => Number::from(f as i64),
        _ => n.clone(),
    }
}

/// Number as JavaScript converts it; a list counts as its text, so `[1]` is 1
fn coerced(v: &Value) -> Option<f64> {
    match v.as_array().map(Vec::as_slice) {
        Some([]) => Some(0.0),
        Some([one]) if !one.is_boolean() => coerced(one),
        Some(_) => None,
        None => coerce_json(v),
    }
}

/// Checked input: known fields in the order of the definition, defaults filled in
pub fn parse(op: &Operation, raw: &Value) -> Result<Map<String, Value>, Vec<Issue>> {
    let mut issues = Vec::new();
    let Value::Object(raw) = raw else {
        return Err(vec![Issue { path: vec![], message: "Ungültige Eingabe: Objekt erwartet".into() }]);
    };
    let out = object(&op.input, raw, &mut Vec::new(), &mut issues);
    if issues.is_empty() && op.rule.as_deref() == Some("content_or_text") && out.contains_key("contentBase64") == out.contains_key("text") {
        issues.push(Issue { path: vec![], message: "Entweder contentBase64 oder text angeben".into() });
    }
    if issues.is_empty() { Ok(out) } else { Err(issues) }
}

fn object(fields: &[(String, Check)], raw: &Map<String, Value>, path: &mut Vec<Value>, issues: &mut Vec<Issue>) -> Map<String, Value> {
    let mut out = Map::new();
    for (k, c) in fields {
        path.push(json!(k));
        match raw.get(k) {
            None if c.default.is_some() => {
                out.insert(k.clone(), c.default.clone().unwrap_or_default());
            }
            None if c.opt => {}
            None => issues.push(Issue { path: path.clone(), message: "Angabe fehlt".into() }),
            Some(v) => {
                if let Some(v) = c.value(v, path, issues) {
                    out.insert(k.clone(), v);
                }
            }
        }
        path.pop();
    }
    out
}

impl Check {
    /// The value as the operation gets it; `None` after adding an issue
    fn value(&self, v: &Value, path: &mut Vec<Value>, issues: &mut Vec<Issue>) -> Option<Value> {
        if v.is_null() && self.null {
            return Some(Value::Null);
        }
        let before = issues.len();
        let result = match self.t {
            Kind::String => self.text(v),
            Kind::Number => self.number(v),
            Kind::Boolean => v.as_bool().map(Value::Bool).ok_or_else(|| "Wahr oder falsch erwartet".into()),
            Kind::True => {
                if *v == Value::Bool(true) {
                    Ok(Value::Bool(true))
                } else {
                    Err("Muss bestätigt sein (true)".into())
                }
            }
            Kind::Flag => Ok(json!(*v == json!(true) || *v == json!("true") || *v == json!("1"))),
            Kind::BooleanText => match v {
                Value::Bool(b) => Ok(json!(b)),
                Value::String(s) if s == "true" || s == "false" => Ok(json!(s == "true")),
                _ => Err("Wahr oder falsch erwartet".into()),
            },
            Kind::Enum => match v.as_str() {
                Some(s) if self.values.iter().any(|a| a == s) => Ok(v.clone()),
                _ => Err(format!("Erwartet: {}", self.values.join(", "))),
            },
            Kind::Array => self.array(v, path, issues),
            Kind::Object => {
                v.as_object().map(|m| Value::Object(object(&self.fields, m, path, issues))).ok_or_else(|| "Objekt erwartet".into())
            }
            Kind::Kinds => {
                let known = v.as_object().and_then(|m| Some((m, m.get("kind")?.as_str()?)));
                match known.and_then(|(m, kind)| Some((m, self.kinds.iter().find(|k| k.0 == kind)?))) {
                    Some((m, (kind, fields))) => {
                        let mut out = Map::from_iter([("kind".to_string(), json!(kind))]);
                        out.extend(object(fields, m, path, issues));
                        Ok(Value::Object(out))
                    }
                    None => Err(format!("kind erwartet: {}", self.kinds.iter().map(|k| k.0.as_str()).collect::<Vec<_>>().join(", "))),
                }
            }
        };
        match result {
            Ok(v) => (issues.len() == before).then_some(v),
            Err(message) => {
                issues.push(Issue { path: path.clone(), message });
                None
            }
        }
    }

    fn text(&self, v: &Value) -> Result<Value, String> {
        let s = v.as_str().ok_or("Text erwartet")?;
        let s = if self.trim { s.trim() } else { s };
        // length in UTF-16 units, as browsers count it
        let n = s.encode_utf16().count() as f64;
        if self.min.is_some_and(|min| n < min) {
            return Err(format!("Mindestens {} Zeichen", self.min.unwrap_or_default()));
        }
        if self.max.is_some_and(|max| n > max) {
            return Err(format!("Höchstens {} Zeichen", self.max.unwrap_or_default()));
        }
        let monday = |s: &str| dates::parse(s).is_some_and(|d| dates::iso_weekday(d) == 1);
        let (ok, message) = match self.format {
            None | Some(Format::Nonzero) => (true, ""),
            Some(Format::Date) => (dates::parse(s).is_some(), "Datum im Format JJJJ-MM-TT erwartet"),
            Some(Format::Monday) => (monday(s), "Wochenbeginn muss ein Montag (JJJJ-MM-TT) sein"),
            Some(Format::Month) => (dates::parse(&format!("{s}-01")).is_some(), "Monat im Format JJJJ-MM erwartet"),
            Some(Format::Time) => (dates::is_time(s), "Uhrzeit im Format HH:MM erwartet"),
            Some(Format::Email) => (is_email(s), "Ungültige E-Mail-Adresse"),
        };
        if ok { Ok(json!(s)) } else { Err(message.into()) }
    }

    fn number(&self, v: &Value) -> Result<Value, String> {
        let n = if self.coerce { coerced(v) } else { v.as_f64() }.ok_or("Zahl erwartet")?;
        if self.int && (n.fract() != 0.0 || n.abs() > 9_007_199_254_740_991.0) {
            return Err("Ganze Zahl erwartet".into());
        }
        if let Some(min) = self.min.filter(|min| n < *min) {
            return Err(format!("Mindestens {min}"));
        }
        if let Some(max) = self.max.filter(|max| n > *max) {
            return Err(format!("Höchstens {max}"));
        }
        if self.format == Some(Format::Nonzero) && n == 0.0 {
            return Err("Bitte Zeit angeben".into());
        }
        Ok(Number::from_f64(n).map_or(Value::Null, |n| Value::Number(number(&n))))
    }

    fn array(&self, v: &Value, path: &mut Vec<Value>, issues: &mut Vec<Issue>) -> Result<Value, String> {
        let items = v.as_array().ok_or("Liste erwartet")?;
        let n = items.len() as f64;
        if self.min.is_some_and(|min| n < min) {
            return Err(format!("Mindestens {} Einträge", self.min.unwrap_or_default()));
        }
        if self.max.is_some_and(|max| n > max) {
            return Err(format!("Höchstens {} Einträge", self.max.unwrap_or_default()));
        }
        let item = self.item.as_ref().ok_or("Liste erwartet")?;
        let mut out = Vec::with_capacity(items.len());
        for (i, v) in items.iter().enumerate() {
            path.push(json!(i));
            out.extend(item.value(v, path, issues));
            path.pop();
        }
        Ok(Value::Array(out))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Deserialize)]
    struct Probe {
        check: Check,
        /// `[value, result]` when it is accepted, `[value]` when not
        values: Vec<Vec<Value>>,
    }

    #[test]
    fn accepts_and_refuses_like_the_vectors() {
        let vectors: Value = serde_json::from_str(include_str!("operations_vectors.json")).unwrap();
        let probes: Vec<Probe> = serde_json::from_value(vectors["probes"].clone()).unwrap();
        let mut wrong = Vec::new();
        for p in &probes {
            for v in &p.values {
                let mut issues = Vec::new();
                let got = p.check.value(&v[0], &mut Vec::new(), &mut issues);
                if got.as_ref() != v.get(1) {
                    wrong.push(format!("{:?} {}: expected {:?}, got {got:?}", p.check, v[0], v.get(1)));
                }
            }
        }
        assert!(probes.len() > 100 && wrong.is_empty(), "{}", wrong.join("\n"));
    }

    #[test]
    fn errors_name_the_place() {
        let op = super::super::catalog::by_name("create_event").unwrap();
        let raw = json!({ "title": " ", "startDate": "2027-03-01", "audience": [{ "kind": "person" }] });
        let e = parse(op, &raw).unwrap_err();
        assert_eq!(describe(&e), "title: Mindestens 1 Zeichen; audience.0.userId: Angabe fehlt");
        assert_eq!(e[1].to_json()["path"], json!(["audience", 0, "userId"]));
        assert_eq!(describe(&parse(op, &json!([])).unwrap_err()), "Eingabe: Ungültige Eingabe: Objekt erwartet");
    }
}
