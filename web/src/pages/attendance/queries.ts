import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { api, call } from '../../api';

export type ReportInput = Parameters<typeof api.attendance.reports.$post>[0]['json'];

function useInvalidate() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ['attendance'] });
    qc.invalidateQueries({ queryKey: ['pickup'] });
  };
}

export const useDay = (date: string, groupId: number | null) =>
  useQuery({
    queryKey: ['attendance', 'day', date, groupId],
    queryFn: () => call(api.attendance.day.$get({ query: { date, ...(groupId ? { groupId: String(groupId) } : {}) } })),
  });

export const useMyChildren = () => useQuery({ queryKey: ['attendance', 'my-children'], queryFn: () => call(api.attendance['my-children'].$get()) });

export const usePickup = (childId: number | null) =>
  useQuery({
    queryKey: ['pickup', childId],
    queryFn: () => call(api.families.children[':id'].pickup.$get({ param: { id: String(childId) } })),
    enabled: !!childId,
  });

export function useAttendanceActions() {
  const invalidate = useInvalidate();
  return {
    mark: useMutation({
      mutationFn: ({ date, childId, status }: { date: string; childId: number; status: 'da' | 'fehlt' | 'abgeholt' | null }) =>
        call(api.attendance.day[':date'].children[':childId'].$put({ param: { date, childId: String(childId) }, json: { status } })),
      onSuccess: invalidate,
    }),
    report: useMutation({ mutationFn: (json: ReportInput) => call(api.attendance.reports.$post({ json })), onSuccess: invalidate }),
    update: useMutation({
      mutationFn: ({ id, input }: { id: number; input: ReportInput }) => {
        const { childId: _, ...json } = input;
        return call(api.attendance.reports[':id'].$put({ param: { id: String(id) }, json }));
      },
      onSuccess: invalidate,
    }),
    cancel: useMutation({
      mutationFn: (id: number) => call(api.attendance.reports[':id'].cancel.$post({ param: { id: String(id) } })),
      onSuccess: invalidate,
    }),
    ack: useMutation({
      mutationFn: (id: number) => call(api.attendance.reports[':id'].ack.$post({ param: { id: String(id) } })),
      onSuccess: invalidate,
    }),
  };
}

export function usePickupActions(childId: number) {
  const invalidate = useInvalidate();
  const param = { id: String(childId) };
  return {
    add: useMutation({
      mutationFn: (json: { name: string; relation?: string; phone?: string }) => call(api.families.children[':id'].pickup.$post({ param, json })),
      onSuccess: invalidate,
    }),
    remove: useMutation({
      mutationFn: (pid: number) => call(api.families.children[':id'].pickup[':pid'].$delete({ param: { ...param, pid: String(pid) } })),
      onSuccess: invalidate,
    }),
  };
}

/** Live updates: reload on every change (also from other devices) */
export function useAttendanceLive() {
  const qc = useQueryClient();
  useEffect(() => {
    const es = new EventSource('/api/attendance/stream');
    es.addEventListener('change', () => qc.invalidateQueries({ queryKey: ['attendance'] }));
    return () => es.close();
  }, [qc]);
}
