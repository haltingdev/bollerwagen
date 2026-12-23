//! Public holidays per federal state. The web app has the same rules in `shared/src/state-holidays.ts`; both are
//! checked against `shared/vectors/state-holidays.json`.
//!
//! Only holidays that apply in the whole state. The kita enters local ones itself: Mariä Himmelfahrt in Bavaria,
//! Fronleichnam in parts of Saxony and Thuringia, Augsburger Friedensfest.

use std::collections::BTreeMap;

use jiff::civil::{Date, date};

use crate::dates::{add_days, iso_weekday};

/// Easter Sunday (Gregorian, Meeus/Jones/Butcher)
pub fn easter_sunday(year: i16) -> Date {
    let y = i32::from(year);
    let (a, b, c) = (y % 19, y / 100, y % 100);
    let (d, e) = (b / 4, b % 4);
    let f = (b + 8) / 25;
    let g = (b - f + 1) / 3;
    let h = (19 * a + b - d - g + 15) % 30;
    let (i, k) = (c / 4, c % 4);
    let l = (32 + 2 * e + 2 * i - h - k) % 7;
    let m = (a + 11 * h + 22 * l) / 451;
    let n = h + l - 7 * m + 114;
    date(year, (n / 31) as i8, (n % 31 + 1) as i8)
}

enum On {
    Fixed(i8, i8),
    /// days after Easter Sunday
    Easter(i32),
    /// Wednesday before 23 November
    RepentanceDay,
}

enum Years {
    All,
    From(i16),
    Only(&'static [i16]),
}

use On::{Easter, Fixed, RepentanceDay};
use Years::{All, From, Only};

/// Name, day, federal states (empty = all), years
const RULES: &[(&str, On, &[&str], Years)] = &[
    ("Neujahr", Fixed(1, 1), &[], All),
    ("Heilige Drei Könige", Fixed(1, 6), &["BW", "BY", "ST"], All),
    ("Internationaler Frauentag", Fixed(3, 8), &["BE"], From(2019)),
    ("Internationaler Frauentag", Fixed(3, 8), &["MV"], From(2023)),
    ("Karfreitag", Easter(-2), &[], All),
    ("Ostersonntag", Easter(0), &["BB"], All),
    ("Ostermontag", Easter(1), &[], All),
    ("Tag der Arbeit", Fixed(5, 1), &[], All),
    ("Tag der Befreiung", Fixed(5, 8), &["BE"], Only(&[2020, 2025])),
    ("Christi Himmelfahrt", Easter(39), &[], All),
    ("Pfingstsonntag", Easter(49), &["BB"], All),
    ("Pfingstmontag", Easter(50), &[], All),
    ("Fronleichnam", Easter(60), &["BW", "BY", "HE", "NW", "RP", "SL"], All),
    ("Mariä Himmelfahrt", Fixed(8, 15), &["SL"], All),
    ("Weltkindertag", Fixed(9, 20), &["TH"], From(2019)),
    ("Tag der Deutschen Einheit", Fixed(10, 3), &[], All),
    ("Reformationstag", Fixed(10, 31), &["BB", "MV", "SN", "ST", "TH"], All),
    ("Reformationstag", Fixed(10, 31), &["HB", "HH", "NI", "SH"], From(2018)),
    // 500 years of Reformation: once in all states
    ("Reformationstag", Fixed(10, 31), &["BW", "BY", "BE", "HB", "HH", "HE", "NI", "NW", "RP", "SL", "SH"], Only(&[2017])),
    ("Allerheiligen", Fixed(11, 1), &["BW", "BY", "NW", "RP", "SL"], All),
    ("Buß- und Bettag", RepentanceDay, &["SN"], All),
    ("1. Weihnachtstag", Fixed(12, 25), &[], All),
    ("2. Weihnachtstag", Fixed(12, 26), &[], All),
];

/// Holidays of a federal state (`BE` …) in a year, by date; if two fall on one day, the first in the list counts
pub fn state_holidays(state: &str, year: i16) -> BTreeMap<Date, &'static str> {
    let easter = easter_sunday(year);
    let mut out = BTreeMap::new();
    for (name, on, states, years) in RULES {
        let applies = match years {
            All => true,
            From(y) => year >= *y,
            Only(list) => list.contains(&year),
        };
        if !applies || (!states.is_empty() && !states.contains(&state)) {
            continue;
        }
        let day = match on {
            Fixed(m, d) => date(year, *m, *d),
            Easter(n) => add_days(easter, *n),
            RepentanceDay => {
                let last = date(year, 11, 22);
                add_days(last, -i32::from((iso_weekday(last) - 3).rem_euclid(7)))
            }
        };
        out.entry(day).or_insert(*name);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    #[test]
    fn like_the_shared_vectors() {
        let v: Value = serde_json::from_str(include_str!("../../shared/vectors/state-holidays.json")).unwrap();
        for (year, day) in v["easter"].as_object().unwrap() {
            assert_eq!(json!(easter_sunday(year.parse().unwrap()).to_string()), *day, "{year}");
        }
        let states = v["states"].as_object().unwrap();
        // the same federal states as in the settings
        assert_eq!(states.len(), crate::settings::FEDERAL_STATE_CODES.len());
        for state in crate::settings::FEDERAL_STATE_CODES {
            for (year, expected) in states[*state].as_object().unwrap() {
                let got: Vec<String> = state_holidays(state, year.parse().unwrap()).iter().map(|(d, n)| format!("{d} {n}")).collect();
                assert_eq!(json!(got), *expected, "{state} {year}");
            }
        }
    }
}
