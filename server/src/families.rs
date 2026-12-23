//! Families and children: groups over time, guardians and what they share with each other, households, consents, change
//! requests, search, retention and the two one-time start-up steps. The routes are in `family_routes.rs` (team) and
//! `own.rs` (guardians).
//!
//! Who sees what:
//! - `families.view` (team) sees all children and everything guardians enter; allergies, care notes and the consent
//!   for them only with `health.view` (Art. 9 GDPR).
//! - Guardians see their own children. What another guardian entered (contact details, contact persons, change
//!   requests, who decided a consent) only if **both** share (`hidden_guardians`).
//! - The log never contains health data, only that it changed (`redact`).

use std::collections::{HashMap, HashSet};

use jiff::civil::Date;
use serde_json::{Map, Value, json};
use sqlx::{AssertSqlSafe, SqliteConnection, SqlitePool};

use crate::auth::SessionUser;
use crate::dates::{add_days, add_months, today};
use crate::organisation::require_active_group;
use crate::search::{Doc, Hit, Terms};
use crate::vacation::{IMMEDIATE, db_date, id_list};
use crate::{ApiError, audit, settings};

pub fn child_not_found() -> ApiError {
    ApiError::new(404, "Kind nicht gefunden")
}

// --- Children ------------------------------------------------------------------------------------

#[derive(sqlx::FromRow)]
pub struct Child {
    pub id: i64,
    pub first_name: String,
    pub last_name: String,
    pub birth_date: Option<String>,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
    pub care_hours: Option<f64>,
    /// the team's own note, never shown to the family
    pub notes: Option<String>,
    pub allergies: Option<String>,
    pub care_notes: Option<String>,
    pub voucher: Option<String>,
    pub integration_status: bool,
    pub care_scope: Option<String>,
    pub staffing_flags: String,
    pub created_at: String,
}

impl Child {
    pub fn name(&self) -> String {
        format!("{} {}", self.first_name, self.last_name)
    }

    pub fn has_care_info(&self) -> bool {
        self.allergies.as_deref().is_some_and(|s| !s.is_empty()) || self.care_notes.as_deref().is_some_and(|s| !s.is_empty())
    }
}

pub async fn child(c: &mut SqliteConnection, id: i64) -> Result<Child, ApiError> {
    let found = sqlx::query_as("SELECT * FROM children WHERE id = ?").bind(id).fetch_optional(c).await?;
    found.ok_or_else(child_not_found)
}

/// New child from an import
pub async fn create_child(
    c: &mut SqliteConnection,
    first_name: &str,
    last_name: &str,
    birth_date: Option<&str>,
    start_date: Option<&str>,
    care_hours: Option<f64>,
) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar(
        "INSERT INTO children (first_name, last_name, birth_date, start_date, care_hours) VALUES (?, ?, ?, ?, ?) RETURNING id",
    )
    .bind(first_name)
    .bind(last_name)
    .bind(birth_date)
    .bind(start_date)
    .bind(care_hours)
    .fetch_one(c)
    .await
}

pub async fn children_by_ids(c: &mut SqliteConnection, ids: &[i64]) -> Result<Vec<Child>, sqlx::Error> {
    sqlx::query_as("SELECT * FROM children WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id").bind(id_list(ids)).fetch_all(c).await
}

/// A child in the list of a day, with its group on that day
pub struct CareChild {
    pub id: i64,
    pub first_name: String,
    pub last_name: String,
    pub birth_date: Option<String>,
    pub group: Option<(i64, Value)>,
}

/// Children in care on a day, by first and last name
pub async fn children_in_care_on(c: &mut SqliteConnection, day: &str) -> Result<Vec<CareChild>, sqlx::Error> {
    let rows: Vec<Child> = sqlx::query_as(
        "SELECT * FROM children WHERE (start_date IS NULL OR start_date <= ?1) AND (end_date IS NULL OR end_date >= ?1)
         ORDER BY first_name, last_name, id",
    )
    .bind(day)
    .fetch_all(&mut *c)
    .await?;
    let history = group_history(c, &rows.iter().map(|k| k.id).collect::<Vec<_>>()).await?;
    Ok(rows
        .into_iter()
        .map(|k| CareChild {
            group: group_on(&history, k.id, day).map(|g| (g.group_id, g.group_json())),
            id: k.id,
            first_name: k.first_name,
            last_name: k.last_name,
            birth_date: k.birth_date,
        })
        .collect())
}

/// Number of children ever entered, for the checklist
pub async fn child_count(c: &mut SqliteConnection) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar("SELECT count(*) FROM children").fetch_one(c).await
}

/// Sets columns of one row. Table and columns are fixed names from the code, never input.
pub async fn set_columns(
    c: &mut SqliteConnection,
    table: &'static str,
    id: i64,
    values: Vec<(&'static str, Value)>,
) -> Result<(), sqlx::Error> {
    if values.is_empty() {
        return Ok(());
    }
    let sets = values.iter().map(|(col, _)| format!("{col} = ?")).collect::<Vec<_>>().join(", ");
    let sql = format!("UPDATE {table} SET {sets} WHERE id = ?");
    let mut q = sqlx::query(AssertSqlSafe(sql));
    for (_, v) in values {
        q = match v {
            Value::Null => q.bind(None::<String>),
            Value::Bool(b) => q.bind(b),
            Value::Number(n) => match n.as_i64() {
                Some(i) => q.bind(i),
                None => q.bind(n.as_f64()),
            },
            Value::String(s) => q.bind(s),
            other => q.bind(other.to_string()),
        };
    }
    q.bind(id).execute(c).await?;
    Ok(())
}

// --- Groups over time ----------------------------------------------------------------------------

#[derive(sqlx::FromRow)]
pub struct GroupPeriod {
    pub child_id: i64,
    pub valid_from: String,
    /// inclusive; `None` = open
    pub valid_to: Option<String>,
    pub group_id: i64,
    pub name: String,
    pub color: Option<String>,
}

impl GroupPeriod {
    pub fn period_json(&self) -> Value {
        json!({ "validFrom": self.valid_from, "validTo": self.valid_to, "groupId": self.group_id, "name": self.name, "color": self.color })
    }

    pub fn group_json(&self) -> Value {
        json!({ "id": self.group_id, "name": self.name, "color": self.color })
    }
}

/// All periods of these children with name and colour of the group, oldest first
pub async fn group_history(c: &mut SqliteConnection, ids: &[i64]) -> Result<Vec<GroupPeriod>, sqlx::Error> {
    sqlx::query_as(
        "SELECT cg.child_id, cg.valid_from, cg.valid_to, g.id AS group_id, g.name, g.color FROM child_groups cg
         JOIN groups g ON g.id = cg.group_id WHERE cg.child_id IN (SELECT value FROM json_each(?)) ORDER BY cg.valid_from",
    )
    .bind(id_list(ids))
    .fetch_all(c)
    .await
}

/// Group of a child on a day (ISO dates compare as text)
pub fn group_on<'a>(history: &'a [GroupPeriod], child_id: i64, day: &str) -> Option<&'a GroupPeriod> {
    history.iter().find(|h| h.child_id == child_id && h.valid_from.as_str() <= day && h.valid_to.as_deref().is_none_or(|to| to >= day))
}

