//! `verify-files` and `files …`: looking after stored files, with the environment of the server.

use std::collections::HashMap;

use fundament_files::store::KeyHint;
use sha2::{Digest, Sha256};
use sqlx::{AssertSqlSafe, SqlitePool};

use super::{Outcome, database_path};
use crate::files::{self, Files};

/// Without migrations: the server may be running on the same database
async fn open(read_only: bool) -> Result<SqlitePool, String> {
    let path = database_path();
    let options =
        sqlx::sqlite::SqliteConnectOptions::new().filename(&path).read_only(read_only).busy_timeout(std::time::Duration::from_secs(10));
    SqlitePool::connect_with(options).await.map_err(|e| format!("{path}: {e}"))
}

pub async fn verify(sample: Option<u32>) -> Outcome {
    let files = Files::from_env(None)?;
    let pool = open(true).await?;
    let done = verify_files(&files, &pool, sample).await;
    pool.close().await;
    done
}

async fn verify_files(files: &Files, db: &SqlitePool, sample: Option<u32>) -> Outcome {
    let text = |e: sqlx::Error| e.to_string();
    let order = if sample.is_some() { "random()" } else { "id" };
    // `order` is one of the two words above; LIMIT -1 is no limit
    let rows: Vec<(i64, String)> = sqlx::query_as(AssertSqlSafe(format!("SELECT id, sha256 FROM files ORDER BY {order} LIMIT ?")))
        .bind(sample.map_or(-1, i64::from))
        .fetch_all(db)
        .await
        .map_err(text)?;
    let total: i64 = sqlx::query_scalar("SELECT count(*) FROM files").fetch_one(db).await.map_err(text)?;
    let ids: Vec<i64> = rows.iter().map(|r| r.0).collect();
    let mut c = db.acquire().await.map_err(text)?;
    let list: HashMap<i64, files::FileRow> = files::load_all(&mut c, &ids).await.map_err(text)?;
    let (mut ok, mut unchecked, mut bad) = (0, 0, Vec::new());
    for (id, sha256) in &rows {
        let Some(f) = list.get(id) else { continue };
        let stored = files.store.get(&f.storage_key, KeyHint::from_column(f.sse_key_id.as_deref())).await;
        match stored.map_err(|e| e.to_string()).and_then(|body| files.open(f.encrypted, &body)) {
            Ok(None) => unchecked += 1,
            Ok(Some(body)) if hex::encode(Sha256::digest(&body)) == *sha256 => ok += 1,
            Ok(Some(_)) => bad.push(format!("#{id} wrong checksum")),
            Err(e) => bad.push(format!("#{id} {e}")),
        }
    }
    let mut out = format!("Files: {ok} of {} checked are fine ({total} in total)", rows.len());
    if unchecked > 0 {
        out += &format!(", {unchecked} confidential ones not checked without FILE_ENCRYPTION_KEYS");
    }
    if bad.is_empty() { Ok(out) } else { Err(format!("{out} · ERRORS: {}", bad.join(", "))) }
}

pub async fn run(args: &[&str]) -> Option<Outcome> {
    let command = match args {
        ["sse-status"] => Sse::Status,
        ["sse-migrate"] => Sse::Migrate { all: false },
        ["sse-migrate", "--all"] => Sse::Migrate { all: true },
        ["sse-check", id] => Sse::Check(id.parse().ok()?),
        _ => return None,
    };
    let run = async {
        let files = Files::from_env(None)?;
        let pool = open(!matches!(command, Sse::Migrate { .. })).await?;
        let done = sse(&files, &pool, command).await;
        pool.close().await;
        done
    };
    Some(run.await)
}

enum Sse {
    Status,
    Migrate { all: bool },
    Check(i64),
}

