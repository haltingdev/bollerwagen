import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { InferRequestType, InferResponseType } from 'hono/client';
import { api, call } from '../../api';

const i = api.integrations;

export type Catalog = InferResponseType<typeof i.catalog.$get, 200>;
export type ApiToken = InferResponseType<typeof i.tokens.$get, 200>[number];
export type OwnedToken = InferResponseType<typeof i.tokens.all.$get, 200>[number];
export type NewToken = InferRequestType<typeof i.tokens.$post>['json'];
export type Webhook = InferResponseType<typeof i.webhooks.$get, 200>[number];
export type WebhookInput = InferRequestType<typeof i.webhooks.$post>['json'];
export type KitaKey = InferResponseType<typeof i['kita-keys']['$get'], 200>[number];
export type Grant = InferResponseType<typeof i.grants.$get, 200>[number];
export type OwnedGrant = InferResponseType<typeof i.grants.all.$get, 200>[number];
export type Delivery = InferResponseType<(typeof i.webhooks)[':id']['deliveries']['$get'], 200>[number];

export const useCatalog = () => useQuery({ queryKey: ['integrations', 'catalog'], queryFn: () => call(i.catalog.$get()), staleTime: 60_000 });
export const useTokens = () => useQuery({ queryKey: ['integrations', 'tokens'], queryFn: () => call(i.tokens.$get()) });
export const useAllTokens = () => useQuery({ queryKey: ['integrations', 'tokens', 'all'], queryFn: () => call(i.tokens.all.$get()) });
export const useKitaKeys = () => useQuery({ queryKey: ['integrations', 'kita-keys'], queryFn: () => call(i['kita-keys'].$get()) });
export function useKitaKeyActions() {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: ['integrations', 'kita-keys'] });
  return {
    create: useMutation({ mutationFn: (json: NewToken & { scopes: NonNullable<NewToken['scopes']> }) => call(i['kita-keys'].$post({ json })), onSuccess: done }),
    revoke: useMutation({ mutationFn: (id: number) => call(i['kita-keys'][':id'].$delete({ param: { id: String(id) } })), onSuccess: done }),
  };
}
export const useGrants = () => useQuery({ queryKey: ['integrations', 'grants'], queryFn: () => call(i.grants.$get()) });
export const useAllGrants = () => useQuery({ queryKey: ['integrations', 'grants', 'all'], queryFn: () => call(i.grants.all.$get()) });
export function useRevokeGrant() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => call(i.grants[':id'].$delete({ param: { id: String(id) } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['integrations', 'grants'] }),
  });
}
export const useWebhooks = () => useQuery({ queryKey: ['integrations', 'webhooks'], queryFn: () => call(i.webhooks.$get()) });
export const useDeliveries = (id: number | null) =>
  useQuery({
    queryKey: ['integrations', 'webhooks', id, 'deliveries'],
    queryFn: () => call(i.webhooks[':id'].deliveries.$get({ param: { id: String(id) } })),
    enabled: id !== null,
    refetchInterval: 5000,
  });

export function useTokenActions() {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: ['integrations', 'tokens'] });
  return {
    create: useMutation({ mutationFn: (json: NewToken) => call(i.tokens.$post({ json })), onSuccess: done }),
    revoke: useMutation({ mutationFn: (id: number) => call(i.tokens[':id'].$delete({ param: { id: String(id) } })), onSuccess: done }),
  };
}

export function useWebhookActions() {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: ['integrations', 'webhooks'] });
  const param = (id: number) => ({ id: String(id) });
  return {
    create: useMutation({ mutationFn: (json: WebhookInput) => call(i.webhooks.$post({ json })), onSuccess: done }),
    update: useMutation({ mutationFn: ({ id, ...json }: Partial<WebhookInput> & { id: number }) => call(i.webhooks[':id'].$patch({ param: param(id), json })), onSuccess: done }),
    remove: useMutation({ mutationFn: (id: number) => call(i.webhooks[':id'].$delete({ param: param(id) })), onSuccess: done }),
    rotate: useMutation({ mutationFn: (id: number) => call(i.webhooks[':id'].secret.$post({ param: param(id) })) }),
    test: useMutation({ mutationFn: (id: number) => call(i.webhooks[':id'].test.$post({ param: param(id) })), onSuccess: done }),
  };
}
