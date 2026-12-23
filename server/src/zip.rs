//! ZIP archives: reading single files (Excel, `tabular.rs`) with a limit on what they unpack to, and writing entry by
//! entry (data export).
//!
//! When writing, size and checksum stand in the local header: some programs, such as the macOS archive utility,
//! struggle with data descriptors. ZIP64 only where needed: above 4 GB or 65 535 entries.

use std::collections::HashMap;
use std::io::Write;

use flate2::write::DeflateEncoder;
use flate2::{Compression, Crc, Decompress, FlushDecompress, Status};
use jiff::Timestamp;

use crate::dates::berlin;

const LOCAL: u32 = 0x0403_4b50;
const CENTRAL: u32 = 0x0201_4b50;
const END: u32 = 0x0605_4b50;
const DEFLATED: u16 = 8;

// --- Reading ------------------------------------------------------------------------------------

struct Stored {
    method: u16,
    /// position of the local header
    local: usize,
    size: usize,
}

pub struct Archive<'a> {
    buf: &'a [u8],
    entries: HashMap<String, Stored>,
    /// what may still be unpacked, all files together
    left: usize,
}

const DAMAGED: &str = "Excel-Datei beschädigt";

fn u16_at(b: &[u8], p: usize) -> Result<usize, String> {
    let s = p.checked_add(2).and_then(|end| b.get(p..end)).ok_or(DAMAGED)?;
    Ok(usize::from(u16::from_le_bytes([s[0], s[1]])))
}

