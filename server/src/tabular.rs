//! Reading tables for the import: CSV and Excel (.xlsx), first sheet. The file is only processed in memory and stored
//! nowhere.
//!
//! - CSV: UTF-8 (with or without BOM), UTF-16 or Windows-1252 (Excel on Windows); separated by `;`, `,` or tab.
//! - XLSX: numbers stay text, dates arrive as Excel's serial number, which `parse_date` recognises.
//!
//! Why not a library for Excel files as a whole: ADR 19.

use quick_xml::events::{BytesStart, Event};
use quick_xml::reader::Reader;

use crate::dates::{self, add_days};
use crate::zip::Archive;
use jiff::civil::Date;

pub const MAX_ROWS: usize = 2000;
pub const MAX_COLS: usize = 60;
/// An Excel file may unpack to this much in total; anything beyond is damaged or a zip bomb
const MAX_UNPACKED: usize = 64 * 1024 * 1024;

#[derive(Debug, PartialEq)]
pub struct Table {
    pub headers: Vec<String>,
    pub rows: Vec<Vec<String>>,
    /// the file has more than `MAX_ROWS` rows
    pub truncated: bool,
}

/// Whitespace and the byte order mark, but not U+0085
pub fn trim(s: &str) -> &str {
    s.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}')
}

/// Excel is recognised by the start of the ZIP archive, everything else is read as text
pub fn read(bytes: &[u8]) -> Result<Table, String> {
    Ok(to_table(if Archive::is_zip(bytes) { parse_xlsx(bytes)? } else { parse_csv(&decode(bytes)) }))
}

fn blank(row: &[String]) -> bool {
    row.iter().all(|c| trim(c).is_empty())
}

/// Header and rows, without columns that have neither a header nor content
fn to_table(raw: Vec<Vec<String>>) -> Table {
    let mut rows = raw
        .into_iter()
        .map(|r| -> Vec<String> { r.into_iter().take(MAX_COLS).map(|c| trim(&c.replace('\u{a0}', " ")).to_string()).collect() });
    let mut rows = rows.by_ref().filter(|r| !blank(r));
    let mut head = rows.next().unwrap_or_default();
    let mut body: Vec<Vec<String>> = rows.collect();
    let width = body.iter().map(Vec::len).chain([head.len()]).max().unwrap_or(0);
    head.resize(width, String::new());
    let used: Vec<bool> =
        head.iter().enumerate().map(|(i, h)| !h.is_empty() || body.iter().any(|r| r.get(i).is_some_and(|c| !c.is_empty()))).collect();
    let pick = |mut r: Vec<String>| -> Vec<String> {
        r.resize(width, String::new());
        r.into_iter().zip(&used).filter(|(_, used)| **used).map(|(c, _)| c).collect()
    };
    let truncated = body.len() > MAX_ROWS;
    body.truncate(MAX_ROWS);
    let headers = pick(head).into_iter().enumerate().map(|(i, h)| if h.is_empty() { format!("Spalte {}", i + 1) } else { h }).collect();
    Table { headers, rows: body.into_iter().map(pick).collect(), truncated }
}

// --- CSV ----------------------------------------------------------------------------------------

/// Windows-1252 from 0x80 to 0x9f; `\0` = not assigned
const CP1252: [char; 32] = [
    '€', '\0', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\0', 'Ž', '\0', '\0', '‘', '’', '“', '”', '•', '–', '—', '˜', '™',
    'š', '›', 'œ', '\0', 'ž', 'Ÿ',
];