/// Sets the group from a day on (`None` = no group any more). The current period ends the day before; a change on the
/// same day replaces it.
pub async fn set_child_group(c: &mut SqliteConnection, child_id: i64, group_id: Option<i64>, from: Date) -> Result<(), ApiError> {
    if let Some(g) = group_id {
        require_active_group(c, g).await?;
    }
    let day = from.to_string();
    let latest: Option<(String, Option<String>, i64)> =
        sqlx::query_as("SELECT valid_from, valid_to, group_id FROM child_groups WHERE child_id = ? ORDER BY valid_from DESC LIMIT 1")
            .bind(child_id)
            .fetch_optional(&mut *c)
            .await?;
    if let Some((valid_from, valid_to, current)) = latest {
        if valid_from > day {
            return Err(ApiError::new(400, format!("Ein Gruppenwechsel muss nach dem letzten Wechsel ({valid_from}) liegen")));
        }
        let open = valid_to.is_none_or(|to| to >= day);
        if open && Some(current) == group_id {
            return Ok(());
        }
        if valid_from == day {
            let sql = match group_id {
                None => "DELETE FROM child_groups WHERE ?1 IS NULL AND child_id = ?2 AND valid_from = ?3",
                Some(_) => "UPDATE child_groups SET group_id = ?1, valid_to = NULL WHERE child_id = ?2 AND valid_from = ?3",
            };
            sqlx::query(sql).bind(group_id).bind(child_id).bind(day).execute(c).await?;
            return Ok(());
        }
        if open {
            sqlx::query("UPDATE child_groups SET valid_to = ? WHERE child_id = ? AND valid_from = ?")
                .bind(add_days(from, -1).to_string())
                .bind(child_id)
                .bind(valid_from)
                .execute(&mut *c)
                .await?;
        }
    }
    if let Some(g) = group_id {
        sqlx::query("INSERT INTO child_groups (child_id, valid_from, group_id) VALUES (?, ?, ?)")
            .bind(child_id)
            .bind(day)
            .bind(g)
            .execute(c)
            .await?;
    }
    Ok(())
}

// --- Guardians -----------------------------------------------------------------------------------

pub async fn child_ids_of_guardian(c: &mut SqliteConnection, user_id: i64) -> Result<Vec<i64>, sqlx::Error> {
    sqlx::query_scalar("SELECT child_id FROM child_guardians WHERE user_id = ?").bind(user_id).fetch_all(c).await
}

pub async fn is_guardian_of(c: &mut SqliteConnection, user_id: i64, child_id: i64) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM child_guardians WHERE user_id = ? AND child_id = ?)")
        .bind(user_id)
        .bind(child_id)
        .fetch_one(c)
        .await
}

/// What a person set about sharing, and whether the team blocked it
#[derive(sqlx::FromRow, Default, Clone)]
pub struct Sharing {
    pub user_id: i64,
    shares: bool,
    pub blocked_at: Option<String>,
    pub blocked_by: Option<i64>,
    pub block_note: Option<String>,
}

impl Sharing {
    /// really shares: switched on and not blocked
    pub fn shares(&self) -> bool {
        self.shares && !self.blocked()
    }

    pub fn blocked(&self) -> bool {
        self.blocked_at.is_some()
    }

    /// for the team
    pub fn to_json(&self) -> Value {
        json!({ "shares": self.shares(), "blocked": self.blocked(), "blockNote": self.block_note, "blockedAt": self.blocked_at })
    }

    /// for the person: without the reason, it is only for the team
    pub fn own_json(&self) -> Value {
        json!({ "shares": self.shares(), "blocked": self.blocked() })
    }
}

/// State per person; whoever never decided does not share
pub async fn sharing_of_all(c: &mut SqliteConnection, ids: &[i64]) -> Result<HashMap<i64, Sharing>, sqlx::Error> {
    let rows: Vec<Sharing> = sqlx::query_as(
        "SELECT user_id, shares, blocked_at, blocked_by, block_note FROM guardian_sharing WHERE user_id IN (SELECT value FROM json_each(?))",
    )
    .bind(id_list(ids))
    .fetch_all(c)
    .await?;
    let mut out: HashMap<i64, Sharing> = ids.iter().map(|id| (*id, Sharing { user_id: *id, ..Default::default() })).collect();
    out.extend(rows.into_iter().map(|r| (r.user_id, r)));
    Ok(out)
}

pub async fn sharing_of(c: &mut SqliteConnection, user_id: i64) -> Result<Sharing, sqlx::Error> {
    Ok(sharing_of_all(c, &[user_id]).await?.remove(&user_id).unwrap_or_default())
}

/// Whose details this person must **not** see: other guardians of the same children and members of the same families
/// unless both share. Empty for the team (`families.view`).
pub async fn hidden_guardians(c: &mut SqliteConnection, viewer: &SessionUser) -> Result<HashSet<i64>, sqlx::Error> {
    if viewer.can("families.view") {
        return Ok(HashSet::new());
    }
    let others: Vec<i64> = sqlx::query_scalar(
        "SELECT user_id FROM child_guardians WHERE child_id IN (SELECT child_id FROM child_guardians WHERE user_id = ?1) AND user_id != ?1
         UNION SELECT user_id FROM family_members WHERE family_id IN (SELECT family_id FROM family_members WHERE user_id = ?1) AND user_id != ?1",
    )
    .bind(viewer.id)
    .fetch_all(&mut *c)
    .await?;
    let own = sharing_of(c, viewer.id).await?.shares();
    let sharing = sharing_of_all(c, &others).await?;
    Ok(others.into_iter().filter(|id| !own || !sharing.get(id).is_some_and(Sharing::shares)).collect())
}

// --- Contact persons -----------------------------------------------------------------------------

