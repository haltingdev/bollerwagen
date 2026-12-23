import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, call } from '../../api';

export type SlotInput = Parameters<typeof api.duties.slots.$post>[0]['json'];
export type SeriesInput = Parameters<typeof api.duties.series.$post>[0]['json'];
export type TypeInput = Parameters<typeof api.duties.types.$post>[0]['json'];

/** Minutes → hours such as "2,5" */
export const fmtH = (min: number) => (min / 60).toLocaleString('de-DE', { maximumFractionDigits: 1 });

export const useDutyOverview = () => useQuery({ queryKey: ['duties', 'overview'], queryFn: () => call(api.duties.overview.$get()) });
export const useSlots = (from: string, to: string, typeId?: number) =>
  useQuery({ queryKey: ['duties', 'slots', from, to, typeId], queryFn: () => call(api.duties.slots.$get({ query: { from, to, ...(typeId ? { typeId: String(typeId) } : {}) } })) });
export const useSlot = (id: number | null) =>
  useQuery({ queryKey: ['duties', 'slot', id], queryFn: () => call(api.duties.slots[':id'].$get({ param: { id: String(id) } })), enabled: !!id });
export const useDutyTypes = () => useQuery({ queryKey: ['duties', 'types'], queryFn: () => call(api.duties.types.$get()) });
export const useSeries = () => useQuery({ queryKey: ['duties', 'series'], queryFn: () => call(api.duties.series.$get()) });
export const useAccounts = (year?: number) =>
  useQuery({ queryKey: ['duties', 'accounts', year], queryFn: () => call(api.duties.accounts.$get({ query: year ? { year: String(year) } : {} })) });
export const useAccountDetail = (familyId: number | null, year?: number) =>
  useQuery({
    queryKey: ['duties', 'account', familyId, year],
    queryFn: () => call(api.duties.accounts[':id'].$get({ param: { id: String(familyId) }, query: year ? { year: String(year) } : {} })),
    enabled: !!familyId,
  });

export function useDutyActions() {
  const qc = useQueryClient();
  const done = () => {
    void qc.invalidateQueries({ queryKey: ['duties'] });
    void qc.invalidateQueries({ queryKey: ['calendar'] });
  };
  const id = (n: number) => ({ id: String(n) });
  return {
    signup: useMutation({ mutationFn: ({ slotId, familyId }: { slotId: number; familyId?: number }) => call(api.duties.slots[':id'].signup.$post({ param: id(slotId), json: { familyId } })), onSuccess: done }),
    withdraw: useMutation({ mutationFn: (assignmentId: number) => call(api.duties.assignments[':id'].$delete({ param: id(assignmentId) })), onSuccess: done }),
    confirm: useMutation({ mutationFn: (assignmentId: number) => call(api.duties.assignments[':id'].confirm.$post({ param: id(assignmentId) })), onSuccess: done }),
    offer: useMutation({ mutationFn: ({ assignmentId, offered }: { assignmentId: number; offered: boolean }) => call(api.duties.assignments[':id'].offer.$post({ param: id(assignmentId), json: { offered } })), onSuccess: done }),
    take: useMutation({ mutationFn: ({ assignmentId, familyId }: { assignmentId: number; familyId?: number }) => call(api.duties.assignments[':id'].take.$post({ param: id(assignmentId), json: { familyId } })), onSuccess: done }),
    assign: useMutation({ mutationFn: ({ slotId, familyId }: { slotId: number; familyId: number }) => call(api.duties.slots[':id'].assign.$post({ param: id(slotId), json: { familyId } })), onSuccess: done }),
    patchAssignment: useMutation({
      mutationFn: ({ assignmentId, ...json }: { assignmentId: number; status?: 'geplant' | 'ausgefallen'; minutes?: number | null }) => call(api.duties.assignments[':id'].$patch({ param: id(assignmentId), json })),
      onSuccess: done,
    }),
    createSlot: useMutation({ mutationFn: (json: SlotInput) => call(api.duties.slots.$post({ json })), onSuccess: done }),
    updateSlot: useMutation({ mutationFn: ({ slotId, ...json }: Partial<SlotInput> & { slotId: number }) => call(api.duties.slots[':id'].$patch({ param: id(slotId), json })), onSuccess: done }),
    deleteSlot: useMutation({ mutationFn: (slotId: number) => call(api.duties.slots[':id'].$delete({ param: id(slotId) })), onSuccess: done }),
    createSeries: useMutation({ mutationFn: (json: SeriesInput) => call(api.duties.series.$post({ json })), onSuccess: done }),
    updateSeries: useMutation({ mutationFn: ({ seriesId, json }: { seriesId: number; json: SeriesInput }) => call(api.duties.series[':id'].$put({ param: id(seriesId), json })), onSuccess: done }),
    deleteSeries: useMutation({ mutationFn: (seriesId: number) => call(api.duties.series[':id'].$delete({ param: id(seriesId) })), onSuccess: done }),
    createType: useMutation({ mutationFn: (json: TypeInput) => call(api.duties.types.$post({ json })), onSuccess: done }),
    updateType: useMutation({ mutationFn: ({ typeId, ...json }: Partial<TypeInput> & { typeId: number; archived?: boolean }) => call(api.duties.types[':id'].$patch({ param: id(typeId), json })), onSuccess: done }),
    distribute: useMutation({ mutationFn: (json: { from: string; to: string; typeId?: number; dryRun: boolean }) => call(api.duties.distribute.$post({ json })), onSuccess: (d) => d.applied && done() }),
    setTarget: useMutation({ mutationFn: ({ familyId, ...json }: { familyId: number; year: number; hours: number | null }) => call(api.duties.accounts[':id'].target.$put({ param: id(familyId), json })), onSuccess: done }),
    addCorrection: useMutation({
      mutationFn: ({ familyId, ...json }: { familyId: number; date: string; minutes: number; note: string }) => call(api.duties.accounts[':id'].corrections.$post({ param: id(familyId), json })),
      onSuccess: done,
    }),
    deleteCorrection: useMutation({ mutationFn: ({ familyId, cid }: { familyId: number; cid: number }) => call(api.duties.accounts[':id'].corrections[':cid'].$delete({ param: { id: String(familyId), cid: String(cid) } })), onSuccess: done }),
  };
}
