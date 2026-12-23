import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, call, type AudienceRule } from '../../api';

export const useFolders = () => useQuery({ queryKey: ['documents', 'folders'], queryFn: () => call(api.documents.folders.$get()) });
export const useDocuments = (folderId: number | null, q: string) =>
  useQuery({ queryKey: ['documents', 'list', folderId, q], queryFn: () => call(api.documents.$get({ query: { folderId: folderId === null ? '' : String(folderId), ...(q ? { q } : {}) } })) });

/** Document types (child/person) with retention periods */
export const useDocumentTypes = () => useQuery({ queryKey: ['documents', 'types'], queryFn: () => call(api.documents.types.$get()) });

/** Documents about a child or a person */
export const useTargetDocuments = (target: { childId: number } | { personId: number }) =>
  useQuery({
    queryKey: ['documents', 'target', target],
    queryFn: () => call(api.documents.$get({ query: 'childId' in target ? { childId: String(target.childId) } : { personId: String(target.personId) } })),
  });

export function useDocumentActions() {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: ['documents'] });
  const p = (id: number) => ({ id: String(id) });
  return {
    createFolder: useMutation({ mutationFn: (json: { name: string; parentId: number | null; audience: AudienceRule[] }) => call(api.documents.folders.$post({ json })), onSuccess: done }),
    updateFolder: useMutation({ mutationFn: ({ id, ...json }: { id: number; name?: string; audience?: AudienceRule[] }) => call(api.documents.folders[':id'].$patch({ param: p(id), json })), onSuccess: done }),
    removeFolder: useMutation({ mutationFn: (id: number) => call(api.documents.folders[':id'].$delete({ param: p(id) })), onSuccess: done }),
    create: useMutation({
      mutationFn: (json: {
        folderId: number | null;
        childId?: number;
        personId?: number;
        typeKey?: string | null;
        guardianVisible?: boolean;
        sensitive?: boolean;
        title: string;
        description?: string | null;
        audience: AudienceRule[];
        fileId: number;
        note?: string | null;
      }) => call(api.documents.$post({ json })),
      onSuccess: done,
    }),
    addVersion: useMutation({ mutationFn: ({ id, fileId, note }: { id: number; fileId: number; note?: string | null }) => call(api.documents[':id'].versions.$post({ param: p(id), json: { fileId, note } })), onSuccess: done }),
    update: useMutation({
      mutationFn: ({ id, ...json }: { id: number; title?: string; description?: string | null; audience?: AudienceRule[]; folderId?: number | null; typeKey?: string | null; guardianVisible?: boolean }) =>
        call(api.documents[':id'].$patch({ param: p(id), json })),
      onSuccess: done,
    }),
    remove: useMutation({ mutationFn: (id: number) => call(api.documents[':id'].$delete({ param: p(id) })), onSuccess: done }),
  };
}
