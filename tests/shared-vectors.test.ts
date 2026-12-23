/**
 * Test vectors for the shared rules: the web app calculates in TypeScript (`shared`), the server in Rust
 * (`server/src/dates.rs`, `leave_days.rs`, `state_holidays.rs`, `staffing.rs`). Both check against the files in
 * `shared/vectors`.
 *
 * A rule changed on purpose? `UPDATE_VECTORS=1 scripts/test-http.sh shared-vectors`, look through the changes in the
 * files, and follow in Rust (`cargo test`).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as dates from '@bollerwagen/shared/dates';
import { leaveDays, leaveDaysByYear, overtimeOffMinutes, parseWeekdays, scheduleOn, targetMinutes, weekdaysOn, type Span, type TimedSchedule } from '@bollerwagen/shared/leave-days';
import { BERLIN_RULE, childNeeds, emptyRule, presetFor, RULE_PRESETS, ruleProblems, scopeForHours, type StaffingChild, type StaffingRule } from '@bollerwagen/shared/staffing';
import { easterSunday, FEDERAL_STATE_CODES, stateHolidays } from '@bollerwagen/shared/state-holidays';
import * as time from '@bollerwagen/shared/time';

const shared = resolve(import.meta.dirname, '../shared/vectors');
const rust = resolve(import.meta.dirname, '../server/src');

function check(file: string, value: unknown) {
  const text = JSON.stringify(value, null, 1) + '\n';
  if (process.env.UPDATE_VECTORS === '1') writeFileSync(file, text);
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(JSON.parse(text));
}

const DAYS = ['2024-02-29', '2025-12-28', '2025-12-29', '2026-01-01', '2026-12-31', '2027-01-01', '2027-01-03', '2027-01-04', '2027-03-28', '2027-10-31', '2028-02-29', '2030-12-30', '2032-12-31'];

function dateVectors() {
  return {
    days: DAYS.map((date) => ({ date, weekday: dates.isoWeekday(date), monday: dates.mondayOf(date), week: dates.isoWeekNumber(date), german: dates.fmtDateDe(date), weekDays: dates.weekDays(dates.mondayOf(date)) })),
    addDays: DAYS.flatMap((date) => [-366, -1, 0, 1, 30, 400].map((n) => ({ date, n, result: dates.addDays(date, n) }))),
    addMonths: ['2024-01-31', '2024-02-29', '2026-08-31', '2026-12-15', '2027-03-30'].flatMap((date) => [-13, -1, 0, 1, 2, 12, 18].map((n) => ({ date, n, result: dates.addMonths(date, n) }))),
    eachDay: [['2026-12-30', '2027-01-02'], ['2027-03-01', '2027-03-01'], ['2027-03-02', '2027-03-01']].map(([start, end]) => ({ start, end, result: [...dates.eachDay(start!, end!)] })),
    valid: ['2027-02-28', '2027-02-29', '2028-02-29', '2027-13-01', '2027-1-01', '27-01-01', '2027-04-31', '2027-01-01T00:00', '', 'heute'].map((s) => ({ s, valid: dates.isValidIsoDate(s) })),
    within: [['2027-01-05', null, null], ['2027-01-05', '2027-01-05', '2027-01-05'], ['2027-01-05', '2027-01-06', null], ['2027-01-05', null, '2027-01-04']].map(([date, from, to]) => ({ date, from, to, result: dates.within(date!, from!, to!) })),
    // Moments around the changes to and from summer time; local time is always Berlin, wherever the test runs
    berlin: ['2027-03-28T00:59:59.000Z', '2027-03-28T01:00:00.000Z', '2027-10-31T00:59:00.000Z', '2027-10-31T01:00:00.000Z', '2026-12-31T23:00:00.000Z', '2026-12-31 22:59:59', '2027-07-01 22:00:00'].map((at) => {
      const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Berlin', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(dates.instantMs(at))).map((x) => [x.type, x.value]));
      return { at, ms: dates.instantMs(at), date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
    }),
    times: ['00:00', '07:05', '10:30', '23:59', '24:00', '7:30', '12:60', ''].map((s) => ({ s, valid: time.TIME_RE.test(s), ...(time.TIME_RE.test(s) ? { minutes: time.toMinutes(s), short: time.fmtTime(s) } : {}) })),
    hours: [0, 5, 30, 60, 450, 6000].flatMap((m) => [m, -m]).filter((m) => !Object.is(m, -0)).map((minutes) => ({ minutes, signed: time.fmtSignedHours(minutes), ...(minutes >= 0 ? { plain: time.fmtHours(minutes) } : {}) })),
    shifts: [
      [{ start: '08:00', end: '12:00' }, { start: '12:00', end: '16:30' }],
      [{ start: '12:00', end: '16:30' }, { start: '08:00', end: '12:01' }],
      [{ start: '08:00', end: '09:00' }],
      [],
    ].map((shifts) => ({ shifts, overlap: time.hasOverlap(shifts), minutes: shifts.map(time.shiftMinutes) })),
  };
}

const SCHEDULES: Record<string, TimedSchedule[]> = {
  none: [],
  fullTime: [{ validFrom: '2020-01-01', weekdays: [1, 2, 3, 4, 5], weeklyMinutes: 2310 }],
  // not sorted, a change in the middle of the week, a division with a remainder
  partTime: [
    { validFrom: '2027-03-03', weekdays: [1, 3, 5], weeklyMinutes: 1000 },
    { validFrom: '2026-01-01', weekdays: [2, 4], weeklyMinutes: 905 },
  ],
  noHours: [{ validFrom: '2027-03-04', weekdays: [1, 2, 3, 4, 5, 6], weeklyMinutes: null }],
};

function leaveVectors() {
  const holidays = ['2026-12-25', '2027-01-01', '2027-03-26', '2027-03-29', '2027-03-08'];
  const spans: Span[] = [
    { startDate: '2027-03-01', endDate: '2027-03-12' },
    { startDate: '2027-03-01', endDate: '2027-03-12', startHalf: true, endHalf: true },
    { startDate: '2027-03-03', endDate: '2027-03-03', startHalf: true, endHalf: true },
    { startDate: '2027-03-03', endDate: '2027-03-03', endHalf: true },
    { startDate: '2026-12-21', endDate: '2027-01-08', endHalf: true },
    { startDate: '2027-03-26', endDate: '2027-03-29' },
    { startDate: '2027-03-06', endDate: '2027-03-07' },
  ];
  const ex = new Set(holidays);
  return {
    holidays,
    schedules: SCHEDULES,
    parseWeekdays: ['1,2,3', '5, 1', '0,8,3', '', 'x,2'].map((s) => ({ s, result: parseWeekdays(s) })),
    leave: Object.entries(SCHEDULES).flatMap(([schedule, s]) =>
      spans.map((span) => ({ schedule, span, days: leaveDays(span, ex, s), byYear: Object.fromEntries(leaveDaysByYear(span, ex, s)), overtimeOff: overtimeOffMinutes(span, ex, s) })),
    ),
    days: Object.entries(SCHEDULES).flatMap(([schedule, s]) =>
      ['2025-12-31', '2027-03-01', '2027-03-02', '2027-03-03', '2027-03-04', '2027-03-06', '2027-03-08'].map((date) => ({
        schedule,
        date,
        weekdays: weekdaysOn(s, date),
        validFrom: scheduleOn(s, date)?.validFrom ?? null,
        target: targetMinutes(s, date, ex),
      })),
    ),
  };
}

const holidayVectors = () => ({
  easter: Object.fromEntries(Array.from({ length: 61 }, (_, i) => [1990 + i, easterSunday(1990 + i)])),
  // Years with special rules (2017, 2018, 2019, 2020, 2023, 2025) and the coming ones
  states: Object.fromEntries(
    FEDERAL_STATE_CODES.map((s) => [s, Object.fromEntries([2016, 2017, 2018, 2019, 2020, 2022, 2023, 2025, 2026, 2027, 2028, 2030].map((y) => [y, stateHolidays(s, y).map((h) => `${h.date} ${h.name}`)]))]),
  ),
});

function staffingVectors() {
  const child = (birthDate: string | null, scope: string | null, ...flags: string[]): StaffingChild => ({ birthDate, scope, flags });
  const mixed = [
    child('2025-06-15', 'ganztag'),
    child('2024-03-01', 'teilzeit', 'berlinpass'),
    child('2024-02-29', 'erweitert', 'integration', 'integration_high'),
    child('2022-01-31', 'halbtag', 'language_voucher', 'berlinpass'),
    child('2021-09-30', 'ganztag', 'integration'),
    child(null, 'ganztag', 'berlinpass'),
    child('2027-05-01', 'ganztag'),
    child('2023-01-01', null, 'integration'),
    child('2023-01-01', 'gibtsnicht'),
  ];
  const empty = emptyRule('BY');
  const own: StaffingRule = { ...emptyRule(null), childrenPerFte: { u3: { halbtag: 8, teilzeit: 0, ganztag: 4.2 }, ue3: { halbtag: null, teilzeit: 12, ganztag: 9.7 } }, fullTimeHours: 0 };
  const groups: Record<string, StaffingChild[]> = {
    none: [],
    mixed,
    // Exactly 20 % and 40 %: the thresholds include their value
    share20: [child('2022-01-01', 'ganztag', 'berlinpass'), ...Array.from({ length: 4 }, () => child('2022-01-01', 'ganztag'))],
    share40: [child('2022-01-01', 'ganztag', 'berlinpass'), child('2022-01-01', 'teilzeit', 'language_voucher'), ...Array.from({ length: 3 }, () => child('2025-08-01', 'erweitert'))],
  };
  const rules = { berlin: BERLIN_RULE, empty, own };
  return {
    rules,
    groups,
    needs: Object.entries(rules).flatMap(([rule, r]) => Object.entries(groups).flatMap(([group, g]) => ['2027-01-01', '2027-03-01'].map((date) => ({ rule, group, date, result: childNeeds(r, date, g) })))),
    scopes: Object.entries(rules).flatMap(([rule, r]) => [null, -1, 0, 0.5, 25, 25.5, 35, 45, 45.1, 60].map((hours) => ({ rule, hours, scope: scopeForHours(r, hours) }))),
    problems: Object.entries(rules).map(([rule, r]) => ({ rule, problems: ruleProblems(r) })),
  };
}

describe('Test vectors for Rust', () => {
  it('date and time', () => check(`${shared}/dates.json`, dateVectors()));
  it('days of leave and target hours', () => check(`${shared}/leave-days.json`, leaveVectors()));
  it('public holidays', () => check(`${shared}/state-holidays.json`, holidayVectors()));
  it('staffing ratio', () => check(`${shared}/staffing.json`, staffingVectors()));
  // The presets themselves (numbers, sources, hints) are a file the server includes
  it('presets of the federal states', () =>
    check(`${rust}/staffing_presets.json`, { presets: Object.fromEntries(Object.keys(RULE_PRESETS).map((s) => [s, presetFor(s as 'BE')])), empty: emptyRule(null) }));
});
