//! The private keys a backup is opened with: X25519 (`AGE-SECRET-KEY-…`) and keys on a device behind an age plugin, such
//! as a YubiKey (`AGE-PLUGIN-YUBIKEY-…`, needs `age-plugin-yubikey` in the PATH).
//!
//! Every object of a backup has its own file key. age's own plugin support starts the plugin once per object and so asks
//! for the PIN each time. Here the plugin gets the headers of all objects in **one** session (protocol `identity-v1`),
//! and the file keys it returns are used afterwards.

use std::collections::{BTreeMap, HashMap};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::Ordering;
use std::sync::mpsc::RecvTimeoutError;
use std::time::Duration;

use age_core::format::{FileKey, Stanza};
use age_core::plugin::{Connection, IDENTITY_V1};
use age_core::secrecy::zeroize::Zeroizing;
use base64::Engine;
use base64::engine::general_purpose::STANDARD_NO_PAD;

/// What a plugin may ask the person in front of it
pub trait Prompts {
    fn message(&self, text: &str);
    /// `None`: there is no terminal, or nothing was entered
    fn ask(&self, text: &str, hidden: bool) -> Option<Zeroizing<String>>;
}

/// The terminal itself, not stdin: that may be the key file
pub struct Terminal;

impl Prompts for Terminal {
    fn message(&self, text: &str) {
        eprintln!("{text}");
    }

    fn ask(&self, text: &str, hidden: bool) -> Option<Zeroizing<String>> {
        use rustix::termios::{LocalModes, OptionalActions, SpecialCodeIndex, tcgetattr, tcsetattr};
        const CTRL_C: u8 = 3;
        let mut tty = std::fs::OpenOptions::new().read(true).write(true).open("/dev/tty").ok()?;
        write!(tty, "{text}: ").ok()?;
        let before = tcgetattr(&tty).ok()?;
        let mut asking = before.clone();
        // Ctrl-C ends the line instead of the program, so that the terminal never stays without an echo
        asking.local_modes.remove(LocalModes::ISIG);
        asking.special_codes[SpecialCodeIndex::VEOL] = CTRL_C;
        if hidden {
            asking.local_modes.remove(LocalModes::ECHO);
        }
        tcsetattr(&tty, OptionalActions::Flush, &asking).ok()?;
        // read beside this thread: a stop signal must get through while nobody types, and leave the echo on
        let (send, answer) = std::sync::mpsc::channel();
        let mut reader = tty.try_clone().ok()?;
        std::thread::spawn(move || {
            let mut line = Zeroizing::new([0u8; 256]);
            let read = reader.read(&mut line[..]);
            let _ = send.send(read.map(|n| (line, n)));
        });
        let read = loop {
            match answer.recv_timeout(Duration::from_millis(100)) {
                Err(RecvTimeoutError::Timeout) if !super::INTERRUPTED.load(Ordering::Relaxed) => {}
                other => break other,
            }
        };
        tcsetattr(&tty, OptionalActions::Flush, &before).ok()?;
        let (line, n) = read.ok()?.ok()?;
        let line = &line[..n];
        if hidden || !line.ends_with(b"\n") {
            writeln!(tty).ok()?;
        }
        if line.is_empty() || line.contains(&CTRL_C) {
            return None;
        }
        Some(Zeroizing::new(std::str::from_utf8(line).ok()?.trim_end_matches(['\r', '\n']).to_string()))
    }
}

pub type Identities = Vec<Box<dyn age::Identity + Send + Sync>>;

/// The keys of a key file
pub struct Keys {
    native: Identities,
    /// plugin name → identities
    plugins: BTreeMap<String, Vec<Zeroizing<String>>>,
}

impl Keys {
    /// `-` and `/dev/stdin`: from stdin, so that the key never lies on the server
    pub fn read(path: &str) -> Result<Self, String> {
        let mut text = Zeroizing::new(String::new());
        let read = match path {
            "-" | "/dev/stdin" => std::io::stdin().read_to_string(&mut text),
            _ => std::fs::File::open(path).and_then(|mut f| f.read_to_string(&mut text)),
        };
        read.map_err(|e| format!("Key file {path}: {e}"))?;
        Self::parse(&text).map_err(|e| format!("Key file {path}: {e}"))
    }