#[derive(sqlx::FromRow)]
pub struct PickupPerson {
    pub id: i64,
    pub child_id: i64,
    pub name: String,
    phone: Option<String>,
    relation: Option<String>,
    note: Option<String>,
    valid_until: Option<String>,
    can_pick_up: bool,
    is_emergency: bool,
    pub created_by: Option<i64>,
    created_at: String,
}

impl PickupPerson {
    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id, "childId": self.child_id, "name": self.name, "phone": self.phone, "relation": self.relation, "note": self.note,
            "validUntil": self.valid_until, "canPickUp": self.can_pick_up, "isEmergency": self.is_emergency,
            "createdBy": self.created_by, "createdAt": self.created_at,
        })
    }

    /// for the list of the day
    pub fn day_json(&self) -> Value {
        json!({
            "id": self.id, "name": self.name, "relation": self.relation, "phone": self.phone, "canPickUp": self.can_pick_up,
            "isEmergency": self.is_emergency,
        })
    }

    pub fn visible(&self, hidden: &HashSet<i64>) -> bool {
        self.created_by.is_none_or(|u| !hidden.contains(&u))
    }
}

/// Contact persons still valid on a day, by name
pub async fn pickup_persons(c: &mut SqliteConnection, child_ids: &[i64], day: &str) -> Result<Vec<PickupPerson>, sqlx::Error> {
    sqlx::query_as(
        "SELECT * FROM pickup_persons WHERE child_id IN (SELECT value FROM json_each(?)) AND (valid_until IS NULL OR valid_until >= ?) ORDER BY name",
    )
    .bind(id_list(child_ids))
    .bind(day)
    .fetch_all(c)
    .await
}

pub async fn pickup_person(c: &mut SqliteConnection, id: i64, child_id: i64) -> Result<Option<PickupPerson>, sqlx::Error> {
    sqlx::query_as("SELECT * FROM pickup_persons WHERE id = ? AND child_id = ?").bind(id).bind(child_id).fetch_optional(c).await
}

// --- Households ----------------------------------------------------------------------------------

#[derive(sqlx::FromRow)]
pub struct Family {
    pub id: i64,
    pub name: String,
    pub note: Option<String>,
    created_at: String,
    #[sqlx(skip)]
    pub members: Vec<FamilyMember>,
    #[sqlx(skip)]
    pub children: Vec<FamilyChild>,
}

#[derive(sqlx::FromRow)]
pub struct FamilyMember {
    family_id: i64,
    pub id: i64,
    pub name: String,
    /// `None` when the viewer must not see it
    pub email: Option<String>,
    primary_contact: bool,
}

#[derive(sqlx::FromRow)]
pub struct FamilyChild {
    family_id: i64,
    id: i64,
    first_name: String,
    last_name: String,
    start_date: Option<String>,
    end_date: Option<String>,
}

impl Family {
    pub fn to_json(&self) -> Value {
        let day = today().to_string();
        let members: Vec<Value> = self
            .members
            .iter()
            .map(|m| json!({ "id": m.id, "name": m.name, "email": m.email, "primaryContact": m.primary_contact }))
            .collect();
        let children: Vec<Value> = self
            .children
            .iter()
            .map(|k| json!({ "id": k.id, "firstName": k.first_name, "lastName": k.last_name, "startDate": k.start_date, "endDate": k.end_date }))
            .collect();
        json!({
            "id": self.id, "name": self.name, "note": self.note, "createdAt": self.created_at, "members": members, "children": children,
            "active": self.active_on(&day),
        })
    }

    /// At least one child is still in care, or will be
    pub fn active_on(&self, day: &str) -> bool {
        self.children.iter().any(|k| k.end_date.as_ref().is_none_or(|e| e.is_empty() || e.as_str() >= day))
    }
}

/// Families by name with members (primary contact first) and children; `None` = all
pub async fn family_list(c: &mut SqliteConnection, ids: Option<&[i64]>) -> Result<Vec<Family>, sqlx::Error> {
    let mut rows: Vec<Family> = sqlx::query_as(
        "SELECT id, name, note, created_at FROM families WHERE ?1 IS NULL OR id IN (SELECT value FROM json_each(?1)) ORDER BY name",
    )
    .bind(ids.map(id_list))
    .fetch_all(&mut *c)
    .await?;
    let list = id_list(&rows.iter().map(|f| f.id).collect::<Vec<_>>());
    let members: Vec<FamilyMember> = sqlx::query_as(
        "SELECT m.family_id, u.id, u.name, u.email, m.primary_contact FROM family_members m JOIN users u ON u.id = m.user_id
         WHERE m.family_id IN (SELECT value FROM json_each(?)) ORDER BY m.primary_contact DESC, u.name",
    )
    .bind(&list)
    .fetch_all(&mut *c)
    .await?;
    let children: Vec<FamilyChild> = sqlx::query_as(
        "SELECT f.family_id, k.id, k.first_name, k.last_name, k.start_date, k.end_date FROM family_children f
         JOIN children k ON k.id = f.child_id WHERE f.family_id IN (SELECT value FROM json_each(?)) ORDER BY k.first_name",
    )
    .bind(&list)
    .fetch_all(c)
    .await?;
    let at: HashMap<i64, usize> = rows.iter().enumerate().map(|(i, f)| (f.id, i)).collect();
    for m in members {
        rows[at[&m.family_id]].members.push(m);
    }
    for k in children {
        rows[at[&k.family_id]].children.push(k);
    }
    Ok(rows)
}

pub async fn family(c: &mut SqliteConnection, id: i64) -> Result<Family, ApiError> {
    family_list(c, Some(&[id])).await?.pop().ok_or_else(|| ApiError::new(404, "Familie nicht gefunden"))
}

pub async fn family_ids_of_user(c: &mut SqliteConnection, user_id: i64) -> Result<Vec<i64>, sqlx::Error> {
    sqlx::query_scalar("SELECT family_id FROM family_members WHERE user_id = ?").bind(user_id).fetch_all(c).await
}

/// Highest id: the new families of an import are all above it
pub async fn max_family_id(c: &mut SqliteConnection) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar("SELECT coalesce(max(id), 0) FROM families").fetch_one(c).await
}

pub async fn family_ids_above(c: &mut SqliteConnection, id: i64) -> Result<Vec<i64>, sqlx::Error> {
    sqlx::query_scalar("SELECT id FROM families WHERE id > ? ORDER BY id").bind(id).fetch_all(c).await
}

