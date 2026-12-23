import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Check, MessageSquareWarning, Phone, ShieldAlert, X } from 'lucide-react';
import { useState } from 'react';
import { api, call, type ChildDetail } from '../../api';
import { CardHeader, ErrorText } from '../../components/ui';
import { can, useUser } from '../../lib/auth';
import { fmtDate } from '../../lib/dates';

/** Consents (read-only, maintained by the guardians); `gesundheit` only with health.view */
export function ConsentsCard({ child }: { child: ChildDetail }) {
  const me = useUser();
  const listed = can(me, 'health.view') ? child.consents : child.consents.filter((c) => c.kind !== 'gesundheit');
  return (
    <section className="card">
      <CardHeader title="Einverständniserklärungen" description="Erklärt von den Erziehungsberechtigten unter „Meine Kinder“." />
      <ul className="space-y-1.5 text-sm">
        {listed.map((c) => (
          <li key={c.kind} className="flex items-center gap-2">
            <span
              className={`inline-flex size-5 items-center justify-center rounded-full ${c.granted === true ? 'tone-success' : c.granted === false ? 'tone-danger' : 'tone-muted'}`}
              aria-label={c.granted === true ? 'ja' : c.granted === false ? 'nein' : 'offen'}
            >
              {c.granted === true ? <Check className="size-3" /> : c.granted === false ? <X className="size-3" /> : '?'}
            </span>
            <span className="text-slate-800">{c.label}</span>
            {c.archived && <span className="badge tone-muted">archiviert</span>}
            {c.changedAt && <span className="ml-auto text-xs text-slate-500">{fmtDate(c.changedAt.slice(0, 10))}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Contact persons (pickup, emergency) for the team */
export function ContactsCard({ child }: { child: ChildDetail & { contacts?: unknown } }) {
  const pickup = useQuery({ queryKey: ['families', 'pickup', child.id], queryFn: () => call(api.families.children[':id'].pickup.$get({ param: { id: String(child.id) } })) });
  return (
    <section className="card">
      <CardHeader title="Kontaktpersonen" description="Gepflegt von den Erziehungsberechtigten." />
      {pickup.data?.length ? (
        <ul className="space-y-1.5 text-sm">
          {pickup.data.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-slate-800">{p.name}</span>
              {p.relation && <span className="text-slate-500">({p.relation})</span>}
              {p.phone && <a href={`tel:${p.phone.replace(/\s/g, '')}`} className="inline-flex items-center gap-1 text-brand-700"><Phone className="size-3" />{p.phone}</a>}
              {p.canPickUp && <span className="badge tone-brand">darf abholen</span>}
              {p.isEmergency && <span className="badge tone-danger"><ShieldAlert className="size-3" />Notfall</span>}
              {p.validUntil && <span className="text-xs text-slate-500">bis {fmtDate(p.validUntil)}</span>}
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-slate-500">Nur die Erziehungsberechtigten.</p>}
      <ErrorText error={pickup.error} />
    </section>
  );
}

/** Change requests for this child; lead/board resolve or reject them */
export function ChangeRequestsCard({ child }: { child: ChildDetail }) {
  const me = useUser();
  const manage = can(me, 'families.manage');
  const qc = useQueryClient();
  const handle = useMutation({
    mutationFn: ({ id, status, response }: { id: number; status: 'erledigt' | 'abgelehnt'; response?: string }) => call(api.families['change-requests'][':id'].$post({ param: { id: String(id) }, json: { status, response } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['families'] }),
  });
  const [answer, setAnswer] = useState<Record<number, string>>({});
  if (child.changeRequests.length === 0) return null;
  return (
    <section className="card border-warning-line">
      <CardHeader title="Änderungswünsche" description="Von den Erziehungsberechtigten. Daten oben anpassen und als erledigt markieren; Einverständnis-Anfragen werden beim Bestätigen übernommen." />
      <ul className="space-y-3 text-sm">
        {child.changeRequests.map((r) => (
          <li key={r.id} className="rounded-lg border border-slate-200 px-3 py-2">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span className={`badge ${r.status === 'offen' ? 'tone-warning' : r.status === 'erledigt' ? 'tone-success' : 'tone-neutral'}`}>{r.status}</span>
              {fmtDate(r.createdAt.slice(0, 10))} · {r.requestedByName ?? '–'}
            </div>
            <p className="mt-1 whitespace-pre-line text-slate-800">{r.message}</p>
            {r.response && <p className="mt-1 text-xs text-slate-500">Antwort{r.handledByName ? ` von ${r.handledByName}` : ''}: {r.response}</p>}
            {manage && r.status === 'offen' && (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <input className="input h-8 min-w-48 flex-1" placeholder="Antwort (optional)" value={answer[r.id] ?? ''} onChange={(e) => setAnswer({ ...answer, [r.id]: e.target.value })} aria-label="Antwort" />
                <button className="btn-primary h-8" disabled={handle.isPending} onClick={() => handle.mutate({ id: r.id, status: 'erledigt', response: answer[r.id] })}>
                  {r.consentKind ? 'Bestätigen (Einverständnis erteilen)' : 'Erledigt'}
                </button>
                <button className="btn-ghost h-8" disabled={handle.isPending} onClick={() => handle.mutate({ id: r.id, status: 'abgelehnt', response: answer[r.id] })}>Ablehnen</button>
              </div>
            )}
          </li>
        ))}
      </ul>
      <ErrorText error={handle.error} />
    </section>
  );
}

/** Hint at open change requests (list of children) */
export function OpenChangeRequests() {
  const q = useQuery({ queryKey: ['families', 'change-requests'], queryFn: () => call(api.families['change-requests'].$get()) });
  if (!q.data?.length) return null;
  return (
    <div className="card mb-4 flex flex-wrap items-center gap-3 border-warning-line bg-warning-soft/50 py-3">
      <MessageSquareWarning className="size-5 text-warning" />
      <span className="text-sm font-medium text-warning-strong">{q.data.length} offene Änderungswünsche:</span>
      {q.data.map((r) => (
        <Link key={r.id} to="/kinder/$id" params={{ id: String(r.childId) }} className="rounded-full bg-white px-2.5 py-0.5 text-xs font-medium text-warning-strong ring-1 ring-warning-line hover:ring-warning">
          {r.child.firstName} {r.child.lastName}
        </Link>
      ))}
    </div>
  );
}
