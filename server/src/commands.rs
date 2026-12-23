//! Commands of the same program for use inside the container (`docker exec <container> /app/bollerwagen-server <command>`).
//! The image has no shell. An unknown command is an error: it must never start a second server.

mod backup;
mod deletions;
mod files;
mod keys;
mod swap;

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use sqlx::SqlitePool;
use tokio::signal::unix::{SignalKind, signal};

use crate::auth::PASSWORDS;
use crate::{db, demo, users};

pub const HELP: &str = "Commands (none: start the server):
  healthcheck                   exit code 0 when the server in this container answers /api/health with 200
  board-account                 create the first board account, or give an existing account its access back;
                                reads VORSTAND_EMAIL, VORSTAND_PASSWORD, VORSTAND_NAME, VORSTAND_RESET_PASSWORD=1
  demo-data                     fill an empty database with a made-up kita, for development; refuses in production
  new-file-key                  print a new key for confidential files, the value of FILE_ENCRYPTION_KEYS
  verify-files [--sample <n>]   read stored files (all, or n at random), decrypt them and compare their checksums; read only

  backup keygen                 print a new key pair for backups: the private key to keep, the public one for the server
  backup encrypt --to <age1…>   encrypt stdin to stdout as a backup is, to try a key
  backup list                   complete backups in BACKUP_S3_* or BACKUP_DIR, newest first
  backup restore <id> --key <file> --target <folder> [--files]
                                check and decrypt a backup into an empty folder; --key /dev/stdin reads the key from stdin;
                                --files brings the files back into the storage of the server (S3_* or FILES_DIR)
  backup restore <id> --key <file> --replace [--files]
                                the same in place of DATABASE_PATH; the server must be stopped, the old database is kept
                                in a folder before-restore-<time> beside it
  backup discard <folder>       delete such a folder
                                (list and restore: --prefix <name> for storage that several kitas share)
  repeat-deletions --previous <folder>
                                after a restore, before the server starts: delete again what was deleted about people
                                since the backup; <folder> has the newer database

  files sse-status              how many files are not stored with the current key of S3_SSE_CUSTOMER_KEYS yet
  files sse-migrate [--all]     store them again now (the server does it bit by bit); --all looks at every file, as is
                                needed after a restore
  files sse-check <file id>     try whether the storage refuses the file without the key";

type Outcome = Result<String, String>;

/// Runs the command. `Ok`: text for stdout, exit code 0; `Err`: text for stderr, exit code 1.
pub async fn run(args: &[String]) -> Outcome {
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let help = || Err(HELP.to_string());
    match args.as_slice() {
        ["healthcheck"] => healthcheck(&env("PORT").unwrap_or_else(|| "3000".into())).await,
        ["board-account"] => {
            let migrations = db::Migrations::load(&db::default_migrations_dir()).map_err(|e| e.to_string())?;
            let pool = db::open(&database_path(), &migrations).await.map_err(|e| e.to_string())?;
            let done = board_account(&pool, env).await;
            pool.close().await;
            done
        }
        ["demo-data"] => demo::create(&database_path(), env).await,
        ["new-file-key"] => Ok(fundament_files::crypto::FileKeys::new_spec("k1")),
        ["verify-files"] => files::verify(None).await,
        ["verify-files", "--sample", n] => files::verify(Some(n.parse().map_err(|_| HELP.to_string())?)).await,
        ["backup", rest @ ..] => interruptible(backup::run(rest)).await?.unwrap_or_else(help),
        ["repeat-deletions", "--previous", folder] => interruptible(deletions::run(folder)).await?,
        ["files", rest @ ..] => files::run(rest).await.unwrap_or_else(help),
        ["help" | "--help"] => Ok(HELP.into()),
        _ => help(),
    }
}

/// Set as soon as the command is to stop, for code that waits without a runtime (the PIN prompt)
static INTERRUPTED: AtomicBool = AtomicBool::new(false);

