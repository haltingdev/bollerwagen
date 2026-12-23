/**
 * Pure calculation of vacation days. The server must get exactly the same result; its tests check that
 * against shared/vectors. General date functions are in dates.ts.
 */
import { eachDay, isoWeekday } from './dates.js';

// --- Work schedules (part time) ---

export const DEFAULT_WEEKDAYS: readonly number[] = [1, 2, 3, 4, 5];

export interface Schedule {
  validFrom: string;
  weekdays: number[];
}

export const parseWeekdays = (s: string) =>
  s
    .split(',')
    .map(Number)
    .filter((n) => n >= 1 && n <= 7);

/** Working days that apply on `date` (latest entry with validFrom ≤ date, otherwise Mon–Fri). */
export function weekdaysOn(schedules: readonly Schedule[], date: string): readonly number[] {
  let current: readonly number[] = DEFAULT_WEEKDAYS;
  for (const s of [...schedules].sort((a, b) => a.validFrom.localeCompare(b.validFrom))) {
    if (s.validFrom <= date) current = s.weekdays;
    else break;
  }
  return current;
}

// --- Vacation days ---

export interface Span {
  startDate: string;
  endDate: string;
  /** first day only half */
  startHalf?: boolean;
  /** last day only half (ignored for a single-day span) */
  endHalf?: boolean;
}

/**
 * Vacation days in the span, split by calendar year.
 * Counts only working days of the work schedule, without the days in `excluded`
 * (public holidays, closures where they apply). Half days count 0.5.
 */
export function leaveDaysByYear(
  span: Span,
  excluded: ReadonlySet<string>,
  schedules: readonly Schedule[] = [],
): Map<number, number> {
  const out = new Map<number, number>();
  for (const day of eachDay(span.startDate, span.endDate)) {
    if (excluded.has(day) || !weekdaysOn(schedules, day).includes(isoWeekday(day))) continue;
    const half = (day === span.startDate && span.startHalf) || (day === span.endDate && span.endHalf && span.startDate !== span.endDate);
    const y = Number(day.slice(0, 4));
    out.set(y, (out.get(y) ?? 0) + (half ? 0.5 : 1));
  }
  return out;
}

export function leaveDays(span: Span, excluded: ReadonlySet<string>, schedules: readonly Schedule[] = []): number {
  let n = 0;
  for (const v of leaveDaysByYear(span, excluded, schedules).values()) n += v;
  return n;
}

// --- Target time and overtime taken as time off ---

export interface TimedSchedule extends Schedule {
  /** weekly working time in minutes; null/missing = not recorded */
  weeklyMinutes?: number | null;
}

/** Entry of the work schedule that applies on `date` (null = none, so Mon–Fri without hours) */
export function scheduleOn<S extends Schedule>(schedules: readonly S[], date: string): S | null {
  let current: S | null = null;
  for (const s of [...schedules].sort((a, b) => a.validFrom.localeCompare(b.validFrom))) {
    if (s.validFrom <= date) current = s;
    else break;
  }
  return current;
}

/**
 * Target time of a day in minutes: weekly working time / number of working days on the person's working days,
 * 0 on days off and on days in `excluded` (public holidays, closures). null = weekly working time is missing.
 */
export function targetMinutes(schedules: readonly TimedSchedule[], date: string, excluded: ReadonlySet<string>): number | null {
  if (excluded.has(date)) return 0;
  const s = scheduleOn(schedules, date);
  const weekdays = s?.weekdays ?? DEFAULT_WEEKDAYS;
  if (!weekdays.includes(isoWeekday(date))) return 0;
  if (s?.weeklyMinutes == null) return null;
  return Math.round(s.weeklyMinutes / weekdays.length);
}

/** Minutes that time off in lieu takes from the overtime account (target time of the days off). null = weekly working time is missing. */
export function overtimeOffMinutes(span: Span, excluded: ReadonlySet<string>, schedules: readonly TimedSchedule[] = []): number | null {
  let total = 0;
  for (const day of eachDay(span.startDate, span.endDate)) {
    const t = targetMinutes(schedules, day, excluded);
    if (t === null) return null;
    const half = (day === span.startDate && span.startHalf) || (day === span.endDate && span.endHalf && span.startDate !== span.endDate);
    total += half ? Math.round(t / 2) : t;
  }
  return total;
}