/// UTF-8, otherwise Windows-1252
fn decode(b: &[u8]) -> String {
    if let Some(rest) = b.strip_prefix(b"\xef\xbb\xbf") {
        return String::from_utf8_lossy(rest).into_owned();
    }
    if let Some(rest) = b.strip_prefix(b"\xff\xfe") {
        let units: Vec<u16> = rest.as_chunks::<2>().0.iter().map(|p| u16::from_le_bytes(*p)).collect();
        return String::from_utf16_lossy(&units);
    }
    match std::str::from_utf8(b) {
        Ok(s) => s.to_string(),
        Err(_) => b
            .iter()
            .map(|&b| if (0x80..0xa0).contains(&b) { CP1252[usize::from(b - 0x80)] } else { char::from(b) })
            .filter(|c| *c != '\0')
            .collect(),
    }
}

/// The separator that is most frequent in the first line
fn delimiter(text: &str) -> char {
    let first = text.split('\n').next().unwrap_or_default();
    let count = |d: char| first.matches(d).count();
    [',', '\t'].into_iter().fold(';', |best, d| if count(d) > count(best) { d } else { best })
}

/// Rows without blank lines: these must not count towards the limit, or rows at the end go missing unnoticed
fn parse_csv(text: &str) -> Vec<Vec<String>> {
    let delimiter = delimiter(text);
    let mut rows = Vec::new();
    let (mut row, mut cell, mut quoted) = (Vec::new(), String::new(), false);
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '"' if quoted && chars.peek() == Some(&'"') => {
                chars.next();
                cell.push('"');
            }
            '"' if quoted => quoted = false,
            _ if quoted => cell.push(ch),
            '"' if cell.is_empty() => quoted = true,
            _ if ch == delimiter => row.push(std::mem::take(&mut cell)),
            '\n' | '\r' => {
                row.push(std::mem::take(&mut cell));
                let done = std::mem::take(&mut row);
                if !blank(&done) {
                    rows.push(done);
                }
                if rows.len() > MAX_ROWS + 1 {
                    return rows;
                }
            }
            _ => cell.push(ch),
        }
    }
    row.push(cell);
    if !blank(&row) {
        rows.push(row);
    }
    rows
}

/// CSV that opens correctly in German Excel: semicolon, UTF-8 with BOM (for the templates)
pub fn to_csv(rows: &[&[&str]]) -> String {
    let line = |r: &&[&str]| r.iter().map(|c| crate::csv::quote(c)).collect::<Vec<_>>().join(";");
    format!("\u{feff}{}\r\n", rows.iter().map(line).collect::<Vec<_>>().join("\r\n"))
}

// --- XLSX ---------------------------------------------------------------------------------------

/// The parts of XML this needs, with the text of elements put together
enum Xml {
    /// name without prefix, attributes, closed at once
    Open(String, Vec<(String, String)>, bool),
    Close(String),
    Text(String),
}

fn open(e: &BytesStart, empty: bool) -> Result<Xml, String> {
    let mut attrs = Vec::new();
    for a in e.attributes() {
        let a = a.map_err(|_| DAMAGED)?;
        let value = a.normalized_value(quick_xml::XmlVersion::Implicit1_0).map_err(|_| DAMAGED)?;
        attrs.push((text(a.key.local_name().as_ref()), value.into_owned()));
    }
    Ok(Xml::Open(text(e.local_name().as_ref()), attrs, empty))
}

const DAMAGED: &str = "Excel-Datei beschädigt";

fn text(b: impl AsRef<[u8]>) -> String {
    String::from_utf8_lossy(b.as_ref()).into_owned()
}

/// Calls `f` for every part until it returns false
fn walk(xml: &str, mut f: impl FnMut(Xml) -> bool) -> Result<(), String> {
    let mut reader = Reader::from_str(xml.trim_start_matches('\u{feff}'));
    loop {
        let part = match reader.read_event().map_err(|_| DAMAGED)? {
            Event::Start(e) => open(&e, false)?,
            Event::Empty(e) => open(&e, true)?,
            Event::End(e) => Xml::Close(text(e.local_name().as_ref())),
            Event::Text(t) => Xml::Text(text(t.as_ref())),
            Event::CData(t) => Xml::Text(text(t.as_ref())),
            Event::GeneralRef(r) => {
                let c = r.resolve_char_ref().map_err(|_| DAMAGED)?.map(String::from);
                let name = text(r.as_ref());
                Xml::Text(c.or_else(|| quick_xml::escape::resolve_xml_entity(&name).map(String::from)).ok_or(DAMAGED)?)
            }
            Event::Eof => return Ok(()),
            _ => continue,
        };
        if !f(part) {
            return Ok(());
        }
    }
}

