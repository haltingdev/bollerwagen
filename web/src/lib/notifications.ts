import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { api, call } from '../api';
import { setAppBadge } from './push';

export const useInbox = () => useQuery({ queryKey: ['notifications', 'list'], queryFn: () => call(api.notifications.$get({ query: {} })) });

/** Number of unread entries, live via SSE; on changes it also refreshes the list */
export function useUnread() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['notifications', 'unread'], queryFn: () => call(api.notifications.unread.$get()), select: (d) => d.unread });
  useEffect(() => {
    const es = new EventSource('/api/notifications/stream');
    es.addEventListener('unread', (e) => {
      const unread = Number((e as MessageEvent).data);
      const prev = qc.getQueryData<{ unread: number }>(['notifications', 'unread'])?.unread;
      qc.setQueryData(['notifications', 'unread'], { unread });
      setAppBadge(unread);
      if (prev !== undefined && prev !== unread) {
        void qc.invalidateQueries({ queryKey: ['notifications', 'list'] });
        // a new notification often brings a new attention item (e.g. a helper is needed)
        void qc.invalidateQueries({ queryKey: ['attention'] });
      }
    });
    return () => es.close();
  }, [qc]);
  return q.data ?? 0;
}

export function useNotificationActions() {
  const qc = useQueryClient();
  const done = (d: { unread: number }) => {
    qc.setQueryData(['notifications', 'unread'], d);
    void qc.invalidateQueries({ queryKey: ['notifications', 'list'] });
  };
  return {
    read: useMutation({ mutationFn: (id: number) => call(api.notifications[':id'].read.$post({ param: { id: String(id) } })), onSuccess: done }),
    readAll: useMutation({ mutationFn: () => call(api.notifications['read-all'].$post()), onSuccess: done }),
  };
}

export const usePreferences = () => useQuery({ queryKey: ['notifications', 'prefs'], queryFn: () => call(api.notifications.preferences.$get()) });

export function useSetPreference() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (json: Parameters<typeof api.notifications.preferences.$put>[0]['json']) => call(api.notifications.preferences.$put({ json })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications', 'prefs'] }),
  });
}

/** "vor 5 Min.", "gestern", otherwise the date */
export function relTime(iso: string) {
  // SQLite CURRENT_TIMESTAMP is UTC without a time zone
  const d = new Date(iso.includes('T') ? iso : `${iso.replace(' ', 'T')}Z`);
  const min = Math.round((Date.now() - d.getTime()) / 60_000);
  if (min < 1) return 'gerade eben';
  if (min < 60) return `vor ${min} Min.`;
  const h = Math.round(min / 60);
  if (h < 24) return `vor ${h} Std.`;
  if (h < 48) return 'gestern';
  return d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}
