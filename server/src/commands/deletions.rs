//! `repeat-deletions`: what a hosting platform has done at the start after a step back (`crate::step_back`), as a command
//! for whoever hosts the app alone. A restored backup has people in it again who were deleted since.
//!
//! It works on a copy that then takes the place of the database. Interrupted, the database is as it was, without a step
//! begun: a server that starts anyway changes nothing a later run would take for part of the step.

use std::path::Path;

use super::swap::{self, Stopped, Workspace};
use super::{Outcome, database_path};
use crate::files::Files;
use crate::{db, step_back};

pub async fn run(previous: &str) -> Outcome {
    repeat(Path::new(&database_path()), Path::new(previous), &Files::from_env(None)?).await
}

async fn repeat(db: &Path, previous: &Path, files: &Files) -> Outcome {
    let name = db.file_name().ok_or("DATABASE_PATH is not a file")?;
    let newer = previous.join(name);
    // without a newer database the module has nothing to compare and is content; here that is a mistake in the path
    if !newer.is_file() {
        return Err(format!("{} does not exist: --previous is the folder with the newer database", newer.display()));
    }
    if !db.is_file() {
        return Err(format!("{} does not exist", db.display()));
    }
    let same = |p: &Path| p.canonicalize().map_err(|e| format!("{}: {e}", p.display()));
    if same(db)? == same(&newer)? {
        return Err("--previous is the folder of the current database, not of the newer one".into());
    }
    let mut stopped = Stopped::check(db).await?;
    stopped.fold().await?;
    let work = Workspace::beside(db, ".repeat-deletions").map_err(|e| format!("Working folder: {e}"))?;
    let copy = stopped.copy_to(&work.0)?;
    let path = copy.to_str().ok_or("DATABASE_PATH is not valid UTF-8")?;

    let migrations = db::Migrations::load(&db::default_migrations_dir()).map_err(|e| e.to_string())?;
    let pool = db::open(path, &migrations).await.map_err(|e| format!("The restored database is not usable: {e}"))?;
    let done = async {
        let id = step_back::next_id(&pool, previous, path).await?;
        let step = step_back::StepBack { id, previous_dir: previous.to_path_buf() };
        step_back::run(&pool, files, path, &step).await?;
        step_back::was_compared(&pool, id).await
    }
    .await;
    pool.close().await;
    if !done? {
        return Err("The newer database does not go on from this one, so nothing was deleted and nothing changed. Delete again by hand, in the app, what was deleted about people since the backup.".into());
    }
    swap::fold(&copy).await.map_err(|e| format!("{path}: {e}"))?;
    stopped.replace_with(&copy, false).await?;
    Ok("What was deleted about people since the backup is deleted again. The change log in the app has the numbers.".into())
}

#[cfg(test)]
mod tests {
    use sqlx::SqlitePool;

    use super::super::swap::tests::Volume;
    use super::*;

    async fn open(db: &Path) -> SqlitePool {
        db::open(db.to_str().unwrap(), &db::Migrations::load(&db::default_migrations_dir()).unwrap()).await.unwrap()
    }

    async fn text(db: &Path, query: &'static str) -> String {
        let pool = open(db).await;
        let v = sqlx::query_scalar(query).fetch_one(&pool).await.unwrap();
        pool.close().await;
        v
    }

    const CHILDREN: &str = "SELECT coalesce(group_concat(first_name), '') FROM (SELECT * FROM children ORDER BY id)";
    const STEPS: &str = "SELECT coalesce(group_concat(key), '') FROM (SELECT * FROM app_settings WHERE key LIKE 'stepBack:%' ORDER BY key)";

    /// A, B; the backup; then B is deleted and C added. The newer state goes to `newer/kita.db`.
    async fn restored(v: &Volume) {
        let pool = open(&v.db()).await;
        sqlx::raw_sql(
            "INSERT INTO children (first_name, last_name) VALUES ('A', 'x'), ('B', 'x');
             INSERT INTO audit_log (at, action, entity_type, summary) VALUES ('2026-01-01', 'a', 'b', 'c')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let backup = v.0.join("backup.db");
        sqlx::query("VACUUM INTO ?").bind(backup.to_str().unwrap()).execute(&pool).await.unwrap();
        sqlx::raw_sql("DELETE FROM children WHERE first_name = 'B'; INSERT INTO children (first_name, last_name) VALUES ('C', 'x')")
            .execute(&pool)
            .await
            .unwrap();
        pool.close().await;
        std::fs::create_dir(v.0.join("newer")).unwrap();
        std::fs::rename(v.db(), v.0.join("newer/kita.db")).unwrap();
        std::fs::rename(backup, v.db()).unwrap();
    }

    #[tokio::test]
    async fn deleted_again_and_countable() {
        let v = Volume::new("deletions");
        restored(&v).await;
        let (newer, files) = (v.0.join("newer"), Files::for_tests());
        repeat(&v.db(), &newer, &files).await.unwrap();
        assert_eq!((text(&v.db(), CHILDREN).await, text(&v.db(), STEPS).await), ("A".into(), "stepBack:1".into()));
        assert_eq!(v.names(), ["kita.db", "newer"]);

        // by mistake once more, after the app was used: what came since stays
        let pool = open(&v.db()).await;
        sqlx::raw_sql("INSERT INTO children (first_name, last_name) VALUES ('D', 'x')").execute(&pool).await.unwrap();
        pool.close().await;
        repeat(&v.db(), &newer, &files).await.unwrap();
        assert_eq!((text(&v.db(), CHILDREN).await, text(&v.db(), STEPS).await), ("A,D".into(), "stepBack:1,stepBack:2".into()));
    }

    #[tokio::test]
    async fn above_the_steps_of_both() {
        let v = Volume::new("numbers");
        restored(&v).await;
        let newer = v.0.join("newer");
        let pool = open(&newer.join("kita.db")).await;
        // a step from before the backup is in both; one the newer state went through later only there
        let progress = r#"{"phase":"done","relation":"later","files":[],"moment":999999,"known":{}}"#;
        sqlx::query("INSERT INTO app_settings (key, value) VALUES ('stepBack:9', ?1), ('stepBack:10', ?1)")
            .bind(progress)
            .execute(&pool)
            .await
            .unwrap();
        pool.close().await;
        repeat(&v.db(), &newer, &Files::for_tests()).await.unwrap();
        assert_eq!((text(&v.db(), STEPS).await, text(&v.db(), CHILDREN).await), ("stepBack:11".into(), "A".into()));
    }

    #[tokio::test]
    async fn mistakes_change_nothing() {
        let v = Volume::new("mistakes");
        restored(&v).await;
        let files = Files::for_tests();
        assert!(repeat(&v.db(), &v.0.join("nowhere"), &files).await.unwrap_err().contains("does not exist"));
        assert!(repeat(&v.db(), &v.0, &files).await.unwrap_err().contains("current database"));
        // a database that isn't a later state of this one
        let pool = open(&v.0.join("newer/kita.db")).await;
        sqlx::query("UPDATE audit_log SET at = '2025-01-01'").execute(&pool).await.unwrap();
        pool.close().await;
        assert!(repeat(&v.db(), &v.0.join("newer"), &files).await.unwrap_err().contains("by hand"));
        assert_eq!((text(&v.db(), CHILDREN).await, text(&v.db(), STEPS).await), ("A,B".into(), String::new()));
        assert_eq!(v.names(), ["kita.db", "newer"]);
    }
}
