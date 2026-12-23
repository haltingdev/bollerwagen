/**
 * Links by number in wiki pages: `[[wiki:5]]` to a page (stays right when the page is renamed), `[[aufgabe:12]]`,
 * `[[termin:3]]` and `[[dokument:7]]` to records, each also as `[[aufgabe:12|own text]]`. The kinds are those of the
 * search. Titles of records come from the server for the person who reads: a page never shows more of a task than the
 * task itself would (ADR 32).
 */
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { api, call } from '../../api';

export const RECORD_LABELS: Record<string, string> = { aufgabe: 'Aufgabe', termin: 'Termin', dokument: 'Dokument' };

export interface LinkRecord {
  title: string;
  link: string;
}

/** Kind and number, if the target of a link is one of these */
export function reference(target: string): { kind: string; id: number } | null {
  const m = /^(wiki|aufgabe|termin|dokument):(\d{1,15})$/.exec(target.trim());
  return m ? { kind: m[1]!, id: Number(m[2]) } : null;
}

/** `aufgabe:12`, without additions such as leading zeros */
export const refKey = (r: { kind: string; id: number }) => `${r.kind}:${r.id}`;

export async function fetchRecords(links: string[]): Promise<Map<string, LinkRecord>> {
  const found = await call(api.wiki['link-labels'].$post({ json: { links } }));
  return new Map(found.map((r) => [r.target, r]));
}

/** The records a text links to; undefined while loading */
export function useRecords(body: string): Map<string, LinkRecord> | undefined {
  const links = useMemo(() => {
    const all = [...body.matchAll(/\[\[([a-z]+:\d+)(?=[\]|\\])/g)].map((m) => reference(m[1]!)).filter((r) => r && r.kind !== 'wiki');
    return [...new Set(all.map((r) => refKey(r!)))].sort().slice(0, 500);
  }, [body]);
  const query = useQuery({ queryKey: ['wiki', 'records', links], queryFn: () => fetchRecords(links), enabled: links.length > 0 });
  return query.data;
}
