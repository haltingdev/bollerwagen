/**
 * Rules for staffing requirements (child-staff ratio) per federal state. Presets are here with their source;
 * a kita can change every value (stored as its own version in the settings).
 * No number without a source: states without a documented preset start with an empty table.
 */
import type { FederalState } from './state-holidays.js';

/** Daily scope of care (hours) */
export interface CareScope {
  key: string;
  label: string;
  /** daily hours: above `above` up to and including `upTo` (null = open) */
  above: number;
  upTo: number | null;
  /** calculate the ratio as for this scope (e.g. extended full day like full day plus surcharge) */
  baseScope?: string;
}

/** Age band in completed months: from `fromMonths` to below `toMonths` (null = until school entry) */
export interface AgeBand {
  key: string;
  label: string;
  fromMonths: number;
  toMonths: number | null;
}

/** Additional share of a position per child */
export interface Surcharge {
  key: string;
  label: string;
  /** positions (FTE) per child */
  fte: number;
  /** applies to children with one of these flags … */
  flags?: string[];
  /** … or with this scope of care */
  scopes?: string[];
  /** only if at least this share of all children has one of the flags in `of` */
  minShare?: { share: number; of: string[] };
  /** only the highest surcharge per group counts (e.g. participation or language support) */
  group?: string;
  source?: string;
}

/** Flag on a child that triggers surcharges */
export interface ChildFlag {
  key: string;
  label: string;
  hint?: string;
}

export interface Source {
  label: string;
  url: string;
}

export interface StaffingRule {
  /** federal state of the preset, null = own rule */
  state: FederalState | null;
  label: string;
  /** preset: date of the legal status */
  asOf: string | null;
  /** weekly hours of a full-time position */
  fullTimeHours: number;
  scopes: CareScope[];
  ageBands: AgeBand[];
  /** children per full-time position: age band → scope → number (null = not maintained) */
  childrenPerFte: Record<string, Record<string, number | null>>;
  surcharges: Surcharge[];
  flags: ChildFlag[];
  /** leadership: one full-time position per this many children (null = do not calculate) */
  leadershipChildrenPerFte: number | null;
  /** notes shown next to the calculation in the interface */
  notes: string[];
  sources: Source[];
}

const KITAFOEG_11 = 'https://gesetze.berlin.de/perma?j=KitaRefG_BE_!_11';
const KITAFOEG_5 = 'https://gesetze.berlin.de/perma?j=KitaRefG_BE_!_5';
const VO_15 = 'https://gesetze.berlin.de/perma?j=KitaF%C3%B6GV_BE_!_15';
const VO_16 = 'https://gesetze.berlin.de/perma?j=KitaF%C3%B6GV_BE_!_16';
const VO_17 = 'https://gesetze.berlin.de/perma?j=KitaF%C3%B6GV_BE_!_17';
const VO_19 = 'https://gesetze.berlin.de/perma?j=KitaF%C3%B6GV_BE_!_19';

