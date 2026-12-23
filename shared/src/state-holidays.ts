/**
 * Public holidays per federal state: pure calculation.
 *
 * Contains only holidays that apply in the whole state. Local holidays are left out on purpose; the kita
 * enters them itself: Assumption Day in Bavaria (only municipalities with a mostly Catholic population),
 * Corpus Christi in parts of Saxony and Thuringia, the Augsburg Peace Festival.
 */
import { addDays } from './dates.js';

export const FEDERAL_STATES = {
  BW: 'Baden-Württemberg',
  BY: 'Bayern',
  BE: 'Berlin',
  BB: 'Brandenburg',
  HB: 'Bremen',
  HH: 'Hamburg',
  HE: 'Hessen',
  MV: 'Mecklenburg-Vorpommern',
  NI: 'Niedersachsen',
  NW: 'Nordrhein-Westfalen',
  RP: 'Rheinland-Pfalz',
  SL: 'Saarland',
  SN: 'Sachsen',
  ST: 'Sachsen-Anhalt',
  SH: 'Schleswig-Holstein',
  TH: 'Thüringen',
} as const;

export type FederalState = keyof typeof FEDERAL_STATES;
export const FEDERAL_STATE_CODES = Object.keys(FEDERAL_STATES) as [FederalState, ...FederalState[]];

export interface StateHoliday {
  date: string;
  name: string;
}

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

/** Easter Sunday (Gregorian, Meeus/Jones/Butcher algorithm) */
export function easterSunday(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return ymd(year, month, day);
}

/** Day of Repentance and Prayer: Wednesday before 23 November */
function repentanceDay(year: number): string {
  const nov22 = new Date(Date.UTC(year, 10, 22));
  const back = (nov22.getUTCDay() - 3 + 7) % 7; // 3 = Wednesday
  return ymd(year, 11, 22 - back);
}

interface Rule {
  name: string;
  date: (year: number, easter: string) => string;
  /** federal states; missing = nationwide */
  states?: readonly FederalState[];
  /** applies from this year (introduced by state law) */
  from?: number;
  /** only in these years (one-off holidays) */
  only?: readonly number[];
}

const fixed = (m: number, d: number) => (y: number) => ymd(y, m, d);
const fromEaster = (n: number) => (_: number, easter: string) => addDays(easter, n);

const RULES: readonly Rule[] = [
  { name: 'Neujahr', date: fixed(1, 1) },
  { name: 'Heilige Drei Könige', date: fixed(1, 6), states: ['BW', 'BY', 'ST'] },
  { name: 'Internationaler Frauentag', date: fixed(3, 8), states: ['BE'], from: 2019 },
  { name: 'Internationaler Frauentag', date: fixed(3, 8), states: ['MV'], from: 2023 },
  { name: 'Karfreitag', date: fromEaster(-2) },
  { name: 'Ostersonntag', date: fromEaster(0), states: ['BB'] },
  { name: 'Ostermontag', date: fromEaster(1) },
  { name: 'Tag der Arbeit', date: fixed(5, 1) },
  { name: 'Tag der Befreiung', date: fixed(5, 8), states: ['BE'], only: [2020, 2025] },
  { name: 'Christi Himmelfahrt', date: fromEaster(39) },
  { name: 'Pfingstsonntag', date: fromEaster(49), states: ['BB'] },
  { name: 'Pfingstmontag', date: fromEaster(50) },
  { name: 'Fronleichnam', date: fromEaster(60), states: ['BW', 'BY', 'HE', 'NW', 'RP', 'SL'] },
  { name: 'Mariä Himmelfahrt', date: fixed(8, 15), states: ['SL'] },
  { name: 'Weltkindertag', date: fixed(9, 20), states: ['TH'], from: 2019 },
  { name: 'Tag der Deutschen Einheit', date: fixed(10, 3) },
  { name: 'Reformationstag', date: fixed(10, 31), states: ['BB', 'MV', 'SN', 'ST', 'TH'] },
  { name: 'Reformationstag', date: fixed(10, 31), states: ['HB', 'HH', 'NI', 'SH'], from: 2018 },
  // 500 years of the Reformation: once, nationwide
  { name: 'Reformationstag', date: fixed(10, 31), states: ['BW', 'BY', 'BE', 'HB', 'HH', 'HE', 'NI', 'NW', 'RP', 'SL', 'SH'], only: [2017] },
  { name: 'Allerheiligen', date: fixed(11, 1), states: ['BW', 'BY', 'NW', 'RP', 'SL'] },
  { name: 'Buß- und Bettag', date: repentanceDay, states: ['SN'] },
  { name: '1. Weihnachtstag', date: fixed(12, 25) },
  { name: '2. Weihnachtstag', date: fixed(12, 26) },
];

/** Public holidays of a federal state in a year, sorted by date */
export function stateHolidays(state: FederalState, year: number): StateHoliday[] {
  const easter = easterSunday(year);
  const out = new Map<string, string>();
  for (const r of RULES) {
    if (r.states && !r.states.includes(state)) continue;
    if (r.from !== undefined && year < r.from) continue;
    if (r.only && !r.only.includes(year)) continue;
    const date = r.date(year, easter);
    if (!out.has(date)) out.set(date, r.name);
  }
  return [...out].map(([date, name]) => ({ date, name })).sort((a, b) => a.date.localeCompare(b.date));
}
