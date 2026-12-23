import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, call } from '../../api';

export type EventInput = Parameters<typeof api.events.$post>[0]['json'];

export const useCalendar = (from: string, to: string) =>
  useQuery({ queryKey: ['calendar', from, to], queryFn: () => call(api.calendar.$get({ query: { from, to } })) });

export const useEventTags = () =>
  useQuery({ queryKey: ['calendar', 'tags'], queryFn: () => call(api.events.tags.$get()), staleTime: 60_000 });

export const useEvent = (id: number | null) =>
  useQuery({ queryKey: ['calendar', 'event', id], queryFn: () => call(api.events[':id'].$get({ param: { id: String(id) } })), enabled: !!id });

export function useEventActions() {
  const qc = useQueryClient();
  const invalidate = () => qc.invalidateQueries({ queryKey: ['calendar'] });
  return {
    create: useMutation({ mutationFn: (json: EventInput) => call(api.events.$post({ json })), onSuccess: invalidate }),
    update: useMutation({
      mutationFn: ({ id, json }: { id: number; json: EventInput }) => call(api.events[':id'].$put({ param: { id: String(id) }, json })),
      onSuccess: invalidate,
    }),
    remove: useMutation({ mutationFn: (id: number) => call(api.events[':id'].$delete({ param: { id: String(id) } })), onSuccess: invalidate }),
  };
}
