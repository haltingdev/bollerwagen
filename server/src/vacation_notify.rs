//! Notifications about leave (inbox, email and push as each person has set). Sick notes are health data: only to the
//! person and to head and board.

use sqlx::SqlitePool;

use crate::auth::{self, SessionUser};
use crate::dates::german;
use crate::notifications::{NotifyInput, notify};
use crate::vacation::{Listed, db_date, sees_sickness};
use crate::{ApiError, AppState};

fn is_off(r: &Listed) -> bool {
    r.leave.kind == "overtime_off"
}

fn what(r: &Listed) -> &'static str {
    if is_off(r) { "Überstundenabbau" } else { "Urlaub" }
}

fn request(r: &Listed) -> &'static str {
    if is_off(r) { "Antrag auf Überstundenabbau" } else { "Urlaubsantrag" }
}

fn sick_label(r: &Listed) -> &'static str {
    if r.leave.kind == "child_sick" { "Kind krank" } else { "Krank" }
}

fn span(r: &Listed) -> Result<String, sqlx::Error> {
    let l = &r.leave;
    let (start, end) = (german(db_date(&l.start_date)?), german(db_date(&l.end_date)?));
    Ok(if l.start_date == l.end_date {
        format!("{start}{}", if l.start_half { " (halber Tag)" } else { "" })
    } else {
        format!("{start}{} – {end}{}", if l.start_half { " (ab mittags)" } else { "" }, if l.end_half { " (bis mittags)" } else { "" })
    })
}

fn details(r: &Listed) -> Result<String, sqlx::Error> {
    let days = format!("{} {}", r.days.to_string().replace('.', ","), if r.days == 1.0 { "Tag" } else { "Tage" });
    let mut out = format!("Zeitraum: {}\n{}: {days}", span(r)?, if is_off(r) { "Arbeitstage" } else { "Urlaubstage" });
    if let Some(c) = r.leave.comment.as_deref().filter(|c| !c.is_empty()) {
        out += &format!("\nKommentar: {c}");
    }
    Ok(out)
}

/// Active people for whom `wanted` holds, without `except`
async fn people(db: &SqlitePool, except: &[i64], wanted: fn(&SessionUser) -> bool) -> Result<Vec<i64>, sqlx::Error> {
    let mut out = Vec::new();
    for id in sqlx::query_scalar::<_, i64>("SELECT id FROM users WHERE active = 1").fetch_all(db).await? {
        if !except.contains(&id) && auth::load_user(db, id).await?.is_some_and(|u| wanted(&u)) {
            out.push(id);
        }
    }
    Ok(out)
}

/// Who decides about leave (the board, depending on the settings also the head), without the person who caused it
async fn deciders(db: &SqlitePool, except: i64) -> Result<Vec<i64>, sqlx::Error> {
    people(db, &[except], |u| u.can("vacation.decide")).await
}

/// Who sees sick notes and replans the day (seeing all accounts or editing the roster)
async fn sickness_watchers(db: &SqlitePool, except: &[i64]) -> Result<Vec<i64>, sqlx::Error> {
    people(db, except, |u| !u.is_service && sees_sickness(u)).await
}

fn message(user_ids: Vec<i64>, kind: impl Into<String>, title: String, body: String, link: &str) -> NotifyInput {
    NotifyInput {
        user_ids,
        category: "urlaub".into(),
        kind: kind.into(),
        title,
        body: Some(body),
        link: Some(link.into()),
        subject_id: None,
        mail: None,
    }
}

pub async fn new_request(state: &AppState, db: &SqlitePool, r: &Listed) -> Result<(), ApiError> {
    let (name, app) = (&r.leave.user_name, &state.app_url);
    let title = format!("Neuer {}: {name}", request(r));
    let text = format!("{name} hat {} beantragt.\n\n{}\n\nZur Entscheidung: {app}/urlaub/antraege", what(r), details(r)?);
    let mail = Some((title.clone(), text));
    notify(
        state,
        db,
        &NotifyInput { mail, ..message(deciders(db, r.leave.user_id).await?, "vacation.requested", title, span(r)?, "/urlaub/antraege") },
    )
    .await
}

pub async fn decision(state: &AppState, db: &SqlitePool, r: &Listed, decision: &str, by: &str) -> Result<(), ApiError> {
    let (name, app, request) = (&r.leave.user_name, &state.app_url, request(r));
    let note = r.leave.decision_note.as_deref().filter(|n| !n.is_empty()).map(|n| format!("Notiz: {n}"));
    let title = format!("Dein {request} wurde {decision}");
    let text = format!(
        "Hallo {name},\n\ndein {request} wurde von {by} {decision}.\n\n{}{}\n\n{app}/urlaub",
        details(r)?,
        note.as_ref().map(|n| format!("\n{n}")).unwrap_or_default()
    );
    let body = [Some(span(r)?), note].into_iter().flatten().collect::<Vec<_>>().join(" · ");
    let mail = Some((title.clone(), text));
    notify(state, db, &NotifyInput { mail, ..message(vec![r.leave.user_id], format!("vacation.{decision}"), title, body, "/urlaub") }).await
}

