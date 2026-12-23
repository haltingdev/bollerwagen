import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, call } from '../../api';

export { addDays, isoWeekNumber, mondayOf, WEEKDAY_NAMES } from '../../lib/dates';
export { fmtHours, fmtTime, hasOverlap, shiftMinutes, TIME_RE } from '@bollerwagen/shared/time';

export interface ShiftInput {
  start: string;
  end: string;
  note?: string;
  /** group of the shift, if different from the home group */
  groupId?: number | null;
}

function useInvalidateRoster() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ['roster'] });
}

export const useWeek = (weekStart: string) =>
  useQuery({
    queryKey: ['roster', 'week', weekStart],
    queryFn: () => call(api.roster.week[':weekStart'].$get({ param: { weekStart } })),
  });

export const useTemplate = (enabled = true) =>
  useQuery({ queryKey: ['roster', 'template'], queryFn: () => call(api.roster.template.$get()), enabled });

export function useWeekActions(weekStart: string) {
  const invalidate = useInvalidateRoster();
  const param = { weekStart };
  return {
    create: useMutation({ mutationFn: () => call(api.roster.week[':weekStart'].create.$post({ param })), onSuccess: invalidate }),
    reset: useMutation({
      // discard the week and create it again from the template
      mutationFn: async () => {
        await call(api.roster.week[':weekStart'].$delete({ param }));
        return call(api.roster.week[':weekStart'].create.$post({ param }));
      },
      onSuccess: invalidate,
    }),
    publish: useMutation({
      mutationFn: (published: boolean) => call(api.roster.week[':weekStart'].publish.$post({ param, json: { published } })),
      onSuccess: invalidate,
    }),
    helperNeeded: useMutation({
      mutationFn: ({ slotId, needed }: { slotId: number; needed: boolean }) =>
        call(api.roster.helpers[':slotId'].needed.$post({ param: { slotId: String(slotId) }, json: { needed } })),
      onSuccess: invalidate,
    }),
    saveDay: useMutation({
      mutationFn: ({ userId, date, shifts }: { userId: number; date: string; shifts: ShiftInput[] }) =>
        call(api.roster.week[':weekStart'].shifts[':userId'][':date'].$put({ param: { weekStart, userId: String(userId), date }, json: { shifts } })),
      onSuccess: invalidate,
    }),
  };
}

export function useSaveTemplateDay() {
  const invalidate = useInvalidateRoster();
  return useMutation({
    mutationFn: ({ userId, weekday, shifts }: { userId: number; weekday: number; shifts: ShiftInput[] }) =>
      call(api.roster.template[':userId'][':weekday'].$put({ param: { userId: String(userId), weekday: String(weekday) }, json: { shifts } })),
    onSuccess: invalidate,
  });
}
