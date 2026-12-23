import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, call } from '../../api';

export type JobStatus = Parameters<(typeof api.hiring.applications)[':id']['status']['$post']>[0]['json']['status'] | 'eingestellt';
export type PostingInput = Parameters<typeof api.hiring.postings.$post>[0]['json'];
export type PostingKind = PostingInput['kind'];
export type AppointmentInput = Parameters<(typeof api.hiring.applications)[':id']['appointments']['$post']>[0]['json'];
export type HireInput = Parameters<(typeof api.hiring.applications)[':id']['hire']['$post']>[0]['json'];
export type ManualInput = Parameters<typeof api.hiring.applications.$post>[0]['json'];

export const STATUS: Record<JobStatus, { label: string; tone: string }> = {
  eingegangen: { label: 'Eingegangen', tone: 'tone-info' },
  pruefung: { label: 'In Prüfung', tone: 'tone-neutral' },
  gespraech: { label: 'Gespräch', tone: 'tone-accent' },
  probetag: { label: 'Probetag', tone: 'tone-accent' },
  angebot: { label: 'Angebot', tone: 'tone-warning' },
  eingestellt: { label: 'Eingestellt', tone: 'tone-success' },
  absage: { label: 'Abgesagt', tone: 'tone-muted' },
  zurueckgezogen: { label: 'Zurückgezogen', tone: 'tone-muted' },
};
/** These status changes can send an email */
export const MAIL_STATUS: JobStatus[] = ['pruefung', 'angebot', 'absage'];

export const KIND_LABEL: Record<PostingKind, string> = {
  fachkraft: 'Pädagogische Fachkraft',
  assistenz: 'Assistenz / Quereinstieg',
  aushilfe: 'Aushilfe',
  fsj_bfd: 'FSJ / BFD',
  praktikum: 'Praktikum',
  ausbildung: 'Ausbildung',
  kueche: 'Küche / Hauswirtschaft',
  sonstiges: 'Sonstiges',
};

export const usePostings = () => useQuery({ queryKey: ['hiring', 'postings'], queryFn: () => call(api.hiring.postings.$get()) });
export const useJobApplications = () => useQuery({ queryKey: ['hiring', 'list'], queryFn: () => call(api.hiring.applications.$get()) });
export const useJobApplication = (id: number | null) =>
  useQuery({ queryKey: ['hiring', 'detail', id], queryFn: () => call(api.hiring.applications[':id'].$get({ param: { id: String(id) } })), enabled: !!id });
export const useHiringTeam = () => useQuery({ queryKey: ['hiring', 'team'], queryFn: () => call(api.hiring.team.$get()), staleTime: 60_000 });

export type JobApplicationDetail = NonNullable<ReturnType<typeof useJobApplication>['data']>;
export type JobApplicationItem = NonNullable<ReturnType<typeof useJobApplications>['data']>['applications'][number];
export type Posting = NonNullable<ReturnType<typeof usePostings>['data']>[number];

export function useHiringActions() {
  const qc = useQueryClient();
  const done = () => {
    void qc.invalidateQueries({ queryKey: ['hiring'] });
    void qc.invalidateQueries({ queryKey: ['calendar'] });
  };
  const p = (id: number) => ({ id: String(id) });
  return {
    savePosting: useMutation({
      mutationFn: ({ id, ...json }: PostingInput & { id?: number }) => (id ? call(api.hiring.postings[':id'].$patch({ param: p(id), json })) : call(api.hiring.postings.$post({ json }))),
      onSuccess: done,
    }),
    postingStatus: useMutation({
      mutationFn: ({ id, status }: { id: number; status: 'entwurf' | 'offen' | 'geschlossen' }) => call(api.hiring.postings[':id'].status.$post({ param: p(id), json: { status } })),
      onSuccess: done,
    }),
    removePosting: useMutation({ mutationFn: (id: number) => call(api.hiring.postings[':id'].$delete({ param: p(id) })), onSuccess: done }),
    setStatus: useMutation({
      mutationFn: ({ id, ...json }: { id: number; status: Exclude<JobStatus, 'eingestellt'>; note?: string | null; mail: boolean }) => call(api.hiring.applications[':id'].status.$post({ param: p(id), json })),
      onSuccess: done,
    }),
    propose: useMutation({ mutationFn: ({ id, ...json }: AppointmentInput & { id: number }) => call(api.hiring.applications[':id'].appointments.$post({ param: p(id), json })), onSuccess: done }),
    appointment: useMutation({
      mutationFn: ({ id, status }: { id: number; status: 'abgesagt' | 'stattgefunden' }) => call(api.hiring.appointments[':id'].$patch({ param: p(id), json: { status } })),
      onSuccess: done,
    }),
    hire: useMutation({ mutationFn: ({ id, ...json }: HireInput & { id: number }) => call(api.hiring.applications[':id'].hire.$post({ param: p(id), json })), onSuccess: done }),
    addFile: useMutation({ mutationFn: ({ id, fileId }: { id: number; fileId: number }) => call(api.hiring.applications[':id'].files.$post({ param: p(id), json: { fileId } })), onSuccess: done }),
    removeFile: useMutation({
      mutationFn: ({ id, fileId }: { id: number; fileId: number }) => call(api.hiring.applications[':id'].files[':fileId'].$delete({ param: { id: String(id), fileId: String(fileId) } })),
      onSuccess: done,
    }),
    create: useMutation({ mutationFn: (json: ManualInput) => call(api.hiring.applications.$post({ json })), onSuccess: done }),
    remove: useMutation({ mutationFn: (id: number) => call(api.hiring.applications[':id'].$delete({ param: p(id) })), onSuccess: done }),
  };
}

/** Public form with attachments (multipart, bypassing the typed client) */
export async function submitJobApplication(form: FormData): Promise<{ ok: true; statusUrl: string }> {
  const res = await fetch('/api/hiring/public/apply', { method: 'POST', body: form });
  const body = (await res.json().catch(() => null)) as { error?: string; statusUrl?: string } | null;
  if (!res.ok) throw new ApiError(body?.error ?? `Fehler ${res.status}`, res.status);
  return body as { ok: true; statusUrl: string };
}

/** "30–39 Std." for forms */
export const hoursLabel = (min: number | null, max: number | null) =>
  min != null && max != null && min !== max ? `${min}–${max} Std.` : min ?? max ? `${min ?? max} Std.` : 'nach Absprache';

