import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, call, type AudienceRule } from '../../api';

export type ReviewDetail = Awaited<ReturnType<typeof fetchReview>>;
const fetchReview = (id: number) => call(api.reviews[':id'].$get({ param: { id: String(id) } }));

export const useReviews = () => useQuery({ queryKey: ['reviews', 'list'], queryFn: () => call(api.reviews.$get()) });
export const useReview = (id: number | null) => useQuery({ queryKey: ['reviews', 'detail', id], queryFn: () => fetchReview(id!), enabled: id !== null });
export const useQuestions = () => useQuery({ queryKey: ['reviews', 'questions'], queryFn: () => call(api.reviews.questions.$get()) });
export const useMyReviews = () => useQuery({ queryKey: ['reviews', 'mine'], queryFn: () => call(api.reviews.mine.$get()) });
export const useQuestionnaires = (enabled = true) => useQuery({ queryKey: ['reviews', 'questionnaires'], queryFn: () => call(api.reviews.questionnaires.$get()), enabled });
export const useQuestionnaire = (id: number) =>
  useQuery({ queryKey: ['reviews', 'questionnaire', id], queryFn: () => call(api.reviews.questionnaires[':id'].$get({ param: { id: String(id) } })) });

export function useReviewActions() {
  const qc = useQueryClient();
  const done = () => void qc.invalidateQueries({ queryKey: ['reviews'] });
  const p = (id: number) => ({ id: String(id) });
  return {
    create: useMutation({
      mutationFn: (json: {
        employeeId: number;
        title: string;
        with360: boolean;
        withSelf: boolean;
        respondentRules: AudienceRule[];
        respondentIds: number[];
        dueDate?: string | null;
        meetingDate?: string | null;
        meetingTime?: string | null;
        location?: string | null;
      }) => call(api.reviews.$post({ json })),
      onSuccess: done,
    }),
    update: useMutation({
      mutationFn: ({ id, ...json }: { id: number; title?: string; dueDate?: string | null; meetingDate?: string | null; meetingTime?: string | null; location?: string | null; feedback?: string | null }) =>
        call(api.reviews[':id'].$patch({ param: p(id), json })),
      onSuccess: done,
    }),
    addRespondents: useMutation({
      mutationFn: ({ id, ...json }: { id: number; respondentRules: AudienceRule[]; respondentIds: number[] }) => call(api.reviews[':id'].requests.$post({ param: p(id), json })),
      onSuccess: done,
    }),
    closeQuestionnaire: useMutation({ mutationFn: (id: number) => call(api.reviews[':id']['close-questionnaire'].$post({ param: p(id) })), onSuccess: done }),
    share: useMutation({ mutationFn: (id: number) => call(api.reviews[':id'].share.$post({ param: p(id) })), onSuccess: done }),
    close: useMutation({ mutationFn: (id: number) => call(api.reviews[':id'].close.$post({ param: p(id) })), onSuccess: done }),
    remove: useMutation({ mutationFn: (id: number) => call(api.reviews[':id'].$delete({ param: p(id) })), onSuccess: done }),
    saveQuestions: useMutation({
      mutationFn: (questions: { text: string; selfText?: string | null; kind: 'text' | 'skala' }[]) => call(api.reviews.questions.$put({ json: { questions } })),
      onSuccess: done,
    }),
    answer: useMutation({
      mutationFn: ({ id, ...json }: { id: number; answers: Record<string, string>; submit: boolean }) => call(api.reviews.questionnaires[':id'].$put({ param: p(id), json })),
      onSuccess: done,
    }),
  };
}
