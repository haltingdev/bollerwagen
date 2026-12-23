import { useSearch } from '@tanstack/react-router';
import { HandHeart } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { DutyOverview } from '../../api';
import { CardHeader, Empty, ErrorText, Loading, PageHeader, RequirePermission } from '../../components/ui';
import { can, useUser } from '../../lib/auth';
import { addDays, fmtDate, todayIso } from '../../lib/dates';
import { useHouseholds } from '../families';
import { fmtH, useAccountDetail, useDutyOverview, useDutyTypes, useSlot, useSlots } from './queries';
import { SlotCard } from './SlotCard';

export function MyDutiesPage() {
  return (
    <RequirePermission perm="duties.view">
      <MyDuties />
    </RequirePermission>
  );
}

function MyDuties() {
  const me = useUser();
  const manage = can(me, 'duties.manage');
  const ov = useDutyOverview();
  const search = useSearch({ strict: false }) as { dienst?: number | string };
  const linkedId = search.dienst ? Number(search.dienst) : null;
  const linked = useSlot(linkedId);
  const allFamilies = useHouseholds(manage);
  const myFamilies = ov.data?.families ?? [];

  return (
    <>
      <PageHeader
        title="Familiendienste"
        help={{
          label: 'Was sind Familiendienste?',
          text: (
            <>Dienste sind die Stunden, die eure Familie für die Kita leistet; nach dem Termin werden sie eurem Konto gutgeschrieben. Kannst du einen Dienst doch nicht, biete ihn zum Tausch an – wer ihn übernimmt, bekommt die Stunden.</>
          ),
        }}
        description={`Eure Dienste und Pflichtstunden im Kita-Jahr ${ov.data?.year.label ?? ''}.`} />
      {ov.isPending ? (
        <Loading />
      ) : (
        <div className="space-y-6">
          {linked.data && (
            <section>
              <h2 className="eyebrow mb-2">Ausgewählter Dienst</h2>
              <ul>
                <SlotCard key={linked.data.id} slot={linked.data} myFamilies={myFamilies} allFamilies={allFamilies.data} defaultOpen highlight />
              </ul>
            </section>
          )}
          {myFamilies.length === 0 && !manage && (
            <div className="card">
              <Empty>Du bist noch keiner Familie zugeordnet. Bitte wende dich an die Kita.</Empty>
            </div>
          )}
          {myFamilies.length > 0 && (
            <div className="grid gap-4 md:grid-cols-2">
              {myFamilies.map((f) => <AccountCard key={f.id} f={f} year={ov.data!.year} />)}
            </div>
          )}

          {myFamilies.length > 0 && (
            <section className="card">
              <CardHeader title="Eure nächsten Dienste" />
              {ov.data!.upcoming.length ? (
                <ul className="space-y-2">{ov.data!.upcoming.map((s) => <SlotCard key={s.id} slot={s} myFamilies={myFamilies} allFamilies={allFamilies.data} />)}</ul>
              ) : (
                <Empty>Noch keine Dienste eingetragen – unten findest du freie Termine.</Empty>
              )}
            </section>
          )}

          {ov.data!.offered.length > 0 && (
            <section className="card border-warning-line">
              <CardHeader title="Zum Übernehmen angeboten" description="Diese Familien suchen jemanden, der ihren Dienst übernimmt." />
              <ul className="space-y-2">{ov.data!.offered.map((s) => <SlotCard key={s.id} slot={s} myFamilies={myFamilies} allFamilies={allFamilies.data} />)}</ul>
            </section>
          )}

          <FreeSlots myFamilies={myFamilies} allFamilies={allFamilies.data} />
        </div>
      )}
      <ErrorText error={ov.error ?? linked.error} />
    </>
  );
}

