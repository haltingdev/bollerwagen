/** Roles with their names from the database (built-in and own ones; they can be renamed). */
import { useQuery } from '@tanstack/react-query';
import { api, call } from '../api';

export const useRoles = () => useQuery({ queryKey: ['roles'], queryFn: () => call(api.roles.$get()), staleTime: 5 * 60_000 });

/** Name of a role; the key itself while the list loads and for unknown keys */
export function useRoleLabel() {
  const roles = useRoles();
  const labels = new Map((roles.data ?? []).map((r) => [r.key, r.label]));
  return (key: string) => labels.get(key) ?? key;
}
