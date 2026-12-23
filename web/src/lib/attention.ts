import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, call, type AttentionItem } from '../api';

export const ATTENTION_KEY = ['attention'] as const;

/**
 * Attention items for the signed-in person.
 * Reloaded after every change (see main.tsx) and when a notification arrives (lib/notifications.ts).
 */
export const useAttention = (enabled = true) => useQuery({ queryKey: ATTENTION_KEY, queryFn: () => call(api.attention.$get()), enabled });

/** Runs the one-click action of an item and then reloads the area it came from */
export function useAttentionAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (item: AttentionItem) => call(fetch(`/api${item.action!.path}`, { method: 'POST', credentials: 'same-origin' })),
    onSuccess: (_, item) => {
      void qc.invalidateQueries({ queryKey: ATTENTION_KEY });
      void qc.invalidateQueries({ queryKey: [item.source] });
      void qc.invalidateQueries({ queryKey: ['calendar'] });
    },
  });
}