    /// The format of `age-keygen` and `age-plugin-yubikey --identity`: one key per line, everything else is ignored.
    /// Errors name the line, never the key.
    pub fn parse(text: &str) -> Result<Self, String> {
        let mut keys = Self { native: Vec::new(), plugins: BTreeMap::new() };
        for (i, line) in text.lines().map(str::trim).enumerate() {
            let bad = || format!("line {} is not a valid key", i + 1);
            if line.starts_with("AGE-SECRET-KEY-") {
                keys.native.push(Box::new(line.parse::<age::x25519::Identity>().map_err(|_| bad())?));
            } else if let Some(rest) = line.strip_prefix("AGE-PLUGIN-") {
                let name = rest.rsplit_once("-1").map(|(name, _)| name.to_lowercase()).ok_or_else(bad)?;
                // it becomes part of a program name
                if name.is_empty() || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b"+-._".contains(&b)) {
                    return Err(bad());
                }
                keys.plugins.entry(name).or_default().push(Zeroizing::new(line.to_string()));
            }
        }
        if keys.native.is_empty() && keys.plugins.is_empty() {
            return Err("no private key in it (AGE-SECRET-KEY-… or AGE-PLUGIN-…)".into());
        }
        Ok(keys)
    }

    pub fn need_plugin(&self) -> bool {
        !self.plugins.is_empty()
    }

    /// Identities that open the objects with these headers. Only the plugins look at `headers`, each in one session.
    /// `find` looks up the plugin's program ([`in_path`]).
    pub fn open(
        self,
        headers: &[Vec<Stanza>],
        prompts: &dyn Prompts,
        find: &dyn Fn(&str) -> Option<PathBuf>,
    ) -> Result<Identities, String> {
        let mut out = self.native;
        for (name, identities) in &self.plugins {
            let binary = format!("age-plugin-{name}");
            let path = find(&binary).ok_or_else(|| format!("{binary} is not installed or not in the PATH"))?;
            let connection = Connection::open(&path, IDENTITY_V1).map_err(|e| format!("{binary} does not start: {e}"))?;
            let keys = session(connection, identities, headers, prompts).map_err(|e| format!("{binary}: {e}"))?;
            out.push(Box::new(keys));
        }
        Ok(out)
    }
}

pub fn in_path(binary: &str) -> Option<PathBuf> {
    std::env::split_paths(&std::env::var_os("PATH")?).map(|d| d.join(binary)).find(|p| p.is_file())
}

/// File keys the plugin has returned, by the stanza each belongs to
struct FileKeys(HashMap<String, Zeroizing<[u8; 16]>>);

fn name_of(s: &Stanza) -> String {
    format!("{} {} {}", s.tag, s.args.join(" "), STANDARD_NO_PAD.encode(&s.body))
}

impl age::Identity for FileKeys {
    fn unwrap_stanza(&self, stanza: &Stanza) -> Option<Result<FileKey, age::DecryptError>> {
        let key = self.0.get(&name_of(stanza))?;
        Some(Ok(FileKey::init_with_mut(|k| k.copy_from_slice(&key[..]))))
    }
}