function AccountCard({ f, year }: { f: DutyOverview['families'][number]; year: DutyOverview['year'] }) {
  const a = f.account;
  const [open, setOpen] = useState(false);
  const detail = useAccountDetail(open ? f.id : null, year.year);
  const pct = (n: number) => (a.target ? Math.min(100, (n / a.target) * 100) : 100);
  return (
    <section className="card">
      <div className="flex items-start gap-3">
        <span className="icon-chip size-10 tone-neutral">
          <HandHeart className="size-5" />
        </span>
        <div className="flex-1">
          <h2 className="text-base font-semibold">{f.name}</h2>
          <p className="text-sm text-slate-500">
            {a.target === 0 ? 'von Pflichtstunden befreit' : <><strong className="text-slate-900">{fmtH(a.credited)}</strong> von {fmtH(a.target)} Std. geleistet</>}
            {a.planned > 0 && <> · {fmtH(a.planned)} Std. geplant</>}
          </p>
        </div>
        {a.target > 0 && <span className={`badge ${a.open === 0 ? 'tone-success' : 'tone-neutral'}`}>{a.open === 0 ? 'Soll erreicht' : `noch ${fmtH(a.open)} Std.`}</span>}
      </div>
      {a.target > 0 && (
        <div className="mt-3 flex h-2.5 overflow-hidden rounded-full bg-slate-100" role="img" aria-label={`${fmtH(a.credited)} von ${fmtH(a.target)} Stunden geleistet, ${fmtH(a.planned)} geplant`}>
          <div className="bg-brand-500" style={{ width: `${pct(a.credited)}%` }} />
          <div className="bg-brand-200" style={{ width: `${Math.max(0, pct(a.credited + a.planned) - pct(a.credited))}%` }} />
        </div>
      )}
      <button className="mt-3 text-xs font-medium text-brand-700 hover:text-brand-900" onClick={() => setOpen((v) => !v)}>
        {open ? 'Buchungen ausblenden' : 'Buchungen anzeigen'}
      </button>
      {open && detail.data && (
        <ul className="mt-2 divide-y divide-slate-100 text-sm">
          {[
            ...detail.data.duties.map((d) => ({ key: `d${d.slotId}`, date: d.date, text: d.label + (d.userName ? ` · ${d.userName}` : ''), minutes: d.status === 'geplant' && d.countsHours ? d.minutes : 0, note: d.status === 'ausgefallen' ? 'ausgefallen' : !d.countsHours ? 'zählt nicht' : d.past ? '' : 'geplant' })),
            ...detail.data.corrections.map((c) => ({ key: `c${c.id}`, date: c.date, text: c.note, minutes: c.minutes, note: 'Korrektur' })),
          ]
            .sort((x, y) => y.date.localeCompare(x.date))
            .map((r) => (
              <li key={r.key} className="flex items-center gap-3 py-1.5">
                <span className="w-20 text-xs text-slate-500">{fmtDate(r.date)}</span>
                <span className="flex-1 text-slate-700">{r.text}</span>
                {r.note && <span className="text-xs text-slate-500">{r.note}</span>}
                <span className={`w-14 text-right font-medium ${r.minutes < 0 ? 'text-danger' : 'text-slate-800'}`}>{r.minutes ? `${r.minutes > 0 ? '+' : ''}${fmtH(r.minutes)}` : '–'}</span>
              </li>
            ))}
          {detail.data.duties.length + detail.data.corrections.length === 0 && <li className="py-2 text-slate-500">Noch keine Buchungen in diesem Kita-Jahr.</li>}
        </ul>
      )}
    </section>
  );
}

function FreeSlots({ myFamilies, allFamilies }: { myFamilies: { id: number; name: string }[]; allFamilies?: Parameters<typeof SlotCard>[0]['allFamilies'] }) {
  const [weeks, setWeeks] = useState(8);
  const [typeId, setTypeId] = useState<number | undefined>();
  const from = todayIso();
  const to = addDays(from, weeks * 7);
  const slots = useSlots(from, to, typeId);
  const types = useDutyTypes();
  const free = useMemo(() => (slots.data ?? []).filter((s) => s.assignments.filter((a) => a.status === 'geplant').length < s.capacity), [slots.data]);
  return (
    <section className="card">
      <CardHeader title="Freie Dienste" description="Hier fehlen noch Familien.">
        <select className="input w-auto" value={typeId ?? ''} onChange={(e) => setTypeId(e.target.value ? Number(e.target.value) : undefined)} aria-label="Dienstart">
          <option value="">Alle Arten</option>
          {types.data?.filter((t) => !t.archivedAt).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <select className="input w-auto" value={weeks} onChange={(e) => setWeeks(Number(e.target.value))} aria-label="Zeitraum">
          <option value={4}>4 Wochen</option>
          <option value={8}>8 Wochen</option>
          <option value={26}>6 Monate</option>
        </select>
      </CardHeader>
      {slots.isPending ? <Loading /> : free.length ? <ul className="space-y-2">{free.map((s) => <SlotCard key={s.id} slot={s} myFamilies={myFamilies} allFamilies={allFamilies} />)}</ul> : <Empty>Alle Dienste in diesem Zeitraum sind besetzt.</Empty>}
      <ErrorText error={slots.error} />
    </section>
  );
}
