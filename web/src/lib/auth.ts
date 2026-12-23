import { useQuery } from '@tanstack/react-query';
import { api, ApiError, call, type Me } from '../api';

export function useMe() {
  return useQuery({
    queryKey: ['me'],
    queryFn: async (): Promise<Me | null> => {
      try {
        return await call(api.auth.me.$get());
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    staleTime: 60_000,
  });
}

/** Signed-in user; use only inside the signed-in part. */
export function useUser(): Me {
  const { data } = useMe();
  if (!data) throw new Error('useUser outside the signed-in part');
  return data;
}

export type { Permission } from '@bollerwagen/shared/permissions';
import type { Permission } from '@bollerwagen/shared/permissions';

/** Does the user have at least one of the permissions? They come from the server (roles + settings). */
export const can = (user: Me, ...perms: Permission[]) => perms.some((p) => (user.permissions as string[]).includes(p));