fn attr<'a>(attrs: &'a [(String, String)], name: &str) -> Option<&'a str> {
    attrs.iter().find(|a| a.0 == name).map(|a| a.1.as_str())
}

/// More texts than a table of `MAX_ROWS` × `MAX_COLS` cells can refer to, with room for other sheets. Each one costs
/// memory even when it is empty, and five bytes of the file are enough for one.
const MAX_SHARED: usize = 500_000;

/// `<si>` elements: also the empty ones count, cells refer to them by number
fn shared_strings(xml: &str) -> Result<Vec<String>, String> {
    let (mut out, mut in_text, mut too_many) = (Vec::new(), false, false);
    walk(xml, |x| {
        match x {
            Xml::Open(n, ..) if n == "si" && out.len() >= MAX_SHARED => {
                too_many = true;
                return false;
            }
            Xml::Open(n, ..) if n == "si" => out.push(String::new()),
            Xml::Open(n, _, empty) if n == "t" => in_text = !empty,
            Xml::Close(n) if n == "t" => in_text = false,
            Xml::Text(t) if in_text => out.last_mut().into_iter().for_each(|s| s.push_str(&t)),
            _ => {}
        }
        true
    })?;
    if too_many {
        return Err("Excel-Datei enthält zu viele Texte".into());
    }
    Ok(out)
}

/// `AB12` → 27; None without a column
fn column(reference: &str) -> Option<usize> {
    let letters = reference.bytes().take_while(u8::is_ascii_uppercase);
    let n = letters.fold(0usize, |n, b| n.saturating_mul(26).saturating_add(usize::from(b - b'A') + 1));
    n.checked_sub(1)
}

#[derive(Default)]
struct Cell {
    column: Option<usize>,
    kind: String,
    /// `<v>`
    value: Option<String>,
    /// `<t>` in `<is>`
    inline: String,
}

impl Cell {
    fn into_text(self, shared: &[String]) -> String {
        match self.kind.as_str() {
            "s" => self.value.and_then(|v| shared.get(v.trim().parse::<usize>().ok()?).cloned()).unwrap_or_default(),
            "inlineStr" => self.inline,
            "b" => if self.value.as_deref() == Some("1") { "ja" } else { "nein" }.into(),
            _ => self.value.unwrap_or_default(),
        }
    }
}

/// The path of the first sheet and whether days count from 1904
fn first_sheet(archive: &mut Archive) -> Result<String, String> {
    let mut xml = |name: &str| archive.read(name).map(|b| b.map(text).unwrap_or_default());
    let (mut from_1904, mut id) = (false, None);
    walk(&xml("xl/workbook.xml")?, |x| {
        if let Xml::Open(name, attrs, _) = x {
            match name.as_str() {
                "workbookPr" => from_1904 = matches!(attr(&attrs, "date1904"), Some("1" | "true")),
                "sheet" => id = attr(&attrs, "id").map(String::from),
                _ => {}
            }
        }
        id.is_none()
    })?;
    if from_1904 {
        // read as usual, every date would be four years too early
        return Err("Datumswerte zählen ab 1904 (Einstellung der Arbeitsmappe)".into());
    }
    let mut target = None;
    if let Some(id) = &id {
        walk(&xml("xl/_rels/workbook.xml.rels")?, |x| {
            if let Xml::Open(name, attrs, _) = x
                && name == "Relationship"
                && attr(&attrs, "Id") == Some(id)
            {
                target = attr(&attrs, "Target").map(String::from);
            }
            target.is_none()
        })?;
    }
    Ok(match target {
        None => "xl/worksheets/sheet1.xml".into(),
        Some(t) => t.strip_prefix('/').map_or_else(|| format!("xl/{}", t.strip_prefix("./").unwrap_or(&t)), String::from),
    })
}

