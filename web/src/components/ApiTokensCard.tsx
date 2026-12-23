import { Check, Copy, KeyRound, Link2, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useCatalog, useGrants, useRevokeGrant, useTokenActions, useTokens, type ApiToken, type NewToken } from '../pages/integrations';
import { CardHeader, Empty, ErrorText, Pill } from './ui';
import { fmtDateTime } from '../lib/dates';

const day = (iso: string) => new Date(iso).toLocaleDateString('de-DE', { dateStyle: 'medium' });

export function CopyField({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex gap-2">
      <input className="input font-mono text-xs" readOnly value={value} onFocus={(e) => e.currentTarget.select()} aria-label={label} />
      <button
        type="button"
        className="btn-secondary shrink-0"
        onClick={() => {
          void navigator.clipboard?.writeText(value);
          setCopied(true);
        }}
      >
        {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
        {copied ? 'Kopiert' : 'Kopieren'}
      </button>
    </div>
  );
}

/**
 * Personal access keys for the API and AI assistants (MCP). A key acts as the person, with at most their
 * permissions; the plain text is only visible right after creation.
 */
export function ApiTokensCard() {
  const tokens = useTokens();
  const catalog = useCatalog();
  const { create, revoke } = useTokenActions();
  const [open, setOpen] = useState(false);
  const fresh = create.data;

  return (
    <section className="card" id="zugangsschluessel">
      <CardHeader
        title={<span className="flex items-center gap-2"><KeyRound className="size-4 text-slate-500" />Zugangsschlüssel für Programme und KI-Assistenten</span>}
        description="Damit greifen andere Werkzeuge in deinem Namen auf die Kita-App zu, z. B. ein KI-Assistent (Claude, ChatGPT), eine Automatisierung (n8n, Make) oder eine Tabelle. Ein Schlüssel hat nie mehr Rechte als du."
      >
        {!open && !fresh && (
          <button className="btn-secondary" onClick={() => setOpen(true)}>
            Neuer Schlüssel
          </button>
        )}
      </CardHeader>

      {fresh && (
        <div className="mb-4 space-y-3 notice-warning p-4">
          <p className="text-sm text-slate-800">
            Schlüssel „{fresh.name}“ – <strong>nur jetzt sichtbar</strong>. Wie ein Passwort behandeln: Wer ihn hat, handelt in deinem Namen.
          </p>
          <CopyField value={fresh.token} label="Zugangsschlüssel" />
          {catalog.data && <Setup mcpUrl={catalog.data.mcpUrl} apiUrl={catalog.data.apiUrl} />}
          <button className="btn-ghost" onClick={() => create.reset()}>Fertig</button>
        </div>
      )}

      {open && (
        <NewTokenForm
          permissions={catalog.data?.permissions ?? []}
          pending={create.isPending}
          onCancel={() => setOpen(false)}
          onSubmit={(v) => create.mutate(v, { onSuccess: () => setOpen(false) })}
        />
      )}

      {tokens.data?.length ? (
        <ul className="divide-y divide-slate-100">
          {tokens.data.map((t) => (
            <TokenRow key={t.id} t={t} labels={new Map(catalog.data?.permissions.map((p) => [p.key, p.label]))} onRevoke={() => confirm(`Schlüssel „${t.name}“ widerrufen? Programme, die ihn nutzen, verlieren sofort den Zugang.`) && revoke.mutate(t.id)} />
          ))}
        </ul>
      ) : (
        !open && !fresh && <Empty>Noch keine Schlüssel.</Empty>
      )}
      <ErrorText error={tokens.error ?? create.error ?? revoke.error} />
    </section>
  );
}

function TokenRow({ t, labels, onRevoke }: { t: ApiToken; labels: Map<string, string>; onRevoke: () => void }) {
  const expired = t.expiresAt && t.expiresAt < new Date().toISOString();
  return (
    <li className="flex flex-wrap items-start gap-3 py-3 text-sm">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-slate-900">{t.name}</span>
          <code className="text-xs text-slate-500">{t.prefix}…</code>
          {t.readOnly && <Pill>nur lesen</Pill>}
          {expired && <Pill className="tone-danger">abgelaufen</Pill>}
        </div>
        <div className="mt-0.5 text-xs text-slate-500">
          {t.scopes ? `${t.scopes.length} ${t.scopes.length === 1 ? 'Recht' : 'Rechte'}: ${t.scopes.map((s) => labels.get(s) ?? s).join(', ')}` : 'alle deine Rechte'}
        </div>
        <div className="text-xs text-slate-500">
          angelegt {day(t.createdAt)}
          {t.expiresAt ? ` · gültig bis ${day(t.expiresAt)}` : ' · unbefristet'}
          {t.lastUsedAt ? ` · zuletzt benutzt ${fmtDateTime(t.lastUsedAt)}` : ' · noch nicht benutzt'}
        </div>
      </div>
      <button className="btn-ghost text-slate-500 hover:text-danger" onClick={onRevoke}>
        <Trash2 className="size-4" />
        Widerrufen
      </button>
    </li>
  );
}

export function NewTokenForm({
  permissions,
  pending,
  onSubmit,
  onCancel,
  selectionOnly = false,
}: {
  permissions: { key: string; label: string }[];
  pending: boolean;
  onSubmit: (v: NewToken) => void;
  onCancel: () => void;
  /** kita key: always pick the permissions one by one (no "all my permissions") */
  selectionOnly?: boolean;
}) {
  const [name, setName] = useState('');
  const [all, setAll] = useState(!selectionOnly);
  const [scopes, setScopes] = useState<string[]>([]);
  const [readOnly, setReadOnly] = useState(true);
  const [expires, setExpires] = useState('365');
  return (
    <form
      className="mb-4 space-y-4 rounded-lg border border-slate-200 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({ name, scopes: all ? null : (scopes as NonNullable<NewToken['scopes']>), readOnly, expiresInDays: expires ? Number(expires) : null });
      }}
    >
      <div>
        <label className="label" htmlFor="token-name">Wofür?</label>
        <input id="token-name" className="input" required maxLength={80} placeholder="z. B. Claude, n8n Krankmeldungen, Excel" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <fieldset>
        <legend className="label">Rechte</legend>
        {!selectionOnly && <>
        <label className="flex items-center gap-2 text-sm">
          <input type="radio" checked={all} onChange={() => setAll(true)} /> Alle meine Rechte
        </label>
        {all && (
          <p className="mb-1 ml-6 text-xs text-slate-500">
            Der Schlüssel darf dann alles, was du darfst, auch Rechte, die du später dazubekommst. Wer ihn hat, handelt in deinem Namen.
          </p>
        )}
        <label className="flex items-center gap-2 text-sm">
          <input type="radio" checked={!all} onChange={() => setAll(false)} /> Nur ausgewählte (empfohlen für Automatisierungen)
        </label>
        </>}
        {!all && (
          <div className="mt-2 grid gap-1 sm:grid-cols-2">
            {permissions.map((p) => (
              <label key={p.key} className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={scopes.includes(p.key)}
                  onChange={(e) => setScopes(e.target.checked ? [...scopes, p.key] : scopes.filter((s) => s !== p.key))}
                />
                {p.label}
              </label>
            ))}
          </div>
        )}
      </fieldset>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-0.5" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} />
        <span>
          Nur lesen
          <span className="block text-xs text-slate-500">Der Schlüssel kann nichts anlegen, ändern oder melden. Gut für Fragen an einen KI-Assistenten.</span>
        </span>
      </label>
      <div>
        <label className="label" htmlFor="token-expires">Gültig</label>
        <select id="token-expires" className="input w-auto" value={expires} onChange={(e) => setExpires(e.target.value)}>
          <option value="30">30 Tage</option>
          <option value="90">90 Tage</option>
          <option value="365">1 Jahr</option>
          <option value="">unbefristet</option>
        </select>
      </div>
      <div className="flex gap-2">
        <button className="btn-primary" disabled={pending || (!all && !scopes.length)}>Schlüssel erzeugen</button>
        <button type="button" className="btn-ghost" onClick={onCancel}>Abbrechen</button>
      </div>
    </form>
  );
}

