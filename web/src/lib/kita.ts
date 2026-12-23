import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { api, call } from '../api';

/** Name of the kita, available without login, too (login page). Sets the page title. */
export function useKitaName() {
  const q = useQuery({ queryKey: ['kita', 'public'], queryFn: () => call(api.kita.public.$get()), staleTime: 5 * 60_000 });
  const name = q.data?.name ?? 'Kita';
  useEffect(() => {
    document.title = name;
  }, [name]);
  return name;
}

/** Logo of the kita (or null); public */
export function useKitaLogo() {
  const q = useQuery({ queryKey: ['kita', 'public'], queryFn: () => call(api.kita.public.$get()), staleTime: 5 * 60_000 });
  return q.data?.logoUrl ?? null;
}

/** Address of the source of the running version; public */
export function useSourceUrl() {
  const q = useQuery({ queryKey: ['kita', 'public'], queryFn: () => call(api.kita.public.$get()), staleTime: 5 * 60_000 });
  return q.data?.sourceUrl ?? null;
}

/** Settings of the kita (readable for everyone signed in) */
export type KitaSettings = Awaited<ReturnType<typeof fetchKitaSettings>>;
const fetchKitaSettings = () => call(api.settings.$get());
export const useKitaSettings = () => useQuery({ queryKey: ['settings'], queryFn: fetchKitaSettings, staleTime: 60_000 });
