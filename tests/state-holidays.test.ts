import { describe, expect, it } from 'vitest';
import { easterSunday, FEDERAL_STATE_CODES, stateHolidays } from '@bollerwagen/shared/state-holidays';

const dates = (s: Parameters<typeof stateHolidays>[0], y: number) => stateHolidays(s, y).map((h) => h.date);

describe('Public holidays', () => {
  it('calculates Easter Sunday', () => {
    expect(easterSunday(2024)).toBe('2024-03-31');
    expect(easterSunday(2025)).toBe('2025-04-20');
    expect(easterSunday(2026)).toBe('2026-04-05');
    expect(easterSunday(2027)).toBe('2027-03-28');
    expect(easterSunday(2038)).toBe('2038-04-25');
  });

  it('Bavaria 2026', () => {
    expect(stateHolidays('BY', 2026)).toEqual([
      { date: '2026-01-01', name: 'Neujahr' },
      { date: '2026-01-06', name: 'Heilige Drei Könige' },
      { date: '2026-04-03', name: 'Karfreitag' },
      { date: '2026-04-06', name: 'Ostermontag' },
      { date: '2026-05-01', name: 'Tag der Arbeit' },
      { date: '2026-05-14', name: 'Christi Himmelfahrt' },
      { date: '2026-05-25', name: 'Pfingstmontag' },
      { date: '2026-06-04', name: 'Fronleichnam' },
      { date: '2026-10-03', name: 'Tag der Deutschen Einheit' },
      { date: '2026-11-01', name: 'Allerheiligen' },
      { date: '2026-12-25', name: '1. Weihnachtstag' },
      { date: '2026-12-26', name: '2. Weihnachtstag' },
    ]);
  });

  it('all states have the nine national holidays', () => {
    for (const s of FEDERAL_STATE_CODES) {
      const d = dates(s, 2027);
      for (const day of ['2027-01-01', '2027-03-26', '2027-03-29', '2027-05-01', '2027-05-06', '2027-05-17', '2027-10-03', '2027-12-25', '2027-12-26']) expect(d, s).toContain(day);
    }
  });

  it('holidays of single states start in the year they were introduced', () => {
    expect(dates('BE', 2018)).not.toContain('2018-03-08');
    expect(dates('BE', 2019)).toContain('2019-03-08');
    expect(dates('MV', 2022)).not.toContain('2022-03-08');
    expect(dates('MV', 2023)).toContain('2023-03-08');
    expect(dates('TH', 2026)).toContain('2026-09-20');
    expect(dates('NI', 2017)).toContain('2017-10-31');
    expect(dates('NI', 2016)).not.toContain('2016-10-31');
    expect(dates('BY', 2017)).toContain('2017-10-31');
    expect(dates('BY', 2018)).not.toContain('2018-10-31');
  });

  it('one-off holidays in Berlin', () => {
    expect(dates('BE', 2025)).toContain('2025-05-08');
    expect(dates('BE', 2026)).not.toContain('2026-05-08');
  });

  it('Buß- und Bettag only in Saxony, always a Wednesday from 16 to 22 November', () => {
    expect(dates('SN', 2024)).toContain('2024-11-20');
    expect(dates('SN', 2025)).toContain('2025-11-19');
    expect(dates('SN', 2026)).toContain('2026-11-18');
    expect(dates('BY', 2026)).not.toContain('2026-11-18');
    for (let y = 2000; y <= 2100; y++) {
      const d = stateHolidays('SN', y).find((h) => h.name === 'Buß- und Bettag')!.date;
      expect(new Date(`${d}T00:00:00Z`).getUTCDay()).toBe(3);
      expect(Number(d.slice(8))).toBeGreaterThanOrEqual(16);
      expect(Number(d.slice(8))).toBeLessThanOrEqual(22);
    }
  });

  it('holidays of single municipalities are left out on purpose', () => {
    expect(dates('BY', 2026)).not.toContain('2026-08-15'); // Mariä Himmelfahrt: only parts of Bavaria
    expect(dates('SL', 2026)).toContain('2026-08-15');
    expect(dates('SN', 2026)).not.toContain('2026-06-04'); // Fronleichnam: only parts of Saxony
  });

  it('if Ascension Day falls on 1 May, the date appears only once', () => {
    const d = dates('HE', 2008);
    expect(d.filter((x) => x === '2008-05-01')).toHaveLength(1);
  });
});