fn session<R: Read, W: Write>(
    mut plugin: Connection<R, W>,
    identities: &[Zeroizing<String>],
    headers: &[Vec<Stanza>],
    prompts: &dyn Prompts,
) -> std::io::Result<FileKeys> {
    plugin.unidir_send(|mut phase| {
        for i in identities {
            phase.send("add-identity", &[i.as_str()], &[])?;
        }
        for (n, stanzas) in headers.iter().enumerate() {
            // no plugin can open those for X25519
            for s in stanzas.iter().filter(|s| s.tag != "X25519") {
                phase.send_stanza("recipient-stanza", &[&n.to_string()], s)?;
            }
        }
        Ok(())
    })?;
    let mut keys = HashMap::new();
    let commands = ["msg", "confirm", "request-public", "request-secret", "file-key", "error"];
    plugin.bidir_receive(&commands, |command, reply| {
        let body = Zeroizing::new(command.body);
        let text = String::from_utf8_lossy(&body);
        match command.tag.as_str() {
            "msg" => {
                prompts.message(&text);
                reply.ok(None)
            }
            // such as "Please insert the YubiKey"
            "confirm" => match prompts.ask(&format!("{text} [Enter = yes, n = no]"), false) {
                Some(answer) => reply.ok_with_metadata(&[if answer.trim().eq_ignore_ascii_case("n") { "no" } else { "yes" }], None),
                None => reply.fail(),
            },
            "request-public" | "request-secret" => match prompts.ask(&text, command.tag == "request-secret") {
                Some(answer) => reply.ok(Some(answer.as_bytes())),
                None => reply.fail(),
            },
            "file-key" => {
                let stanzas = command.args.first().and_then(|n| n.parse().ok()).and_then(|n: usize| headers.get(n));
                let key: Option<[u8; 16]> = body.as_slice().try_into().ok();
                let (Some(stanzas), Some(key)) = (stanzas, key) else { return reply.fail() };
                keys.extend(stanzas.iter().map(|s| (name_of(s), Zeroizing::new(key))));
                reply.ok(None)
            }
            _ => {
                prompts.message(&format!("Plugin: {text}"));
                reply.ok(None)
            }
        }
    })?;
    Ok(FileKeys(keys))
}

/// The stanzas in the header of an age file, of which `start` is the beginning
pub fn header(start: &[u8]) -> Result<Vec<Stanza>, age::DecryptError> {
    /// Opens nothing, only looks
    struct Look(Mutex<Vec<Stanza>>);
    impl age::Identity for Look {
        fn unwrap_stanza(&self, stanza: &Stanza) -> Option<Result<FileKey, age::DecryptError>> {
            self.0.lock().expect("header").push(Stanza { tag: stanza.tag.clone(), args: stanza.args.clone(), body: stanza.body.clone() });
            None
        }
    }
    let look = Look(Mutex::default());
    match age::Decryptor::new(start)?.decrypt(std::iter::once(&look as &dyn age::Identity)) {
        Ok(_) | Err(age::DecryptError::NoMatchingKeys) => Ok(look.0.into_inner().expect("header")),
        Err(e) => Err(e),
    }
}

#[cfg(test)]
#[expect(deprecated, reason = "X25519 is the format of the backups")]
pub mod tests {
    use std::io::BufRead;

    use super::*;