async fn create_family(c: &mut SqliteConnection, of_child: i64, members: &[i64], children: &[i64]) -> Result<(), sqlx::Error> {
    let last_name: Option<String> =
        sqlx::query_scalar("SELECT last_name FROM children WHERE id = ?").bind(of_child).fetch_optional(&mut *c).await?;
    let id: i64 = sqlx::query_scalar("INSERT INTO families (name) VALUES (?) RETURNING id")
        .bind(format!("Familie {}", last_name.unwrap_or_default()).trim())
        .fetch_one(&mut *c)
        .await?;
    for (i, user) in members.iter().enumerate() {
        sqlx::query("INSERT INTO family_members (family_id, user_id, primary_contact) VALUES (?, ?, ?)")
            .bind(id)
            .bind(user)
            .bind(i == 0)
            .execute(&mut *c)
            .await?;
    }
    for child in children {
        sqlx::query("INSERT INTO family_children (family_id, child_id) VALUES (?, ?)").bind(id).bind(child).execute(&mut *c).await?;
    }
    Ok(())
}

/// Keeps families up to date when a guardian is linked: whichever side has a family brings in the other, neither has
/// one → a new family. Both in different families (e.g. living apart) → no change.
async fn ensure_family_link(c: &mut SqliteConnection, child_id: i64, user_id: i64) -> Result<(), sqlx::Error> {
    let of_child: Vec<i64> =
        sqlx::query_scalar("SELECT family_id FROM family_children WHERE child_id = ?").bind(child_id).fetch_all(&mut *c).await?;
    let of_user = family_ids_of_user(c, user_id).await?;
    let (sql, family, id) = match (of_child.first(), of_user.first()) {
        (Some(f), None) => ("INSERT INTO family_members (family_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING", f, user_id),
        (None, Some(f)) => ("INSERT INTO family_children (family_id, child_id) VALUES (?, ?) ON CONFLICT DO NOTHING", f, child_id),
        (None, None) => return create_family(c, child_id, &[user_id], &[child_id]).await,
        (Some(_), Some(_)) => return Ok(()),
    };
    sqlx::query(sql).bind(family).bind(id).execute(c).await?;
    Ok(())
}

/// Links a guardian to a child without touching families: for a person nobody at the kita has checked yet, who must
/// not land in a household that was there before (and see its members and children)
pub async fn link_guardian_only(c: &mut SqliteConnection, child_id: i64, user_id: i64) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO child_guardians (child_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING")
        .bind(child_id)
        .bind(user_id)
        .execute(c)
        .await?;
    Ok(())
}

/// Links a guardian to a child, or changes the relation
pub async fn link_guardian(c: &mut SqliteConnection, child_id: i64, user_id: i64, relation: Option<String>) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO child_guardians (child_id, user_id, relation) VALUES (?, ?, ?)
         ON CONFLICT (child_id, user_id) DO UPDATE SET relation = excluded.relation",
    )
    .bind(child_id)
    .bind(user_id)
    .bind(relation)
    .execute(&mut *c)
    .await?;
    ensure_family_link(c, child_id, user_id).await
}

// --- Consents ------------------------------------------------------------------------------------

/// The consent to health data is always there and cannot be configured: explicit consent (Art. 9 (2) a GDPR). When it
/// is withdrawn, the kita has no legal basis any more and deletes the data at once (Art. 17 (1) b).
pub const HEALTH_CONSENT_KEY: &str = "gesundheit";
const HEALTH_CONSENT_LABEL: &str = "Gesundheitsangaben (Allergien, Hinweise)";
const HEALTH_CONSENT_HINT: &str = "Damit das Team im Notfall richtig handeln kann, speichert die Kita Allergien und wichtige Hinweise zu deinem Kind. \
Rechtsgrundlage ist deine ausdrückliche Einwilligung (Art. 9 Abs. 2 lit. a DSGVO). Du kannst jederzeit widerrufen – die Angaben werden dann sofort gelöscht.";

#[derive(Clone)]
pub struct ConsentKind {
    pub key: String,
    pub label: String,
    pub hint: String,
    pub archived: bool,
}

impl ConsentKind {
    fn new(key: &str, label: &str, hint: &str) -> Self {
        Self { key: key.into(), label: label.into(), hint: hint.into(), archived: false }
    }

    /// as stored in the settings: `archived` only when set
    fn stored(&self) -> Value {
        let mut v = json!({ "key": self.key, "label": self.label, "hint": self.hint });
        if self.archived {
            v["archived"] = json!(true);
        }
        v
    }
}

/// How many answers per kind, in the order the database returns them
pub async fn consent_usage(c: &mut SqliteConnection) -> Result<Vec<(String, i64)>, sqlx::Error> {
    let kinds: Vec<String> = sqlx::query_scalar("SELECT kind FROM child_consents").fetch_all(c).await?;
    let mut out: Vec<(String, i64)> = Vec::new();
    for k in kinds {
        match out.iter_mut().find(|(key, _)| *key == k) {
            Some((_, n)) => *n += 1,
            None => out.push((k, 1)),
        }
    }
    Ok(out)
}

/// Configured kinds including archived ones. Answers to kinds that are not configured (any more) appear as archived,
/// so that no answer disappears.
pub async fn all_consent_kinds(c: &mut SqliteConnection) -> Result<Vec<ConsentKind>, sqlx::Error> {
    let mut all = match &settings::get_in(c).await?["consentKinds"] {
        Value::Array(kinds) => kinds
            .iter()
            .map(|k| ConsentKind {
                archived: k["archived"].as_bool().unwrap_or(false),
                ..ConsentKind::new(
                    k["key"].as_str().unwrap_or_default(),
                    k["label"].as_str().unwrap_or_default(),
                    k["hint"].as_str().unwrap_or_default(),
                )
            })
            .collect(),
        _ => vec![
            ConsentKind::new("fotos_intern", "Fotos in der Kita", "Portfolio, Aushänge, Fotos in der App (nur für Familien der Kita)"),
            ConsentKind::new("fotos_extern", "Fotos nach außen", "Website, Flyer, Presse"),
        ],
    };
    for (key, _) in consent_usage(c).await? {
        if key != HEALTH_CONSENT_KEY && !all.iter().any(|k| k.key == key) {
            // names of the kinds that used to be built in
            let label = match key.as_str() {
                "ausfluege" => "Ausflüge",
                "sonnencreme" => "Sonnencreme",
                "zecken" => "Zecken entfernen",
                other => other,
            };
            all.push(ConsentKind { archived: true, ..ConsentKind::new(&key, label, "") });
        }
    }
    Ok(all)
}

