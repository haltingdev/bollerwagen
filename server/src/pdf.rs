//! Text from PDF files, in a short-lived process of its own (`bollerwagen-server extract-pdf`: PDF on stdin, text on
//! stdout). PDFs come from outside, also through public forms, and the parser can crash on damaged ones. As the
//! release profile aborts on a panic, that would take the whole server down. This way only the child process ends; it
//! sees no environment variables (keys) and has limits for time and memory (ADR 19).

use std::io::{Read, Write};
use std::process::Stdio;
use std::time::Duration;

use tokio::io::AsyncWriteExt;

pub const COMMAND: &str = "extract-pdf";
const TIMEOUT: Duration = Duration::from_secs(30);
/// Separates the text from messages the parser itself writes to stdout
const MARKER: &str = "\u{1}TEXT\u{1}";

/// Puts whitespace together and keeps at most 200,000 characters per file
pub fn squeeze(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(200_000).collect()
}

/// The child process
pub fn child() -> ! {
    #[cfg(target_os = "linux")]
    {
        use rustix::process::{Resource, Rlimit, setrlimit};
        for (r, max) in [(Resource::As, 1 << 30), (Resource::Cpu, TIMEOUT.as_secs())] {
            let _ = setrlimit(r, Rlimit { current: Some(max), maximum: Some(max) });
        }
    }
    let mut bytes = Vec::new();
    let read = std::io::stdin().read_to_end(&mut bytes);
    match read.map_err(|e| e.to_string()).and_then(|_| pdf_extract::extract_text_from_mem(&bytes).map_err(|e| e.to_string())) {
        Ok(text) => {
            let ok = std::io::stdout().write_all(format!("{MARKER}{}", squeeze(&text)).as_bytes()).is_ok();
            std::process::exit(if ok { 0 } else { 1 })
        }
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(1)
        }
    }
}

#[derive(Debug)]
pub enum Error {
    /// The process could not be started: not the fault of the file
    Spawn(std::io::Error),
    /// The file can't be read (damaged, encrypted, too complex)
    Unreadable(String),
}

pub async fn extract(bytes: Vec<u8>) -> Result<String, Error> {
    let exe = std::env::current_exe().map_err(Error::Spawn)?;
    let mut child = tokio::process::Command::new(exe)
        .arg(COMMAND)
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(Error::Spawn)?;
    let mut stdin = child.stdin.take().expect("stdin");
    let run = async {
        // if the process dies while reading, its end counts, not the write error
        let write = async move { stdin.write_all(&bytes).await.ok() };
        tokio::join!(write, child.wait_with_output()).1
    };
    let out = tokio::time::timeout(TIMEOUT, run).await.map_err(|_| Error::Unreadable("timed out".into()))?.map_err(Error::Spawn)?;
    if !out.status.success() {
        return Err(Error::Unreadable(format!("parser ended: {}", out.status)));
    }
    let out = String::from_utf8_lossy(&out.stdout);
    out.rsplit_once(MARKER).map(|(_, t)| t.to_string()).ok_or_else(|| Error::Unreadable("no output".into()))
}
