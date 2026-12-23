//! Checks input. Works on `serde_json::Value` on purpose: "missing" (unchanged) differs from `null` (empty it), and
//! unknown fields are silently skipped (ADR 15). Errors go out as `{ error: "field: message" }` with 400.

use std::collections::HashMap;

use jiff::civil::Date;
use serde_json::{Map, Value};

use crate::{ApiError, dates};

pub fn invalid(field: &str, msg: &str) -> ApiError {
    ApiError::new(400, format!("{field}: {msg}"))
}

/// JSON body as an object
pub fn object(r: Result<axum::Json<Value>, axum::extract::rejection::JsonRejection>) -> Result<Map<String, Value>, ApiError> {
    match crate::body(r)? {
        Value::Object(m) => Ok(m),
        _ => Err(ApiError::new(400, "Ungültige Eingabe: Objekt erwartet")),
    }
}

/// Exactly one @, a dot in the domain, no spaces
pub fn is_email(s: &str) -> bool {
    crate::product::plain_address(s)
}

pub struct Obj<'a>(pub &'a Map<String, Value>);

impl Obj<'_> {
    /// missing → None; there (also null) → Some
    pub fn get(&self, k: &str) -> Option<&Value> {
        self.0.get(k)
    }

    pub fn has(&self, k: &str) -> bool {
        self.0.contains_key(k)
    }

    pub fn opt_bool(&self, k: &str) -> Result<Option<bool>, ApiError> {
        match self.get(k) {
            None => Ok(None),
            Some(Value::Bool(b)) => Ok(Some(*b)),
            Some(_) => Err(invalid(k, "Wahr oder falsch erwartet")),
        }
    }

    pub fn opt_int(&self, k: &str, min: i64, max: i64) -> Result<Option<i64>, ApiError> {
        match self.get(k) {
            None => Ok(None),
            Some(v) => int(k, v, min, max).map(Some),
        }
    }

    /// `null` allowed: Some(None)
    pub fn opt_nullable_int(&self, k: &str, min: i64, max: i64) -> Result<Option<Option<i64>>, ApiError> {
        match self.get(k) {
            None => Ok(None),
            Some(Value::Null) => Ok(Some(None)),
            Some(v) => int(k, v, min, max).map(|n| Some(Some(n))),
        }
    }

    /// Id, may be missing
    pub fn opt_id(&self, k: &str) -> Result<Option<i64>, ApiError> {
        self.opt_int(k, -MAX_SAFE, MAX_SAFE)
    }

    pub fn opt_date(&self, k: &str) -> Result<Option<Date>, ApiError> {
        self.get(k).map(|v| iso_date(k, v.as_str().unwrap_or_default())).transpose()
    }

    /// `null` allowed: Some(None)
    pub fn opt_nullable_date(&self, k: &str) -> Result<Option<Option<Date>>, ApiError> {
        if self.get(k).is_some_and(Value::is_null) { Ok(Some(None)) } else { Ok(self.opt_date(k)?.map(Some)) }
    }

    pub fn date(&self, k: &str) -> Result<Date, ApiError> {
        self.opt_date(k)?.ok_or_else(|| invalid(k, DATE_EXPECTED))
    }

    /// Time HH:MM
    pub fn time(&self, k: &str) -> Result<String, ApiError> {
        self.get(k)
            .and_then(Value::as_str)
            .filter(|t| dates::is_time(t))
            .map(String::from)
            .ok_or_else(|| invalid(k, "Uhrzeit im Format HH:MM erwartet"))
    }

    /// Time `HH:MM`, may be missing or null
    pub fn opt_time(&self, k: &str) -> Result<Option<Option<String>>, ApiError> {
        match self.get(k) {
            None => Ok(None),
            Some(Value::Null) => Ok(Some(None)),
            Some(_) => self.time(k).map(|t| Some(Some(t))),
        }
    }

    /// List of whole numbers; missing is empty
    pub fn int_array(&self, k: &str, max: usize) -> Result<Vec<i64>, ApiError> {
        let items = match self.get(k) {
            None => return Ok(vec![]),
            Some(Value::Array(a)) => a,
            Some(_) => return Err(invalid(k, "Liste erwartet")),
        };
        if items.len() > max {
            return Err(invalid(k, &format!("Höchstens {max} Einträge")));
        }
        items.iter().enumerate().map(|(i, v)| int(&format!("{k}.{i}"), v, -MAX_SAFE, MAX_SAFE)).collect()
    }

    pub fn opt_num(&self, k: &str, min: f64, max: f64) -> Result<Option<f64>, ApiError> {
        match self.get(k) {
            None => Ok(None),
            Some(Value::Number(n)) => {
                let x = n.as_f64().unwrap_or(f64::NAN);
                if (min..=max).contains(&x) { Ok(Some(x)) } else { Err(invalid(k, &format!("Wert von {min} bis {max} erwartet"))) }
            }
            Some(_) => Err(invalid(k, "Zahl erwartet")),
        }
    }

    /// Required text of one line (a name, a title that goes into mails): like `text`, see `one_line`
    pub fn line(&self, k: &str, min: usize, max: usize, missing: &str) -> Result<String, ApiError> {
        let s = self.text(k, min, max, missing)?;
        one_line(k, &s)?;
        Ok(s)
    }

    /// Required text, trimmed
    pub fn text(&self, k: &str, min: usize, max: usize, missing: &str) -> Result<String, ApiError> {
        match self.get(k) {
            Some(Value::String(s)) => bounded(k, s.trim(), min, max, missing),
            _ => Err(invalid(k, missing)),
        }
    }

    /// May be missing, but not null or too short; trimmed
    pub fn opt_text_required(&self, k: &str, min: usize, max: usize, missing: &str) -> Result<Option<String>, ApiError> {
        match self.get(k) {
            None => Ok(None),
            Some(Value::String(s)) => bounded(k, s.trim(), min, max, missing).map(Some),
            Some(_) => Err(invalid(k, "Text erwartet")),
        }
    }

    /// missing → None, null → Some(None), text trimmed → Some(Some)
    pub fn opt_text(&self, k: &str, max: usize) -> Result<Option<Option<String>>, ApiError> {
        match self.get(k) {
            None => Ok(None),
            Some(Value::Null) => Ok(Some(None)),
            Some(Value::String(s)) => bounded(k, s.trim(), 0, max, "").map(|s| Some(Some(s))),
            Some(_) => Err(invalid(k, "Text erwartet")),
        }
    }

    /// May be missing; trimmed, in lower case
    pub fn opt_email(&self, k: &str) -> Result<Option<String>, ApiError> {
        match self.get(k) {
            None => Ok(None),
            Some(Value::String(s)) => {
                let e = s.trim().to_lowercase();
                if is_email(&e) { Ok(Some(e)) } else { Err(invalid(k, "Ungültige E-Mail")) }
            }
            Some(_) => Err(invalid(k, "Ungültige E-Mail")),
        }
    }

    pub fn email(&self, k: &str) -> Result<String, ApiError> {
        self.opt_email(k)?.ok_or_else(|| invalid(k, "Ungültige E-Mail"))
    }

    /// Value from a fixed list; `nullable`: null → Some(None)
    pub fn opt_enum(&self, k: &str, allowed: &[&str], nullable: bool) -> Result<Option<Option<String>>, ApiError> {
        match self.get(k) {
            None => Ok(None),
            Some(Value::Null) if nullable => Ok(Some(None)),
            Some(Value::String(s)) if allowed.contains(&s.as_str()) => Ok(Some(Some(s.clone()))),
            Some(_) => Err(invalid(k, &format!("Erwartet: {}", allowed.join(", ")))),
        }
    }

    pub fn opt_str_array(&self, k: &str) -> Result<Option<Vec<String>>, ApiError> {
        match self.get(k) {
            None => Ok(None),
            Some(Value::Array(a)) => a
                .iter()
                .map(|v| v.as_str().map(String::from).ok_or_else(|| invalid(k, "Liste von Texten erwartet")))
                .collect::<Result<_, _>>()
                .map(Some),
            Some(_) => Err(invalid(k, "Liste erwartet")),
        }
    }
}