    /// Answers every question with the same text and notes what was asked
    pub struct Answers(pub &'static str, pub Mutex<Vec<String>>);
    impl Prompts for Answers {
        fn message(&self, text: &str) {
            self.1.lock().unwrap().push(text.into());
        }
        fn ask(&self, text: &str, hidden: bool) -> Option<Zeroizing<String>> {
            self.1.lock().unwrap().push(format!("{text} hidden={hidden}"));
            Some(Zeroizing::new(self.0.to_string()))
        }
    }

    #[test]
    fn key_files() {
        use age::secrecy::ExposeSecret;
        let secret = age::x25519::Identity::generate().to_string();
        let secret = secret.expose_secret();
        let keys = Keys::parse(&format!("# a comment\n  {secret}  \nAGE-PLUGIN-YUBIKEY-1QQQQ\n")).unwrap();
        assert_eq!((keys.native.len(), keys.plugins.keys().map(String::as_str).collect::<Vec<_>>()), (1, vec!["yubikey"]));
        assert!(keys.need_plugin());
        assert!(Keys::parse("# nothing\nage1abc").is_err());
        assert!(Keys::parse("AGE-PLUGIN-../../X-1QQ").is_err());
        let broken = &secret[..secret.len() - 1];
        let e = Keys::parse(&format!("\n{broken}")).err().unwrap();
        assert_eq!(e, "line 2 is not a valid key", "never the key itself");
        let e = Keys::parse("AGE-PLUGIN-NOT-THERE-1QQ").unwrap().open(&[], &Terminal, &in_path).err().unwrap();
        assert!(e.contains("age-plugin-not-there is not installed"), "{e}");
    }

    /// A plugin in software: asks for the PIN once, then returns the file keys of all files
    fn plugin(input: impl Read, mut output: impl Write, secret: &age::x25519::Identity, wanted_pin: &str) {
        let mut lines = std::io::BufReader::new(input).lines().map(|l| l.unwrap());
        // command, arguments, body in base64
        let mut next = || -> (Vec<String>, Vec<u8>) {
            let head = lines.next().unwrap();
            let mut body = String::new();
            loop {
                let l = lines.next().unwrap();
                body += &l;
                if l.len() < 64 {
                    break;
                }
            }
            (head.strip_prefix("-> ").unwrap().split(' ').map(String::from).collect(), STANDARD_NO_PAD.decode(body).unwrap())
        };
        let mut files = Vec::new();
        loop {
            let (command, body) = next();
            match command[0].as_str() {
                "done" => break,
                // the test renames X25519, which is never sent to a plugin
                "recipient-stanza" if command[2] == "soft" => {
                    files.push((command[1].clone(), Stanza { tag: "X25519".into(), args: command[3..].to_vec(), body }));
                }
                "recipient-stanza" => assert_ne!(command[2], "X25519"),
                _ => {}
            }
        }
        let mut send = |command: &str, body: &[u8]| {
            write!(output, "-> {command}\n{}\n", STANDARD_NO_PAD.encode(body)).unwrap();
            output.flush().unwrap();
        };
        send("request-secret", b"PIN");
        let (_, pin) = next();
        if pin == wanted_pin.as_bytes() {
            for (n, stanza) in files {
                use age_core::secrecy::ExposeSecret;
                let key = age::Identity::unwrap_stanza(secret, &stanza).unwrap().unwrap();
                send(&format!("file-key {n}"), key.expose_secret());
                assert_eq!(next().0, ["ok"]);
            }
        } else {
            send("error internal", b"wrong PIN");
            next();
        }
        send("done", b"");
    }

    /// Stands in for `age-plugin-soft` when this test program is started as a plugin, see `fake_plugin`
    #[test]
    fn plugin_process() {
        let Ok(secret) = std::env::var("KITA_TEST_PLUGIN_KEY") else { return };
        // stdout belongs to the test harness
        let out = std::fs::OpenOptions::new().write(true).open("/dev/fd/3").unwrap();
        plugin(std::io::stdin(), out, &secret.parse().unwrap(), "123456");
        std::process::exit(0);
    }

    /// A folder with a program `age-plugin-soft`
    pub fn fake_plugin(dir: &std::path::Path, secret: &age::x25519::Identity) -> PathBuf {
        use age::secrecy::ExposeSecret;
        use std::os::unix::fs::PermissionsExt;
        let path = dir.join("age-plugin-soft");
        let script = format!(
            "#!/bin/sh\nKITA_TEST_PLUGIN_KEY={} exec '{}' --exact commands::keys::tests::plugin_process --nocapture 3>&1 >/dev/null\n",
            secret.to_string().expose_secret(),
            std::env::current_exe().unwrap().display(),
        );
        std::fs::write(&path, script).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        path
    }

    /// Encrypts for the software plugin: X25519 under another name
    pub struct Soft(pub age::x25519::Recipient);
    impl age::Recipient for Soft {
        fn wrap_file_key(&self, key: &FileKey) -> Result<(Vec<Stanza>, std::collections::HashSet<String>), age::EncryptError> {
            let (mut stanzas, labels) = self.0.wrap_file_key(key)?;
            stanzas.iter_mut().for_each(|s| s.tag = "soft".into());
            Ok((stanzas, labels))
        }
    }
}
