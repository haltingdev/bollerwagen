/**
 * Areas and permissions (settings.manage): turn areas on and off, matrix role × permission.
 * Turning off hides and deletes nothing. Locked fields are safeguards (the board keeps user management and settings).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Lock, RotateCcw } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { api, call } from '../api';
import { ErrorText, Loading, PageHeader, RequirePermission } from '../components/ui';
import { useOnboarding, useOnboardingActions } from '../lib/onboarding';
import { InfoHint } from '../components/help';

export function PermissionsPage() {
  return (
    <RequirePermission perm="settings.manage">
      <Permissions />
    </RequirePermission>
  );
}

type Data = Awaited<ReturnType<typeof fetchData>>;
const fetchData = () => call(api.settings.permissions.$get());

function Permissions() {
  const q = useQuery({ queryKey: ['settings', 'permissions'], queryFn: fetchData });
  // getting-started checklist: whoever saw this page has reviewed the areas
  const onboarding = useOnboarding();
  const { updateChecklist } = useOnboardingActions();
  const checklist = onboarding.data?.checklist;
  const reviewed = !checklist || checklist.completedAt || checklist.steps.find((s) => s.key === 'modules')?.done;
  useEffect(() => {
    if (!reviewed && q.data) updateChecklist.mutate({ modulesReviewed: true });
  }, [reviewed, q.data]);
  return (
    <>
      <PageHeader
        title="Bereiche & Rechte"
        description="Welche Bereiche die Kita nutzt und welche Rolle was darf. Änderungen gelten sofort für alle und stehen im Protokoll."
      />
      {q.data ? (
        <div className="space-y-10">
          <Modules data={q.data} />
          <Matrix key={JSON.stringify(q.data.matrix)} data={q.data} />
        </div>
      ) : q.isPending ? (
        <Loading />
      ) : (
        <ErrorText error={q.error} />
      )}
    </>
  );
}

/** After changes: reload own permissions (menu) and all dependent data */
function useRefresh() {
  const qc = useQueryClient();
  return () => void qc.invalidateQueries();
}