/** Berlin: KitaFöG § 5 and § 11 (version in force from 2025-12-24), VOKitaFöG §§ 15–17, 19 (participation surcharge from 2027-01-01) */
export const BERLIN_RULE: StaffingRule = {
  state: 'BE',
  label: 'Berlin (KitaFöG/VOKitaFöG)',
  asOf: '2027-01-01',
  fullTimeHours: 38.5,
  scopes: [
    { key: 'halbtag', label: 'Halbtag (4–5 Std.)', above: 0, upTo: 5 },
    { key: 'teilzeit', label: 'Teilzeit (über 5–7 Std.)', above: 5, upTo: 7 },
    { key: 'ganztag', label: 'Ganztag (über 7–9 Std.)', above: 7, upTo: 9 },
    { key: 'erweitert', label: 'Erweiterter Ganztag (über 9 Std.)', above: 9, upTo: null, baseScope: 'ganztag' },
  ],
  ageBands: [
    { key: 'u2', label: 'unter 2 Jahre', fromMonths: 0, toMonths: 24 },
    { key: 'u3', label: '2 bis 3 Jahre', fromMonths: 24, toMonths: 36 },
    { key: 'ue3', label: 'ab 3 Jahre', fromMonths: 36, toMonths: null },
  ],
  childrenPerFte: {
    u2: { halbtag: 6, teilzeit: 4, ganztag: 2.75 },
    u3: { halbtag: 7, teilzeit: 5, ganztag: 3.75 },
    ue3: { halbtag: 14, teilzeit: 11, ganztag: 9 },
  },
  flags: [
    { key: 'integration', label: 'Integration', hint: 'Kind mit (drohender) Behinderung, Bescheid über zusätzlichen Förderbedarf (I-Status)' },
    { key: 'integration_high', label: 'Integration erhöht', hint: 'Bescheid über wesentlich erhöhten Bedarf an sozialpädagogischer Hilfe' },
    { key: 'berlinpass', label: 'berlinpass-BuT', hint: 'Leistungen für Bildung und Teilhabe' },
    { key: 'language_voucher', label: 'Sprachförderung', hint: 'Sprachfördergutschein: zur vorschulischen Sprachförderung verpflichtet' },
  ],
  surcharges: [
    { key: 'extended', label: 'Erweiterter Ganztag', fte: 0.015, scopes: ['erweitert'], source: 'VOKitaFöG § 15' },
    { key: 'integration', label: 'Integration', fte: 0.25, flags: ['integration'], group: 'integration', source: 'VOKitaFöG § 16 Abs. 1' },
    { key: 'integration_high', label: 'Integration, wesentlich erhöht', fte: 0.5, flags: ['integration_high'], group: 'integration', source: 'VOKitaFöG § 16 Abs. 2' },
    { key: 'language', label: 'Sprachförderung', fte: 0.03, flags: ['language_voucher'], group: 'participation', source: 'VOKitaFöG § 17 Abs. 2' },
    {
      key: 'participation',
      label: 'Partizipation',
      fte: 0.03,
      flags: ['berlinpass'],
      minShare: { share: 0.2, of: ['berlinpass', 'language_voucher'] },
      group: 'participation',
      source: 'VOKitaFöG § 17 Abs. 1',
    },
    {
      key: 'participation_high',
      label: 'Partizipation, erhöht',
      fte: 0.04,
      flags: ['berlinpass', 'language_voucher'],
      minShare: { share: 0.4, of: ['berlinpass', 'language_voucher'] },
      group: 'participation',
      source: 'VOKitaFöG § 17 Abs. 3',
    },
  ],
  leadershipChildrenPerFte: 85,
  notes: [
    'Der Personalbedarf richtet sich nach belegten Plätzen, Alter und bewilligtem Betreuungsumfang (VOKitaFöG § 19).',
    'Alter wird am Monatsersten gerechnet. Das Jugendamt kann Stichtage anders setzen – maßgeblich bleibt die Personalberechnung des Jugendamts.',
    'Der Partizipationszuschlag wird amtlich am 1. November für das Folgejahr festgestellt; hier wird der Anteil im jeweiligen Monat gerechnet.',
    'Bis 31.12.2026 galten statt des Partizipationszuschlags die Zuschläge für ndH und QM/MSS – sie sind hier nicht abgebildet.',
    'Leitung: 38,5 Wochenstunden je 85 Kinder (KitaFöG § 11 Abs. 2 Nr. 4), getrennt vom pädagogischen Personal ausgewiesen.',
  ],
  sources: [
    { label: 'KitaFöG § 11 Personalausstattung (gültig ab 24.12.2025)', url: KITAFOEG_11 },
    { label: 'KitaFöG § 5 Betreuungsumfang', url: KITAFOEG_5 },
    { label: 'VOKitaFöG § 15 Zuschlag verlängerte Betreuung', url: VO_15 },
    { label: 'VOKitaFöG § 16 Kinder mit Behinderungen', url: VO_16 },
    { label: 'VOKitaFöG § 17 berlinpass-BuT und Sprachfördergutschein (gültig ab 08.10.2026)', url: VO_17 },
    { label: 'VOKitaFöG § 19 Personalbemessung', url: VO_19 },
  ],
};

/** Empty rule for states without a documented preset: bands are prefilled, the kita enters the numbers */
export function emptyRule(state: FederalState | null): StaffingRule {
  return {
    state,
    label: 'Eigene Regel',
    asOf: null,
    fullTimeHours: 39,
    scopes: [
      { key: 'halbtag', label: 'bis 5 Std.', above: 0, upTo: 5 },
      { key: 'teilzeit', label: 'über 5–7 Std.', above: 5, upTo: 7 },
      { key: 'ganztag', label: 'über 7 Std.', above: 7, upTo: null },
    ],
    ageBands: [
      { key: 'u3', label: 'unter 3 Jahren', fromMonths: 0, toMonths: 36 },
      { key: 'ue3', label: 'ab 3 Jahren', fromMonths: 36, toMonths: null },
    ],
    childrenPerFte: { u3: { halbtag: null, teilzeit: null, ganztag: null }, ue3: { halbtag: null, teilzeit: null, ganztag: null } },
    surcharges: [],
    flags: [{ key: 'integration', label: 'Integration (I-Status)' }],
    leadershipChildrenPerFte: null,
    notes: ['Für dieses Bundesland gibt es noch keine Vorlage. Bitte die Werte aus der Personalberechnung bzw. Betriebserlaubnis eintragen.'],
    sources: [],
  };
}