fn parse_xlsx(bytes: &[u8]) -> Result<Vec<Vec<String>>, String> {
    let mut archive = Archive::open(bytes, MAX_UNPACKED)?;
    let path = first_sheet(&mut archive)?;
    let sheet = text(archive.read(&path)?.ok_or("Kein Tabellenblatt in der Excel-Datei gefunden")?);
    let shared = shared_strings(&archive.read("xl/sharedStrings.xml")?.map(text).unwrap_or_default())?;
    let mut rows: Vec<Vec<String>> = Vec::new();
    let (mut row, mut cell) = (Vec::new(), Cell::default());
    // the element whose text is being read: `v` or `t`
    let mut reading = ' ';
    walk(&sheet, |x| {
        let closes = |n: &str| matches!(&x, Xml::Close(c) if c == n) || matches!(&x, Xml::Open(c, _, true) if c == n);
        let (cell_ends, row_ends) = (closes("c"), closes("row"));
        match x {
            Xml::Open(name, attrs, empty) => match name.as_str() {
                "row" => row = Vec::new(),
                "c" => {
                    let kind = attr(&attrs, "t").unwrap_or_default().to_string();
                    cell = Cell { column: attr(&attrs, "r").and_then(column), kind, ..Cell::default() };
                }
                "v" => {
                    cell.value = Some(String::new());
                    reading = if empty { ' ' } else { 'v' };
                }
                "t" if !empty => reading = 't',
                _ => {}
            },
            Xml::Text(t) => match (reading, &mut cell.value) {
                ('v', Some(v)) => v.push_str(&t),
                ('t', _) => cell.inline.push_str(&t),
                _ => {}
            },
            Xml::Close(name) if name == "v" || name == "t" => reading = ' ',
            Xml::Close(_) => {}
        }
        if cell_ends {
            let cell = std::mem::take(&mut cell);
            let i = cell.column.unwrap_or(row.len());
            if i < MAX_COLS {
                row.resize(row.len().max(i + 1), String::new());
                row[i] = cell.into_text(&shared);
            }
        }
        if row_ends {
            let done = std::mem::take(&mut row);
            if !blank(&done) {
                rows.push(done);
            }
        }
        rows.len() <= MAX_ROWS + 1
    })?;
    Ok(rows)
}

// --- Values -------------------------------------------------------------------------------------

/// Splits at `sep` into exactly three numbers, each with a length from `lens`
fn three(s: &str, sep: char, lens: [&[usize]; 3]) -> Option<[i16; 3]> {
    let mut parts = s.split(sep);
    let mut out = [0; 3];
    for (n, lens) in out.iter_mut().zip(lens) {
        let p = parts.next()?;
        if !lens.contains(&p.len()) || !p.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        *n = p.parse().ok()?;
    }
    parts.next().is_none().then_some(out)
}

