import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, call } from '../../api';

export type TaskInput = Parameters<typeof api.tasks.$post>[0]['json'];
export type TaskPatch = Parameters<(typeof api.tasks)[':id']['$patch']>[0]['json'];
export type ProjectInput = Parameters<typeof api.projects.$post>[0]['json'];

export const CATEGORY = {
  reparatur: 'Reparatur',
  anschaffung: 'Anschaffung',
  organisation: 'Organisation',
  garten: 'Garten',
  putzen: 'Putzen',
  sonstiges: 'Sonstiges',
} as const;
export const STATUS = { offen: 'Offen', in_arbeit: 'In Arbeit', erledigt: 'Erledigt' } as const;
export const PRIORITY = { niedrig: 'niedrig', normal: 'normal', hoch: 'hoch' } as const;

export const useTasks = () => useQuery({ queryKey: ['tasks', 'list'], queryFn: () => call(api.tasks.$get()) });
export const useProjects = () => useQuery({ queryKey: ['tasks', 'projects'], queryFn: () => call(api.projects.$get()) });
export const useTaskPeople = (enabled: boolean) => useQuery({ queryKey: ['tasks', 'people'], queryFn: () => call(api.tasks.people.$get()), enabled, staleTime: 60_000 });
export const useTaskCredits = (id: number, enabled: boolean) =>
  useQuery({ queryKey: ['tasks', 'credits', id], queryFn: () => call(api.tasks[':id'].credits.$get({ param: { id: String(id) } })), enabled });

export function useTaskActions() {
  const qc = useQueryClient();
  const done = () => {
    void qc.invalidateQueries({ queryKey: ['tasks'] });
    void qc.invalidateQueries({ queryKey: ['calendar'] });
  };
  const p = (id: number) => ({ id: String(id) });
  return {
    create: useMutation({ mutationFn: (json: TaskInput) => call(api.tasks.$post({ json })), onSuccess: done }),
    patch: useMutation({
      mutationFn: ({ id, ...json }: TaskPatch & { id: number }) => call(api.tasks[':id'].$patch({ param: p(id), json })),
      // board: reorder at once, then sync with the server
      onMutate: async ({ id, ...json }) => {
        await qc.cancelQueries({ queryKey: ['tasks', 'list'] });
        const prev = qc.getQueryData<{ id: number }[]>(['tasks', 'list']);
        qc.setQueryData(['tasks', 'list'], (old: Record<string, unknown>[] | undefined) => old?.map((t) => (t.id === id ? { ...t, ...json } : t)));
        return { prev };
      },
      onError: (_e, _v, ctx) => ctx?.prev && qc.setQueryData(['tasks', 'list'], ctx.prev),
      onSettled: done,
    }),
    remove: useMutation({ mutationFn: (id: number) => call(api.tasks[':id'].$delete({ param: p(id) })), onSuccess: done }),
    assignees: useMutation({ mutationFn: ({ id, userIds }: { id: number; userIds: number[] }) => call(api.tasks[':id'].assignees.$put({ param: p(id), json: { userIds } })), onSuccess: done }),
    take: useMutation({ mutationFn: (id: number) => call(api.tasks[':id'].take.$post({ param: p(id) })), onSuccess: done }),
    leave: useMutation({ mutationFn: (id: number) => call(api.tasks[':id'].take.$delete({ param: p(id) })), onSuccess: done }),
    purchase: useMutation({
      mutationFn: ({ id, ...json }: { id: number; estimatedCost?: number | null; actualCost?: number | null; purchaseStatus?: 'offen' | 'bestellt' | 'gekauft'; link?: string | null }) =>
        call(api.tasks[':id'].purchase.$put({ param: p(id), json })),
      onSuccess: done,
    }),
    decide: useMutation({
      mutationFn: ({ id, approval, note }: { id: number; approval: 'freigegeben' | 'abgelehnt' | 'offen'; note?: string }) => call(api.tasks[':id'].purchase.decide.$post({ param: p(id), json: { approval, note } })),
      onSuccess: done,
    }),
    credit: useMutation({ mutationFn: ({ id, userId, minutes }: { id: number; userId: number; minutes: number }) => call(api.tasks[':id'].credit.$post({ param: p(id), json: { userId, minutes } })), onSuccess: done }),
    createProject: useMutation({ mutationFn: (json: ProjectInput) => call(api.projects.$post({ json })), onSuccess: done }),
    updateProject: useMutation({ mutationFn: ({ id, ...json }: Partial<ProjectInput> & { id: number }) => call(api.projects[':id'].$patch({ param: p(id), json })), onSuccess: done }),
    removeProject: useMutation({ mutationFn: (id: number) => call(api.projects[':id'].$delete({ param: p(id) })), onSuccess: done }),
  };
}