pub async fn consent_label(c: &mut SqliteConnection, key: &str) -> Result<String, sqlx::Error> {
    if key == HEALTH_CONSENT_KEY {
        return Ok(HEALTH_CONSENT_LABEL.into());
    }
    Ok(all_consent_kinds(c).await?.into_iter().find(|k| k.key == key).map_or_else(|| key.into(), |k| k.label))
}

/// Key for a new entry of a list in the settings: „Fotos & Video“ → `fotos_video`; `_2`, `_3` … when taken
pub fn key_from_label(label: &str, fallback: &str, taken: &mut HashSet<String>) -> String {
    let plain = label.to_lowercase().replace('ä', "ae").replace('ö', "oe").replace('ü', "ue").replace('ß', "ss");
    let words: Vec<&str> = plain.split(|c: char| !(c.is_ascii_lowercase() || c.is_ascii_digit())).filter(|w| !w.is_empty()).collect();
    let mut base: String = words.join("_").chars().take(40).collect();
    if base.is_empty() {
        base = fallback.into();
    }
    let mut key = base.clone();
    let mut i = 2;
    while !taken.insert(key.clone()) {
        key = format!("{base}_{i}");
        i += 1;
    }
    key
}

/// One entry of the form: `key` is missing for new kinds
pub struct ConsentKindInput {
    pub key: Option<String>,
    pub label: String,
    pub hint: String,
    pub archived: bool,
}

/// Saves the kinds in the given order. Kinds with answers cannot be left out, only archived.
pub async fn save_consent_kinds(c: &mut SqliteConnection, input: Vec<ConsentKindInput>) -> Result<Vec<ConsentKind>, ApiError> {
    let existing = all_consent_kinds(c).await?;
    let usage = consent_usage(c).await?;
    let labels: HashSet<String> = input.iter().map(|k| k.label.to_lowercase()).collect();
    if labels.len() != input.len() {
        return Err(ApiError::new(400, "Bezeichnungen müssen eindeutig sein"));
    }
    let mut keys = HashSet::new();
    if !input.iter().filter_map(|k| k.key.as_ref()).all(|k| keys.insert(k.clone())) {
        return Err(ApiError::new(400, "Jedes Einverständnis darf nur einmal vorkommen"));
    }
    if let Some(k) = input.iter().filter_map(|k| k.key.as_ref()).find(|k| !existing.iter().any(|e| e.key == **k)) {
        return Err(ApiError::new(400, format!("Unbekanntes Einverständnis: {k}")));
    }
    let answered = |key: &str| usage.iter().any(|(k, _)| k == key);
    let removed: Vec<&str> = existing.iter().filter(|e| !keys.contains(&e.key) && answered(&e.key)).map(|e| e.label.as_str()).collect();
    if !removed.is_empty() {
        return Err(ApiError::new(409, format!("Schon beantwortet, daher nur archivierbar: {}", removed.join(", "))));
    }
    // keys of removed kinds stay reserved: old requests may still point to them
    let mut taken: HashSet<String> = existing.into_iter().map(|e| e.key).chain(usage.into_iter().map(|u| u.0)).collect();
    taken.insert(HEALTH_CONSENT_KEY.into());
    let next: Vec<ConsentKind> = input
        .into_iter()
        .map(|k| {
            let key = k.key.unwrap_or_else(|| key_from_label(&k.label, "einverstaendnis", &mut taken));
            ConsentKind { key, label: k.label, hint: k.hint, archived: k.archived }
        })
        .collect();
    let mut patch = Map::new();
    patch.insert("consentKinds".into(), next.iter().map(ConsentKind::stored).collect());
    settings::update_in(c, &patch).await?;
    Ok(next)
}

/// Consents per child: all active kinds and the one for health data (no row = not answered yet, not: refused), archived
/// ones only with an answer. `hidden`: people whose names must not appear as `changedBy`.
pub async fn consents_of(c: &mut SqliteConnection, child_ids: &[i64], hidden: &HashSet<i64>) -> Result<Vec<Value>, sqlx::Error> {
    if child_ids.is_empty() {
        return Ok(vec![]);
    }
    let mut kinds = all_consent_kinds(c).await?;
    kinds.push(ConsentKind::new(HEALTH_CONSENT_KEY, HEALTH_CONSENT_LABEL, HEALTH_CONSENT_HINT));
    type Row = (i64, String, bool, Option<i64>, Option<String>, String);
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT cc.child_id, cc.kind, cc.granted, cc.changed_by, u.name, cc.changed_at FROM child_consents cc
         LEFT JOIN users u ON u.id = cc.changed_by WHERE cc.child_id IN (SELECT value FROM json_each(?))",
    )
    .bind(id_list(child_ids))
    .fetch_all(c)
    .await?;
    let mut out = Vec::new();
    for child_id in child_ids {
        for k in &kinds {
            let row = rows.iter().find(|r| r.0 == *child_id && r.1 == k.key);
            if k.archived && row.is_none() {
                continue;
            }
            out.push(json!({
                "childId": child_id, "kind": k.key, "label": k.label, "hint": k.hint, "archived": k.archived,
                "granted": row.map(|r| r.2),
                "changedBy": row.filter(|r| r.3.is_none_or(|u| !hidden.contains(&u))).and_then(|r| r.4.as_ref()),
                "changedAt": row.map(|r| &r.5),
            }));
        }
    }
    Ok(out)
}

/// `Some(granted)` or `None` when not answered yet
pub async fn consent(c: &mut SqliteConnection, child_id: i64, kind: &str) -> Result<Option<bool>, sqlx::Error> {
    sqlx::query_scalar("SELECT granted FROM child_consents WHERE child_id = ? AND kind = ?")
        .bind(child_id)
        .bind(kind)
        .fetch_optional(c)
        .await
}

pub async fn has_health_consent(c: &mut SqliteConnection, child_id: i64) -> Result<bool, sqlx::Error> {
    Ok(consent(c, child_id, HEALTH_CONSENT_KEY).await? == Some(true))
}

pub async fn set_consent(c: &mut SqliteConnection, child_id: i64, kind: &str, granted: bool, by: Option<i64>) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO child_consents (child_id, kind, granted, changed_by, changed_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (child_id, kind) DO UPDATE SET granted = excluded.granted, changed_by = excluded.changed_by, changed_at = excluded.changed_at",
    )
    .bind(child_id)
    .bind(kind)
    .bind(granted)
    .bind(by)
    .bind(crate::iso_now())
    .execute(c)
    .await?;
    Ok(())
}