/// `DD.MM.YYYY`, `D.M.YY`, `YYYY-MM-DD` (also with a time), `M/D/YYYY` (Excel in English) or a serial number of Excel
pub fn parse_date(s: &str) -> Option<Date> {
    let v = trim(s);
    let short: &[usize] = &[1, 2];
    let [y, m, d] = if let Some([d, m, y]) = three(v, '.', [short, short, &[2, 4]]) {
        let two_digits = v.rsplit('.').next().is_some_and(|y| y.len() == 2);
        let century = if y > dates::today().year() % 100 + 1 { 1900 } else { 2000 };
        [if two_digits { y + century } else { y }, m, d]
    } else if let Some(n) = three(v.split(['T', ' ']).next()?, '-', [&[4], short, short]) {
        n
    } else if let Some([m, d, y]) = three(v, '/', [short, short, &[4]]) {
        [y, m, d]
    } else {
        // days since 1899-12-30, plausible from 1950 to 2100
        let (whole, fraction) = v.split_once('.').unwrap_or((v, "0"));
        let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
        let n: i32 = whole.parse().ok().filter(|n| (18_264..=73_051).contains(n))?;
        return ((4..=5).contains(&whole.len()) && digits(whole) && digits(fraction)).then(|| add_days(jiff::civil::date(1899, 12, 30), n));
    };
    if y < 100 {
        return None;
    }
    Date::new(y, i8::try_from(m).ok()?, i8::try_from(d).ok()?).ok()
}

