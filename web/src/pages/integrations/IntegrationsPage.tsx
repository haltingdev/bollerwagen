import { Building2, Plug, RefreshCw, Send, Trash2, Webhook as WebhookIcon } from 'lucide-react';
import { useState } from 'react';
import { CardHeader, Empty, ErrorText, Loading, PageHeader, Pill, RequirePermission } from '../../components/ui';
import { CopyField, NewTokenForm } from '../../components/ApiTokensCard';
import { can, useUser } from '../../lib/auth';
import { useKitaKeyActions, useKitaKeys, useAllGrants, useRevokeGrant, useAllTokens, useCatalog, useDeliveries, useTokenActions, useWebhookActions, useWebhooks, type Webhook } from './queries';
import { fmtDateTime } from '../../lib/dates';


export function IntegrationsPage() {
  return (
    <RequirePermission perm={['settings.manage', 'users.manage']}>
      <Integrations />
    </RequirePermission>
  );
}

function Integrations() {
  const user = useUser();
  const catalog = useCatalog();
  return (
    <>
      <PageHeader
        title="Schnittstellen"
        description="Die Kita-App mit anderen Werkzeugen verbinden: Webhooks melden Ereignisse an Automatisierungen, Zugangsschlüssel erlauben Programmen und KI-Assistenten den Zugriff."
      />
      <div className="space-y-4">
        {catalog.data && (
          <section className="card">
            <CardHeader title={<span className="flex items-center gap-2"><Plug className="size-4 text-slate-500" />Adressen</span>} description="In claude.ai, ChatGPT und anderen KI-Assistenten die MCP-Adresse als Konnektor eintragen – die Person meldet sich an und erlaubt den Zugriff. Für Programme legt jede Person unter „Mein Konto“ Zugangsschlüssel an, mit höchstens ihren eigenen Rechten." />
            <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[10rem_1fr]">
              <dt className="text-slate-500">REST-API</dt>
              <dd><code>{catalog.data.apiUrl}</code> · <a className="underline" href="/api/v1/openapi.json" target="_blank" rel="noreferrer">OpenAPI</a></dd>
              <dt className="text-slate-500">MCP (KI-Assistenten)</dt>
              <dd><code>{catalog.data.mcpUrl}</code></dd>
            </dl>
          </section>
        )}
        {can(user, 'settings.manage') && <KitaKeys permissions={catalog.data?.kitaKeyPermissions ?? []} />}
        {can(user, 'settings.manage') && <Webhooks events={catalog.data?.events ?? []} />}
        {can(user, 'users.manage') && <AllTokens />}
        {can(user, 'users.manage') && <AllGrants />}
      </div>
    </>
  );
}

// --- Webhooks ---

