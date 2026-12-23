import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, call } from '../../api';

export type AnnouncementInput = Parameters<typeof api.announcements.$post>[0]['json'];

export const useAnnouncements = () => useQuery({ queryKey: ['announcements', 'list'], queryFn: () => call(api.announcements.$get()) });
export const useAnnouncement = (id: number) =>
  useQuery({ queryKey: ['announcements', 'detail', id], queryFn: () => call(api.announcements[':id'].$get({ param: { id: String(id) } })) });
export const useAnnouncementsUnread = (enabled: boolean) =>
  useQuery({ queryKey: ['announcements', 'unread'], queryFn: () => call(api.announcements.unread.$get()), enabled, refetchInterval: 120_000 });

export function useAnnouncementActions() {
  const qc = useQueryClient();
  const done = () => {
    void qc.invalidateQueries({ queryKey: ['announcements'] });
    void qc.invalidateQueries({ queryKey: ['notifications'] });
  };
  const p = (id: number) => ({ id: String(id) });
  return {
    create: useMutation({ mutationFn: (json: AnnouncementInput) => call(api.announcements.$post({ json })), onSuccess: done }),
    update: useMutation({ mutationFn: ({ id, json }: { id: number; json: AnnouncementInput }) => call(api.announcements[':id'].$put({ param: p(id), json })), onSuccess: done }),
    remove: useMutation({
      mutationFn: (id: number) => call(api.announcements[':id'].$delete({ param: p(id) })),
      onSuccess: (_, id) => {
        // not the deleted one itself: its page is still open and would ask for it again
        void qc.invalidateQueries({ queryKey: ['announcements'], predicate: (q) => q.queryKey[2] !== id });
        void qc.invalidateQueries({ queryKey: ['notifications'] });
      },
    }),
    read: useMutation({ mutationFn: (id: number) => call(api.announcements[':id'].read.$post({ param: p(id) })), onSuccess: () => qc.invalidateQueries({ queryKey: ['announcements', 'list'] }).then(() => qc.invalidateQueries({ queryKey: ['announcements', 'unread'] })) }),
    ack: useMutation({ mutationFn: (id: number) => call(api.announcements[':id'].ack.$post({ param: p(id) })), onSuccess: done }),
    remind: useMutation({ mutationFn: (id: number) => call(api.announcements[':id'].remind.$post({ param: p(id) })) }),
    vote: useMutation({ mutationFn: ({ id, optionIds }: { id: number; optionIds: number[] }) => call(api.announcements[':id'].vote.$post({ param: p(id), json: { optionIds } })), onSuccess: done }),
    closePoll: useMutation({ mutationFn: ({ id, closed }: { id: number; closed: boolean }) => call(api.announcements[':id'].poll.close.$post({ param: p(id), json: { closed } })), onSuccess: done }),
  };
}
