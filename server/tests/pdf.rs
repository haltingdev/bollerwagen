//! `bollerwagen-server extract-pdf`: text from a PDF; broken files only end this process, with an error.

#![allow(clippy::unwrap_used, reason = "tests may fail; clippy.toml does not cover helper functions")]

use std::io::Write;
use std::process::{Command, Output, Stdio};

fn run(pdf: &[u8]) -> Output {
    let mut c = Command::new(env!("CARGO_BIN_EXE_bollerwagen-server"))
        .arg("extract-pdf")
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    c.stdin.take().unwrap().write_all(pdf).unwrap();
    c.wait_with_output().unwrap()
}

fn pdf(text: &str) -> Vec<u8> {
    let stream = format!("BT /F1 12 Tf 72 720 Td ({text}) Tj ET");
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>".into(),
        format!("<< /Length {} >>\nstream\n{stream}\nendstream", stream.len()),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>".into(),
    ];
    let mut out = String::from("%PDF-1.4\n");
    let mut xref = String::from("0000000000 65535 f \n");
    for (i, o) in objects.iter().enumerate() {
        xref.push_str(&format!("{:010} 00000 n \n", out.len()));
        out.push_str(&format!("{} 0 obj\n{o}\nendobj\n", i + 1));
    }
    let start = out.len();
    out.push_str(&format!("xref\n0 6\n{xref}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{start}\n%%EOF\n"));
    out.into_bytes()
}

#[test]
fn text_and_broken_files() {
    let ok = run(&pdf("Satzung  des Vereins"));
    assert!(ok.status.success());
    assert!(String::from_utf8(ok.stdout).unwrap().ends_with("\u{1}TEXT\u{1}Satzung des Vereins"));
    assert!(!run(b"%PDF-1.7 Satzung").status.success());
}
