import { useMutation, useQuery } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { api, call } from '../../api';
import { ErrorText, Loading } from '../../components/ui';
import { useUser } from '../../lib/auth';
import { Shell } from '../LoginPage';
import type { InferRequestType } from 'hono/client';

type Decision = InferRequestType<typeof api.oauth.decision.$post>['json'];

/**
 * Consent for an app (OAuth): an AI assistant or another program wants access in my name.
 * The name comes from the app itself, so the target address is shown next to it.
 */
export function ConsentPage() {
  const user = useUser();
  const [params] = useState(() => Object.fromEntries(new URLSearchParams(window.location.search)));
  const request = useQuery({
    queryKey: ['oauth', 'request', params],
    queryFn: () => call(api.oauth.request.$get({ query: params })),
    retry: false,
  });
  const [readOnly, setReadOnly] = useState(true);
  const [all, setAll] = useState(true);
  const [scopes, setScopes] = useState<string[]>([]);
  const decide = useMutation({
    mutationFn: (allow: boolean) =>
      call(api.oauth.decision.$post({ json: { params, allow, readOnly, scopes: all ? null : (scopes as NonNullable<Decision['scopes']>) } })),
    onSuccess: (r) => window.location.assign(r.redirectTo),
  });

  if (request.isPending) return <Shell title="Zugriff erlauben" hint={null}><Loading /></Shell>;
  if (!request.data)
    return (
      <Shell title="Zugriff erlauben" hint={null}>
        <ErrorText error={request.error} />
        <a href="/" className="btn-secondary w-full">Zur Kita-App</a>
      </Shell>
    );

  const { client, forceReadOnly, permissions } = request.data;
  const ro = forceReadOnly || readOnly;
  return (
    <Shell title="Zugriff erlauben" hint={null}>
      <div className="space-y-4 text-sm">
        <div className="rounded-lg bg-slate-50 p-3">
          <p className="text-slate-800">
            <strong>„{client.name}“</strong> möchte in deinem Namen auf die Kita-App zugreifen.
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Antworten gehen an <code className="font-medium text-slate-700">{client.redirectHost}</code>. Erlaube das nur, wenn du die Verbindung gerade selbst eingerichtet hast.
          </p>
        </div>
        <p className="text-slate-600">
          Angemeldet als <strong>{user.name}</strong>. Die App sieht höchstens, was du siehst – Daten über Kinder und Familien inbegriffen. Was sie abruft, geht an den Anbieter der App.
        </p>

        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-0.5" checked={ro} disabled={forceReadOnly} onChange={(e) => setReadOnly(e.target.checked)} />
          <span>
            Nur lesen
            <span className="block text-xs text-slate-500">
              {forceReadOnly ? 'Die App fragt nur Lesezugriff an.' : 'Ohne Haken darf die App auch anlegen und ändern, z. B. Krankmeldungen abgeben oder Aufgaben anlegen.'}
            </span>
          </span>
        </label>

        <fieldset className="space-y-1">
          <legend className="label">Rechte</legend>
          <label className="flex items-center gap-2"><input type="radio" checked={all} onChange={() => setAll(true)} /> Alle meine Rechte</label>
          {all && <p className="ml-6 text-xs text-slate-500">Die Anwendung darf dann alles, was du darfst, auch Rechte, die du später dazubekommst.</p>}
          <label className="flex items-center gap-2"><input type="radio" checked={!all} onChange={() => setAll(false)} /> Nur ausgewählte</label>
          {!all && (
            <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg border border-slate-200 p-2">
              {permissions.map((p) => (
                <label key={p.key} className="flex items-start gap-2">
                  <input type="checkbox" className="mt-0.5" checked={scopes.includes(p.key)} onChange={(e) => setScopes(e.target.checked ? [...scopes, p.key] : scopes.filter((s) => s !== p.key))} />
                  {p.label}
                </label>
              ))}
            </div>
          )}
        </fieldset>

        <div className="flex gap-2 pt-1">
          <button className="btn-primary flex-1" disabled={decide.isPending || (!all && !scopes.length)} onClick={() => decide.mutate(true)}>
            <ShieldCheck className="size-4" />
            Erlauben
          </button>
          <button className="btn-secondary flex-1" disabled={decide.isPending} onClick={() => decide.mutate(false)}>
            Ablehnen
          </button>
        </div>
        <p className="text-xs text-slate-500">Trennen kannst du die Verbindung jederzeit unter „Mein Konto“.</p>
        <ErrorText error={decide.error} />
      </div>
    </Shell>
  );
}