/// Stopped by Ctrl-C or `docker stop`, a command still removes its working folder, which holds readable data of a kita.
/// Whatever does not notice in time (a read from stdin, a plugin waiting for a touch) is ended with the program.
async fn interruptible<T>(work: impl Future<Output = T>) -> Result<T, String> {
    const INTERRUPTED_TEXT: &str = "Interrupted. The command can simply be run again.";
    let mut terminate = signal(SignalKind::terminate()).map_err(|e| format!("Signals: {e}"))?;
    let mut interrupt = signal(SignalKind::interrupt()).map_err(|e| format!("Signals: {e}"))?;
    let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
    let listener = tokio::spawn(async move {
        tokio::select! { _ = terminate.recv() => {}, _ = interrupt.recv() => {} }
        INTERRUPTED.store(true, Ordering::Relaxed);
        let _ = stop.send(());
        tokio::time::sleep(Duration::from_secs(5)).await;
        eprintln!("{INTERRUPTED_TEXT}");
        std::process::exit(1);
    });
    let result = tokio::select! {
        biased;
        Ok(()) = stopped => Err(INTERRUPTED_TEXT.to_string()),
        done = work => Ok(done),
    };
    listener.abort();
    result
}

/// Arguments after a command: words, `--name value` and `--switch`
struct Options<'a> {
    words: Vec<&'a str>,
    values: Vec<(&'a str, &'a str)>,
    switches: Vec<&'a str>,
}

impl<'a> Options<'a> {
    /// `None`: an unknown option, or one without its value
    fn parse(args: &[&'a str], values: &[&str], switches: &[&str]) -> Option<Self> {
        let mut out = Self { words: Vec::new(), values: Vec::new(), switches: Vec::new() };
        let mut args = args.iter().copied();
        while let Some(a) = args.next() {
            if values.contains(&a) {
                out.values.push((a, args.next().filter(|v| !v.starts_with("--"))?));
            } else if switches.contains(&a) {
                out.switches.push(a);
            } else if a.starts_with('-') {
                return None;
            } else {
                out.words.push(a);
            }
        }
        Some(out)
    }

    fn all(&self, name: &str) -> Vec<&'a str> {
        self.values.iter().filter(|v| v.0 == name).map(|v| v.1).collect()
    }

    fn one(&self, name: &str) -> Option<&'a str> {
        self.all(name).last().copied()
    }

    fn has(&self, name: &str) -> bool {
        self.switches.contains(&name)
    }
}

fn env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.is_empty())
}

fn database_path() -> String {
    env("DATABASE_PATH").unwrap_or_else(|| "data/kita.db".into())
}

async fn healthcheck(port: &str) -> Outcome {
    let client = reqwest::Client::builder().no_proxy().timeout(std::time::Duration::from_secs(4)).build().map_err(|e| e.to_string())?;
    let answer = client.get(format!("http://127.0.0.1:{port}/api/health")).send().await.map_err(|e| e.to_string())?;
    if answer.status().is_success() { Ok("ok".into()) } else { Err(answer.status().to_string()) }
}

/// Creates the account with the role `vorstand`, or activates an existing one and adds the role. Its password stays,
/// except with `VORSTAND_RESET_PASSWORD=1`.
async fn board_account(db: &SqlitePool, env: impl Fn(&str) -> Option<String>) -> Outcome {
    let email = env("VORSTAND_EMAIL").map(|e| e.trim().to_lowercase()).filter(|e| !e.is_empty());
    let (Some(email), Some(password)) = (email, env("VORSTAND_PASSWORD")) else {
        return Err("VORSTAND_EMAIL and VORSTAND_PASSWORD must be set.".into());
    };
    let text = |e: sqlx::Error| e.to_string();
    let existing: Option<i64> =
        sqlx::query_scalar("SELECT id FROM users WHERE email = ?").bind(&email).fetch_optional(db).await.map_err(text)?;
    let Some(id) = existing else {
        let name = env("VORSTAND_NAME").unwrap_or_else(|| "Vorstand".into());
        users::create_user(db, &email, &name, Some(password), &["vorstand".into()])
            .await
            .map_err(|e| format!("The account could not be created: {}", e.message()))?;
        return Ok(format!("Board account {email} created."));
    };
    let hash = if env("VORSTAND_RESET_PASSWORD").as_deref() == Some("1") {
        Some(PASSWORDS.hash(password).await.map_err(|e| e.to_string())?)
    } else {
        None
    };
    let mut tx = db.begin().await.map_err(text)?;
    sqlx::query("UPDATE users SET active = 1, password_hash = coalesce(?, password_hash) WHERE id = ?")
        .bind(hash)
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(text)?;
    sqlx::query("INSERT INTO user_roles (user_id, role_key) VALUES (?, 'vorstand') ON CONFLICT DO NOTHING")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(text)?;
    tx.commit().await.map_err(text)?;
    Ok(format!("Account {email} is active and has the role of the board (Vorstand)."))
}

