//! Leave days, target time and time off for overtime, tested against the same vectors as the web app
//! (`shared/vectors/leave-days.json`). Pure calculation, no database.

use std::collections::{BTreeMap, HashSet};

use jiff::civil::Date;

use crate::dates::{each_day, iso_weekday};

pub const DEFAULT_WEEKDAYS: &[i8] = &[1, 2, 3, 4, 5];

/// Entry of the working time model, valid from `valid_from`
#[derive(Clone, Debug)]
pub struct Schedule {
    pub valid_from: Date,
    pub weekdays: Vec<i8>,
    /// weekly working time; None = not set
    pub weekly_minutes: Option<i64>,
}

/// "1,2,3" → [1, 2, 3]; anything else is dropped
pub fn parse_weekdays(s: &str) -> Vec<i8> {
    s.split(',').filter_map(|p| p.trim().parse().ok()).filter(|n| (1..=7).contains(n)).collect()
}

/// Entry that applies on `date`; None = none yet (then Mon–Fri without hours)
pub fn schedule_on(schedules: &[Schedule], date: Date) -> Option<&Schedule> {
    schedules.iter().filter(|s| s.valid_from <= date).max_by_key(|s| s.valid_from)
}

pub fn weekdays_on(schedules: &[Schedule], date: Date) -> &[i8] {
    schedule_on(schedules, date).map_or(DEFAULT_WEEKDAYS, |s| &s.weekdays)
}

#[derive(Clone, Copy, Debug)]
pub struct Span {
    pub start: Date,
    pub end: Date,
    /// only half of the first day
    pub start_half: bool,
    /// only half of the last day (no effect on a single day)
    pub end_half: bool,
}

impl Span {
    /// only full days
    pub fn full(start: Date, end: Date) -> Self {
        Self { start, end, start_half: false, end_half: false }
    }

    pub fn half(&self, day: Date) -> bool {
        (day == self.start && self.start_half) || (day == self.end && self.end_half && self.start != self.end)
    }
}

/// Leave days per calendar year: only the person's working days, without `excluded` (public holidays, closing days)
pub fn leave_days_by_year(span: &Span, excluded: &HashSet<Date>, schedules: &[Schedule]) -> BTreeMap<i16, f64> {
    let mut out = BTreeMap::new();
    for day in each_day(span.start, span.end) {
        if excluded.contains(&day) || !weekdays_on(schedules, day).contains(&iso_weekday(day)) {
            continue;
        }
        *out.entry(day.year()).or_insert(0.0) += if span.half(day) { 0.5 } else { 1.0 };
    }
    out
}

pub fn leave_days(span: &Span, excluded: &HashSet<Date>, schedules: &[Schedule]) -> f64 {
    leave_days_by_year(span, excluded, schedules).values().sum::<f64>() + 0.0
}

/// Days as JSON: whole numbers without a decimal point (4 instead of 4.0)
pub fn number(n: f64) -> serde_json::Value {
    if n.fract() == 0.0 && n.abs() < 9e15 { serde_json::json!(n as i64) } else { serde_json::json!(n) }
}

/// a / b for numbers that are not negative; halves round up
fn div_round(a: i64, b: i64) -> i64 {
    (2 * a + b).div_euclid(2 * b)
}

/// Target time of a day in minutes; 0 on days off and in `excluded`, None = weekly working time missing
pub fn target_minutes(schedules: &[Schedule], date: Date, excluded: &HashSet<Date>) -> Option<i64> {
    if excluded.contains(&date) || !weekdays_on(schedules, date).contains(&iso_weekday(date)) {
        return Some(0);
    }
    let s = schedule_on(schedules, date)?;
    Some(div_round(s.weekly_minutes?, s.weekdays.len() as i64))
}

/// Minutes a period of time off takes from the overtime account; None = weekly working time missing
pub fn overtime_off_minutes(span: &Span, excluded: &HashSet<Date>, schedules: &[Schedule]) -> Option<i64> {
    each_day(span.start, span.end).try_fold(0, |total, day| {
        let t = target_minutes(schedules, day, excluded)?;
        Some(total + if span.half(day) { div_round(t, 2) } else { t })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dates::parse;
    use serde_json::{Value, json};

    #[test]
    fn like_the_shared_vectors() {
        let v: Value = serde_json::from_str(include_str!("../../shared/vectors/leave-days.json")).unwrap();
        let d = |v: &Value| parse(v.as_str().unwrap()).unwrap();
        let excluded: HashSet<Date> = v["holidays"].as_array().unwrap().iter().map(d).collect();
        let schedules = |name: &Value| -> Vec<Schedule> {
            let list = v["schedules"][name.as_str().unwrap()].as_array().unwrap();
            list.iter()
                .map(|s| Schedule {
                    valid_from: d(&s["validFrom"]),
                    weekdays: serde_json::from_value(s["weekdays"].clone()).unwrap(),
                    weekly_minutes: s["weeklyMinutes"].as_i64(),
                })
                .collect()
        };
        for c in v["parseWeekdays"].as_array().unwrap() {
            assert_eq!(json!(parse_weekdays(c["s"].as_str().unwrap())), c["result"], "{c}");
        }
        let leave = v["leave"].as_array().unwrap();
        assert!(leave.len() > 20);
        for c in leave {
            let flag = |k: &str| c["span"][k].as_bool().unwrap_or(false);
            let span = Span {
                start: d(&c["span"]["startDate"]),
                end: d(&c["span"]["endDate"]),
                start_half: flag("startHalf"),
                end_half: flag("endHalf"),
            };
            let s = schedules(&c["schedule"]);
            assert_eq!(Some(leave_days(&span, &excluded, &s)), c["days"].as_f64(), "{c}");
            let years = leave_days_by_year(&span, &excluded, &s);
            let expected = c["byYear"].as_object().unwrap();
            assert_eq!(years.len(), expected.len(), "{c}");
            for (y, n) in years {
                assert_eq!(expected[&y.to_string()].as_f64(), Some(n), "{c}");
            }
            assert_eq!(json!(overtime_off_minutes(&span, &excluded, &s)), c["overtimeOff"], "{c}");
        }
        for c in v["days"].as_array().unwrap() {
            let (s, day) = (schedules(&c["schedule"]), d(&c["date"]));
            assert_eq!(json!(weekdays_on(&s, day)), c["weekdays"], "{c}");
            assert_eq!(json!(schedule_on(&s, day).map(|s| s.valid_from.to_string())), c["validFrom"], "{c}");
            assert_eq!(json!(target_minutes(&s, day, &excluded)), c["target"], "{c}");
        }
    }
}
