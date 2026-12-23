/** Pure helpers for the times of shifts. Date functions: dates.ts */

export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Kita week: Monday to Friday */
export const WORKDAYS = [1, 2, 3, 4, 5] as const;
export const toMinutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** Length of a shift in minutes */
export const shiftMinutes = (s: { start: string; end: string }) => toMinutes(s.end) - toMinutes(s.start);

/** 450 → "7:30" */
export function fmtHours(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h}:${String(m).padStart(2, '0')}`;
}

/** "07:30" → "7:30" */
export const fmtTime = (t: string) => t.replace(/^0/, '');

/** Do shifts overlap? (end = start of the next one is allowed) */
export function hasOverlap(shifts: { start: string; end: string }[]): boolean {
  const sorted = [...shifts].sort((a, b) => a.start.localeCompare(b.start));
  return sorted.some((s, i) => i > 0 && s.start < sorted[i - 1]!.end);
}

/** Minutes with sign, e.g. -90 → "−1:30", 30 → "+0:30" */
export const fmtSignedHours = (minutes: number) => `${minutes < 0 ? '−' : minutes > 0 ? '+' : ''}${fmtHours(Math.abs(minutes))}`;
