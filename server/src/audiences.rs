//! Audiences: one visibility model for events, announcements, documents, wiki and more (ADR 4).
//!
//! An audience is a list of rules of which one has to match; no audience (`audience_id` null) means everyone signed in.
//! Whether a person matches is decided by their principals: roles, groups they work in, groups of their children, their
//! families, their id. No role bypasses audiences.

use std::collections::HashMap;

use serde_json::{Value, json};
use sqlx::{SqliteConnection, SqliteExecutor, SqlitePool};

use crate::ApiError;
use crate::validate::invalid;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Rule {
    All,
    Role(String),
    TeamGroup(i64),
    FamilyGroup(i64),
    Family(i64),
    Person(i64),
}

impl Rule {
    pub fn to_json(&self) -> Value {
        match self {
            Rule::All => json!({ "kind": "alle" }),
            Rule::Role(r) => json!({ "kind": "rolle", "roleKey": r }),
            Rule::TeamGroup(g) => json!({ "kind": "gruppe_team", "groupId": g }),
            Rule::FamilyGroup(g) => json!({ "kind": "gruppe_familien", "groupId": g }),
            Rule::Family(f) => json!({ "kind": "familie", "familyId": f }),
            Rule::Person(u) => json!({ "kind": "person", "userId": u }),
        }
    }

    fn kind(&self) -> &'static str {
        match self {
            Rule::All => "alle",
            Rule::Role(_) => "rolle",
            Rule::TeamGroup(_) => "gruppe_team",
            Rule::FamilyGroup(_) => "gruppe_familien",
            Rule::Family(_) => "familie",
            Rule::Person(_) => "person",
        }
    }
}

/// Input: missing → empty list (everyone signed in), at most 50 rules
pub fn parse(field: &str, v: Option<&Value>) -> Result<Vec<Rule>, ApiError> {
    let items = match v {
        None => return Ok(vec![]),
        Some(Value::Array(a)) => a,
        Some(_) => return Err(invalid(field, "Liste erwartet")),
    };
    if items.len() > 50 {
        return Err(invalid(field, "Höchstens 50 Einträge"));
    }
    items
        .iter()
        .enumerate()
        .map(|(i, r)| {
            let at = format!("{field}.{i}");
            let int = |k: &str| r.get(k).and_then(Value::as_i64).ok_or_else(|| invalid(&format!("{at}.{k}"), "Ganze Zahl erwartet"));
            match r.get("kind").and_then(Value::as_str) {
                Some("alle") => Ok(Rule::All),
                Some("rolle") => match r.get("roleKey").and_then(Value::as_str) {
                    Some(k) if !k.is_empty() && k.chars().count() <= 40 => Ok(Rule::Role(k.to_string())),
                    _ => Err(invalid(&format!("{at}.roleKey"), "Text (1–40 Zeichen) erwartet")),
                },
                Some("gruppe_team") => int("groupId").map(Rule::TeamGroup),
                Some("gruppe_familien") => int("groupId").map(Rule::FamilyGroup),
                Some("familie") => int("familyId").map(Rule::Family),
                Some("person") => int("userId").map(Rule::Person),
                _ => Err(invalid(&format!("{at}.kind"), "Erwartet: alle, rolle, gruppe_team, gruppe_familien, familie, person")),
            }
        })
        .collect()
}

#[derive(Debug, Clone, Default)]
pub struct Principals {
    pub user_id: i64,
    pub roles: Vec<String>,
    /// groups the person works in
    pub team_groups: Vec<i64>,
    /// groups of their children (today)
    pub family_groups: Vec<i64>,
    /// their families
    pub families: Vec<i64>,
}

pub async fn principals_of(db: &SqlitePool, user_id: i64, roles: &[String]) -> Result<Principals, sqlx::Error> {
    let ids = |q: &'static str| sqlx::query_scalar::<_, i64>(q).bind(user_id).fetch_all(db);
    Ok(Principals {
        user_id,
        roles: roles.to_vec(),
        team_groups: ids("SELECT DISTINCT group_id FROM staff_groups WHERE user_id = ?").await?,
        family_groups: sqlx::query_scalar(
            "SELECT DISTINCT cg.group_id FROM child_guardians g JOIN child_groups cg ON cg.child_id = g.child_id
             WHERE g.user_id = ?1 AND cg.valid_from <= ?2 AND (cg.valid_to IS NULL OR cg.valid_to >= ?2)",
        )
        .bind(user_id)
        .bind(crate::dates::today().to_string())
        .fetch_all(db)
        .await?,
        families: ids("SELECT DISTINCT family_id FROM family_members WHERE user_id = ?").await?,
    })
}

