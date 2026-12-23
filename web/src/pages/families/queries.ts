import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, call } from '../../api';
import { todayIso } from '../../lib/dates';

export type ChildInput = Parameters<typeof api.families.children.$post>[0]['json'];
export type GuardianInput = Parameters<typeof api.families.guardians.$post>[0]['json'];

export function useInvalidateFamilies() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ['families'] });
    qc.invalidateQueries({ queryKey: ['people'] });
    qc.invalidateQueries({ queryKey: ['members'] });
  };
}

export const useChildren = () => useQuery({ queryKey: ['families', 'children'], queryFn: () => call(api.families.children.$get()) });
export const useGuardians = () => useQuery({ queryKey: ['families', 'guardians'], queryFn: () => call(api.families.guardians.$get()) });
export const useChild = (id: number) =>
  useQuery({ queryKey: ['families', 'child', id], queryFn: () => call(api.families.children[':id'].$get({ param: { id: String(id) } })) });

export function useAddGuardian() {
  const invalidate = useInvalidateFamilies();
  return useMutation({ mutationFn: (json: GuardianInput) => call(api.families.guardians.$post({ json })), onSuccess: invalidate });
}

export function useChildActions(id: number) {
  const invalidate = useInvalidateFamilies();
  const param = { id: String(id) };
  return {
    update: useMutation({
      mutationFn: (json: Partial<ChildInput>) => call(api.families.children[':id'].$patch({ param, json })),
      onSuccess: invalidate,
    }),
    remove: useMutation({ mutationFn: () => call(api.families.children[':id'].$delete({ param })), onSuccess: invalidate }),
    link: useMutation({
      mutationFn: ({ userId, relation }: { userId: number; relation: string }) =>
        call(api.families.children[':id'].guardians[':userId'].$put({ param: { ...param, userId: String(userId) }, json: { relation } })),
      onSuccess: invalidate,
    }),
    unlink: useMutation({
      mutationFn: (userId: number) => call(api.families.children[':id'].guardians[':userId'].$delete({ param: { ...param, userId: String(userId) } })),
      onSuccess: invalidate,
    }),
    /** Block: the person cannot share their details with other guardians */
    block: useMutation({
      mutationFn: ({ userId, note }: { userId: number; note: string }) => call(api.families.guardians[':userId']['sharing-block'].$put({ param: { userId: String(userId) }, json: { note } })),
      onSuccess: invalidate,
    }),
    unblock: useMutation({
      mutationFn: (userId: number) => call(api.families.guardians[':userId']['sharing-block'].$delete({ param: { userId: String(userId) } })),
      onSuccess: invalidate,
    }),
  };
}

export const RELATIONS = ['Mutter', 'Vater', 'Großmutter', 'Großvater', 'Pflegemutter', 'Pflegevater', 'Vormund'];

export const useHouseholds = (enabled = true) =>
  useQuery({ queryKey: ['families', 'households'], queryFn: () => call(api.families.households.$get()), enabled });

export function useHouseholdActions() {
  const invalidate = useInvalidateFamilies();
  const qc = useQueryClient();
  const done = () => {
    invalidate();
    void qc.invalidateQueries({ queryKey: ['duties'] });
  };
  const p = (id: number) => ({ id: String(id) });
  return {
    create: useMutation({ mutationFn: (json: { name: string; note?: string | null }) => call(api.families.households.$post({ json })), onSuccess: done }),
    update: useMutation({ mutationFn: ({ id, ...json }: { id: number; name?: string; note?: string | null }) => call(api.families.households[':id'].$patch({ param: p(id), json })), onSuccess: done }),
    remove: useMutation({ mutationFn: (id: number) => call(api.families.households[':id'].$delete({ param: p(id) })), onSuccess: done }),
    addMember: useMutation({
      mutationFn: ({ id, userId, primaryContact }: { id: number; userId: number; primaryContact?: boolean }) =>
        call(api.families.households[':id'].members[':userId'].$put({ param: { id: String(id), userId: String(userId) }, json: { primaryContact } })),
      onSuccess: done,
    }),
    removeMember: useMutation({ mutationFn: ({ id, userId }: { id: number; userId: number }) => call(api.families.households[':id'].members[':userId'].$delete({ param: { id: String(id), userId: String(userId) } })), onSuccess: done }),
    addChild: useMutation({ mutationFn: ({ id, childId }: { id: number; childId: number }) => call(api.families.households[':id'].children[':childId'].$put({ param: { id: String(id), childId: String(childId) } })), onSuccess: done }),
    removeChild: useMutation({ mutationFn: ({ id, childId }: { id: number; childId: number }) => call(api.families.households[':id'].children[':childId'].$delete({ param: { id: String(id), childId: String(childId) } })), onSuccess: done }),
  };
}

/** The child is currently in care (the end has not passed) */
export const isCurrent = (c: { endDate: string | null }) => !c.endDate || c.endDate >= todayIso();