const DATE_EXPECTED: &str = "Datum im Format JJJJ-MM-TT erwartet";
/// largest whole number that JavaScript represents exactly
const MAX_SAFE: i64 = 9_007_199_254_740_991;

pub fn iso_date(k: &str, s: &str) -> Result<Date, ApiError> {
    dates::parse(s).ok_or_else(|| invalid(k, DATE_EXPECTED))
}

/// Number from an address: empty = 0, otherwise a number or None
fn coerce(s: &str) -> Option<f64> {
    let s = s.trim();
    if s.is_empty() { Some(0.0) } else { s.parse::<f64>().ok().filter(|n| n.is_finite()) }
}

/// Number from JSON, as `Number(value)` in JavaScript
pub fn coerce_json(v: &Value) -> Option<f64> {
    match v {
        Value::Null => Some(0.0),
        Value::Bool(b) => Some(f64::from(u8::from(*b))),
        Value::Number(n) => n.as_f64(),
        Value::String(s) => coerce(s),
        _ => None,
    }
}

/// whole number in the range
pub fn whole(k: &str, n: f64, min: i64, max: i64) -> Result<i64, ApiError> {
    if n.fract() != 0.0 || n.abs() > MAX_SAFE as f64 {
        return Err(invalid(k, "Ganze Zahl erwartet"));
    }
    let n = n as i64;
    if (min..=max).contains(&n) { Ok(n) } else { Err(invalid(k, &format!("Wert von {min} bis {max} erwartet"))) }
}

