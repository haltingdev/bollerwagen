//! iCalendar (RFC 5545). Times are read as Europe/Berlin and written in UTC, so no calendar app needs a VTIMEZONE
//! definition.

use jiff::Timestamp;
use jiff::civil::Date;

use crate::dates::{BERLIN, add_days, parse, to_minutes};

const TZ: &str = "Europe/Berlin";

/// One VEVENT; dates as YYYY-MM-DD, times as HH:MM
#[derive(Default)]
pub struct Event {
    pub uid: String,
    pub title: String,
    pub start_date: String,
    /// inclusive
    pub end_date: String,
    pub all_day: bool,
    pub start_time: Option<String>,
    pub end_time: Option<String>,
    pub location: Option<String>,
    pub description: Option<String>,
    pub categories: Vec<String>,
}

/// Local Berlin time to UTC (`20270301T150000Z`). A time skipped by a clock change moves an hour ahead; one that exists
/// twice is the second.
fn berlin_to_utc(date: Date, time: &str) -> String {
    let guess =
        date.to_datetime(jiff::civil::Time::midnight()).to_zoned_datetime(jiff::tz::TimeZone::UTC).map(|z| z.timestamp().as_second());
    let guess = guess.unwrap_or_default() + to_minutes(time) * 60;
    let offset = |t: i64| Timestamp::from_second(t).map_or(0, |t| i64::from(BERLIN.to_offset(t).seconds()));
    stamp(guess - offset(guess - offset(guess)))
}

fn stamp(second: i64) -> String {
    Timestamp::from_second(second).unwrap_or_default().strftime("%Y%m%dT%H%M%SZ").to_string()
}

fn esc(s: &str) -> String {
    s.replace('\\', "\\\\").replace(';', "\\;").replace(',', "\\,").replace("\r\n", "\\n").replace(['\n', '\r'], "\\n")
}

fn compact(d: Date) -> String {
    d.strftime("%Y%m%d").to_string()
}

/// Folds lines longer than 75 octets (continued with a space), never inside a character
fn fold(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let (mut len, mut max) = (0, 75);
    for ch in line.chars() {
        if len + ch.len_utf8() > max {
            out.push_str("\r\n ");
            (len, max) = (0, 74);
        }
        out.push(ch);
        len += ch.len_utf8();
    }
    out
}

/// Without an end time an event lasts one hour, at most until 23:xx
fn default_end(start: &str) -> String {
    let m = to_minutes(start);
    format!("{:02}:{:02}", (m / 60 + 1).min(23), m % 60)
}

pub fn render(name: &str, events: &[Event], now: Timestamp) -> String {
    let now = stamp(now.as_second());
    let mut lines: Vec<String> = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Bollerwagen//Kalender//DE",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        &format!("X-WR-CALNAME:{}", esc(name)),
        &format!("X-WR-TIMEZONE:{TZ}"),
        "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
        "X-PUBLISHED-TTL:PT1H",
    ]
    .map(String::from)
    .to_vec();
    for e in events {
        let (Some(start), Some(end)) = (parse(&e.start_date), parse(&e.end_date)) else { continue };
        lines.push("BEGIN:VEVENT".into());
        lines.push(format!("UID:{}", e.uid));
        lines.push(format!("DTSTAMP:{now}"));
        lines.push(format!("SUMMARY:{}", esc(&e.title)));
        match e.start_time.as_deref().filter(|_| !e.all_day) {
            None => {
                lines.push(format!("DTSTART;VALUE=DATE:{}", compact(start)));
                lines.push(format!("DTEND;VALUE=DATE:{}", compact(add_days(end, 1))));
            }
            Some(from) => {
                lines.push(format!("DTSTART:{}", berlin_to_utc(start, from)));
                let end = match &e.end_time {
                    Some(to) => berlin_to_utc(end, to),
                    None => berlin_to_utc(start, &default_end(from)),
                };
                lines.push(format!("DTEND:{end}"));
            }
        }
        if let Some(l) = e.location.as_deref().filter(|l| !l.is_empty()) {
            lines.push(format!("LOCATION:{}", esc(l)));
        }
        if let Some(d) = e.description.as_deref().filter(|d| !d.is_empty()) {
            lines.push(format!("DESCRIPTION:{}", esc(d)));
        }
        if !e.categories.is_empty() {
            lines.push(format!("CATEGORIES:{}", e.categories.iter().map(|c| esc(c)).collect::<Vec<_>>().join(",")));
        }
        lines.push(format!("TRANSP:{}", if e.all_day { "TRANSPARENT" } else { "OPAQUE" }));
        lines.push("END:VEVENT".into());
    }
    lines.push("END:VCALENDAR".into());
    lines.iter().map(|l| fold(l) + "\r\n").collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// including both clock changes of 2027
    #[test]
    fn berlin_times_to_utc() {
        for (date, time, want) in [
            ("2027-01-15", "10:00", "20270115T090000Z"),
            ("2027-07-15", "10:00", "20270715T080000Z"),
            ("2027-03-28", "02:30", "20270328T013000Z"),
            ("2027-10-31", "02:30", "20271031T013000Z"),
            ("2027-01-01", "00:15", "20261231T231500Z"),
        ] {
            assert_eq!(berlin_to_utc(parse(date).unwrap(), time), want, "{date} {time}");
        }
    }

    #[test]
    fn renders_escapes_and_folds() {
        let base = Event { uid: "a@k".into(), start_date: "2027-03-01".into(), end_date: "2027-03-02".into(), ..Default::default() };
        let all_day = Event { title: "Fest; Spaß, Eis".into(), all_day: true, description: Some("a\nb\\c".into()), ..base };
        let timed = Event {
            uid: "b@k".into(),
            title: "ä".repeat(60),
            start_date: "2027-03-01".into(),
            end_date: "2027-03-01".into(),
            start_time: Some("23:30".into()),
            ..Default::default()
        };
        let out = render("Kita, Sonne", &[all_day, timed], Timestamp::UNIX_EPOCH);
        assert!(out.contains("X-WR-CALNAME:Kita\\, Sonne\r\n") && out.contains("DTSTAMP:19700101T000000Z\r\n"));
        assert!(out.contains("SUMMARY:Fest\\; Spaß\\, Eis\r\nDTSTART;VALUE=DATE:20270301\r\nDTEND;VALUE=DATE:20270303\r\n"));
        assert!(out.contains("DESCRIPTION:a\\nb\\\\c\r\n") && out.contains("TRANSP:TRANSPARENT"));
        assert!(out.contains("DTSTART:20270301T223000Z\r\nDTEND:20270301T223000Z\r\n"));
        assert!(out.split("\r\n").all(|l| l.len() <= 75) && out.ends_with("END:VCALENDAR\r\n"));
        assert_eq!(out.replace("\r\n ", "").matches(&"ä".repeat(60)).count(), 1);
    }
}