fn u32_at(b: &[u8], p: usize) -> Result<u32, String> {
    let s = p.checked_add(4).and_then(|end| b.get(p..end)).ok_or(DAMAGED)?;
    Ok(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

impl<'a> Archive<'a> {
    pub fn is_zip(b: &[u8]) -> bool {
        b.starts_with(&LOCAL.to_le_bytes())
    }

    /// Reads the directory; `max` limits what all files read later unpack to together
    pub fn open(buf: &'a [u8], max: usize) -> Result<Self, String> {
        let last = buf.len().checked_sub(22);
        let end = last
            .and_then(|last| (buf.len().saturating_sub(65_557)..=last).rev().find(|p| buf[*p..].starts_with(&END.to_le_bytes())))
            .ok_or("Keine gültige Excel-Datei (ZIP-Verzeichnis fehlt)")?;
        let mut p = u32_at(buf, end + 16)? as usize;
        let mut entries = HashMap::new();
        for _ in 0..u16_at(buf, end + 10)? {
            if u32_at(buf, p)? != CENTRAL {
                return Err(DAMAGED.into());
            }
            let (name_len, extra, comment) = (u16_at(buf, p + 28)?, u16_at(buf, p + 30)?, u16_at(buf, p + 32)?);
            let name = String::from_utf8_lossy(buf.get(p + 46..p + 46 + name_len).ok_or(DAMAGED)?).into_owned();
            let method = u16_at(buf, p + 10)? as u16;
            entries.insert(name, Stored { method, local: u32_at(buf, p + 42)? as usize, size: u32_at(buf, p + 20)? as usize });
            p += 46 + name_len + extra + comment;
        }
        Ok(Self { buf, entries, left: max })
    }

    pub fn read(&mut self, name: &str) -> Result<Option<Vec<u8>>, String> {
        let Some(e) = self.entries.get(name) else { return Ok(None) };
        let start = e.local + 30 + u16_at(self.buf, e.local + 26)? + u16_at(self.buf, e.local + 28)?;
        let data = self.buf.get(start..start + e.size).ok_or(DAMAGED)?;
        let out = match e.method {
            0 if data.len() <= self.left => data.to_vec(),
            0 => return Err(TOO_LARGE.into()),
            DEFLATED => inflate(data, self.left)?,
            _ => return Err("Excel-Datei mit unbekannter Kompression".into()),
        };
        self.left -= out.len();
        Ok(Some(out))
    }
}

const TOO_LARGE: &str = "Excel-Datei ist entpackt zu groß";

/// Unpacks at most `max` bytes. The size named in the archive proves nothing, so it is not looked at.
fn inflate(data: &[u8], max: usize) -> Result<Vec<u8>, String> {
    let mut d = Decompress::new(false);
    let mut out = Vec::new();
    loop {
        if out.len() == out.capacity() {
            out.reserve((out.len() / 2).max(64 * 1024));
        }
        let before = (d.total_in(), d.total_out());
        let status = d.decompress_vec(&data[d.total_in() as usize..], &mut out, FlushDecompress::None).map_err(|_| DAMAGED)?;
        if out.len() > max {
            return Err(TOO_LARGE.into());
        }
        match status {
            Status::StreamEnd => return Ok(out),
            // the data ends too early
            _ if before == (d.total_in(), d.total_out()) => return Err(DAMAGED.into()),
            _ => {}
        }
    }
}

// --- Writing ------------------------------------------------------------------------------------

const MAX32: u64 = u32::MAX as u64;
/// UTF-8 names
const FLAGS: u16 = 0x0800;
/// made on Unix, version 4.5
const MADE_BY: u16 = (3 << 8) | 45;

struct Written {
    name: String,
    method: u16,
    time: u16,
    date: u16,
    crc: u32,
    packed: u32,
    size: u32,
    offset: u64,
}

pub struct ZipWriter {
    offset: u64,
    written: Vec<Written>,
    /// from this position on, references are written as ZIP64 (tests: 0)
    zip64_above: u64,
}

/// Little-endian fields in a row
#[derive(Default)]
struct Fields(Vec<u8>);

impl Fields {
    fn w(mut self, values: &[u16]) -> Self {
        self.0.extend(values.iter().flat_map(|v| v.to_le_bytes()));
        self
    }
    fn d(mut self, values: &[u32]) -> Self {
        self.0.extend(values.iter().flat_map(|v| v.to_le_bytes()));
        self
    }
    fn q(mut self, values: &[u64]) -> Self {
        self.0.extend(values.iter().flat_map(|v| v.to_le_bytes()));
        self
    }
}

/// Time and date as in MS-DOS: local time, in steps of two seconds, from 1980
fn dos(t: Timestamp) -> (u16, u16) {
    let z = berlin(t);
    let n = |v: i8| v as u16;
    let year = z.year().clamp(1980, 2107) as u16;
    ((n(z.hour()) << 11) | (n(z.minute()) << 5) | (n(z.second()) / 2), ((year - 1980) << 9) | (n(z.month()) << 5) | n(z.day()))
}

impl ZipWriter {
    pub fn new() -> Self {
        Self { offset: 0, written: Vec::new(), zip64_above: MAX32 }
    }

    /// An entry as header and content. `compress` is for text; images, PDF and Office files are compressed already.
    pub fn entry(&mut self, name: &str, data: Vec<u8>, at: Timestamp, compress: bool) -> std::io::Result<[Vec<u8>; 2]> {
        let too_large = || std::io::Error::other(format!("entry too large: {name}"));
        let size = u32::try_from(data.len()).map_err(|_| too_large())?;
        let name_len = u16::try_from(name.len()).map_err(|_| too_large())?;
        let mut crc = Crc::new();
        crc.update(&data);
        let (mut method, mut body) = (0, data);
        if compress {
            let mut z = DeflateEncoder::new(Vec::new(), Compression::new(6));
            z.write_all(&body)?;
            let packed = z.finish()?;
            if packed.len() < body.len() {
                (method, body) = (DEFLATED, packed);
            }
        }
        let (time, date) = dos(at);
        let w = Written { name: name.into(), method, time, date, crc: crc.sum(), packed: body.len() as u32, size, offset: self.offset };
        let mut head = Fields::default().d(&[LOCAL]).w(&[20, FLAGS, method, time, date]).d(&[w.crc, w.packed, w.size]).w(&[name_len, 0]).0;
        head.extend_from_slice(name.as_bytes());
        self.offset += (head.len() + body.len()) as u64;
        self.written.push(w);
        Ok([head, body])
    }

    /// The directory at the end
    pub fn end(self) -> Vec<u8> {
        let start = self.offset;
        let mut f = Fields::default();
        for w in &self.written {
            let big = w.offset >= self.zip64_above;
            f = f
                .d(&[CENTRAL])
                .w(&[MADE_BY, if big { 45 } else { 20 }, FLAGS, w.method, w.time, w.date])
                .d(&[w.crc, w.packed, w.size])
                .w(&[w.name.len() as u16, if big { 12 } else { 0 }, 0, 0, 0])
                // regular file, rw-r--r--
                .d(&[0o100_644 << 16, if big { u32::MAX } else { w.offset as u32 }]);
            f.0.extend_from_slice(w.name.as_bytes());
            if big {
                // only the reference to the local header: the sizes fit into 32 bits
                f = f.w(&[1, 8]).q(&[w.offset]);
            }
        }
        let (count, size) = (self.written.len() as u64, f.0.len() as u64);
        let end = start + size;
        let zip64 = count >= u64::from(u16::MAX) || end >= self.zip64_above || size >= MAX32;
        if zip64 {
            f = f.d(&[0x0606_4b50]).q(&[44]).w(&[MADE_BY, 45]).d(&[0, 0]).q(&[count, count, size, start]);
            f = f.d(&[0x0706_4b50, 0]).q(&[end]).d(&[1]);
        }
        let n = if zip64 { u16::MAX } else { count as u16 };
        let (size, start) = if zip64 { (u32::MAX, u32::MAX) } else { (size as u32, start as u32) };
        f.d(&[END]).w(&[0, 0, n, n]).d(&[size, start]).w(&[0]).0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn archive(zip64_above: u64) -> Vec<u8> {
        let mut z = ZipWriter { zip64_above, ..ZipWriter::new() };
        let at = "2026-12-22T23:30:10Z".parse().unwrap();
        let mut out = z.entry("a.txt", "hallo ".repeat(100).into(), at, true).unwrap().concat();
        out.extend(z.entry("ü/b.bin", vec![1, 2, 3], at, true).unwrap().concat());
        out.extend(z.end());
        out
    }

    #[test]
    fn reads_what_it_writes() {
        let b = archive(MAX32);
        assert!(Archive::is_zip(&b) && b.len() < 600);
        let mut a = Archive::open(&b, 603).unwrap();
        assert_eq!(a.read("a.txt").unwrap().unwrap(), "hallo ".repeat(100).as_bytes());
        assert_eq!(a.read("ü/b.bin").unwrap().unwrap(), [1, 2, 3]);
        assert_eq!(a.read("c").unwrap(), None);
        // 00:30:10 on the next day in Berlin
        assert_eq!(dos("2026-12-22T23:30:10Z".parse().unwrap()), ((30 << 5) | 5, (46 << 9) | (12 << 5) | 23));
    }

    #[test]
    fn the_limit_covers_all_files_together() {
        let b = archive(MAX32);
        assert_eq!(Archive::open(&b, 599).unwrap().read("a.txt").unwrap_err(), TOO_LARGE);
        let mut a = Archive::open(&b, 602).unwrap();
        a.read("a.txt").unwrap();
        assert_eq!(a.read("ü/b.bin").unwrap_err(), TOO_LARGE);
    }

    #[test]
    fn damaged_archives_are_an_error() {
        let b = archive(MAX32);
        for cut in 0..b.len() {
            assert!(Archive::open(&b[..cut], 1 << 20).is_err());
        }
        // whatever a byte is changed to, nothing panics
        for i in 0..b.len() {
            for v in [0, 0x7f, 0xff] {
                let mut x = b.clone();
                x[i] = v;
                if let Ok(mut a) = Archive::open(&x, 1 << 20) {
                    let _ = (a.read("a.txt"), a.read("ü/b.bin"));
                }
            }
        }
    }

    /// `unzip` and other programs must be able to read it; here the fields that change with ZIP64
    #[test]
    fn zip64_references() {
        let b = archive(0);
        let at = |sig: u32| b.windows(4).position(|w| w == sig.to_le_bytes()).unwrap();
        let q = |p: usize| u64::from_le_bytes(b[p..p + 8].try_into().unwrap()) as usize;
        let (dir, rec, loc, end) = (at(CENTRAL), at(0x0606_4b50), at(0x0706_4b50), at(END));
        assert_eq!((q(rec + 32), q(rec + 40), q(rec + 48), q(loc + 8)), (2, rec - dir, dir, rec));
        assert_eq!((loc - rec, end - loc, b.len() - end), (56, 20, 22));
        assert_eq!(&b[end + 16..end + 20], [0xff; 4]);
        // the first entry: extra field with its position 0
        assert_eq!((&b[dir + 42..dir + 46], q(dir + 46 + 5 + 4)), (&[0xff; 4][..], 0));
    }
}