/// Whole number from the path
pub fn path_int(k: &str, s: &str) -> Result<i64, ApiError> {
    whole(k, coerce(s).ok_or_else(|| invalid(k, "Zahl erwartet"))?, -MAX_SAFE, MAX_SAFE)
}

/// Parameters of the address
pub struct Params<'a>(pub &'a HashMap<String, String>);

impl<'a> Params<'a> {
    /// Whole number in the range, may be missing
    pub fn opt_int(&self, k: &str, min: i64, max: i64) -> Result<Option<i64>, ApiError> {
        self.0.get(k).map(|s| whole(k, coerce(s).ok_or_else(|| invalid(k, "Zahl erwartet"))?, min, max)).transpose()
    }

    pub fn opt_id(&self, k: &str) -> Result<Option<i64>, ApiError> {
        self.opt_int(k, -MAX_SAFE, MAX_SAFE)
    }

    pub fn date(&self, k: &str) -> Result<Date, ApiError> {
        iso_date(k, self.0.get(k).map_or("", |s| s))
    }

    pub fn opt_enum(&self, k: &str, allowed: &[&str]) -> Result<Option<&'a str>, ApiError> {
        match self.0.get(k) {
            Some(s) if !allowed.contains(&s.as_str()) => Err(invalid(k, &format!("Erwartet: {}", allowed.join(", ")))),
            s => Ok(s.map(String::as_str)),
        }
    }
}

fn int(k: &str, v: &Value, min: i64, max: i64) -> Result<i64, ApiError> {
    let n = v.as_i64().or_else(|| v.as_f64().filter(|f| f.fract() == 0.0 && f.abs() < 9e15).map(|f| f as i64));
    match n {
        Some(n) if (min..=max).contains(&n) => Ok(n),
        Some(_) => Err(invalid(k, &format!("Wert von {min} bis {max} erwartet"))),
        None => Err(invalid(k, "Ganze Zahl erwartet")),
    }
}

fn bounded(k: &str, s: &str, min: usize, max: usize, missing: &str) -> Result<String, ApiError> {
    let n = s.chars().count();
    if n < min {
        return Err(invalid(k, if missing.is_empty() { "Zu kurz" } else { missing }));
    }
    if n > max {
        return Err(invalid(k, &format!("Höchstens {max} Zeichen")));
    }
    Ok(s.to_string())
}

/// Empty texts are stored as null
pub fn empty_to_null(v: Option<String>) -> Option<String> {
    v.filter(|s| !s.is_empty())
}

/// For what strangers type into fields that end up in the greeting and subject of mails: no line breaks or other
/// control characters, which would let a "name" bring paragraphs of its own, and no web address.
pub fn one_line(k: &str, s: &str) -> Result<(), ApiError> {
    let lower = s.to_lowercase();
    if s.chars().any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}')) {
        return Err(invalid(k, "Bitte nur eine Zeile"));
    }
    if lower.contains("://") || lower.contains("www.") {
        return Err(invalid(k, "Bitte keine Internetadresse angeben"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn missing_null_and_text() {
        let v = json!({ "a": "  x  ", "b": null, "c": 3, "d": 2.0, "e": 2.5, "m": " A@B.example " });
        let o = Obj(v.as_object().unwrap());
        assert_eq!(o.opt_text("a", 10).unwrap(), Some(Some("x".into())));
        assert_eq!(o.opt_text("b", 10).unwrap(), Some(None));
        assert_eq!(o.opt_text("missing", 10).unwrap(), None);
        assert!(o.opt_text("a", 0).is_err());
        assert_eq!(o.opt_int("d", 1, 5).unwrap(), Some(2));
        assert!(o.opt_int("e", 1, 5).is_err());
        assert!(o.opt_int("c", 4, 5).is_err());
        assert_eq!(o.opt_email("m").unwrap().as_deref(), Some("a@b.example"));
        assert!(o.opt_bool("c").is_err());
    }
}