/// For the log instead of the health data itself: the log is never deleted and readable with `audit.view`
pub fn redact(v: Option<&str>) -> Value {
    if v.is_none_or(str::is_empty) { Value::Null } else { json!("(vertraulich)") }
}

// --- Change requests -----------------------------------------------------------------------------

#[derive(sqlx::FromRow)]
pub struct ChangeRequest {
    pub id: i64,
    pub child_id: i64,
    pub requested_by: Option<i64>,
    message: String,
    /// set when a consent is to be given later; handling the request with „erledigt“ gives it
    pub consent_kind: Option<String>,
    pub status: String,
    response: Option<String>,
    handled_by: Option<i64>,
    handled_at: Option<String>,
    created_at: String,
    requested_by_name: Option<String>,
    handled_by_name: Option<String>,
}

impl ChangeRequest {
    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id, "childId": self.child_id, "requestedBy": self.requested_by, "message": self.message,
            "consentKind": self.consent_kind, "status": self.status, "response": self.response, "handledBy": self.handled_by,
            "handledAt": self.handled_at, "createdAt": self.created_at, "requestedByName": self.requested_by_name,
            "handledByName": self.handled_by_name,
        })
    }
}

const CHANGE_REQUESTS: &str = "SELECT r.*, q.name AS requested_by_name, h.name AS handled_by_name FROM child_change_requests r
     LEFT JOIN users q ON q.id = r.requested_by LEFT JOIN users h ON h.id = r.handled_by";

/// Requests about these children, newest first, without those of `hidden` guardians
pub async fn change_requests(
    c: &mut SqliteConnection,
    child_ids: &[i64],
    hidden: &HashSet<i64>,
) -> Result<Vec<ChangeRequest>, sqlx::Error> {
    let mut rows: Vec<ChangeRequest> =
        sqlx::query_as(AssertSqlSafe(format!("{CHANGE_REQUESTS} WHERE r.child_id IN (SELECT value FROM json_each(?)) ORDER BY r.id DESC")))
            .bind(id_list(child_ids))
            .fetch_all(c)
            .await?;
    rows.retain(|r| r.requested_by.is_none_or(|u| !hidden.contains(&u)));
    Ok(rows)
}

pub async fn open_change_requests(c: &mut SqliteConnection) -> Result<Vec<ChangeRequest>, sqlx::Error> {
    sqlx::query_as(AssertSqlSafe(format!("{CHANGE_REQUESTS} WHERE r.status = 'offen' ORDER BY r.id DESC"))).fetch_all(c).await
}

pub async fn change_request(c: &mut SqliteConnection, id: i64) -> Result<Option<ChangeRequest>, sqlx::Error> {
    sqlx::query_as(AssertSqlSafe(format!("{CHANGE_REQUESTS} WHERE r.id = ?"))).bind(id).fetch_optional(c).await
}

// --- Search --------------------------------------------------------------------------------------

/// Index of children: name and contact persons. Who may find a child by a contact person is checked in `child_hits`.
pub async fn child_documents(db: &SqlitePool) -> Result<Vec<Doc>, sqlx::Error> {
    let mut c = db.acquire().await?;
    let pickups: Vec<(i64, String)> = sqlx::query_as("SELECT child_id, name FROM pickup_persons").fetch_all(&mut *c).await?;
    let mut names: HashMap<i64, Vec<Option<String>>> = HashMap::new();
    for (child, name) in pickups {
        names.entry(child).or_default().push(Some(name));
    }
    let rows: Vec<Child> = sqlx::query_as("SELECT * FROM children").fetch_all(&mut *c).await?;
    Ok(rows.into_iter().map(|k| Doc { id: k.id, title: k.name(), text: names.remove(&k.id).unwrap_or_default() }).collect())
}

/// Search: the team (`families.view`) finds all children, guardians only their own
pub async fn child_hits(db: &SqlitePool, me: &SessionUser, terms: &Terms<'_>, ids: &HashSet<i64>) -> Result<Vec<Hit>, sqlx::Error> {
    let team = me.can("families.view");
    if !team && !me.can("children.own") {
        return Ok(vec![]);
    }
    let mut c = db.acquire().await?;
    let mut wanted: Vec<i64> = ids.iter().copied().collect();
    if !team {
        let own = child_ids_of_guardian(&mut c, me.id).await?;
        wanted.retain(|id| own.contains(id));
    }
    if wanted.is_empty() {
        return Ok(vec![]);
    }
    let hidden = hidden_guardians(&mut c, me).await?;
    let pickups = pickup_persons(&mut c, &wanted, "").await?;
    let history = group_history(&mut c, &wanted).await?;
    let day = today().to_string();
    let mut out = Vec::new();
    for k in children_by_ids(&mut c, &wanted).await? {
        let contacts: Vec<&str> = pickups.iter().filter(|p| p.child_id == k.id && p.visible(&hidden)).map(|p| p.name.as_str()).collect();
        let name = k.name();
        // the index knows all contact persons: no hit through one that another guardian does not share
        if !team && !terms.matches(std::iter::once(name.as_str()).chain(contacts.iter().copied())) {
            continue;
        }
        let ended = k.end_date.as_ref().is_some_and(|e| !e.is_empty() && *e < day);
        let mut parts: Vec<String> = Vec::new();
        if ended {
            parts.push("ausgeschieden".into());
        } else if let Some(g) = group_on(&history, k.id, &day) {
            parts.push(g.name.clone());
        }
        let found: Vec<&str> = contacts.into_iter().filter(|n| team && terms.matches([*n])).collect();
        if !found.is_empty() {
            parts.push(format!("Abholung: {}", found.join(", ")));
        }
        out.push(Hit {
            id: k.id,
            title: name,
            subtitle: Some(parts.join(" · ")).filter(|s| !s.is_empty()),
            link: if team { format!("/kinder/{}", k.id) } else { "/meine-kinder".into() },
        });
    }
    Ok(out)
}

/// Index of families: name, guardians, children
pub async fn family_documents(db: &SqlitePool) -> Result<Vec<Doc>, sqlx::Error> {
    let families = family_list(&mut *db.acquire().await?, None).await?;
    Ok(families
        .into_iter()
        .map(|f| {
            let members = f.members.into_iter().map(|m| Some(m.name));
            let children = f.children.into_iter().map(|k| Some(format!("{} {}", k.first_name, k.last_name)));
            Doc { id: f.id, title: f.name, text: members.chain(children).collect() }
        })
        .collect())
}