function Modules({ data }: { data: Data }) {
  const refresh = useRefresh();
  const save = useMutation({ mutationFn: (off: string[]) => call(api.settings.modules.$put({ json: { off } })), onSuccess: refresh });
  const off = data.modules.filter((m) => !m.on).map((m) => m.key);
  return (
    <section>
      <h2 className="mb-1 text-lg font-semibold text-slate-900">Bereiche</h2>
      <p className="mb-4 text-sm text-slate-500">
        Ausgeschaltete Bereiche verschwinden aus Menü, Kalender, Suche und Erinnerungen. Die Daten bleiben erhalten und sind beim Einschalten wieder da; Löschfristen laufen weiter.
        Personen, Gruppen, Kinder und Familien gehören immer dazu.
      </p>
      <ul className="card grid gap-x-8 sm:grid-cols-2">
        {data.modules.map((m) => (
          <li key={m.key} className="border-b border-slate-100 py-3.5 last:border-b-0 sm:[&:nth-last-child(2):nth-child(odd)]:border-b-0">
            <label className="flex cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                role="switch"
                aria-label={m.label}
                className="mt-1 size-4 accent-brand-600"
                checked={m.on}
                disabled={save.isPending}
                onChange={(e) => save.mutate(e.target.checked ? off.filter((k) => k !== m.key) : [...off, m.key])}
              />
              <span className="min-w-0">
                <span className={`block text-sm font-medium ${m.on ? 'text-slate-900' : 'text-slate-500'}`}>{m.label}</span>
                <span className="block text-xs text-slate-500">{m.description}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      <ErrorText error={save.error} />
    </section>
  );
}

function Matrix({ data }: { data: Data }) {
  const refresh = useRefresh();
  const [matrix, setMatrix] = useState<Record<string, string[]>>(data.matrix);
  const save = useMutation({ mutationFn: (m: Record<string, string[]>) => call(api.settings.permissions.$put({ json: { matrix: m as never } })), onSuccess: refresh });
  const reset = useMutation({ mutationFn: () => call(api.settings.permissions.$delete()), onSuccess: refresh });
  useEffect(() => setMatrix(data.matrix), [data.matrix]);

  const dirty = JSON.stringify(matrix) !== JSON.stringify(data.matrix);
  const offModules = new Set(data.modules.filter((m) => !m.on).map((m) => m.key));
  const moduleLabel = new Map(data.modules.map((m) => [m.key, m.label]));
  const groups = useMemo(() => {
    const out: { key: string | null; label: string; perms: Data['permissions'] }[] = [];
    for (const p of data.permissions) {
      let g = out.find((x) => x.key === p.module);
      if (!g) out.push((g = { key: p.module, label: p.module ? (moduleLabel.get(p.module) ?? p.module) : 'Grundlagen', perms: [] }));
      g.perms.push(p);
    }
    return out;
  }, [data.permissions]); // eslint-disable-line react-hooks/exhaustive-deps

  const has = (role: string, perm: string) => matrix[role]?.includes(perm) ?? false;
  const locked = (role: string, perm: string) => (data.locked[role] ?? []).includes(perm as never);
  const toggle = (role: string, perm: string) =>
    setMatrix((m) => ({ ...m, [role]: has(role, perm) ? m[role]!.filter((x) => x !== perm) : [...(m[role] ?? []), perm] }));
  const isDefault = (role: string, perm: string) => (data.defaults[role] ?? []).includes(perm as never) === has(role, perm);

  return (
    <section>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="mb-1 flex items-center gap-1 text-lg font-semibold text-slate-900">
            Rechte
            <InfoHint label="Rechte-Tabelle">
              Die Tabelle legt fest, was jede Rolle in der App sehen und tun darf: Jede Zeile ist ein Recht, jede Spalte eine Rolle. Gelb umrandete Felder weichen vom Standard ab; Felder mit Schloss lassen sich nicht abwählen, damit der Vorstand Nutzer, Einstellungen und Datenexport immer behält.
            </InfoHint>
          </h2>
          <p className="max-w-2xl text-sm text-slate-500">
            Wer eine Rolle hat, bekommt alle angehakten Rechte; mehrere Rollen addieren sich. Was nur Beteiligte betrifft – eigener Urlaub, eigene Kinder,
            Mitarbeitergespräche – regelt die App unabhängig davon.
          </p>
        </div>
        {data.customized && (
          <button className="btn-ghost" disabled={reset.isPending} onClick={() => confirm('Alle Rechte auf die Standardregeln zurücksetzen?') && reset.mutate()}>
            <RotateCcw className="size-4" />
            Auf Standard zurücksetzen
          </button>
        )}
      </div>

      <div className="card overflow-x-auto p-0">
        <table className="w-full min-w-[56rem] text-sm">
          <thead className="sticky top-0 bg-white">
            <tr className="border-b border-slate-200">
              <th className="px-5 py-3 text-left text-xs font-medium text-slate-500">Recht</th>
              {data.roles.map((r) => (
                <th key={r.key} className="px-2 py-3 text-center text-xs font-medium text-slate-500">{r.label}</th>
              ))}
            </tr>
          </thead>
          {groups.map((g) => {
            const off = g.key !== null && offModules.has(g.key as never);
            return (
              <tbody key={g.key ?? 'kern'} className={off ? 'opacity-50' : ''}>
                <tr>
                  <th colSpan={data.roles.length + 1} className="bg-slate-50 px-5 py-2 text-left text-xs font-semibold text-slate-700">
                    {g.label}
                    {off && <span className="ml-2 font-normal text-slate-500">ausgeschaltet</span>}
                  </th>
                </tr>
                {g.perms.map((p) => (
                  <tr key={p.key} className="border-b border-slate-100 last:border-b-0">
                    <td className="px-5 py-2.5 text-slate-800">{p.label}</td>
                    {data.roles.map((r) => (
                      <td key={r.key} className="px-2 py-2.5 text-center">
                        {locked(r.key, p.key) ? (
                          <Lock className="mx-auto size-3.5 text-slate-400" aria-label={`${r.label}: immer (Schutzregel)`} />
                        ) : (
                          <input
                            type="checkbox"
                            className={`size-4 accent-brand-600 ${isDefault(r.key, p.key) ? '' : 'ring-2 ring-warning-line ring-offset-1'}`}
                            checked={has(r.key, p.key)}
                            onChange={() => toggle(r.key, p.key)}
                            aria-label={`${r.label}: ${p.label}`}
                            title={isDefault(r.key, p.key) ? undefined : 'abweichend vom Standard'}
                          />
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            );
          })}
        </table>
      </div>
      <p className="mt-2 text-xs text-slate-500">
        <Lock className="mr-1 inline size-3" />
        Schutzregel: Der Vorstand behält immer Nutzerverwaltung, Einstellungen und den Datenexport. Gelb umrandet: abweichend vom Standard.
      </p>

      <div className="sticky bottom-4 mt-4 flex flex-wrap items-center gap-3">
        <button className="btn-primary" disabled={!dirty || save.isPending} onClick={() => save.mutate(matrix)}>
          {save.isPending ? 'Speichert …' : 'Rechte speichern'}
        </button>
        {dirty && (
          <button className="btn-ghost" onClick={() => setMatrix(data.matrix)}>
            Änderungen verwerfen
          </button>
        )}
      </div>
      <ErrorText error={save.error ?? reset.error} />
    </section>
  );
}

/** Areas on/off for the setup wizard (loads by itself) */
export function ModulesSection() {
  const q = useQuery({ queryKey: ['settings', 'permissions'], queryFn: fetchData });
  if (q.isPending) return <Loading />;
  if (!q.data) return <ErrorText error={q.error} />;
  return <Modules data={q.data} />;
}
