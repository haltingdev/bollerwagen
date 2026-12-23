//! Dates and times, tested against the same vectors as the web app (`shared/vectors/dates.json`).
//!
//! "Today" and "now" are always those of Berlin. The time zone is compiled in: the image has neither `TZ` nor time zone
//! files, so `date('now', 'localtime')` in SQL would be UTC. Queries therefore get the date as a value.

use jiff::civil::Date;
use jiff::tz::TimeZone;
use jiff::{Timestamp, ToSpan, ZonedDateTime};

pub static BERLIN: TimeZone = jiff::tz::get!("Europe/Berlin");

pub fn berlin(t: Timestamp) -> ZonedDateTime {
    t.to_zoned_datetime(BERLIN.clone())
}

/// Today's date in Berlin; `to_string()` gives YYYY-MM-DD as in the database
pub fn today() -> Date {
    berlin(Timestamp::now()).date()
}

/// Current time HH:MM in Berlin
pub fn now_time() -> String {
    berlin(Timestamp::now()).strftime("%H:%M").to_string()
}

/// YYYY-MM-DD, strict: exactly this form and a day that exists
pub fn parse(s: &str) -> Option<Date> {
    let b = s.as_bytes();
    let shape = b.len() == 10 && b.iter().enumerate().all(|(i, c)| if i == 4 || i == 7 { *c == b'-' } else { c.is_ascii_digit() });
    if !shape {
        return None;
    }
    Date::new(s[..4].parse().ok()?, s[5..7].parse().ok()?, s[8..].parse().ok()?).ok()
}

/// All days from `start` to `end`, both included; empty if `end` is before `start`
pub fn each_day(start: Date, end: Date) -> impl Iterator<Item = Date> {
    start.series(1.day()).take_while(move |d| *d <= end)
}

/// 1 = Monday … 7 = Sunday
pub fn iso_weekday(d: Date) -> i8 {
    d.weekday().to_monday_one_offset()
}

pub fn add_days(d: Date, n: i32) -> Date {
    d.saturating_add(n.days())
}

pub fn monday_of(d: Date) -> Date {
    add_days(d, 1 - i32::from(iso_weekday(d)))
}

/// Monday to Friday of a week
pub fn week_days(week_start: Date) -> Vec<Date> {
    each_day(week_start, add_days(week_start, 4)).collect()
}

/// ISO week number
pub fn iso_week_number(d: Date) -> i8 {
    d.iso_week_date().week()
}

/// Is `date` in the range? (`to` = None: open.) Dates or ISO texts, which compare the same way
pub fn within<T: PartialOrd + Copy>(date: T, from: Option<T>, to: Option<T>) -> bool {
    from.is_none_or(|f| f <= date) && to.is_none_or(|t| date <= t)
}

/// Adds months; in shorter months the last day
pub fn add_months(d: Date, n: i32) -> Date {
    d.saturating_add(n.months())
}

/// 2027-03-01 → 01.03.2027
pub fn german(d: Date) -> String {
    d.strftime("%d.%m.%Y").to_string()
}

/// Instant from the database: ISO with `T`, or SQLite's `CURRENT_TIMESTAMP` (UTC, with a space)
pub fn instant(s: &str) -> Option<Timestamp> {
    if s.contains('T') { s.parse().ok() } else { format!("{}Z", s.replacen(' ', "T", 1)).parse().ok() }
}

/// HH:MM from 00:00 to 23:59
pub fn is_time(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 5 && b[2] == b':' && [0, 1, 3, 4].iter().all(|i| b[*i].is_ascii_digit()) && &s[..2] < "24" && &s[3..] < "60"
}

/// Minutes since midnight; `t` has been checked (`is_time`), otherwise 0
pub fn to_minutes(t: &str) -> i64 {
    let part = |r: std::ops::Range<usize>| t.get(r).and_then(|p| p.parse::<i64>().ok()).unwrap_or(0);
    part(0..2) * 60 + part(3..5)
}

/// 450 → "7:30"
pub fn fmt_hours(minutes: i64) -> String {
    format!("{}:{:02}", minutes / 60, minutes % 60)
}