pub async fn family_hits(db: &SqlitePool, me: &SessionUser, ids: &HashSet<i64>) -> Result<Vec<Hit>, sqlx::Error> {
    if !me.can("families.view") {
        return Ok(vec![]);
    }
    let wanted: Vec<i64> = ids.iter().copied().collect();
    Ok(family_list(&mut *db.acquire().await?, Some(&wanted))
        .await?
        .into_iter()
        .map(|f| {
            let names: Vec<&str> =
                f.members.iter().map(|m| m.name.as_str()).chain(f.children.iter().map(|k| k.first_name.as_str())).collect();
            Hit {
                id: f.id,
                subtitle: Some(names.join(", ")).filter(|s| !s.is_empty()),
                link: format!("/familien?familie={}", f.id),
                title: f.name,
            }
        })
        .collect())
}

// --- Retention -----------------------------------------------------------------------------------

/// Daily: allergies and care notes of children who left more than `healthRetentionMonths` ago are deleted, the child
/// stays. Without an end date nothing expires. Returns how many children were affected.
pub async fn apply_health_retention(db: &SqlitePool, now: Date) -> Result<usize, sqlx::Error> {
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let months = settings::get_in(&mut tx).await?["healthRetentionMonths"].as_i64().and_then(|m| i32::try_from(m).ok()).unwrap_or(3);
    let due: Vec<Child> =
        sqlx::query_as("SELECT * FROM children WHERE end_date < ? AND (allergies IS NOT NULL OR care_notes IS NOT NULL) ORDER BY id")
            .bind(add_months(now, -months).to_string())
            .fetch_all(&mut *tx)
            .await?;
    for k in &due {
        sqlx::query("UPDATE children SET allergies = NULL, care_notes = NULL WHERE id = ?").bind(k.id).execute(&mut *tx).await?;
        let end = k.end_date.as_deref().unwrap_or_default();
        let summary = format!("Allergien/Hinweise nach Austritt ({end}) und Löschfrist gelöscht: {}", k.name());
        audit::write(&mut *tx, None, "child.healthDataExpired", "child", Some(k.id.to_string()), &summary).await?;
    }
    tx.commit().await?;
    Ok(due.len())
}

// --- One-time steps at start-up ------------------------------------------------------------------

/// Runs only once per database
async fn first_time(c: &mut SqliteConnection, flag: &str) -> Result<bool, sqlx::Error> {
    let r = sqlx::query("INSERT INTO app_settings (key, value) VALUES (?, 'true') ON CONFLICT DO NOTHING").bind(flag).execute(c).await?;
    Ok(r.rows_affected() > 0)
}

/// Children and guardians connected through links, in the order of the links
fn components(links: &[(i64, i64)]) -> Vec<(Vec<i64>, Vec<i64>)> {
    // label per link: links with a common child or guardian get the same one
    let mut label: Vec<usize> = (0..links.len()).collect();
    loop {
        let mut changed = false;
        for i in 0..links.len() {
            for j in 0..i {
                if label[i] != label[j] && (links[i].0 == links[j].0 || links[i].1 == links[j].1) {
                    let (low, high) = (label[i].min(label[j]), label[i].max(label[j]));
                    label.iter_mut().filter(|l| **l == high).for_each(|l| *l = low);
                    changed = true;
                }
            }
        }
        if !changed {
            break;
        }
    }
    let mut out: Vec<(usize, Vec<i64>, Vec<i64>)> = Vec::new();
    for (i, (child, user)) in links.iter().enumerate() {
        let at = out.iter().position(|o| o.0 == label[i]).unwrap_or_else(|| {
            out.push((label[i], vec![], vec![]));
            out.len() - 1
        });
        if !out[at].1.contains(child) {
            out[at].1.push(*child);
        }
        if !out[at].2.contains(user) {
            out[at].2.push(*user);
        }
    }
    out.into_iter().map(|(_, children, people)| (children, people)).collect()
}

/// Forms families from the links between children and guardians, one per connected group. Only once, so that later
/// changes by hand stay.
pub async fn backfill(db: &SqlitePool) -> Result<(), sqlx::Error> {
    let mut tx = db.begin_with(IMMEDIATE).await?;
    if first_time(&mut tx, "migration.familiesBackfilled").await? {
        let links: Vec<(i64, i64)> =
            sqlx::query_as("SELECT child_id, user_id FROM child_guardians ORDER BY child_id, user_id").fetch_all(&mut *tx).await?;
        for (children, people) in components(&links) {
            create_family(&mut tx, children[0], &people, &children).await?;
        }
    }
    tx.commit().await
}

/// Moves an existing kita to the rights for health data, once:
/// 1. Stored rights: whoever could see children also saw allergies and gets `health.view`; whoever could manage them
///    gets `health.manage`. Later changes by the kita stay.
/// 2. Older log entries: health data is replaced by „(vertraulich)“.
pub async fn migrate_health_data(db: &SqlitePool) -> Result<(), sqlx::Error> {
    let mut tx = db.begin_with(IMMEDIATE).await?;
    if first_time(&mut tx, "migration.healthData.v1").await? {
        if let Value::Object(mut matrix) = settings::get_in(&mut tx).await?["rolePermissions"].take() {
            for perms in matrix.values_mut().filter_map(Value::as_array_mut) {
                let has = |p: &[Value], key: &str| p.iter().any(|x| x == key);
                let manage = has(perms, "families.manage");
                if (manage || has(perms, "families.view")) && !has(perms, "health.view") {
                    perms.push(json!("health.view"));
                }
                if manage && !has(perms, "health.manage") {
                    perms.push(json!("health.manage"));
                }
            }
            let mut patch = Map::new();
            patch.insert("rolePermissions".into(), Value::Object(matrix));
            settings::update_in(&mut tx, &patch).await?;
        }
        let rows: Vec<(i64, String)> = sqlx::query_as(
            "SELECT id, changes FROM audit_log WHERE entity_type = 'child' AND action IN ('child.careInfo', 'child.careInfoDeleted') AND changes IS NOT NULL",
        )
        .fetch_all(&mut *tx)
        .await?;
        for (id, changes) in rows {
            sqlx::query("UPDATE audit_log SET changes = ? WHERE id = ?").bind(redact_changes(&changes)).bind(id).execute(&mut *tx).await?;
        }
    }
    tx.commit().await
}

/// `{ field: [before, after] }` with every value redacted; something else is dropped rather than kept readable
fn redact_changes(changes: &str) -> Option<String> {
    let Ok(Value::Object(fields)) = serde_json::from_str(changes) else { return None };
    let hide = |v: &Value| if v.is_null() || v == "" { Value::Null } else { json!("(vertraulich)") };
    let out: Map<String, Value> = fields.into_iter().map(|(k, v)| (k, json!([hide(&v[0]), hide(&v[1])]))).collect();
    Some(Value::Object(out).to_string())
}