pub fn rule_matches(rule: &Rule, p: &Principals) -> bool {
    match rule {
        Rule::All => true,
        Rule::Role(r) => p.roles.contains(r),
        Rule::TeamGroup(g) => p.team_groups.contains(g),
        Rule::FamilyGroup(g) => p.family_groups.contains(g),
        Rule::Family(f) => p.families.contains(f),
        Rule::Person(u) => p.user_id == *u,
    }
}

/// None = everyone signed in; empty list of rules = nobody (apart from exceptions of the module)
pub fn matches(rules: Option<&[Rule]>, p: &Principals) -> bool {
    rules.is_none_or(|rs| rs.iter().any(|r| rule_matches(r, p)))
}

type RuleRow = (String, Option<String>, Option<i64>, Option<i64>, Option<i64>);

fn to_rule((kind, role, group, user, family): RuleRow) -> Option<Rule> {
    Some(match kind.as_str() {
        "alle" => Rule::All,
        "rolle" => Rule::Role(role?),
        "gruppe_team" => Rule::TeamGroup(group?),
        "gruppe_familien" => Rule::FamilyGroup(group?),
        "familie" => Rule::Family(family?),
        "person" => Rule::Person(user?),
        _ => return None,
    })
}

/// Rules of an audience
pub async fn rules_of(db: &SqlitePool, audience_id: i64) -> Result<Vec<Rule>, sqlx::Error> {
    let rows: Vec<RuleRow> =
        sqlx::query_as("SELECT kind, role_key, group_id, user_id, family_id FROM audience_rules WHERE audience_id = ? ORDER BY id")
            .bind(audience_id)
            .fetch_all(db)
            .await?;
    Ok(rows.into_iter().filter_map(to_rule).collect())
}

/// Rules of several audiences in one query
pub async fn rules_of_all(c: &mut SqliteConnection, ids: Vec<i64>) -> Result<HashMap<i64, Vec<Rule>>, sqlx::Error> {
    let ids = json!(ids).to_string();
    type Row = (i64, String, Option<String>, Option<i64>, Option<i64>, Option<i64>);
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT audience_id, kind, role_key, group_id, user_id, family_id FROM audience_rules
         WHERE audience_id IN (SELECT value FROM json_each(?)) ORDER BY id",
    )
    .bind(ids)
    .fetch_all(c)
    .await?;
    let mut out: HashMap<i64, Vec<Rule>> = HashMap::new();
    for (audience, kind, role, group, user, family) in rows {
        out.entry(audience).or_default().extend(to_rule((kind, role, group, user, family)));
    }
    Ok(out)
}

pub async fn can_see(db: &SqlitePool, audience_id: Option<i64>, p: &Principals) -> Result<bool, sqlx::Error> {
    Ok(match audience_id {
        None => true,
        Some(id) => matches(Some(&rules_of(db, id).await?), p),
    })
}

/// Condition for lists: `<column> IS NULL OR <column> IN (…)`, values already inserted (only numbers and role keys, the
/// latter escaped as SQL text)
pub fn filter_sql(column: &str, p: &Principals) -> String {
    let list = |v: &[i64]| v.iter().map(i64::to_string).collect::<Vec<_>>().join(",");
    let mut conds = vec!["kind = 'alle'".to_string(), format!("(kind = 'person' AND user_id = {})", p.user_id)];
    if !p.roles.is_empty() {
        let roles = p.roles.iter().map(|r| format!("'{}'", r.replace('\'', "''"))).collect::<Vec<_>>().join(",");
        conds.push(format!("(kind = 'rolle' AND role_key IN ({roles}))"));
    }
    if !p.team_groups.is_empty() {
        conds.push(format!("(kind = 'gruppe_team' AND group_id IN ({}))", list(&p.team_groups)));
    }
    if !p.family_groups.is_empty() {
        conds.push(format!("(kind = 'gruppe_familien' AND group_id IN ({}))", list(&p.family_groups)));
    }
    if !p.families.is_empty() {
        conds.push(format!("(kind = 'familie' AND family_id IN ({}))", list(&p.families)));
    }
    format!("({column} IS NULL OR {column} IN (SELECT audience_id FROM audience_rules WHERE {}))", conds.join(" OR "))
}

