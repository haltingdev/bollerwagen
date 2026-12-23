import { ArrowLeftRight, Check, ChevronDown, Clock, Trash2, UserPlus, X } from 'lucide-react';
import { useState } from 'react';
import type { DutySlot, Household } from '../../api';
import { Comments } from '../../components/Comments';
import { Attachments } from '../../components/Attachments';
import { ErrorText } from '../../components/ui';
import { can, useUser } from '../../lib/auth';
import { fmtDate, todayIso } from '../../lib/dates';
import { GroupBadge } from '../../lib/groups';
import { fmtH, useDutyActions } from './queries';

const weekdayLong = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('de-DE', { weekday: 'short' });

/**
 * A duty slot with its sign-ups and the matching actions: families sign up and off, offer a swap or take one;
 * the organisers assign and correct.
 */
export function SlotCard({ slot, myFamilies, allFamilies, defaultOpen = false, highlight = false }: { slot: DutySlot; myFamilies: { id: number; name: string }[]; allFamilies?: Household[]; defaultOpen?: boolean; highlight?: boolean }) {
  const me = useUser();
  const manage = can(me, 'duties.manage');
  const a = useDutyActions();
  const [open, setOpen] = useState(defaultOpen);
  const [famChoice, setFamChoice] = useState<number | ''>('');
  const past = slot.date < todayIso();
  const active = slot.assignments.filter((x) => x.status === 'geplant');
  const free = Math.max(0, slot.capacity - active.length);
  const signupFamilies = myFamilies.filter((f) => !slot.assignments.some((x) => x.familyId === f.id));
  const error = a.confirm.error ?? a.signup.error ?? a.withdraw.error ?? a.offer.error ?? a.take.error ?? a.assign.error ?? a.patchAssignment.error ?? a.deleteSlot.error;

  return (
    <li className={`rounded-xl border bg-white transition ${highlight ? 'border-brand-400 ring-2 ring-brand-100' : 'border-slate-200'}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
        <div className="w-14 shrink-0 text-center">
          <div className="text-xs font-medium text-slate-500">{weekdayLong(slot.date)}</div>
          <div className="font-display text-lg leading-tight font-semibold text-slate-900">{fmtDate(slot.date).slice(0, 6)}</div>
        </div>
        <div className="min-w-44 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-slate-900">{slot.type.name}</span>
            {slot.group && <GroupBadge group={slot.group} />}
            {slot.needed && <span className="badge tone-warning">wird benötigt</span>}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 text-xs text-slate-500">
            {slot.startTime && (
              <span className="inline-flex items-center gap-1">
                <Clock className="size-3" />
                {slot.startTime}
                {slot.endTime ? `–${slot.endTime}` : ''}
              </span>
            )}
            {slot.type.countsHours && <span>zählt {fmtH(slot.minutes)} Std.</span>}
            {slot.note && <span className="text-slate-600">{slot.note}</span>}
          </div>
        </div>

        <ul className="flex flex-wrap items-center gap-1.5">
          {slot.assignments.map((x) => {
            const mine = slot.mine.includes(x.id);
            return (
              <li
                key={x.id}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ${
                  x.status === 'ausgefallen' ? 'tone-muted line-through' : mine ? 'tone-strong' : x.offered ? 'tone-warning' : 'bg-slate-100 text-slate-700'
                }`}
                title={x.userName ? `macht ${x.userName}` : undefined}
              >
                {x.familyName.replace(/^Familie /, '')}
                {slot.needed && x.confirmed && <Check className="size-3" aria-label="bestätigt" />}
                {x.offered && <ArrowLeftRight className="size-3" aria-label="zum Tausch angeboten" />}
              </li>
            );
          })}
          {Array.from({ length: free }).map((_, i) => (
            <li key={`f${i}`} className="inline-flex rounded-full border border-dashed border-slate-300 px-2.5 py-1 text-xs text-slate-500">
              frei
            </li>
          ))}
        </ul>

        <div className="flex items-center gap-1.5">
          {!past &&
            slot.needed &&
            slot.assignments
              .filter((x) => slot.mine.includes(x.id) && x.status === 'geplant' && !x.confirmed)
              .map((x) => (
                <button key={x.id} className="btn-primary h-8" disabled={a.confirm.isPending} onClick={() => a.confirm.mutate(x.id)}>
                  <Check className="size-4" />
                  Ich komme – bestätigen
                </button>
              ))}
          {slot.canSignUp &&
            (signupFamilies.length > 1 ? (
              <>
                <select className="input h-8 w-auto py-0 text-xs" value={famChoice} onChange={(e) => setFamChoice(e.target.value ? Number(e.target.value) : '')} aria-label="Familie">
                  <option value="">Familie …</option>
                  {signupFamilies.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
                <button className="btn-primary h-8" disabled={!famChoice || a.signup.isPending} onClick={() => famChoice && a.signup.mutate({ slotId: slot.id, familyId: famChoice })}>
                  Eintragen
                </button>
              </>
            ) : (
              <button className="btn-primary h-8" disabled={a.signup.isPending} onClick={() => a.signup.mutate({ slotId: slot.id })}>
                <UserPlus className="size-4" />
                Eintragen
              </button>
            ))}
          {!past &&
            slot.assignments
              .filter((x) => x.offered && x.status === 'geplant' && !slot.mine.includes(x.id) && signupFamilies.length > 0)
              .map((x) => (
                <button key={x.id} className="btn-secondary h-8" disabled={a.take.isPending} onClick={() => a.take.mutate({ assignmentId: x.id, familyId: signupFamilies.length > 1 ? (famChoice || undefined) : undefined })}>
                  <ArrowLeftRight className="size-4" />
                  Übernehmen
                </button>
              ))}
          <button className="btn-ghost size-8 px-0" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-label="Details">
            <ChevronDown className={`size-4 transition ${open ? 'rotate-180' : ''}`} />
          </button>
        </div>
      </div>

      {open && (
        <div className="border-t border-slate-100 px-4 py-3">
          <ul className="space-y-2">
            {slot.assignments.map((x) => {
              const mine = slot.mine.includes(x.id);
              return (
                <li key={x.id} className="flex flex-wrap items-center gap-2 text-sm">
                  <span className={`font-medium ${x.status === 'ausgefallen' ? 'text-slate-500 line-through' : 'text-slate-800'}`}>{x.familyName}</span>
                  {x.userName && <span className="text-xs text-slate-500">macht {x.userName}</span>}
                  {x.assignedBy && <span className="text-xs text-slate-500">· eingeteilt</span>}
                  {x.offered && <span className="badge tone-warning">sucht Tausch</span>}
                  {past && x.status === 'geplant' && <span className="inline-flex items-center gap-1 text-xs text-success"><Check className="size-3" />geleistet{x.minutes !== null ? ` (${fmtH(x.minutes)} Std.)` : ''}</span>}
                  <span className="ml-auto flex flex-wrap items-center gap-1.5">
                    {mine && !past && x.status === 'geplant' && (
                      <button className="btn-ghost h-7 text-xs" disabled={a.offer.isPending} onClick={() => a.offer.mutate({ assignmentId: x.id, offered: !x.offered })}>
                        <ArrowLeftRight className="size-3.5" />
                        {x.offered ? 'Tausch zurückziehen' : 'Zum Tausch anbieten'}
                      </button>
                    )}
                    {manage && (
                      <>
                        <button
                          className="btn-ghost h-7 text-xs"
                          onClick={() => a.patchAssignment.mutate({ assignmentId: x.id, status: x.status === 'geplant' ? 'ausgefallen' : 'geplant' })}
                        >
                          {x.status === 'geplant' ? 'ausgefallen' : 'doch geleistet'}
                        </button>
                        {past && x.status === 'geplant' && (
                          <MinutesEdit value={x.minutes ?? slot.minutes} onSave={(m) => a.patchAssignment.mutate({ assignmentId: x.id, minutes: m === slot.minutes ? null : m })} />
                        )}
                      </>
                    )}
                    {((mine && !past) || manage) && (
                      <button className="btn-ghost size-7 px-0 text-slate-500 hover:text-danger" aria-label="Austragen" title="Austragen" onClick={() => confirm(`${x.familyName} austragen?`) && a.withdraw.mutate(x.id)}>
                        <X className="size-3.5" />
                      </button>
                    )}
                  </span>
                </li>
              );
            })}
            {slot.assignments.length === 0 && <li className="text-sm text-slate-500">Noch niemand eingetragen.</li>}
          </ul>

          {manage && (
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-dashed border-slate-200 pt-3">
              {free > 0 && allFamilies && (
                <select
                  className="input h-8 w-auto py-0 text-xs"
                  value=""
                  aria-label="Familie einteilen"
                  onChange={(e) => e.target.value && a.assign.mutate({ slotId: slot.id, familyId: Number(e.target.value) })}
                >
                  <option value="">Familie einteilen …</option>
                  {allFamilies.filter((f) => f.active && !slot.assignments.some((x) => x.familyId === f.id)).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              )}
              <button className="btn-ghost ml-auto h-8 text-xs text-slate-500 hover:text-danger" onClick={() => confirm(`${slot.type.name} am ${fmtDate(slot.date)} löschen?${slot.assignments.length ? ' Eingetragene Familien werden benachrichtigt.' : ''}`) && a.deleteSlot.mutate(slot.id)}>
                <Trash2 className="size-3.5" />
                Termin löschen
              </button>
            </div>
          )}
          {slot.subjectId && <Attachments subjectId={slot.subjectId} />}
          {slot.subjectId && <Comments subjectId={slot.subjectId} />}
        </div>
      )}
      <ErrorText error={error} />
    </li>
  );
}

function MinutesEdit({ value, onSave }: { value: number; onSave: (m: number) => void }) {
  const [h, setH] = useState(String(value / 60).replace('.', ','));
  return (
    <form
      className="flex items-center gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        const n = Number(h.replace(',', '.'));
        if (Number.isFinite(n) && n >= 0) onSave(Math.round(n * 60));
      }}
    >
      <input className="input h-7 w-14 px-2 text-xs" value={h} onChange={(e) => setH(e.target.value)} aria-label="Angerechnete Stunden" />
      <span className="text-xs text-slate-500">Std.</span>
      <button className="btn-ghost h-7 px-2 text-xs">ok</button>
    </form>
  );
}
