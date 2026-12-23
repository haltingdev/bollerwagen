import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, call } from '../../api';

export type AppointmentInput = Parameters<(typeof api.admissions)[':id']['appointments']['$post']>[0]['json'];
export type ApplicationStatus = Parameters<(typeof api.admissions)[':id']['status']['$post']>[0]['json']['status'];

export const STATUS: Record<ApplicationStatus, { label: string; tone: string }> = {
  eingegangen: { label: 'Eingegangen', tone: 'tone-info' },
  gesichtet: { label: 'Gesichtet', tone: 'tone-neutral' },
  hospitation: { label: 'Hospitation', tone: 'tone-accent' },
  gespraech: { label: 'Kennenlernen', tone: 'tone-accent' },
  angebot: { label: 'Platzangebot', tone: 'tone-warning' },
  zugesagt: { label: 'Zugesagt', tone: 'tone-success' },
  warteliste: { label: 'Warteliste', tone: 'tone-neutral' },
  abgesagt: { label: 'Abgesagt', tone: 'tone-muted' },
  zurueckgezogen: { label: 'Zurückgezogen', tone: 'tone-muted' },
};
/** These status changes can send an email to the family */
export const MAIL_STATUS: ApplicationStatus[] = ['angebot', 'zugesagt', 'warteliste', 'abgesagt'];

export const useApplications = () => useQuery({ queryKey: ['admissions', 'list'], queryFn: () => call(api.admissions.$get()) });
export const useApplication = (id: number | null) =>
  useQuery({ queryKey: ['admissions', 'detail', id], queryFn: () => call(api.admissions[':id'].$get({ param: { id: String(id) } })), enabled: !!id });
export const usePlaces = (date?: string) =>
  useQuery({ queryKey: ['admissions', 'places', date], queryFn: () => call(api.admissions.places.$get({ query: date ? { date } : {} })) });

export function useAdmissionActions() {
  const qc = useQueryClient();
  const done = () => {
    void qc.invalidateQueries({ queryKey: ['admissions'] });
    void qc.invalidateQueries({ queryKey: ['calendar'] });
  };
  const p = (id: number) => ({ id: String(id) });
  return {
    setStatus: useMutation({
      mutationFn: ({ id, ...json }: { id: number; status: ApplicationStatus; note?: string | null; mail: boolean }) => call(api.admissions[':id'].status.$post({ param: p(id), json })),
      onSuccess: done,
    }),
    update: useMutation({
      mutationFn: ({ id, ...json }: { id: number; desiredStart?: string; careHours?: number | null; groupWishId?: number | null }) => call(api.admissions[':id'].$patch({ param: p(id), json })),
      onSuccess: done,
    }),
    propose: useMutation({ mutationFn: ({ id, ...json }: AppointmentInput & { id: number }) => call(api.admissions[':id'].appointments.$post({ param: p(id), json })), onSuccess: done }),
    appointment: useMutation({
      mutationFn: ({ id, ...json }: { id: number; status: 'abgesagt' | 'stattgefunden'; note?: string | null }) => call(api.admissions.appointments[':id'].$patch({ param: p(id), json })),
      onSuccess: done,
    }),
    convert: useMutation({ mutationFn: ({ id, groupId }: { id: number; groupId: number | null }) => call(api.admissions[':id'].convert.$post({ param: p(id), json: { groupId } })), onSuccess: done }),
    remove: useMutation({ mutationFn: (id: number) => call(api.admissions[':id'].$delete({ param: p(id) })), onSuccess: done }),
  };
}