/// Creates the audience or replaces its rules. Returns its id, or None for "everyone" (empty list or a rule `alle`).
/// Delete an old audience that is no longer needed with `drop_audience` afterwards.
pub async fn save_audience(c: &mut SqliteConnection, audience_id: Option<i64>, rules: &[Rule]) -> Result<Option<i64>, sqlx::Error> {
    let mut unique: Vec<&Rule> = Vec::new();
    for r in rules {
        if !unique.contains(&r) {
            unique.push(r);
        }
    }
    if unique.is_empty() || unique.iter().any(|r| **r == Rule::All) {
        return Ok(None);
    }
    let id = match audience_id {
        Some(id) => id,
        None => sqlx::query_scalar("INSERT INTO audiences DEFAULT VALUES RETURNING id").fetch_one(&mut *c).await?,
    };
    sqlx::query("DELETE FROM audience_rules WHERE audience_id = ?").bind(id).execute(&mut *c).await?;
    for r in unique {
        let (role, group, user, family) = match r {
            Rule::Role(k) => (Some(k.clone()), None, None, None),
            Rule::TeamGroup(g) | Rule::FamilyGroup(g) => (None, Some(*g), None, None),
            Rule::Person(u) => (None, None, Some(*u), None),
            Rule::Family(f) => (None, None, None, Some(*f)),
            Rule::All => (None, None, None, None),
        };
        sqlx::query("INSERT INTO audience_rules (audience_id, kind, role_key, group_id, user_id, family_id) VALUES (?, ?, ?, ?, ?, ?)")
            .bind(id)
            .bind(r.kind())
            .bind(role)
            .bind(group)
            .bind(user)
            .bind(family)
            .execute(&mut *c)
            .await?;
    }
    Ok(Some(id))
}

/// A second audience with the same rules (also with none: nobody), when something else has to keep the restriction
pub async fn copy_audience(c: &mut SqliteConnection, audience_id: i64) -> Result<i64, sqlx::Error> {
    let id: i64 = sqlx::query_scalar("INSERT INTO audiences DEFAULT VALUES RETURNING id").fetch_one(&mut *c).await?;
    sqlx::query(
        "INSERT INTO audience_rules (audience_id, kind, role_key, group_id, user_id, family_id)
         SELECT ?, kind, role_key, group_id, user_id, family_id FROM audience_rules WHERE audience_id = ? ORDER BY id",
    )
    .bind(id)
    .bind(audience_id)
    .execute(c)
    .await?;
    Ok(id)
}

pub async fn drop_audience(db: impl SqliteExecutor<'_>, audience_id: Option<i64>) -> Result<(), sqlx::Error> {
    if let Some(id) = audience_id {
        sqlx::query("DELETE FROM audiences WHERE id = ?").bind(id).execute(db).await?;
    }
    Ok(())
}

/// All active people with at least one role whom the rules match (None = all), e.g. the recipients of an announcement.
/// Checks each person, which is fine for the few hundred people of a kita.
pub async fn users_matching(db: &SqlitePool, rules: Option<&[Rule]>) -> Result<Vec<i64>, sqlx::Error> {
    let ids: Vec<i64> = sqlx::query_scalar("SELECT id FROM users WHERE active = 1 ORDER BY id").fetch_all(db).await?;
    let mut out = Vec::new();
    for id in ids {
        let roles: Vec<String> = sqlx::query_scalar("SELECT role_key FROM user_roles WHERE user_id = ?").bind(id).fetch_all(db).await?;
        if !roles.is_empty() && matches(rules, &principals_of(db, id, &roles).await?) {
            out.push(id);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rules_and_matching() {
        let p = Principals { user_id: 7, roles: vec!["mitarbeiter".into()], team_groups: vec![2], ..Default::default() };
        assert!(matches(None, &p));
        assert!(!matches(Some(&[]), &p));
        assert!(matches(Some(&[Rule::TeamGroup(2)]), &p));
        assert!(matches(Some(&[Rule::Family(1), Rule::Person(7)]), &p));
        assert!(!matches(Some(&[Rule::Role("vorstand".into())]), &p));
        let parsed =
            parse("audience", Some(&json!([{ "kind": "rolle", "roleKey": "mitarbeiter" }, { "kind": "person", "userId": 3 }]))).unwrap();
        assert_eq!(parsed, vec![Rule::Role("mitarbeiter".into()), Rule::Person(3)]);
        assert!(parse("audience", Some(&json!([{ "kind": "gruppe_team" }]))).is_err());
        let sql = filter_sql("e.audience_id", &Principals { roles: vec!["o'brien".into()], ..p });
        assert!(sql.contains("role_key IN ('o''brien')") && sql.contains("group_id IN (2)"));
    }
}