/// -90 → "−1:30", 30 → "+0:30"
pub fn fmt_signed_hours(minutes: i64) -> String {
    let sign = match minutes {
        ..0 => "−",
        0 => "",
        _ => "+",
    };
    format!("{sign}{}", fmt_hours(minutes.abs()))
}

/// "07:30" → "7:30"
pub fn fmt_time(t: &str) -> &str {
    t.strip_prefix('0').unwrap_or(t)
}

/// Do shifts (start, end) overlap? One may start when the other ends.
pub fn has_overlap(shifts: &[(&str, &str)]) -> bool {
    let mut sorted = shifts.to_vec();
    sorted.sort_by_key(|s| s.0);
    sorted.windows(2).any(|w| w[1].0 < w[0].1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    #[test]
    fn like_the_shared_vectors() {
        let v: Value = serde_json::from_str(include_str!("../../shared/vectors/dates.json")).unwrap();
        let list = |k: &str| v[k].as_array().unwrap_or_else(|| panic!("{k} is missing")).clone();
        let d = |v: &Value| parse(v.as_str().unwrap()).unwrap();
        let opt = |v: &Value| v.as_str().map(|s| parse(s).unwrap());
        let n = |v: &Value| v.as_i64().unwrap() as i32;
        let strings = |ds: Vec<Date>| json!(ds.iter().map(Date::to_string).collect::<Vec<_>>());
        for c in list("days") {
            let day = d(&c["date"]);
            assert_eq!(json!(iso_weekday(day)), c["weekday"], "{c}");
            assert_eq!(json!(monday_of(day).to_string()), c["monday"], "{c}");
            assert_eq!(json!(iso_week_number(day)), c["week"], "{c}");
            assert_eq!(json!(german(day)), c["german"], "{c}");
            assert_eq!(strings(week_days(monday_of(day))), c["weekDays"], "{c}");
        }
        for c in list("addDays") {
            assert_eq!(json!(add_days(d(&c["date"]), n(&c["n"])).to_string()), c["result"], "{c}");
        }
        for c in list("addMonths") {
            assert_eq!(json!(add_months(d(&c["date"]), n(&c["n"])).to_string()), c["result"], "{c}");
        }
        for c in list("eachDay") {
            assert_eq!(strings(each_day(d(&c["start"]), d(&c["end"])).collect()), c["result"], "{c}");
        }
        for c in list("valid") {
            assert_eq!(json!(parse(c["s"].as_str().unwrap()).is_some()), c["valid"], "{c}");
        }
        for c in list("within") {
            assert_eq!(json!(within(d(&c["date"]), opt(&c["from"]), opt(&c["to"]))), c["result"], "{c}");
        }
        for c in list("berlin") {
            let t = instant(c["at"].as_str().unwrap()).unwrap();
            assert_eq!(json!(t.as_millisecond()), c["ms"], "{c}");
            assert_eq!(json!(berlin(t).date().to_string()), c["date"], "{c}");
            assert_eq!(json!(berlin(t).strftime("%H:%M").to_string()), c["time"], "{c}");
        }
        for c in list("times") {
            let s = c["s"].as_str().unwrap();
            assert_eq!(json!(is_time(s)), c["valid"], "{c}");
            if is_time(s) {
                assert_eq!(json!(to_minutes(s)), c["minutes"], "{c}");
                assert_eq!(json!(fmt_time(s)), c["short"], "{c}");
            }
        }
        for c in list("hours") {
            let m = c["minutes"].as_i64().unwrap();
            assert_eq!(json!(fmt_signed_hours(m)), c["signed"], "{c}");
            if m >= 0 {
                assert_eq!(json!(fmt_hours(m)), c["plain"], "{c}");
            }
        }
        for c in list("shifts") {
            let shifts: Vec<_> =
                c["shifts"].as_array().unwrap().iter().map(|s| (s["start"].as_str().unwrap(), s["end"].as_str().unwrap())).collect();
            assert_eq!(json!(has_overlap(&shifts)), c["overlap"], "{c}");
            assert_eq!(json!(shifts.iter().map(|s| to_minutes(s.1) - to_minutes(s.0)).collect::<Vec<_>>()), c["minutes"], "{c}");
        }
        assert!(is_time(&now_time()));
    }
}