function Webhooks({ events }: { events: { key: string; label: string }[] }) {
  const hooks = useWebhooks();
  const actions = useWebhookActions();
  const [adding, setAdding] = useState(false);
  const [secret, setSecret] = useState<{ name: string; secret: string } | null>(null);
  const [open, setOpen] = useState<number | null>(null);

  return (
    <section className="card">
      <CardHeader
        title={<span className="flex items-center gap-2"><WebhookIcon className="size-4 text-slate-500" />Webhooks</span>}
        description="Bei Ereignissen schickt die Kita-App eine Nachricht an eine Adresse: signiert an Automatisierungen wie n8n, Make oder Zapier (nur IDs und Daten, keine Namen) oder als kurze lesbare Nachricht in einen Slack-Kanal."
      >
        {!adding && <button className="btn-secondary" onClick={() => setAdding(true)}>Neuer Webhook</button>}
      </CardHeader>

      {secret && (
        <div className="mb-4 space-y-2 notice-warning p-4 text-sm">
          <p>
            Geheimnis für „{secret.name}“ – <strong>nur jetzt sichtbar</strong>. Damit prüft der Empfänger die Kopfzeile <code>X-Kita-Signature</code>.
          </p>
          <input className="input font-mono text-xs" readOnly value={secret.secret} onFocus={(e) => e.currentTarget.select()} aria-label="Geheimnis" />
          <button className="btn-ghost" onClick={() => setSecret(null)}>Fertig</button>
        </div>
      )}

      {adding && (
        <WebhookForm
          events={events}
          pending={actions.create.isPending}
          onCancel={() => setAdding(false)}
          onSubmit={(v) =>
            actions.create.mutate(v, {
              onSuccess: (h) => {
                setAdding(false);
                // Slack checks no signature; the secret would only confuse
                if (h.format !== 'slack') setSecret({ name: h.name, secret: h.secret });
              },
            })
          }
        />
      )}

      {hooks.isPending ? (
        <Loading />
      ) : hooks.data?.length ? (
        <ul className="divide-y divide-slate-100">
          {hooks.data.map((h) => (
            <li key={h.id} className="py-3 text-sm">
              <div className="flex flex-wrap items-start gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-slate-900">{h.name}</span>
                    {h.format === 'slack' && <Pill>Slack</Pill>}
                    {!h.active && <Pill>aus</Pill>}
                    <LastDelivery h={h} />
                  </div>
                  <div className="truncate font-mono text-xs text-slate-500">{h.url}</div>
                  <div className="text-xs text-slate-500">{h.events.includes('*') ? 'alle Ereignisse' : h.events.join(', ')}</div>
                </div>
                <div className="flex flex-wrap gap-1">
                  <button className="btn-ghost" onClick={() => actions.test.mutate(h.id, { onSuccess: () => setOpen(h.id) })} title="Testereignis senden">
                    <Send className="size-4" />
                    Testen
                  </button>
                  <button className="btn-ghost" onClick={() => setOpen(open === h.id ? null : h.id)}>Verlauf</button>
                  <button className="btn-ghost" onClick={() => actions.update.mutate({ id: h.id, active: !h.active })}>{h.active ? 'Ausschalten' : 'Einschalten'}</button>
                  {h.format !== 'slack' && (
                    <button
                      className="btn-ghost"
                      title="Neues Geheimnis erzeugen"
                      onClick={() => confirm('Neues Geheimnis erzeugen? Der Empfänger muss danach das neue Geheimnis verwenden.') && actions.rotate.mutate(h.id, { onSuccess: (r) => setSecret({ name: h.name, secret: r.secret }) })}
                    >
                      <RefreshCw className="size-4" />
                    </button>
                  )}
                  <button className="btn-ghost text-slate-500 hover:text-danger" title="Löschen" onClick={() => confirm(`Webhook „${h.name}“ löschen?`) && actions.remove.mutate(h.id)}>
                    <Trash2 className="size-4" />
                  </button>
                </div>
              </div>
              {open === h.id && <Deliveries id={h.id} />}
            </li>
          ))}
        </ul>
      ) : (
        !adding && <Empty>Noch keine Webhooks.</Empty>
      )}
      <ErrorText error={hooks.error ?? actions.create.error ?? actions.update.error ?? actions.remove.error ?? actions.test.error ?? actions.rotate.error} />
    </section>
  );
}

function LastDelivery({ h }: { h: Webhook }) {
  const d = h.lastDelivery;
  if (!d) return null;
  if (d.deliveredAt) return <Pill className="tone-success">zugestellt {fmtDateTime(d.deliveredAt)}</Pill>;
  if (d.failedAt) return <Pill className="tone-danger">fehlgeschlagen</Pill>;
  return <Pill className="tone-warning">{d.attempts ? `wird wiederholt (${d.lastError ?? 'Fehler'})` : 'unterwegs'}</Pill>;
}

