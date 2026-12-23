import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, call, type AudienceRule } from '../../api';

export type WikiTree = Awaited<ReturnType<typeof fetchTree>>;
export type WikiTreePage = WikiTree['pages'][number];
export type WikiPage = Awaited<ReturnType<typeof fetchPage>>;

const fetchTree = () => call(api.wiki.$get());
const fetchPage = (id: number) => call(api.wiki[':id'].$get({ param: { id: String(id) } }));

export const useWikiTree = () => useQuery({ queryKey: ['wiki', 'tree'], queryFn: fetchTree });
/** `poll`: reload regularly (reading view, shows who is editing right now) */
export const fetchWikiPage = fetchPage;
export const useWikiPage = (id: number | null, poll = false) =>
  useQuery({ queryKey: ['wiki', 'page', id], queryFn: () => fetchPage(id!), enabled: id !== null, refetchInterval: poll ? 30_000 : false });
export const useWikiRevisions = (id: number) =>
  useQuery({ queryKey: ['wiki', 'revisions', id], queryFn: () => call(api.wiki[':id'].revisions.$get({ param: { id: String(id) } })) });
export const useWikiRevision = (id: number, version: number | null) =>
  useQuery({
    queryKey: ['wiki', 'revision', id, version],
    queryFn: () => call(api.wiki[':id'].revisions[':version'].$get({ param: { id: String(id), version: String(version) } })),
    enabled: version !== null,
  });

export function useWikiActions() {
  const qc = useQueryClient();
  const done = () => void qc.invalidateQueries({ queryKey: ['wiki'] });
  const p = (id: number) => ({ id: String(id) });
  return {
    create: useMutation({
      mutationFn: (json: { parentId: number | null; title: string; body?: string; audience?: AudienceRule[]; editAudience?: AudienceRule[] }) => call(api.wiki.$post({ json })),
      onSuccess: done,
    }),
    save: useMutation({
      mutationFn: ({ id, ...json }: { id: number; title: string; body: string; baseVersion: number; summary?: string | null }) => call(api.wiki[':id'].$put({ param: p(id), json })),
      onSuccess: done,
    }),
    settings: useMutation({
      mutationFn: ({ id, ...json }: { id: number; parentId?: number | null; audience?: AudienceRule[]; editAudience?: AudienceRule[]; isTemplate?: boolean }) => call(api.wiki[':id'].settings.$patch({ param: p(id), json })),
      onSuccess: done,
    }),
    remove: useMutation({ mutationFn: (id: number) => call(api.wiki[':id'].$delete({ param: p(id) })), onSuccess: done }),
    untrash: useMutation({ mutationFn: (id: number) => call(api.wiki.trash[':id'].restore.$post({ param: p(id) })), onSuccess: done }),
    purge: useMutation({ mutationFn: (id: number) => call(api.wiki.trash[':id'].$delete({ param: p(id) })), onSuccess: done }),
    /** only the title, from the tree: the text stays as the server has it */
    rename: useMutation({
      mutationFn: async ({ id, title }: { id: number; title: string }) => {
        const { body, version } = await fetchPage(id);
        return call(api.wiki[':id'].$put({ param: p(id), json: { title, body, baseVersion: version, summary: 'Umbenannt' } }));
      },
      onSuccess: done,
    }),
    restore: useMutation({
      mutationFn: ({ id, ...json }: { id: number; version: number; baseVersion: number }) => call(api.wiki[':id'].restore.$post({ param: p(id), json })),
      onSuccess: done,
    }),
    move: useMutation({
      mutationFn: ({ id, ...json }: { id: number; parentId: number | null; beforeId: number | null }) => call(api.wiki[':id'].move.$post({ param: p(id), json })),
      onSuccess: done,
    }),
    addImage: useMutation({ mutationFn: ({ id, fileId }: { id: number; fileId: number }) => call(api.wiki[':id'].images.$post({ param: p(id), json: { fileId } })) }),
  };
}