/// Date from the form or the database for `set_child_group`
pub fn group_start(candidates: [Option<String>; 2]) -> Result<Date, sqlx::Error> {
    candidates.into_iter().flatten().find(|s| !s.is_empty()).map_or_else(|| Ok(today()), |s| db_date(&s))
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn db() -> SqlitePool {
        let m = crate::db::Migrations::load(&crate::db::default_migrations_dir()).unwrap();
        let db = crate::db::open(":memory:", &m).await.unwrap();
        sqlx::query("INSERT INTO children (id, first_name, last_name) VALUES (1, 'Mia', 'A'), (2, 'Tom', 'B'), (3, 'Ida', 'C')")
            .execute(&db)
            .await
            .unwrap();
        for id in 1..=4 {
            sqlx::query("INSERT INTO users (id, email, name, password_hash) VALUES (?1, ?1 || '@x.example', 'P' || ?1, '')")
                .bind(id)
                .execute(&db)
                .await
                .unwrap();
        }
        db
    }

    #[test]
    fn connected_groups() {
        // 1–10, 2–11, 3–10, 3–11 connect everything only through the last child; 4–12 is on its own
        let links = [(1, 10), (2, 11), (3, 10), (3, 11), (4, 12)];
        assert_eq!(components(&links), vec![(vec![1, 2, 3], vec![10, 11]), (vec![4], vec![12])]);
        assert!(components(&[]).is_empty());
    }

    #[test]
    fn keys_from_labels() {
        let mut taken = HashSet::from(["gesundheit".to_string()]);
        assert_eq!(key_from_label("Fotos & Video", "einverstaendnis", &mut taken), "fotos_video");
        assert_eq!(key_from_label("Fotos – Video!", "einverstaendnis", &mut taken), "fotos_video_2");
        assert_eq!(key_from_label("Gesundheit", "einverstaendnis", &mut taken), "gesundheit_2");
        assert_eq!(key_from_label("Ausflüge & Spaß", "einverstaendnis", &mut taken), "ausfluege_spass");
        assert_eq!(key_from_label("???", "einverstaendnis", &mut taken), "einverstaendnis");
    }

    #[test]
    fn log_values_are_redacted() {
        assert_eq!(
            redact_changes(r#"{"allergies":["Nuss",null],"careNotes":["","neu"]}"#).unwrap(),
            r#"{"allergies":["(vertraulich)",null],"careNotes":[null,"(vertraulich)"]}"#
        );
        assert_eq!(redact_changes("Nuss"), None);
    }

    #[tokio::test]
    async fn only_mutual_sharing_shows_the_other_guardian() {
        let db = db().await;
        let mut c = db.acquire().await.unwrap();
        for user in [1, 2] {
            link_guardian(&mut c, 1, user, None).await.unwrap();
        }
        // person 3 only through the family, person 4 not at all
        sqlx::query("INSERT INTO family_members (family_id, user_id) SELECT family_id, 3 FROM family_children WHERE child_id = 1")
            .execute(&mut *c)
            .await
            .unwrap();
        let viewer = |permissions| SessionUser {
            id: 1,
            email: "1@x.example".into(),
            name: "P1".into(),
            roles: vec![],
            permissions,
            is_service: false,
        };
        let guardian = viewer(vec!["children.own"]);
        let share = "INSERT INTO guardian_sharing (user_id, shares, blocked_at) VALUES (?, ?, ?)
                     ON CONFLICT (user_id) DO UPDATE SET shares = excluded.shares, blocked_at = excluded.blocked_at";
        assert_eq!(hidden_guardians(&mut c, &guardian).await.unwrap(), HashSet::from([2, 3]));
        assert!(hidden_guardians(&mut c, &viewer(vec!["families.view"])).await.unwrap().is_empty());
        // one side only is not enough, in either direction
        sqlx::query(share).bind(2).bind(true).bind(None::<String>).execute(&mut *c).await.unwrap();
        assert_eq!(hidden_guardians(&mut c, &guardian).await.unwrap(), HashSet::from([2, 3]));
        sqlx::query(share).bind(1).bind(true).bind(None::<String>).execute(&mut *c).await.unwrap();
        assert_eq!(hidden_guardians(&mut c, &guardian).await.unwrap(), HashSet::from([3]));
        // a block by the team wins over the switch
        sqlx::query(share).bind(2).bind(true).bind("2027-01-01").execute(&mut *c).await.unwrap();
        assert_eq!(hidden_guardians(&mut c, &guardian).await.unwrap(), HashSet::from([2, 3]));
    }

    #[tokio::test]
    async fn group_changes_close_the_period_before() {
        let db = db().await;
        let mut c = db.acquire().await.unwrap();
        sqlx::query("INSERT INTO groups (id, name) VALUES (1, 'Igel'), (2, 'Bären')").execute(&mut *c).await.unwrap();
        let day = |s: &str| s.parse::<Date>().unwrap();
        set_child_group(&mut c, 1, Some(1), day("2027-01-01")).await.unwrap();
        set_child_group(&mut c, 1, Some(2), day("2027-03-01")).await.unwrap();
        assert!(set_child_group(&mut c, 1, Some(1), day("2027-02-01")).await.is_err());
        set_child_group(&mut c, 1, None, day("2027-05-01")).await.unwrap();
        let history = group_history(&mut c, &[1]).await.unwrap();
        let name = |d: &str| group_on(&history, 1, d).map(|g| g.name.as_str());
        assert_eq!((name("2026-12-31"), name("2027-02-28"), name("2027-03-01")), (None, Some("Igel"), Some("Bären")));
        assert_eq!((name("2027-04-30"), name("2027-05-01")), (Some("Bären"), None));
    }

    #[tokio::test]
    async fn start_up_steps_run_once() {
        let db = db().await;
        sqlx::query("INSERT INTO child_guardians (child_id, user_id) VALUES (1, 1), (1, 2), (3, 4)").execute(&db).await.unwrap();
        let count = || async { sqlx::query_scalar::<_, i64>("SELECT count(*) FROM families").fetch_one(&db).await.unwrap() };
        // `open` already set the marker
        backfill(&db).await.unwrap();
        assert_eq!(count().await, 0);
        sqlx::query("DELETE FROM app_settings").execute(&db).await.unwrap();
        backfill(&db).await.unwrap();
        backfill(&db).await.unwrap();
        assert_eq!(count().await, 2);
    }
}
