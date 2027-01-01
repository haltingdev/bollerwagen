export { addDays, eachDay, isoWeekday, isoWeekNumber, isValidIsoDate, mondayOf, WEEKDAY_NAMES } from '@bollerwagen/shared/dates';
export { DEFAULT_WEEKDAYS, leaveDays, overtimeOffMinutes, weekdaysOn, type Schedule, type Span } from '@bollerwagen/shared/leave-days';

const pad = (n: number) => String(n).padStart(2, '0');

export function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export const currentYear = () => new Date().getFullYear();

/** '2027-05-03' → '03.05.2027' */
export function fmtDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}.${m}.${y}`;
}

/** Point in time (ISO) → '18.12.2026, 20:10' */
/** day of a point in time, in the kita's time zone */
export const fmtDay = (iso: string) => new Date(iso).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Berlin' });

export const fmtDateTime = (iso: string) => new Date(iso).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' });

export function fmtRange(start: string, end: string): string {
  return start === end ? fmtDate(start) : `${fmtDate(start)} – ${fmtDate(end)}`;
}

/** Period including a hint at half days */
export function fmtSpan(r: { startDate: string; endDate: string; startHalf?: boolean; endHalf?: boolean }): string {
  if (r.startDate === r.endDate) return `${fmtDate(r.startDate)}${r.startHalf ? ' (½)' : ''}`;
  return `${fmtDate(r.startDate)}${r.startHalf ? ' (½)' : ''} – ${fmtDate(r.endDate)}${r.endHalf ? ' (½)' : ''}`;
}

/** 4.5 → '4,5' */
export const fmtNum = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100).replace('.', ','));

export function fmtDays(n: number): string {
  return `${fmtNum(n)} ${n === 1 ? 'Tag' : 'Tage'}`;
}

/** index 0 = Monday (ISO 1) */
export const ISO_WEEKDAYS: { iso: number; short: string }[] = [
  { iso: 1, short: 'Mo' },
  { iso: 2, short: 'Di' },
  { iso: 3, short: 'Mi' },
  { iso: 4, short: 'Do' },
  { iso: 5, short: 'Fr' },
  { iso: 6, short: 'Sa' },
  { iso: 7, short: 'So' },
];

export const fmtWeekdays = (days: readonly number[]) =>
  days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d))
    ? 'Mo–Fr'
    : ISO_WEEKDAYS.filter((w) => days.includes(w.iso))
        .map((w) => w.short)
        .join(', ');

export function monthRange(year: number, month: number): { from: string; to: string; days: string[] } {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const days = Array.from({ length: last }, (_, i) => `${year}-${pad(month)}-${pad(i + 1)}`);
  return { from: days[0]!, to: days[last - 1]!, days };
}

export const MONTHS = [
  'Januar', 'Februar', 'März', 'April', 'Mai', 'Juni',
  'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember',
];

export const WEEKDAYS_SHORT = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];

export const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();
export const isWeekend = (iso: string) => [0, 6].includes(weekday(iso));

/** Age of a child: "2 J. 7 M." or "7 Monate" */
export function ageLabel(birthDate: string | null | undefined, on = todayIso()): string {
  if (!birthDate) return '–';
  const [by, bm, bd] = birthDate.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = on.split('-').map(Number) as [number, number, number];
  let months = (ty - by) * 12 + (tm - bm) - (td < bd ? 1 : 0);
  if (months < 0) return 'noch nicht geboren';
  const years = Math.floor(months / 12);
  months %= 12;
  if (years === 0) return `${months} ${months === 1 ? 'Monat' : 'Monate'}`;
  return months ? `${years} J. ${months} M.` : `${years} ${years === 1 ? 'Jahr' : 'Jahre'}`;
}
