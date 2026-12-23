//! Staffing ratio. A rule comes from the preset of the federal state or, changed by the kita, from the settings.
//!
//! The web app has the same rules and presets in `shared/src/staffing.ts`; a change has to be made in both. Both are
//! checked against `shared/vectors/staffing.json`. The presets (figures, sources, notes) of the server are in
//! `staffing_presets.json`.

use std::collections::BTreeMap;

use jiff::civil::Date;
use serde::{Deserialize, Serialize};

/// Scope of care: daily hours above `above` up to and including `up_to` (None = open)
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CareScope {
    pub key: String,
    pub label: String,
    pub above: f64,
    pub up_to: Option<f64>,
    /// calculate the ratio as for this scope (extended full day like full day plus surcharge)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_scope: Option<String>,
}

/// Age band in completed months: from `from_months` to below `to_months` (None = until school entry)
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgeBand {
    pub key: String,
    pub label: String,
    pub from_months: f64,
    pub to_months: Option<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MinShare {
    pub share: f64,
    pub of: Vec<String>,
}

/// Additional share of a position for each child with one of the flags or this scope of care
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Surcharge {
    pub key: String,
    pub label: String,
    pub fte: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flags: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scopes: Option<Vec<String>>,
    /// only if at least this share of all children has one of the flags
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_share: Option<MinShare>,
    /// only the highest surcharge per group counts
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

/// Flag of a child that triggers surcharges
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ChildFlag {
    pub key: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Source {
    pub label: String,
    pub url: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StaffingRule {
    /// federal state of the preset, None = own rule
    pub state: Option<String>,
    pub label: String,
    pub as_of: Option<String>,
    /// weekly hours of a full-time position
    pub full_time_hours: f64,
    pub scopes: Vec<CareScope>,
    pub age_bands: Vec<AgeBand>,
    /// children per full-time position: age band → scope → number (None = not entered)
    pub children_per_fte: BTreeMap<String, BTreeMap<String, Option<f64>>>,
    pub surcharges: Vec<Surcharge>,
    pub flags: Vec<ChildFlag>,
    /// one full-time position for the head per this many children (None = not calculated)
    pub leadership_children_per_fte: Option<f64>,
    pub notes: Vec<String>,
    pub sources: Vec<Source>,
}

/// Preset of a federal state; without a documented one the empty rule, whose figures the kita enters
pub fn preset_for(state: Option<&str>) -> StaffingRule {
    #[derive(Deserialize)]
    struct Presets {
        presets: BTreeMap<String, StaffingRule>,
        empty: StaffingRule,
    }
    let mut p: Presets = serde_json::from_str(include_str!("staffing_presets.json")).expect("valid presets");
    state.and_then(|s| p.presets.remove(s)).unwrap_or_else(|| StaffingRule { state: state.map(Into::into), ..p.empty })
}

/// Scope from weekly hours (5 days)
pub fn scope_for_hours(rule: &StaffingRule, weekly_hours: Option<f64>) -> Option<&str> {
    let daily = weekly_hours.filter(|h| *h > 0.0)? / 5.0;
    let hit = rule.scopes.iter().find(|s| daily > s.above && s.up_to.is_none_or(|u| daily <= u));
    hit.or_else(|| rule.scopes.first().filter(|s| daily <= s.above)).map(|s| s.key.as_str())
}

/// Completed months on the day; negative before birth
pub fn age_in_months(birth: Date, date: Date) -> i32 {
    let months = (i32::from(date.year()) - i32::from(birth.year())) * 12 + i32::from(date.month()) - i32::from(birth.month());
    months - i32::from(date.day() < birth.day())
}

pub fn age_band_for(rule: &StaffingRule, birth: Option<Date>, date: Date) -> Option<&str> {
    let months = f64::from(age_in_months(birth?, date));
    if months < 0.0 {
        return None;
    }
    rule.age_bands.iter().find(|b| months >= b.from_months && b.to_months.is_none_or(|t| months < t)).map(|b| b.key.as_str())
}

#[derive(Clone, Debug)]
pub struct StaffingChild {
    pub birth_date: Option<Date>,
    pub scope: Option<String>,
    pub flags: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Problem {
    NoBirthDate,
    NoScope,
    NoRatio,
    TooYoung,
}

#[derive(Clone, Debug, Serialize)]
pub struct AppliedSurcharge {
    pub key: String,
    pub fte: f64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChildNeed {
    pub age_band: Option<String>,
    pub scope: Option<String>,
    /// basic need in full-time positions (None = can't be calculated)
    pub base: Option<f64>,
    pub surcharges: Vec<AppliedSurcharge>,
    pub total: f64,
    pub problem: Option<Problem>,
}

fn has_any(flags: &[String], of: &[String]) -> bool {
    flags.iter().any(|f| of.contains(f))
}

fn share_with(children: &[StaffingChild], of: &[String]) -> f64 {
    if children.is_empty() {
        return 0.0;
    }
    children.iter().filter(|c| has_any(&c.flags, of)).count() as f64 / children.len() as f64
}

/// Need per child; `all` are all children of the kita on the day (for thresholds such as "from 20 %")
pub fn child_needs(rule: &StaffingRule, date: Date, all: &[StaffingChild]) -> Vec<ChildNeed> {
    let active: Vec<&Surcharge> =
        rule.surcharges.iter().filter(|s| s.min_share.as_ref().is_none_or(|m| share_with(all, &m.of) >= m.share)).collect();
    all.iter().map(|c| child_need(rule, &active, date, c)).collect()
}

fn child_need(rule: &StaffingRule, active: &[&Surcharge], date: Date, c: &StaffingChild) -> ChildNeed {
    let age_band = age_band_for(rule, c.birth_date, date);
    let scope = c.scope.as_deref().and_then(|k| rule.scopes.iter().find(|s| s.key == k));
    let base = match (c.birth_date, age_band, scope) {
        (None, ..) => Err(Problem::NoBirthDate),
        (_, None, _) => Err(Problem::TooYoung),
        (_, _, None) => Err(Problem::NoScope),
        (_, Some(band), Some(s)) => {
            let ratio = rule.children_per_fte.get(band).and_then(|r| r.get(s.base_scope.as_ref().unwrap_or(&s.key))).copied().flatten();
            ratio.filter(|n| *n > 0.0).map(|n| 1.0 / n).ok_or(Problem::NoRatio)
        }
    };
    // the highest surcharge per group, in the order of the rule
    let mut best: Vec<(&str, &Surcharge)> = Vec::new();
    for s in active {
        let by_flag = s.flags.as_ref().is_some_and(|f| has_any(&c.flags, f));
        let by_scope = s.scopes.as_ref().zip(c.scope.as_ref()).is_some_and(|(list, scope)| list.contains(scope));
        if !by_flag && !by_scope {
            continue;
        }
        let group = s.group.as_deref().unwrap_or(&s.key);
        match best.iter_mut().find(|(g, _)| *g == group) {
            Some((_, prev)) if s.fte > prev.fte => *prev = s,
            Some(_) => {}
            None => best.push((group, s)),
        }
    }
    let surcharges: Vec<AppliedSurcharge> = best.into_iter().map(|(_, s)| AppliedSurcharge { key: s.key.clone(), fte: s.fte }).collect();
    let extra = surcharges.iter().fold(0.0, |a, s| a + s.fte);
    ChildNeed {
        age_band: age_band.map(Into::into),
        scope: c.scope.clone(),
        base: base.ok(),
        total: base.unwrap_or(0.0) + extra,
        surcharges,
        problem: base.err(),
    }
}

/// What a rule lacks for calculating (for the interface)
pub fn rule_problems(rule: &StaffingRule) -> Vec<String> {
    let mut out = Vec::new();
    let positive = |n: f64| n > 0.0;
    if !positive(rule.full_time_hours) {
        out.push("Wochenstunden einer Vollzeitstelle fehlen.".to_string());
    }
    for b in &rule.age_bands {
        for s in rule.scopes.iter().filter(|s| s.base_scope.is_none()) {
            if !rule.children_per_fte.get(&b.key).and_then(|r| r.get(&s.key)).copied().flatten().is_some_and(positive) {
                out.push(format!("Kinder je Vollzeitstelle fehlen: {}, {}.", b.label, s.label));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dates::parse;
    use serde_json::{Value, json};

    /// Numbers as f64, so that 6 and 6.0 are equal
    fn plain(v: Value) -> Value {
        match v {
            Value::Number(n) => json!(n.as_f64()),
            Value::Array(a) => a.into_iter().map(plain).collect(),
            Value::Object(o) => Value::Object(o.into_iter().map(|(k, v)| (k, plain(v))).collect()),
            v => v,
        }
    }

    #[test]
    fn like_the_shared_vectors() {
        let v: Value = serde_json::from_str(include_str!("../../shared/vectors/staffing.json")).unwrap();
        let rule = |c: &Value| -> StaffingRule { serde_json::from_value(v["rules"][c["rule"].as_str().unwrap()].clone()).unwrap() };
        // a stored rule survives reading and writing unchanged
        for (name, r) in v["rules"].as_object().unwrap() {
            assert_eq!(plain(serde_json::to_value(rule(&json!({ "rule": name }))).unwrap()), plain(r.clone()), "{name}");
        }
        let group = |c: &Value| -> Vec<StaffingChild> {
            let list = v["groups"][c["group"].as_str().unwrap()].as_array().unwrap();
            list.iter()
                .map(|k| StaffingChild {
                    birth_date: k["birthDate"].as_str().map(|s| parse(s).unwrap()),
                    scope: k["scope"].as_str().map(Into::into),
                    flags: serde_json::from_value(k["flags"].clone()).unwrap(),
                })
                .collect()
        };
        let needs = v["needs"].as_array().unwrap();
        assert_eq!(needs.len(), 24);
        for c in needs {
            let got = child_needs(&rule(c), parse(c["date"].as_str().unwrap()).unwrap(), &group(c));
            assert_eq!(plain(json!(got)), plain(c["result"].clone()), "{} {} {}", c["rule"], c["group"], c["date"]);
        }
        for c in v["scopes"].as_array().unwrap() {
            assert_eq!(json!(scope_for_hours(&rule(c), c["hours"].as_f64())), c["scope"], "{c}");
        }
        for c in v["problems"].as_array().unwrap() {
            assert_eq!(json!(rule_problems(&rule(c))), c["problems"], "{c}");
        }
        assert_eq!(plain(json!(preset_for(Some("BE")))), plain(v["rules"]["berlin"].clone()));
        assert_eq!(plain(json!(preset_for(Some("BY")))), plain(v["rules"]["empty"].clone()));
        assert_eq!(preset_for(None).state, None);
    }
}
