import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { api, call } from '../../api';
import { eachDay } from '../../lib/dates';

/** All queries of this area start with 'vacation' → invalidate them together after changes. */
export function useInvalidateVacation() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ['vacation'] });
}

export const useHolidays = (year?: number) =>
  useQuery({
    queryKey: ['vacation', 'holidays', year ?? 'all'],
    queryFn: () => call(api.vacation.holidays.$get({ query: year ? { year: String(year) } : {} })),
  });

export const useClosures = (year?: number) =>
  useQuery({
    queryKey: ['vacation', 'closures', year ?? 'all'],
    queryFn: () => call(api.vacation.closures.$get({ query: year ? { year: String(year) } : {} })),
  });

export const useBalance = (year: number, userId?: number) =>
  useQuery({
    queryKey: ['vacation', 'balance', year, userId ?? 'me'],
    queryFn: () =>
      call(api.vacation.balance.$get({ query: { year: String(year), ...(userId ? { userId: String(userId) } : {}) } })),
  });

/** Calendar days that do not count in requests (public holidays + closures), as on the server. */
export function useNonRequestDays() {
  const holidays = useHolidays();
  const closures = useClosures();
  const holidaySet = useMemo(() => new Set((holidays.data ?? []).map((h) => h.date)), [holidays.data]);
  const closureSet = useMemo(() => {
    const s = new Set<string>();
    for (const c of closures.data ?? []) for (const d of eachDay(c.startDate, c.endDate)) s.add(d);
    return s;
  }, [closures.data]);
  const combined = useMemo(() => new Set([...holidaySet, ...closureSet]), [holidaySet, closureSet]);
  return { holidaySet, closureSet, combined, holidays: holidays.data ?? [], closures: closures.data ?? [] };
}

export const useSchedules = (userId: number | undefined) =>
  useQuery({
    queryKey: ['vacation', 'schedules', userId],
    queryFn: () => call(api.vacation.schedules[':userId'].$get({ param: { userId: String(userId) } })),
    enabled: userId !== undefined,
  });

export const useStaff = (enabled = true) =>
  useQuery({ queryKey: ['vacation', 'staff'], queryFn: () => call(api.vacation.staff.$get()), enabled });

// --- Actions (shared by form, request lists and calendar) ---

export type NewRequest = Parameters<typeof api.vacation.requests.$post>[0]['json'];

export function useCreateRequest() {
  const invalidate = useInvalidateVacation();
  return useMutation({
    mutationFn: (json: NewRequest) => call(api.vacation.requests.$post({ json })),
    onSuccess: invalidate,
  });
}

export function useDecideRequest() {
  const invalidate = useInvalidateVacation();
  return useMutation({
    mutationFn: ({ id, decision, note }: { id: number; decision: 'genehmigt' | 'abgelehnt'; note?: string }) =>
      call(api.vacation.requests[':id'].decide.$post({ param: { id: String(id) }, json: { decision, note: note || undefined } })),
    onSuccess: invalidate,
  });
}

export function useCancelRequest() {
  const invalidate = useInvalidateVacation();
  return useMutation({
    mutationFn: (id: number) => call(api.vacation.requests[':id'].cancel.$post({ param: { id: String(id) } })),
    onSuccess: invalidate,
  });
}