/** Short instructions right after creation */
function Setup({ mcpUrl, apiUrl }: { mcpUrl: string; apiUrl: string }) {
  return (
    <details className="text-sm text-slate-700">
      <summary className="cursor-pointer font-medium">So richtest du ihn ein</summary>
      <div className="mt-2 space-y-3">
        <div>
          <div className="font-medium">KI-Assistent (MCP)</div>
          <p className="text-xs text-slate-600">Als MCP-Server mit dieser Adresse eintragen; als Kopfzeile <code>Authorization: Bearer &lt;Schlüssel&gt;</code>.</p>
          <CopyField value={mcpUrl} label="MCP-Adresse" />
        </div>
        <div>
          <div className="font-medium">Programme und Automatisierungen (REST)</div>
          <p className="text-xs text-slate-600">
            Basisadresse mit derselben Kopfzeile. Beschreibung aller Aufrufe: <a className="underline" href="/api/v1/openapi.json" target="_blank" rel="noreferrer">OpenAPI</a>.
          </p>
          <CopyField value={apiUrl} label="API-Adresse" />
        </div>
      </div>
    </details>
  );
}

/** Connected apps (via OAuth, e.g. Claude or ChatGPT as a connector) */
export function ConnectedAppsCard() {
  const grants = useGrants();
  const revoke = useRevokeGrant();
  if (!grants.data?.length) return null;
  return (
    <section className="card">
      <CardHeader
        title={<span className="flex items-center gap-2"><Link2 className="size-4 text-slate-500" />Verbundene Apps</span>}
        description="Apps, denen du über „Zugriff erlauben“ Zugang gegeben hast. Sie handeln in deinem Namen, höchstens mit deinen Rechten."
      />
      <ul className="divide-y divide-slate-100">
        {grants.data.map((g) => (
          <li key={g.id} className="flex flex-wrap items-start gap-3 py-3 text-sm">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-slate-900">{g.app}</span>
                {g.appHost && <code className="text-xs text-slate-500">{g.appHost}</code>}
                {g.readOnly && <Pill>nur lesen</Pill>}
              </div>
              <div className="text-xs text-slate-500">
                {g.scopes ? `${g.scopes.length} ${g.scopes.length === 1 ? 'Recht' : 'Rechte'}` : 'alle deine Rechte'} · verbunden {day(g.createdAt)}
                {g.lastUsedAt ? ` · zuletzt benutzt ${fmtDateTime(g.lastUsedAt)}` : ''}
              </div>
            </div>
            <button className="btn-ghost text-slate-500 hover:text-danger" onClick={() => confirm(`Verbindung zu „${g.app}“ trennen?`) && revoke.mutate(g.id)}>
              <Trash2 className="size-4" />
              Trennen
            </button>
          </li>
        ))}
      </ul>
      <ErrorText error={grants.error ?? revoke.error} />
    </section>
  );
}