#[cfg(test)]
pub mod tests {
    use std::collections::HashMap;

    use super::*;

    pub async fn empty() -> SqlitePool {
        let m = db::Migrations::load(&db::default_migrations_dir()).unwrap();
        db::open(":memory:", &m).await.unwrap()
    }

    fn vars(list: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let map: HashMap<String, String> = list.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        move |k| map.get(k).cloned()
    }

    async fn account(db: &SqlitePool) -> (bool, String, i64) {
        sqlx::query_as("SELECT active, password_hash, (SELECT count(*) FROM user_roles WHERE role_key = 'vorstand') FROM users")
            .fetch_one(db)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn unknown_commands_are_refused() {
        for line in [
            "healtcheck",
            "verify-files --sample x",
            "serve now",
            "backup",
            "backup lisst",
            "backup list extra",
            "backup restore x --key k",
            "backup restore x --target t",
            "backup restore x --key k --target t --replace",
            "backup restore --key k --target t",
            "backup restore x --key --target t",
            "backup restore x --key k --target t --file",
            "repeat-deletions",
            "repeat-deletions --previous",
            "files",
            "files sse-check x",
        ] {
            let args: Vec<String> = line.split(' ').map(String::from).collect();
            assert_eq!(run(&args).await, Err(HELP.to_string()), "{line}");
        }
    }

    #[tokio::test]
    async fn new_file_keys_are_accepted_and_differ() {
        let new = || async { run(&["new-file-key".to_string()]).await.unwrap() };
        let (a, b) = (new().await, new().await);
        assert!(a != b && a.starts_with("k1:") && a.len() == 47, "32 bytes in base64");
        fundament_files::crypto::FileKeys::parse(&a, "FILE_ENCRYPTION_KEYS").unwrap();
    }

    #[tokio::test]
    async fn first_account_and_emergency_access() {
        let db = empty().await;
        assert!(board_account(&db, vars(&[("VORSTAND_EMAIL", "v@x.example")])).await.is_err());
        let env = [("VORSTAND_EMAIL", " V@x.example "), ("VORSTAND_PASSWORD", "erstes-passwort")];
        assert_eq!(board_account(&db, vars(&env)).await.unwrap(), "Board account v@x.example created.");
        let (active, first, roles) = account(&db).await;
        assert!(active && roles == 1);

        sqlx::query("DELETE FROM user_roles").execute(&db).await.unwrap();
        sqlx::query("UPDATE users SET active = 0").execute(&db).await.unwrap();
        let env = [("VORSTAND_EMAIL", "v@x.example"), ("VORSTAND_PASSWORD", "zweites-passwort")];
        assert_eq!(
            board_account(&db, vars(&env)).await.unwrap(),
            "Account v@x.example is active and has the role of the board (Vorstand)."
        );
        assert_eq!(account(&db).await, (true, first.clone(), 1));

        let env = [("VORSTAND_EMAIL", "v@x.example"), ("VORSTAND_PASSWORD", "zweites-passwort"), ("VORSTAND_RESET_PASSWORD", "1")];
        board_account(&db, vars(&env)).await.unwrap();
        let (_, second, _) = account(&db).await;
        assert!(second != first && PASSWORDS.verify("zweites-passwort".into(), Some(second)).await == Ok(true));
    }
}