function Deliveries({ id }: { id: number }) {
  const list = useDeliveries(id);
  if (list.isPending) return <Loading />;
  if (!list.data?.length) return <p className="mt-2 text-xs text-slate-500">Noch keine Zustellungen.</p>;
  return (
    <table className="mt-2 w-full text-xs">
      <thead className="text-left text-slate-500">
        <tr>
          <th className="py-1 font-medium">Zeit</th>
          <th className="py-1 font-medium">Ereignis</th>
          <th className="py-1 font-medium">Status</th>
          <th className="py-1 font-medium">Versuche</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100">
        {list.data.map((d) => (
          <tr key={d.id}>
            <td className="py-1 tabular-nums">{fmtDateTime(d.createdAt)}</td>
            <td className="py-1 font-mono">{d.eventType}</td>
            <td className="py-1">
              {d.deliveredAt ? `✓ ${d.lastStatus}` : d.failedAt ? `✗ ${d.lastError ?? ''}` : d.attempts ? `${d.lastError ?? ''} · nächster Versuch ${d.nextAttemptAt ? fmtDateTime(d.nextAttemptAt) : ''}` : 'wartet'}
            </td>
            <td className="py-1 tabular-nums">{d.attempts}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function WebhookForm({
  events,
  pending,
  onSubmit,
  onCancel,
}: {
  events: { key: string; label: string }[];
  pending: boolean;
  onSubmit: (v: { name: string; url: string; events: string[]; format: 'standard' | 'slack'; active: boolean }) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [format, setFormat] = useState<'standard' | 'slack'>('standard');
  const [all, setAll] = useState(false);
  const slack = format === 'slack';
  const [chosen, setChosen] = useState<string[]>([]);
  return (
    <form
      className="mb-4 space-y-4 rounded-lg border border-slate-200 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({ name, url, events: all ? ['*'] : chosen, format, active: true });
      }}
    >
      <fieldset>
        <legend className="label">Format</legend>
        <label className="flex items-start gap-2 text-sm">
          <input type="radio" className="mt-0.5" name="wh-format" checked={!slack} onChange={() => setFormat('standard')} />
          <span>
            Standard (signiert)
            <span className="block text-xs text-slate-500">Für n8n, Make, Zapier oder eigene Skripte: IDs und Daten als JSON, mit Signatur.</span>
          </span>
        </label>
        <label className="mt-1 flex items-start gap-2 text-sm">
          <input type="radio" className="mt-0.5" name="wh-format" checked={slack} onChange={() => setFormat('slack')} />
          <span>
            Slack
            <span className="block text-xs text-slate-500">
              Kurze Nachricht mit Titel, Datum und Link in die App. Adresse eines Incoming Webhooks (<code>…/services/…</code>, ein Kanal) oder eines Workflow-Builder-Triggers (<code>…/triggers/…</code>). Namen von Kindern und Familien stehen nie darin; eine Meldung erscheint nur als „Neue Meldung · Gruppe …“.
            </span>
          </span>
        </label>
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="wh-name">Name</label>
          <input id="wh-name" className="input" required maxLength={80} placeholder={slack ? 'z. B. Slack #team' : 'z. B. n8n Krankmeldungen'} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="wh-url">Adresse (https)</label>
          <input id="wh-url" className="input font-mono text-xs" required type="url" placeholder={slack ? 'https://hooks.slack.com/services/…' : 'https://…'} pattern={slack ? 'https://hooks\\.slack\\.com/(services|triggers)/.+' : undefined} title={slack ? 'Adresse von hooks.slack.com (…/services/… oder …/triggers/…)' : undefined} value={url} onChange={(e) => setUrl(e.target.value)} />
        </div>
      </div>
      <fieldset>
        <legend className="label">Ereignisse</legend>
        <label className="mb-1 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Alle, auch künftige
        </label>
        {!all && (
          <div className="grid gap-1 sm:grid-cols-2">
            {events.map((ev) => (
              <label key={ev.key} className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-0.5" checked={chosen.includes(ev.key)} onChange={(e) => setChosen(e.target.checked ? [...chosen, ev.key] : chosen.filter((x) => x !== ev.key))} />
                <span>
                  {ev.label}
                  <span className="block font-mono text-xs text-slate-500">{ev.key}</span>
                </span>
              </label>
            ))}
          </div>
        )}
      </fieldset>
      <div className="flex gap-2">
        <button className="btn-primary" disabled={pending || (!all && !chosen.length)}>Anlegen</button>
        <button type="button" className="btn-ghost" onClick={onCancel}>Abbrechen</button>
      </div>
    </form>
  );
}

// --- All access keys ---

function AllTokens() {
  const tokens = useAllTokens();
  const { revoke } = useTokenActions();
  return (
    <section className="card">
      <CardHeader
        title="Zugangsschlüssel aller Personen"
        description="Überblick für den Vorstand, z. B. bei einem Wechsel im Vorstand. Ein Schlüssel endet auch, wenn das Konto der Person deaktiviert wird."
      />
      {tokens.isPending ? (
        <Loading />
      ) : tokens.data?.length ? (
        <ul className="divide-y divide-slate-100">
          {tokens.data.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
              <span className="min-w-0 flex-1">
                <span className="font-medium text-slate-900">{t.owner}</span> · {t.name} <code className="text-xs text-slate-500">{t.prefix}…</code>
                {t.readOnly && <Pill className="tone-neutral ml-2">nur lesen</Pill>}
                <span className="block text-xs text-slate-500">
                  {t.scopes ? `${t.scopes.length} Rechte` : 'alle Rechte der Person'}
                  {t.lastUsedAt ? ` · zuletzt benutzt ${fmtDateTime(t.lastUsedAt)}` : ' · noch nicht benutzt'}
                  {t.expiresAt ? ` · bis ${new Date(t.expiresAt).toLocaleDateString('de-DE')}` : ' · unbefristet'}
                </span>
              </span>
              <button className="btn-ghost text-slate-500 hover:text-danger" onClick={() => confirm(`Schlüssel „${t.name}“ von ${t.owner} widerrufen?`) && revoke.mutate(t.id)}>
                <Trash2 className="size-4" />
                Widerrufen
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <Empty>Keine aktiven Schlüssel.</Empty>
      )}
      <ErrorText error={tokens.error ?? revoke.error} />
    </section>
  );
}

// --- All connected apps ---

function AllGrants() {
  const grants = useAllGrants();
  const revoke = useRevokeGrant();
  if (!grants.data?.length) return null;
  return (
    <section className="card">
      <CardHeader title="Verbundene Apps aller Personen" description="Per „Zugriff erlauben“ verbundene KI-Assistenten und Programme. Trennen beendet den Zugang sofort." />
      <ul className="divide-y divide-slate-100">
        {grants.data.map((g) => (
          <li key={g.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
            <span className="min-w-0 flex-1">
              <span className="font-medium text-slate-900">{g.owner}</span> · {g.app} {g.appHost && <code className="text-xs text-slate-500">{g.appHost}</code>}
              {g.readOnly && <Pill className="tone-neutral ml-2">nur lesen</Pill>}
              <span className="block text-xs text-slate-500">
                {g.scopes ? `${g.scopes.length} Rechte` : 'alle Rechte der Person'}
                {g.lastUsedAt ? ` · zuletzt benutzt ${fmtDateTime(g.lastUsedAt)}` : ''}
              </span>
            </span>
            <button className="btn-ghost text-slate-500 hover:text-danger" onClick={() => confirm(`Verbindung „${g.app}“ von ${g.owner} trennen?`) && revoke.mutate(g.id)}>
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

// --- Keys of the kita ---

function KitaKeys({ permissions }: { permissions: { key: string; label: string }[] }) {
  const keys = useKitaKeys();
  const { create, revoke } = useKitaKeyActions();
  const [open, setOpen] = useState(false);
  const fresh = create.data;
  const labels = new Map(permissions.map((p) => [p.key, p.label]));
  return (
    <section className="card">
      <CardHeader
        title={<span className="flex items-center gap-2"><Building2 className="size-4 text-slate-500" />Kita-Schlüssel</span>}
        description="Für Automatisierungen, die der Kita gehören statt einer Person (z. B. „Krankmeldung → Küche“). Ein Kita-Schlüssel läuft über ein eigenes Dienstkonto: Er übersteht den Wechsel im Vorstand, erscheint im Protokoll als „Integration: …“ und hat genau die gewählten Rechte – nie Nutzer- oder Rechteverwaltung. Er sieht nur Inhalte für alle sowie das, was seine Rechte freigeben."
      >
        {!open && !fresh && <button className="btn-secondary" onClick={() => setOpen(true)}>Neuer Kita-Schlüssel</button>}
      </CardHeader>
      {fresh && (
        <div className="mb-4 space-y-3 notice-warning p-4 text-sm">
          <p>
            Kita-Schlüssel „{fresh.name}“ – <strong>nur jetzt sichtbar</strong>. Wie ein Passwort behandeln.
          </p>
          <CopyField value={fresh.token} label="Kita-Schlüssel" />
          <button className="btn-ghost" onClick={() => create.reset()}>Fertig</button>
        </div>
      )}
      {open && (
        <NewTokenForm
          selectionOnly
          permissions={permissions}
          pending={create.isPending}
          onCancel={() => setOpen(false)}
          onSubmit={(v) => create.mutate({ ...v, scopes: v.scopes ?? [] }, { onSuccess: () => setOpen(false) })}
        />
      )}
      {keys.isPending ? (
        <Loading />
      ) : keys.data?.length ? (
        <ul className="divide-y divide-slate-100">
          {keys.data.map((k) => (
            <li key={k.id} className="flex flex-wrap items-start gap-3 py-3 text-sm">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-slate-900">{k.name}</span>
                  <code className="text-xs text-slate-500">{k.prefix}…</code>
                  {k.readOnly && <Pill>nur lesen</Pill>}
                </div>
                <div className="text-xs text-slate-500">{(k.scopes ?? []).map((s) => labels.get(s) ?? s).join(', ')}</div>
                <div className="text-xs text-slate-500">
                  {k.expiresAt ? `gültig bis ${new Date(k.expiresAt).toLocaleDateString('de-DE')}` : 'unbefristet'}
                  {k.lastUsedAt ? ` · zuletzt benutzt ${fmtDateTime(k.lastUsedAt)}` : ' · noch nicht benutzt'}
                </div>
              </div>
              <button className="btn-ghost text-slate-500 hover:text-danger" onClick={() => confirm(`Kita-Schlüssel „${k.name}“ widerrufen? Die Automatisierung verliert sofort den Zugang.`) && revoke.mutate(k.id)}>
                <Trash2 className="size-4" />
                Widerrufen
              </button>
            </li>
          ))}
        </ul>
      ) : (
        !open && !fresh && <Empty>Noch keine Kita-Schlüssel.</Empty>
      )}
      <ErrorText error={keys.error ?? create.error ?? revoke.error} />
    </section>
  );
}
