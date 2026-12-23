import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { InferResponseType } from 'hono/client';
import { api, call } from '../../api';

export type Forecast = InferResponseType<typeof api.planning.forecast.$get, 200>;
export type Month = Forecast['months'][number];
export type Detail = InferResponseType<typeof api.planning.detail.$get, 200>;
export type RuleInfo = InferResponseType<typeof api.planning.rule.$get, 200>;
export type Rule = RuleInfo['rule'];
export type Scenario = InferResponseType<typeof api.planning.scenarios.$get, 200>[number];
export type ScenarioChange = Scenario['changes'][number];
export type DayView = InferResponseType<typeof api.planning.day.$get, 200>;
export type StaffRow = InferResponseType<typeof api.planning.staff.$get, 200>[number];

export interface View {
  scenario?: number | null;
  includeOffers?: boolean;
}

const q = (v: View, extra: Record<string, string> = {}) => ({
  ...extra,
  ...(v.scenario ? { scenario: String(v.scenario) } : {}),
  ...(v.includeOffers ? { includeOffers: '1' as const } : {}),
});

export const useForecast = (v: View) => useQuery({ queryKey: ['planning', 'forecast', v], queryFn: () => call(api.planning.forecast.$get({ query: q(v) })) });
export const useDetail = (date: string | null, v: View) =>
  useQuery({ queryKey: ['planning', 'detail', date, v], queryFn: () => call(api.planning.detail.$get({ query: q(v, { from: date! }) })), enabled: !!date });
export const useRule = () => useQuery({ queryKey: ['planning', 'rule'], queryFn: () => call(api.planning.rule.$get()) });
export const useScenarios = () => useQuery({ queryKey: ['planning', 'scenarios'], queryFn: () => call(api.planning.scenarios.$get()) });
export const useDay = (date: string) => useQuery({ queryKey: ['planning', 'day', date], queryFn: () => call(api.planning.day.$get({ query: { date } })) });
export const useStaff = () => useQuery({ queryKey: ['planning', 'staff'], queryFn: () => call(api.planning.staff.$get()) });

export function usePlanningActions() {
  const qc = useQueryClient();
  const done = () => void qc.invalidateQueries({ queryKey: ['planning'] });
  return {
    saveRule: useMutation({ mutationFn: (json: Rule) => call(api.planning.rule.$put({ json: json as never })), onSuccess: done }),
    resetRule: useMutation({ mutationFn: () => call(api.planning.rule.$delete()), onSuccess: done }),
    createScenario: useMutation({
      mutationFn: (json: { name: string; note?: string | null; changes: ScenarioChange[] }) => call(api.planning.scenarios.$post({ json: json as never })),
      onSuccess: done,
    }),
    updateScenario: useMutation({
      mutationFn: ({ id, ...json }: { id: number; name?: string; note?: string | null; changes?: ScenarioChange[] }) =>
        call(api.planning.scenarios[':id'].$patch({ param: { id: String(id) }, json: json as never })),
      onSuccess: done,
    }),
    deleteScenario: useMutation({ mutationFn: (id: number) => call(api.planning.scenarios[':id'].$delete({ param: { id: String(id) } })), onSuccess: done }),
    setStaff: useMutation({
      mutationFn: ({ id, ...json }: { id: number; category: 'paedagogisch' | 'leitung' | 'keine'; sharePct: number; note?: string | null }) =>
        call(api.planning.staff[':id'].$put({ param: { id: String(id) }, json })),
      onSuccess: done,
    }),
    setChild: useMutation({
      mutationFn: ({ id, ...json }: { id: number; careScope: string | null; flags: string[] }) => call(api.planning.children[':id'].$put({ param: { id: String(id) }, json })),
      onSuccess: () => {
        done();
        void qc.invalidateQueries({ queryKey: ['families'] });
      },
    }),
  };
}

/** Number with a decimal comma and fixed digits */
export const num = (n: number | null | undefined, digits = 2) => (n == null ? '–' : n.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits }));
export const signed = (n: number, digits = 2) => `${n > 0 ? '+' : n < 0 ? '−' : '±'}${num(Math.abs(n), digits)}`;
export const monthLabel = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('de-DE', { month: 'short', year: '2-digit' });
export const monthLong = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('de-DE', { month: 'long', year: 'numeric' });

export const CATEGORY_LABEL = { paedagogisch: 'Pädagogisch', leitung: 'Leitung', keine: 'Zählt nicht' } as const;
export const PROBLEM_LABEL: Record<string, string> = {
  no_birth_date: 'Geburtsdatum fehlt',
  no_scope: 'Betreuungsumfang fehlt',
  no_ratio: 'Schlüssel nicht gepflegt',
  too_young: 'noch nicht geboren',
};