pub async fn entered_on_behalf(state: &AppState, db: &SqlitePool, r: &Listed, approved: bool, by: &str) -> Result<(), ApiError> {
    let (name, app) = (&r.leave.user_name, &state.app_url);
    let title = if approved { format!("{} für dich eingetragen", what(r)) } else { format!("{} für dich angelegt", request(r)) };
    let done = match (approved, is_off(r)) {
        (true, true) => "genehmigten Überstundenabbau eingetragen".into(),
        (true, false) => "genehmigten Urlaub eingetragen".into(),
        (false, _) => format!("einen {} angelegt", request(r)),
    };
    let text = format!("Hallo {name},\n\n{by} hat für dich {done}.\n\n{}\n\n{app}/urlaub", details(r)?);
    let mail = Some((title.clone(), text));
    notify(
        state,
        db,
        &NotifyInput { mail, ..message(vec![r.leave.user_id], "vacation.onBehalf", title, format!("{} · von {by}", span(r)?), "/urlaub") },
    )
    .await
}

/// If the person cancels, those who decide are told, otherwise the person
pub async fn cancelled(state: &AppState, db: &SqlitePool, r: &Listed, by: &SessionUser) -> Result<(), ApiError> {
    let (l, app) = (&r.leave, &state.app_url);
    let (name, own) = (&l.user_name, by.id == l.user_id);
    if l.is_sick() {
        let (to, title) = if own {
            (sickness_watchers(db, &[l.user_id]).await?, format!("Krankmeldung zurückgezogen: {name}"))
        } else {
            (vec![l.user_id], format!("{} hat deine Krankmeldung gelöscht", by.name))
        };
        return notify(state, db, &message(to, "sick.withdrawn", title, span(r)?, "/urlaub/krank")).await;
    }
    if own {
        let title = format!("{} storniert: {name}", what(r));
        let text =
            format!("{name} hat {} storniert.\n\n{}", if is_off(r) { "einen Überstundenabbau" } else { "einen Urlaub" }, details(r)?);
        let mail = Some((title.clone(), text));
        return notify(
            state,
            db,
            &NotifyInput { mail, ..message(deciders(db, l.user_id).await?, "vacation.cancelled", title, span(r)?, "/urlaub/antraege") },
        )
        .await;
    }
    let title = format!("Dein {} wurde storniert", what(r));
    let text = format!("Hallo {name},\n\n{} hat deinen {} storniert.\n\n{}\n\n{app}/urlaub", by.name, what(r), details(r)?);
    let mail = Some((title.clone(), text));
    notify(
        state,
        db,
        &NotifyInput {
            mail,
            ..message(vec![l.user_id], "vacation.cancelled", title, format!("{} · von {}", span(r)?, by.name), "/urlaub")
        },
    )
    .await
}

pub async fn sick(state: &AppState, db: &SqlitePool, r: &Listed, by: &SessionUser) -> Result<(), ApiError> {
    let (l, app, label, span) = (&r.leave, &state.app_url, sick_label(r), span(r)?);
    let (name, on_behalf) = (&l.user_name, by.id != l.user_id);
    let state_text = if l.kind == "child_sick" { "wegen eines kranken Kindes nicht da" } else { "krank gemeldet" };
    let entered = |before: &str, after: &str| if on_behalf { format!("{before}{}{after}", by.name) } else { String::new() };
    let text = format!("{name} ist {state_text}: {span}.{}\n\nDienstplan prüfen: {app}/dienstplan", entered("\nEingetragen von ", "."));
    let to = sickness_watchers(db, &[l.user_id, by.id]).await?;
    let mail = Some((format!("{label}: {name} ({span})"), text));
    notify(
        state,
        db,
        &NotifyInput {
            mail,
            ..message(
                to,
                "sick.reported",
                format!("{label}: {name}"),
                format!("{span}{}", entered(" · eingetragen von ", "")),
                "/urlaub/krank",
            )
        },
    )
    .await?;
    if on_behalf {
        let text =
            format!("Hallo {name},\n\n{} hat für dich eingetragen: {label}, {span}.\nGute Besserung!\n\n{app}/urlaub/krank", by.name);
        let mail = Some(("Krankmeldung für dich eingetragen".into(), text));
        notify(
            state,
            db,
            &NotifyInput {
                mail,
                ..message(vec![l.user_id], "sick.onBehalf", format!("{} hat dich krank gemeldet", by.name), span, "/urlaub/krank")
            },
        )
        .await?;
    }
    Ok(())
}

pub async fn sick_extended(state: &AppState, db: &SqlitePool, r: &Listed, by: &SessionUser) -> Result<(), ApiError> {
    let l = &r.leave;
    let title = format!("{} bis {}: {}", sick_label(r), german(db_date(&l.end_date)?), l.user_name);
    notify(state, db, &message(sickness_watchers(db, &[l.user_id, by.id]).await?, "sick.updated", title, span(r)?, "/urlaub/krank")).await
}
