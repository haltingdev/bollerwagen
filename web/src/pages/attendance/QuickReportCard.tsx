/**
 * Tile on the start page: guardians report for their children with a few clicks (absent today with a click and
 * a short reason, otherwise the report form with the kind preselected) and see their current reports.
 * Uses the same reports as the reports page, with no data of its own.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Check, Clock, MoreHorizontal, UserRoundCheck, UserRoundX, type LucideIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { api, call, type MyChild, type Report } from '../../api';
import { ErrorText } from '../../components/ui';
import { todayIso } from '../../lib/dates';
import { useAttendanceActions, useAttendanceLive, useMyChildren, type ReportInput } from './queries';
import { LateNotice, ReportChip, ReportForm } from './reports';

const SHOWN = 4;

/** "Mia", "Mia und Ben", "Mia, Ben und Lea" */
export function joinNames(names: string[]) {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} und ${names.at(-1)}`;
}

const sickOn = (k: MyChild, day: string) => k.reports.some((r) => r.kind === 'krank' && r.startDate <= day && r.endDate >= day);

/**
 * One report for several children: a pickup person belongs to one child each.
 * For siblings use the same person (same name), otherwise the name as free text.
 */
export function inputFor(input: ReportInput, from: MyChild | undefined, to: MyChild): ReportInput {
  if (!input.pickupPersonId || from?.id === to.id) return { ...input, childId: to.id };
  const name = from?.pickupPersons.find((p) => p.id === input.pickupPersonId)?.name;
  const same = to.pickupPersons.find((p) => p.name === name);
  const { pickupPersonId: _, ...rest } = input;
  return { ...rest, childId: to.id, ...(same ? { pickupPersonId: same.id } : name ? { pickupName: name } : {}) };
}

export function QuickReportCard({ placeholder }: { placeholder: ReactNode }) {
  const kids = useMyChildren();
  useAttendanceLive();
  if (!kids.data) return null;
  if (kids.data.length === 0) return placeholder;
  return <QuickReport kids={kids.data} />;
}

function QuickReport({ kids }: { kids: MyChild[] }) {
  const qc = useQueryClient();
  const { cancel, update } = useAttendanceActions();
  const today = todayIso();
  const [picked, setPicked] = useState<number[]>([kids[0]!.id]);
  const [form, setForm] = useState<Report['kind'] | null>(null);
  const [editing, setEditing] = useState<{ r: Report; k: MyChild } | null>(null);
  /** "absent today" was clicked: the reason is asked for, `null` = not open */
  const [reason, setReason] = useState<string | null>(null);
  /** Feedback after sending; `ids` for undo, `late` = the list was already running since … */
  const [done, setDone] = useState<{ text: string; ids: number[]; late: string | null } | null>(null);

  const selected = kids.filter((k) => picked.includes(k.id));
  const names = joinNames(selected.map((k) => k.firstName));

  // one report per selected child, one after the other, so that errors end up with the right child
  const report = useMutation({
    mutationFn: async ({ input, targets }: { input: ReportInput; targets: MyChild[] }) => {
      const from = kids.find((k) => k.id === input.childId);
      const created: (Report & { listStartedAt: string | null })[] = [];
      for (const k of targets) created.push(await call(api.attendance.reports.$post({ json: inputFor(input, from, k) })));
      return created;
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['attendance'] }),
  });

  const submit = (input: ReportInput, targets: MyChild[], text: string) => {
    setDone(null);
    report.mutate(
      { input, targets },
      { onSuccess: (created) => (setForm(null), setReason(null), setDone({ text, ids: created.map((r) => r.id), late: created.find((r) => r.listStartedAt)?.listStartedAt ?? null })) },
    );
  };

  const undo = async () => {
    if (!done) return;
    for (const id of done.ids) await cancel.mutateAsync(id);
    setDone(null);
  };

  // "absent today" only for children not yet reported absent today
  const notYetSick = selected.filter((k) => !sickOn(k, today));
  const absentToday = (note: string) =>
    submit(
      { childId: notYetSick[0]!.id, kind: 'krank', startDate: today, endDate: today, ...(note.trim() ? { note: note.trim() } : {}) },
      notYetSick,
      `${joinNames(notYetSick.map((k) => k.firstName))} ist heute abwesend gemeldet.`,
    );
  const openForm = (kind: Report['kind']) => (setDone(null), setEditing(null), setReason(null), setForm(kind));

  const current = kids
    .flatMap((k) => k.reports.map((r) => ({ r, k })))
    .sort((a, b) => a.r.startDate.localeCompare(b.r.startDate) || a.k.firstName.localeCompare(b.k.firstName));

  return (
    <section className="card min-w-0">
      <div className="mb-4 flex items-baseline justify-between gap-3">
        <h2 className="text-base font-semibold text-slate-900">Kind melden</h2>
        <Link to="/meldungen" className="shrink-0 text-sm font-medium text-brand-700 hover:underline">Alle Meldungen</Link>
      </div>

      {kids.length > 1 && (
        <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label="Für welche Kinder?">
          {kids.map((k) => {
            const on = picked.includes(k.id);
            return (
              <button
                key={k.id}
                type="button"
                aria-pressed={on}
                // at least one child stays selected
                onClick={() => setPicked((p) => (on ? (p.length > 1 ? p.filter((x) => x !== k.id) : p) : [...p, k.id]))}
                className={`inline-flex h-9 items-center gap-1.5 rounded-full border px-3.5 text-sm font-medium transition ${
                  on ? 'border-brand-400 tone-brand ring-2 ring-brand-200' : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
                }`}
              >
                {on && <Check className="size-3.5" />}
                {k.firstName}
              </button>
            );
          })}
        </div>
      )}

      {editing ? (
        <ReportForm
          key={`edit-${editing.r.id}`}
          childId={editing.k.id}
          initial={editing.r}
          listStartedAt={editing.k.listStartedAt}
          hint={kids.length > 1 ? `Meldung für ${editing.k.firstName}.` : undefined}
          saving={update.isPending}
          error={update.error}
          onSubmit={(input) =>
            update.mutate(
              { id: editing.r.id, input },
              { onSuccess: (r) => (setEditing(null), setDone({ text: `Meldung für ${editing.k.firstName} ist geändert.`, ids: [], late: r.listStartedAt })) },
            )
          }
          onCancel={() => (setEditing(null), update.reset())}
        />
      ) : form ? (
        <ReportForm
          key={`${form}-${picked.join()}`}
          // pickup persons in the form: from the first selected child that has any (siblings: see inputFor)
          childId={(selected.find((k) => k.pickupPersons.length) ?? selected[0]!).id}
          initialKind={form}
          listStartedAt={selected.find((k) => k.listStartedAt)?.listStartedAt}
          hint={kids.length > 1 ? `Gilt für ${names}.` : undefined}
          saving={report.isPending}
          error={report.error}
          onSubmit={(input) => submit(input, selected, `Meldung für ${names} ist angekommen.`)}
          onCancel={() => (setForm(null), report.reset())}
        />
      ) : reason !== null ? (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            absentToday(reason);
          }}
        >
          <p className="text-sm text-slate-700">
            <span className="font-medium text-slate-900">{joinNames(notYetSick.map((k) => k.firstName))}</span> heute abwesend melden.
          </p>
          <div>
            <label className="label" htmlFor="qr-reason">Grund (optional)</label>
            <input
              id="qr-reason"
              className="input"
              autoFocus
              maxLength={1000}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="z. B. krank, Urlaub, Arzttermin – keine Diagnosen nötig"
            />
          </div>
          <div className="flex gap-2">
            <button className="btn-primary" disabled={report.isPending || notYetSick.length === 0}>Abwesend melden</button>
            <button type="button" className="btn-secondary" onClick={() => (setReason(null), report.reset())}>Abbrechen</button>
          </div>
          <ErrorText error={report.error} />
        </form>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Action
              icon={UserRoundX}
              tone="tone-danger"
              label={notYetSick.length ? 'Heute abwesend' : 'Heute abwesend gemeldet'}
              disabled={report.isPending || notYetSick.length === 0}
              onClick={() => (setDone(null), setEditing(null), setForm(null), setReason(''))}
            />
            <Action icon={Clock} tone="tone-warning" label="Kommt später" onClick={() => openForm('spaeter')} />
            <Action icon={UserRoundCheck} tone="tone-info" label="Andere Abholung" onClick={() => openForm('abholung')} />
            <Action icon={MoreHorizontal} tone="tone-neutral" label="Mehrere Tage / Sonstiges" onClick={() => openForm('krank')} />
          </div>
          <ErrorText error={report.error} />
        </>
      )}

      {done && (
        <p className="tone-success mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-3 py-2 text-sm" role="status">
          <Check className="size-4 shrink-0" />
          <span className="flex-1">{done.text} Das Team sieht es sofort.</span>
          {done.ids.length > 0 && <button className="text-sm font-medium underline" disabled={cancel.isPending} onClick={undo}>Rückgängig</button>}
        </p>
      )}
      {done?.late && <LateNotice since={done.late} className="mt-2" />}

      <div className="mt-5 border-t border-slate-100 pt-4">
        <h3 className="eyebrow mb-2">Aktuelle Meldungen</h3>
        {current.length === 0 ? (
          <p className="text-sm text-slate-500">Keine Meldungen.</p>
        ) : (
          <ul className="space-y-2">
            {current.slice(0, SHOWN).map(({ r, k }) => (
              <li key={r.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {kids.length > 1 && <span className="text-sm font-medium text-slate-900">{k.firstName}</span>}
                <ReportChip r={r} withDates={r.startDate !== today || r.endDate !== today} />
                {r.startDate === today && r.endDate === today && <span className="text-xs text-slate-500">heute</span>}
                <span className="text-xs text-slate-500">· {r.acknowledgedAt ? 'vom Team gesehen' : 'noch nicht gesehen'}</span>
                <span className="ml-auto flex gap-2">
                  <button className="inline-flex h-8 items-center rounded px-1.5 text-xs font-medium text-brand-700 hover:underline" onClick={() => (setForm(null), setReason(null), setDone(null), setEditing({ r, k }))}>
                    Bearbeiten
                  </button>
                  <button className="link-danger h-8 px-1.5 text-xs" disabled={cancel.isPending} onClick={() => confirm('Meldung zurückziehen?') && cancel.mutate(r.id)}>
                    Zurückziehen
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
        {current.length > SHOWN && (
          <Link to="/meldungen" className="mt-3 block text-sm text-brand-700 hover:underline">
            {current.length - SHOWN === 1 ? 'Eine weitere Meldung' : `${current.length - SHOWN} weitere Meldungen`}
          </Link>
        )}
        <ErrorText error={cancel.error} />
      </div>
    </section>
  );
}

function Action({ icon: Icon, tone, label, disabled, onClick }: { icon: LucideIcon; tone: string; label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex min-h-20 flex-col items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2 py-3 text-center text-xs font-medium text-slate-700 transition hover:border-slate-300 hover:bg-slate-50 disabled:pointer-events-none disabled:opacity-50"
    >
      <span className={`icon-chip size-8 ${tone}`}>
        <Icon className="size-4" />
      </span>
      {label}
    </button>
  );
}