/// Number with a comma or a dot, also `32,5 Std.`
pub fn parse_number(s: &str) -> Option<f64> {
    let v = trim(s);
    let lower = v.to_ascii_lowercase();
    let unit = ["stunden", "std.", "std", "h"].into_iter().find(|u| lower.ends_with(u)).map_or(0, str::len);
    let v = trim(&v[..v.len() - unit]).replacen(',', ".", 1);
    let (whole, fraction) = v.split_once('.').unwrap_or((&v, "0"));
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    if digits(whole) && digits(fraction) { v.parse().ok() } else { None }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::zip::ZipWriter;

    fn table(b: &[u8]) -> (Vec<String>, Vec<Vec<String>>) {
        let t = read(b).unwrap();
        (t.headers, t.rows)
    }

    fn xlsx(workbook: &str, shared: &str, sheet: &str) -> Vec<u8> {
        let mut z = ZipWriter::new();
        let mut out = Vec::new();
        for (name, data) in [
            ("xl/workbook.xml", workbook),
            ("xl/_rels/workbook.xml.rels", r#"<Relationships><Relationship Target="/xl/worksheets/b.xml" Id="r2"/></Relationships>"#),
            ("xl/sharedStrings.xml", shared),
            ("xl/worksheets/b.xml", sheet),
        ] {
            out.extend(z.entry(name, data.into(), jiff::Timestamp::UNIX_EPOCH, true).unwrap().concat());
        }
        out.extend(z.end());
        out
    }
    const BOOK: &str = r#"<workbook xmlns:r="r"><sheets><sheet name="A" sheetId="1" r:id="r2"/><sheet r:id="r1"/></sheets></workbook>"#;

    #[test]
    fn csv_encodings_and_quotes() {
        let want = (vec!["Käfer".to_string(), "Preis".into()], vec![vec!["Müller; \"A\"\nB".to_string(), "3 €".into()]]);
        let text = "Käfer;Preis;\r\n;;\r\n\"Müller; \"\"A\"\"\nB\";3 €\r\n";
        assert_eq!(table(text.as_bytes()), want);
        assert_eq!(table(format!("\u{feff}{text}").as_bytes()), want);
        let utf16: Vec<u8> = [0xff, 0xfe].into_iter().chain(text.encode_utf16().flat_map(u16::to_le_bytes)).collect();
        assert_eq!(table(&utf16), want);
        let cp1252: Vec<u8> = text.chars().map(|c| if c == '€' { 0x80 } else { c as u8 }).collect();
        assert_eq!(table(&cp1252), want);
        assert_eq!(table(b"a,b,\n1,2,\n,,3").0, ["a", "b", "Spalte 3"]);
        assert_eq!(table(b"a\tb;c\td\r1\t2\t3").1, [["1", "2", "3"]]);
        assert_eq!(read(b"").unwrap(), Table { headers: vec![], rows: vec![], truncated: false });
    }

    #[test]
    fn excel_cells() {
        // prefixes, an empty shared text, formatted text, entities, gaps, a formula, a row without content
        let shared =
            "<x:sst><x:si/><x:si><x:t>Na</x:t></x:si><x:si><x:r><x:t>A &amp; </x:t></x:r><x:r><x:t>B&#252;</x:t></x:r></x:si></x:sst>";
        let sheet = r#"<x:worksheet><x:sheetData><x:row r="1"><x:c r="A1" t="s"><x:v>1</x:v></x:c><x:c r="C1" t="inlineStr"><x:is><x:t>Tag</x:t></x:is></x:c></x:row>
            <x:row r="2"/><x:row r="3"><x:c r="A3" t="s"><x:v>2</x:v></x:c><x:c r="B3"/><x:c r="C3" s="4"><x:f>TODAY()</x:f><x:v>44593.5</x:v></x:c><x:c t="b"><x:v>1</x:v></x:c><x:c r="ZZZZZZZZZZZZZZZZ3"><x:v>1</x:v></x:c></x:row></x:sheetData></x:worksheet>"#;
        let t = table(&xlsx(BOOK, shared, sheet));
        assert_eq!(t, (vec!["Na".into(), "Tag".into(), "Spalte 3".into()], vec![vec!["A & Bü".into(), "44593.5".into(), "ja".into()]]));
    }

    #[test]
    fn excel_files_that_are_refused() {
        let cell = "<c><v>1</v></c>";
        let sheet = format!("<worksheet><row>{cell}</row></worksheet>");
        let from_1904 = r#"<workbook><workbookPr date1904="true"/><sheets/></workbook>"#;
        assert!(read(&xlsx(from_1904, "", &sheet)).unwrap_err().contains("1904"));
        let big = format!("<sst>{}</sst>", " ".repeat(MAX_UNPACKED));
        assert!(read(&xlsx(BOOK, &big, &sheet)).unwrap_err().contains("zu groß"));
        assert_eq!(read(&xlsx(BOOK, "", "<row><c></row>")).unwrap_err(), DAMAGED);
        let texts = |n: usize| format!("<sst>{}</sst>", "<si/>".repeat(n));
        assert!(read(&xlsx(BOOK, &texts(MAX_SHARED), &sheet)).is_ok());
        assert!(read(&xlsx(BOOK, &texts(MAX_SHARED + 1), &sheet)).unwrap_err().contains("zu viele Texte"));
        // the worst case below the limit ends after the rows that are read
        let many = format!("<worksheet>{}</worksheet>", format!("<row>{cell}</row>").repeat(500_000));
        let t = read(&xlsx(BOOK, "", &many)).unwrap();
        assert_eq!((t.rows.len(), t.truncated), (MAX_ROWS, true));
    }

    #[test]
    fn dates_and_numbers() {
        for (s, want) in [
            ("03.05.2021", Some("2021-05-03")),
            (" 1.2.22 ", Some("2022-02-01")),
            ("1.2.85", Some("1985-02-01")),
            ("2022-2-1", Some("2022-02-01")),
            ("2022-02-01T10:00", Some("2022-02-01")),
            ("2/1/2022", Some("2022-02-01")),
            ("44593", Some("2022-02-01")),
            ("44593.75", Some("2022-02-01")),
            ("18263", None),
            ("73052", None),
            ("31.02.2022", None),
            ("1.2.022", None),
            ("1.2.2022.3", None),
            ("0050-01-01", None),
            ("+44593", None),
            ("irgendwann", None),
            ("", None),
        ] {
            assert_eq!(parse_date(s).map(|d| d.to_string()).as_deref(), want, "{s}");
        }
        for (s, want) in [
            ("32,5", Some(32.5)),
            ("35 Std.", Some(35.0)),
            ("7h", Some(7.0)),
            ("4 STUNDEN", Some(4.0)),
            ("1.000,5", None),
            ("-3", None),
            ("h", None),
            (".5", None),
        ] {
            assert_eq!(parse_number(s), want, "{s}");
        }
    }
}
