import { Plus, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import type { AnnouncementDetail } from '../../api';
import { AudiencePicker, teamAudience } from '../../components/AudiencePicker';
import { CardHeader, ErrorText } from '../../components/ui';
import { can, useUser } from '../../lib/auth';
import type { AnnouncementInput } from './queries';

/** Write or edit an announcement, optionally with a poll */
export function AnnouncementForm({ initial, saving, error, onSave, onCancel }: { initial?: AnnouncementDetail; saving?: boolean; error?: unknown; onSave: (v: AnnouncementInput) => void; onCancel: () => void }) {
  const me = useUser();
  const send = can(me, 'announcements.send');
  const [v, setV] = useState({
    title: initial?.title ?? '',
    body: initial?.body ?? '',
    audience: initial ? (initial.audience ?? []) : send ? [] : teamAudience(me.teamGroupIds),
    requiresAck: initial?.requiresAck ?? false,
    pinned: initial?.pinned ?? false,
    allowComments: initial?.allowComments ?? false,
  });
  const pollLocked = !!initial?.poll && initial.poll.voters > 0;
  const [poll, setPoll] = useState<null | { kind: 'single' | 'multiple'; options: string[]; anonymous: boolean; closesAt: string; showResults: 'immer' | 'nach_abstimmung' | 'nach_ende' }>(
    initial?.poll ? { kind: initial.poll.kind, options: initial.poll.options.map((o) => o.label), anonymous: initial.poll.anonymous, closesAt: initial.poll.closesAt ?? '', showResults: initial.poll.showResults } : null,
  );
  const published = !!initial?.publishedAt;
  const submit = (publish: boolean) =>
    onSave({
      ...v,
      publish,
      ...(pollLocked ? {} : { poll: poll ? { ...poll, options: poll.options.map((o) => o.trim()).filter(Boolean), closesAt: poll.closesAt || null } : null }),
    });

  return (
    <form className="card space-y-4 border-brand-200" onSubmit={(e) => { e.preventDefault(); submit(true); }}>
      <CardHeader title={initial ? 'Mitteilung bearbeiten' : 'Neue Mitteilung'}>
        <button type="button" className="btn-ghost size-8 px-0" onClick={onCancel} aria-label="Schließen"><X className="size-4" /></button>
      </CardHeader>
      <div>
        <label className="label" htmlFor="an-title">Betreff</label>
        <input id="an-title" className="input" required value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} placeholder="z. B. Elternabend am 12. März" />
      </div>
      <div>
        <label className="label" htmlFor="an-body">Text</label>
        <textarea id="an-body" className="input h-auto min-h-36 py-2" required value={v.body} onChange={(e) => setV({ ...v, body: e.target.value })} />
      </div>
      <div className="border-t border-slate-100 pt-4">
        <AudiencePicker value={v.audience} onChange={(audience) => setV({ ...v, audience })} {...(send ? {} : { ownGroupIds: me.teamGroupIds, emptyLabel: 'bitte mindestens einen Empfängerkreis wählen' })} />
        {!send && <p className="mt-1 text-xs text-slate-500">Du kannst an das Team und an die Familien deiner Gruppen schreiben.</p>}
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-2 border-t border-slate-100 pt-4 text-sm text-slate-700">
        <label className="flex items-center gap-2"><input type="checkbox" className="accent-brand-600" checked={v.requiresAck} onChange={(e) => setV({ ...v, requiresAck: e.target.checked })} />Lesebestätigung anfordern</label>
        <label className="flex items-center gap-2"><input type="checkbox" className="accent-brand-600" checked={v.allowComments} onChange={(e) => setV({ ...v, allowComments: e.target.checked })} />Kommentare erlauben</label>
        {send && <label className="flex items-center gap-2"><input type="checkbox" className="accent-brand-600" checked={v.pinned} onChange={(e) => setV({ ...v, pinned: e.target.checked })} />oben anheften</label>}
      </div>

      <div className="border-t border-slate-100 pt-4">
        {pollLocked ? (
          <p className="text-sm text-slate-500">Die Umfrage hat schon Stimmen und kann nicht mehr geändert werden.</p>
        ) : poll ? (
          <PollEditor poll={poll} onChange={setPoll} />
        ) : (
          <button type="button" className="btn-ghost" onClick={() => setPoll({ kind: 'single', options: ['', ''], anonymous: false, closesAt: '', showResults: 'nach_abstimmung' })}>
            <Plus className="size-4" />
            Umfrage hinzufügen
          </button>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <button className="btn-primary" disabled={saving}>{published ? 'Speichern' : 'Veröffentlichen'}</button>
        {!published && <button type="button" className="btn-secondary" disabled={saving} onClick={() => submit(false)}>Als Entwurf speichern</button>}
        <button type="button" className="btn-ghost" onClick={onCancel}>Abbrechen</button>
      </div>
      {!published && <p className="text-xs text-slate-500">Beim Veröffentlichen bekommen alle Empfänger eine Benachrichtigung (je nach Einstellung auch per E-Mail).</p>}
      <ErrorText error={error} />
    </form>
  );
}

type Poll = { kind: 'single' | 'multiple'; options: string[]; anonymous: boolean; closesAt: string; showResults: 'immer' | 'nach_abstimmung' | 'nach_ende' };

function PollEditor({ poll, onChange }: { poll: Poll; onChange: (p: Poll | null) => void }) {
  return (
    <fieldset className="space-y-3 rounded-xl bg-slate-50 p-4">
      <div className="flex items-center justify-between">
        <legend className="font-semibold text-slate-800">Umfrage</legend>
        <button type="button" className="btn-ghost h-8 text-xs" onClick={() => onChange(null)}><Trash2 className="size-3.5" />Umfrage entfernen</button>
      </div>
      <div className="inline-flex rounded-lg bg-white p-1 text-sm ring-1 ring-slate-200">
        {(['single', 'multiple'] as const).map((k) => (
          <button key={k} type="button" aria-pressed={poll.kind === k} onClick={() => onChange({ ...poll, kind: k })} className={`rounded-md px-3 py-1 font-medium ${poll.kind === k ? 'tone-strong' : 'text-slate-500'}`}>
            {k === 'single' ? 'Eine Antwort' : 'Mehrere Antworten (z. B. Terminfindung)'}
          </button>
        ))}
      </div>
      <ol className="space-y-2">
        {poll.options.map((o, i) => (
          <li key={i} className="flex gap-2">
            <input className="input" value={o} placeholder={`Antwort ${i + 1}`} aria-label={`Antwort ${i + 1}`} onChange={(e) => onChange({ ...poll, options: poll.options.map((x, j) => (j === i ? e.target.value : x)) })} />
            {poll.options.length > 2 && (
              <button type="button" className="btn-ghost size-9 shrink-0 px-0 text-slate-500" aria-label="Antwort entfernen" onClick={() => onChange({ ...poll, options: poll.options.filter((_, j) => j !== i) })}><X className="size-4" /></button>
            )}
          </li>
        ))}
      </ol>
      <button type="button" className="btn-ghost h-8 text-xs" onClick={() => onChange({ ...poll, options: [...poll.options, ''] })}><Plus className="size-3.5" />Antwort</button>
      <div className="flex flex-wrap items-end gap-4 text-sm text-slate-700">
        <div>
          <label className="label" htmlFor="poll-end">Abstimmung bis (optional)</label>
          <input id="poll-end" type="date" className="input w-auto" value={poll.closesAt} onChange={(e) => onChange({ ...poll, closesAt: e.target.value })} />
        </div>
        <div>
          <label className="label" htmlFor="poll-res">Ergebnisse sichtbar</label>
          <select id="poll-res" className="input w-auto" value={poll.showResults} onChange={(e) => onChange({ ...poll, showResults: e.target.value as Poll['showResults'] })}>
            <option value="nach_abstimmung">nach eigener Abstimmung</option>
            <option value="immer">immer</option>
            <option value="nach_ende">erst nach dem Ende</option>
          </select>
        </div>
        <label className="flex items-center gap-2 pb-2"><input type="checkbox" className="accent-brand-600" checked={poll.anonymous} onChange={(e) => onChange({ ...poll, anonymous: e.target.checked })} />anonym (ohne Namen)</label>
      </div>
    </fieldset>
  );
}
