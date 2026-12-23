import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, call } from '../../api';

export type ContactInput = Parameters<typeof api.families.children[':id']['pickup']['$post']>[0]['json'];
export type ProfileInput = Parameters<typeof api.my.profile.$patch>[0]['json'];

export const useOwnChildren = () => useQuery({ queryKey: ['my', 'children'], queryFn: () => call(api.my.children.$get()) });
export const useOwnSharing = () => useQuery({ queryKey: ['my', 'sharing'], queryFn: () => call(api.my.sharing.$get()) });
export const useOwnProfile = () => useQuery({ queryKey: ['my', 'profile'], queryFn: () => call(api.my.profile.$get()) });

export function useOwnActions() {
  const qc = useQueryClient();
  const done = () => {
    void qc.invalidateQueries({ queryKey: ['my'] });
    void qc.invalidateQueries({ queryKey: ['attendance'] });
    void qc.invalidateQueries({ queryKey: ['families'] });
  };
  const p = (id: number) => ({ id: String(id) });
  return {
    saveConsents: useMutation({
      mutationFn: ({ childId, answers }: { childId: number; answers: Record<string, boolean> }) => call(api.my.children[':id'].consents.$post({ param: p(childId), json: { answers } })),
      onSuccess: done,
    }),
    revokeConsent: useMutation({ mutationFn: ({ childId, kind }: { childId: number; kind: string }) => call(api.my.children[':id'].consents[':kind'].revoke.$post({ param: { id: String(childId), kind } })), onSuccess: done }),
    requestConsent: useMutation({ mutationFn: ({ childId, kind }: { childId: number; kind: string }) => call(api.my.children[':id'].consents[':kind'].request.$post({ param: { id: String(childId), kind } })), onSuccess: done }),
    request: useMutation({ mutationFn: ({ childId, message }: { childId: number; message: string }) => call(api.my.children[':id']['change-requests'].$post({ param: p(childId), json: { message } })), onSuccess: done }),
    addContact: useMutation({ mutationFn: ({ childId, ...json }: ContactInput & { childId: number }) => call(api.families.children[':id'].pickup.$post({ param: p(childId), json })), onSuccess: done }),
    updateContact: useMutation({
      mutationFn: ({ childId, pid, ...json }: Partial<ContactInput> & { childId: number; pid: number }) => call(api.families.children[':id'].pickup[':pid'].$patch({ param: { id: String(childId), pid: String(pid) }, json })),
      onSuccess: done,
    }),
    removeContact: useMutation({ mutationFn: ({ childId, pid }: { childId: number; pid: number }) => call(api.families.children[':id'].pickup[':pid'].$delete({ param: { id: String(childId), pid: String(pid) } })), onSuccess: done }),
    careInfo: useMutation({
      mutationFn: ({ childId, ...json }: { childId: number; allergies: string | null; careNotes: string | null }) =>
        call(api.my.children[':id']['care-info'].$patch({ param: p(childId), json })),
      onSuccess: done,
    }),
    healthConsent: useMutation({
      mutationFn: ({ childId, granted }: { childId: number; granted: boolean }) => call(api.my.children[':id']['health-consent'].$post({ param: p(childId), json: { granted } })),
      onSuccess: done,
    }),
    sharing: useMutation({ mutationFn: (shares: boolean) => call(api.my.sharing.$put({ json: { shares } })), onSuccess: done }),
    profile: useMutation({ mutationFn: (json: ProfileInput) => call(api.my.profile.$patch({ json })), onSuccess: done }),
  };
}

export const useCalendarFeed = () => useQuery({ queryKey: ['calendar', 'feed'], queryFn: () => call(api.calendar.feed.$get()) });
export function useFeedActions() {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: ['calendar', 'feed'] });
  return {
    create: useMutation({ mutationFn: () => call(api.calendar.feed.$post()), onSuccess: done }),
    revoke: useMutation({ mutationFn: () => call(api.calendar.feed.$delete()), onSuccess: done }),
  };
}
