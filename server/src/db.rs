//! SQLite: pool and migrations come from `fundament-db`, the SQL files from `migrations`. What concerns the kita is here:
//! where the migrations are, the built-in roles, the profile of the kita. Applied migrations are recorded in the table
//! `__drizzle_migrations`, whose name has to stay because existing databases have it.

use std::path::{Path, PathBuf};

use fundament_db::PoolOptions;
pub use fundament_db::drizzle::{Migrations, applied};
use sqlx::{AssertSqlSafe, SqliteConnection, SqlitePool};

/// Folder of the migrations: `MIGRATIONS_DIR`, otherwise in the repository, otherwise beside the program (image)
pub fn default_migrations_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("MIGRATIONS_DIR") {
        return dir.into();
    }
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../migrations");
    if repo.join("meta/_journal.json").exists() { repo } else { PathBuf::from("/app/migrations") }
}

/// Opens the database: WAL, foreign keys on, migrations, built-in roles, profile of the kita. `path` = `:memory:` for
/// tests.
pub async fn open(path: &str, migrations: &Migrations) -> fundament_db::Result<SqlitePool> {
    // synchronous stays at FULL (default of fundament-db); NORMAL would be faster, but may lose the last writes in a power cut
    let options = PoolOptions::default();
    let pool =
        if path == ":memory:" { fundament_db::open_memory(&options).await? } else { fundament_db::open(Path::new(path), &options).await? };
    migrations.run(&pool).await?;
    seed(&pool).await?;
    // one-time steps after the SQL migrations
    crate::families::backfill(&pool).await?;
    crate::families::migrate_health_data(&pool).await?;
    Ok(pool)
}

/// Built-in roles and the row of the kita's profile
async fn seed(pool: &SqlitePool) -> Result<(), sqlx::Error> {
    const ROLES: &[(&str, &str)] = &[
        ("erziehungsberechtigt", "Erziehungsberechtigte"),
        ("vereinsmitglied", "Vereinsmitglied"),
        ("mitarbeiter", "Mitarbeiter"),
        ("leitung", "Leitung"),
        ("vorstand", "Vorstand"),
        ("dienstkoordination", "Dienstkoordination"),
        ("akquise", "Akquise"),
    ];
    for (key, label) in ROLES {
        sqlx::query("INSERT INTO roles (key, label) VALUES (?, ?) ON CONFLICT DO NOTHING").bind(key).bind(label).execute(pool).await?;
    }
    sqlx::query("INSERT INTO kita_profile (id, name) VALUES (1, 'Kita') ON CONFLICT DO NOTHING").execute(pool).await?;
    Ok(())
}

/// A column that refers to another table; names are quoted for SQL
pub struct Reference {
    pub table: String,
    pub column: String,
    pub on_delete: String,
}

impl Reference {
    pub async fn is_used(&self, c: &mut SqliteConnection, id: i64) -> Result<bool, sqlx::Error> {
        sqlx::query_scalar(AssertSqlSafe(format!("SELECT EXISTS (SELECT 1 FROM {} WHERE {} = ?)", self.table, self.column)))
            .bind(id)
            .fetch_one(c)
            .await
    }
}

/// All columns that refer to `target`
pub async fn references(c: &mut SqliteConnection, target: &str) -> Result<Vec<Reference>, sqlx::Error> {
    let quote = |s: &str| format!("\"{}\"", s.replace('"', "\"\""));
    let rows: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT t.name, f.\"from\", f.on_delete FROM sqlite_master t, pragma_foreign_key_list(t.name) f
         WHERE t.type = 'table' AND t.name NOT LIKE 'sqlite_%' AND t.name NOT LIKE '__drizzle%' AND f.\"table\" = ?",
    )
    .bind(target)
    .fetch_all(c)
    .await?;
    Ok(rows.into_iter().map(|(t, from, on_delete)| Reference { table: quote(&t), column: quote(&from), on_delete }).collect())
}