async fn sse(files: &Files, db: &SqlitePool, command: Sse) -> Outcome {
    let text = |e: sqlx::Error| e.to_string();
    let Some(key) = files.store.sse_key_id() else {
        return Err(format!("SSE-C is not set up (storage: {}; needs S3_ENDPOINT and S3_SSE_CUSTOMER_KEYS)", files.store.kind()));
    };
    match command {
        Sse::Status => {
            let total: i64 = sqlx::query_scalar("SELECT count(*) FROM files").fetch_one(db).await.map_err(text)?;
            let left = files::sse_backlog(files, db).await.map_err(text)?;
            Ok(format!("{left} of {total} files are not stored with key {key} yet"))
        }
        Sse::Migrate { all } => {
            let mut sum = files::SseRound::default();
            loop {
                let r = files::migrate_sse(files, db, all).await.map_err(text)?;
                sum.checked += r.checked;
                sum.rewritten += r.rewritten;
                sum.failed += r.failed;
                if r.checked < files::SSE_ROUND {
                    break;
                }
            }
            let left = files::sse_backlog(files, db).await.map_err(text)?;
            let out = format!("Checked: {}, stored again: {}, failed: {}; left: {left}", sum.checked, sum.rewritten, sum.failed);
            if sum.failed == 0 { Ok(out) } else { Err(out) }
        }
        Sse::Check(id) => {
            let f = files::load(db, id).await.map_err(text)?.ok_or_else(|| format!("There is no file {id}"))?;
            match files.store.readable_without_key(&f.storage_key).await {
                Ok(false) => Ok(format!("File {id}: refused without the key (SSE-C)")),
                Ok(true) => Err(format!("File {id}: readable WITHOUT the key, so not stored with SSE-C")),
                Err(e) => Err(format!("File {id}: {e}")),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::empty;
    use super::*;

    async fn add(db: &SqlitePool, files: &Files, key: &str, body: Vec<u8>, content: &str, encrypted: bool) {
        if !body.is_empty() {
            files.store.put(key, body).await.unwrap();
        }
        sqlx::query(
            "INSERT INTO files (storage_key, name, content_type, size, sha256, encrypted) VALUES (?, 'x.txt', 'text/plain', 4, ?, ?)",
        )
        .bind(key)
        .bind(hex::encode(Sha256::digest(content)))
        .bind(encrypted)
        .execute(db)
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn files_are_compared_with_their_checksum() {
        let db = empty().await;
        let files = Files::for_tests();
        add(&db, &files, "a", b"one".to_vec(), "one", false).await;
        add(&db, &files, "b", b"two".to_vec(), "other", false).await;
        add(&db, &files, "c", vec![], "missing", false).await;
        add(&db, &files, "d", files.seal_for_tests(b"secret"), "secret", true).await;
        add(&db, &files, "e", b"not encrypted".to_vec(), "x", true).await;
        let e = verify_files(&files, &db, None).await.unwrap_err();
        assert!(e.starts_with("Files: 2 of 5 checked are fine (5 in total) · ERRORS: #2 wrong checksum, #3 "), "{e}");
        assert!(e.ends_with("is FILE_ENCRYPTION_KEYS the right key?"), "{e}");
        sqlx::query("DELETE FROM files WHERE id > 1").execute(&db).await.unwrap();
        assert_eq!(verify_files(&files, &db, Some(20)).await.unwrap(), "Files: 1 of 1 checked are fine (1 in total)");
    }

    #[tokio::test]
    async fn sse_needs_a_key() {
        let db = empty().await;
        for command in [Sse::Status, Sse::Migrate { all: true }, Sse::Check(1)] {
            assert!(sse(&Files::for_tests(), &db, command).await.unwrap_err().contains("SSE-C is not set up (storage: memory"));
        }
    }

    /// With a bucket for tests: KITA_TEST_S3 (address), KITA_TEST_S3_KEY, KITA_TEST_S3_SECRET, bucket `kita-test`
    #[tokio::test]
    async fn sse_with_a_bucket() {
        let Ok(endpoint) = std::env::var("KITA_TEST_S3") else { return };
        let files = |sse: Option<String>| {
            let config = fundament_files::store::S3Config {
                endpoint: endpoint.clone(),
                region: "us-east-1".into(),
                bucket: "kita-test".into(),
                access_key_id: std::env::var("KITA_TEST_S3_KEY").unwrap(),
                secret_access_key: std::env::var("KITA_TEST_S3_SECRET").unwrap(),
                prefix: "commands".into(),
                sse: sse.map(|s| fundament_files::crypto::FileKeys::parse(&s, "test").unwrap()),
            };
            Files::for_tests_with(fundament_files::store::Store::s3(&config).unwrap())
        };
        let db = empty().await;
        let plain = files(None);
        for n in 1..=files::SSE_ROUND + 1 {
            add(&db, &plain, &format!("f{n}"), b"x".to_vec(), "x", false).await;
        }
        let with = files(Some(fundament_files::crypto::FileKeys::new_spec("k1")));
        assert_eq!(sse(&with, &db, Sse::Status).await.unwrap(), "51 of 51 files are not stored with key k1 yet");
        assert!(sse(&with, &db, Sse::Check(1)).await.unwrap_err().contains("readable WITHOUT"));
        let out = sse(&with, &db, Sse::Migrate { all: false }).await.unwrap();
        assert_eq!(out, "Checked: 51, stored again: 51, failed: 0; left: 0");
        assert!(sse(&with, &db, Sse::Check(1)).await.unwrap().contains("refused"));
        // the database says it is done, the storage says otherwise: as after a restore
        plain.store.put("f7", b"x".to_vec()).await.unwrap();
        assert!(sse(&with, &db, Sse::Migrate { all: false }).await.unwrap().starts_with("Checked: 0"));
        assert!(sse(&with, &db, Sse::Migrate { all: true }).await.unwrap().starts_with("Checked: 51, stored again: 1, failed: 0"));
        plain.store.delete("f7").await.unwrap();
        assert!(sse(&with, &db, Sse::Migrate { all: true }).await.unwrap_err().contains("failed: 1"));
    }
}