export const RULE_PRESETS: Partial<Record<FederalState, StaffingRule>> = { BE: BERLIN_RULE };

/** Preset for a federal state (copy), otherwise the empty rule */
export function presetFor(state: FederalState | null): StaffingRule {
  const p = state ? RULE_PRESETS[state] : undefined;
  return structuredClone(p ?? emptyRule(state));
}

/** Scope from weekly hours (5 days) */
export function scopeForHours(rule: StaffingRule, weeklyHours: number | null): string | null {
  if (weeklyHours == null || weeklyHours <= 0) return null;
  const daily = weeklyHours / 5;
  const s = rule.scopes.find((x) => daily > x.above && (x.upTo == null || daily <= x.upTo)) ?? (daily <= (rule.scopes[0]?.above ?? 0) ? rule.scopes[0] : undefined);
  return s?.key ?? null;
}

/** Completed months on the reference date */
export function ageInMonths(birthDate: string, date: string): number {
  const [by = 0, bm = 0, bd = 0] = birthDate.split('-').map(Number);
  const [y = 0, m = 0, d = 0] = date.split('-').map(Number);
  let months = (y - by) * 12 + (m - bm);
  if (d < bd) months -= 1;
  return months;
}

export function ageBandFor(rule: StaffingRule, birthDate: string | null, date: string): string | null {
  if (!birthDate) return null;
  const mo = ageInMonths(birthDate, date);
  if (mo < 0) return null;
  return rule.ageBands.find((b) => mo >= b.fromMonths && (b.toMonths == null || mo < b.toMonths))?.key ?? null;
}

export interface StaffingChild {
  birthDate: string | null;
  scope: string | null;
  flags: string[];
}

export interface ChildNeed {
  ageBand: string | null;
  scope: string | null;
  /** Basic requirement in FTE (null = cannot be calculated) */
  base: number | null;
  surcharges: { key: string; fte: number }[];
  total: number;
  problem: 'no_birth_date' | 'no_scope' | 'no_ratio' | 'too_young' | null;
}

/** Share of children with one of the flags */
function shareWith(children: StaffingChild[], of: string[]) {
  if (!children.length) return 0;
  return children.filter((c) => c.flags.some((f) => of.includes(f))).length / children.length;
}

/** Requirement per child. `all` are all children of the kita on the reference date (for thresholds such as "from 20 %"). */
export function childNeeds(rule: StaffingRule, date: string, all: StaffingChild[]): ChildNeed[] {
  const activeSurcharges = rule.surcharges.filter((s) => !s.minShare || shareWith(all, s.minShare.of) >= s.minShare.share);
  return all.map((c) => {
    const ageBand = ageBandFor(rule, c.birthDate, date);
    const scope = c.scope;
    const scopeDef = rule.scopes.find((s) => s.key === scope);
    const ratioScope = scopeDef?.baseScope ?? scope;
    let problem: ChildNeed['problem'] = null;
    let base: number | null = null;
    if (!c.birthDate) problem = 'no_birth_date';
    else if (!ageBand) problem = 'too_young';
    else if (!scope || !scopeDef) problem = 'no_scope';
    else {
      const n = rule.childrenPerFte[ageBand]?.[ratioScope ?? ''];
      if (n == null || n <= 0) problem = 'no_ratio';
      else base = 1 / n;
    }
    const best = new Map<string, { key: string; fte: number }>();
    for (const s of activeSurcharges) {
      const hit = (s.flags?.some((f) => c.flags.includes(f)) ?? false) || (scope != null && (s.scopes?.includes(scope) ?? false));
      if (!hit) continue;
      const g = s.group ?? s.key;
      const prev = best.get(g);
      if (!prev || s.fte > prev.fte) best.set(g, { key: s.key, fte: s.fte });
    }
    const surcharges = [...best.values()];
    const total = (base ?? 0) + surcharges.reduce((a, s) => a + s.fte, 0);
    return { ageBand, scope, base, surcharges, total, problem };
  });
}

/** Checks a rule for completeness (for the interface) */
export function ruleProblems(rule: StaffingRule): string[] {
  const out: string[] = [];
  if (!(rule.fullTimeHours > 0)) out.push('Wochenstunden einer Vollzeitstelle fehlen.');
  for (const b of rule.ageBands)
    for (const s of rule.scopes.filter((x) => !x.baseScope)) {
      const v = rule.childrenPerFte[b.key]?.[s.key];
      if (v == null || !(v > 0)) out.push(`Kinder je Vollzeitstelle fehlen: ${b.label}, ${s.label}.`);
    }
  return out;
}
