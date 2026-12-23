import { ChevronLeft, ChevronRight, Pencil, Plus, Repeat, Shuffle, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import type { DutyProposal, DutySeries, DutyType } from '../../api';
import { CardHeader, Empty, ErrorText, Loading, PageHeader, RequirePermission } from '../../components/ui';
import { fmtDate, monthRange, MONTHS, todayIso, WEEKDAY_NAMES } from '../../lib/dates';
import { GroupSelect } from '../../lib/groups';
import { useHouseholds } from '../families';
import { fmtH, useDutyActions, useDutyTypes, useSeries, useSlots, type SeriesInput, type SlotInput, type TypeInput } from './queries';
import { SlotCard } from './SlotCard';

export function PlanningPage() {
  return (
    <RequirePermission perm="duties.manage">
      <Planning />
    </RequirePermission>
  );
}

const TABS = [
  { key: 'termine', label: 'Termine' },
  { key: 'serien', label: 'Serien' },
  { key: 'arten', label: 'Dienstarten' },
] as const;

function Planning() {
  const [tab, setTab] = useState<(typeof TABS)[number]['key']>('termine');
  return (
    <>
      <PageHeader title="Dienste planen" description="Dienstarten, wiederkehrende Dienste und einzelne Termine. Freie Plätze können reihum verteilt werden." />
      <div className="mb-4 inline-flex rounded-lg bg-slate-100 p-1 text-sm">
        {TABS.map((t) => (
          <button key={t.key} aria-pressed={tab === t.key} onClick={() => setTab(t.key)} className={`rounded-md px-3 py-1 font-medium ${tab === t.key ? 'bg-white shadow-sm' : 'text-slate-500'}`}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'termine' && <Slots />}
      {tab === 'serien' && <SeriesTab />}
      {tab === 'arten' && <Types />}
    </>
  );
}


function Slots() {
  const now = new Date();
  const [ym, setYm] = useState({ y: now.getFullYear(), m: now.getMonth() + 1 });
  const [typeId, setTypeId] = useState<number | undefined>();
  const [creating, setCreating] = useState(false);
  const [distributing, setDistributing] = useState(false);
  const { from, to } = monthRange(ym.y, ym.m);
  const slots = useSlots(from, to, typeId);
  const types = useDutyTypes();
  const families = useHouseholds();
  const shift = (d: number) => {
    const t = new Date(ym.y, ym.m - 1 + d, 1);
    setYm({ y: t.getFullYear(), m: t.getMonth() + 1 });
  };
  const open = (slots.data ?? []).reduce((n, s) => n + Math.max(0, s.capacity - s.assignments.filter((a) => a.status === 'geplant').length), 0);
  return (
    <>
      <div className="card mb-4 flex flex-wrap items-center gap-3 py-3">
        <button className="btn-secondary size-9 px-0" onClick={() => shift(-1)} aria-label="Voriger Monat"><ChevronLeft className="size-4" /></button>
        <span className="font-display min-w-36 text-center text-base font-semibold text-slate-900">{MONTHS[ym.m - 1]} {ym.y}</span>
        <button className="btn-secondary size-9 px-0" onClick={() => shift(1)} aria-label="Nächster Monat"><ChevronRight className="size-4" /></button>
        <select className="input w-auto" value={typeId ?? ''} onChange={(e) => setTypeId(e.target.value ? Number(e.target.value) : undefined)} aria-label="Dienstart">
          <option value="">Alle Arten</option>
          {types.data?.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <span className="text-sm text-slate-500">{open} freie Plätze</span>
        <div className="ml-auto flex gap-2">
          <button className="btn-secondary" onClick={() => setDistributing(true)} disabled={open === 0}><Shuffle className="size-4" />Reihum verteilen</button>
          <button className="btn-primary" onClick={() => setCreating(true)}><Plus className="size-4" />Termin</button>
        </div>
      </div>
      {distributing && <Distribute from={from < todayIso() ? todayIso() : from} to={to} typeId={typeId} onClose={() => setDistributing(false)} />}
      {creating && <SlotForm types={types.data ?? []} defaultDate={from < todayIso() ? todayIso() : from} onDone={() => setCreating(false)} />}
      {slots.isPending ? <Loading /> : slots.data?.length ? (
        <ul className="space-y-2">{slots.data.map((s) => <SlotCard key={s.id} slot={s} myFamilies={[]} allFamilies={families.data} />)}</ul>
      ) : (
        <div className="card"><Empty>Keine Dienste in diesem Monat. Lege Termine einzeln oder als Serie an.</Empty></div>
      )}
      <ErrorText error={slots.error} />
    </>
  );
}

function Distribute({ from: f0, to: t0, typeId, onClose }: { from: string; to: string; typeId?: number; onClose: () => void }) {
  const { distribute } = useDutyActions();
  const [from, setFrom] = useState(f0);
  const [to, setTo] = useState(t0);
  const [proposals, setProposals] = useState<DutyProposal[] | null>(null);
  const preview = () => distribute.mutate({ from, to, typeId, dryRun: true }, { onSuccess: (d) => setProposals(d.proposals) });
  return (
    <section className="card mb-4 border-brand-200">
      <CardHeader title="Reihum verteilen" description="Freie Plätze gehen zuerst an die Familien, die von ihrem Soll am wenigsten geleistet oder geplant haben. Befreite Familien und Familien, die am selben Tag schon Dienst haben, werden übersprungen.">
        <button className="btn-ghost size-8 px-0" onClick={onClose} aria-label="Schließen"><X className="size-4" /></button>
      </CardHeader>
      <div className="flex flex-wrap items-end gap-3">
        <div><label className="label" htmlFor="d-from">Von</label><input id="d-from" type="date" className="input" value={from} min={todayIso()} onChange={(e) => { setFrom(e.target.value); setProposals(null); }} /></div>
        <div><label className="label" htmlFor="d-to">Bis</label><input id="d-to" type="date" className="input" value={to} min={from} onChange={(e) => { setTo(e.target.value); setProposals(null); }} /></div>
        <button className="btn-secondary" onClick={preview} disabled={distribute.isPending}>Vorschlag berechnen</button>
      </div>
      {proposals && (
        <div className="mt-4">
          {proposals.length ? (
            <>
              <ul className="divide-y divide-slate-100 text-sm">
                {proposals.map((p, i) => (
                  <li key={i} className="flex gap-3 py-1.5"><span className="flex-1 text-slate-700">{p.label}</span><span className="font-medium text-slate-900">{p.familyName}</span></li>
                ))}
              </ul>
              <div className="mt-3 flex gap-2">
                <button className="btn-primary" disabled={distribute.isPending} onClick={() => distribute.mutate({ from, to, typeId, dryRun: false }, { onSuccess: onClose })}>
                  {proposals.length} Dienste so verteilen
                </button>
                <span className="self-center text-xs text-slate-500">Die Familien werden benachrichtigt.</span>
              </div>
            </>
          ) : <Empty>Nichts zu verteilen.</Empty>}
        </div>
      )}
      <ErrorText error={distribute.error} />
    </section>
  );
}

function SlotForm({ types, defaultDate, onDone }: { types: DutyType[]; defaultDate: string; onDone: () => void }) {
  const { createSlot } = useDutyActions();
  const active = types.filter((t) => !t.archivedAt);
  const [v, setV] = useState({ typeId: active[0]?.id ?? 0, date: defaultDate, startTime: '', endTime: '', hours: '', capacity: '', groupId: null as number | null, note: '' });
  const type = active.find((t) => t.id === v.typeId);
  if (!active.length) return <div className="card mb-4"><Empty>Lege zuerst eine Dienstart an.</Empty></div>;
  return (
    <form
      className="card mb-4 space-y-3 border-brand-200"
      onSubmit={(e) => {
        e.preventDefault();
        const json: SlotInput = { typeId: v.typeId, date: v.date, startTime: v.startTime || null, endTime: v.endTime || null, groupId: v.groupId, note: v.note || null, ...(v.hours ? { minutes: Math.round(Number(v.hours.replace(',', '.')) * 60) } : {}), ...(v.capacity ? { capacity: Number(v.capacity) } : {}) };
        createSlot.mutate(json, { onSuccess: onDone });
      }}
    >
      <CardHeader title="Neuer Termin"><button type="button" className="btn-ghost size-8 px-0" onClick={onDone} aria-label="Schließen"><X className="size-4" /></button></CardHeader>
      <SlotFields v={v} setV={(p) => setV({ ...v, ...p })} types={active} type={type} withDate />
      <div className="flex gap-2"><button className="btn-primary" disabled={createSlot.isPending}>Anlegen</button><button type="button" className="btn-secondary" onClick={onDone}>Abbrechen</button></div>
      <ErrorText error={createSlot.error} />
    </form>
  );
}

type SlotFieldValues = { typeId: number; date?: string; startTime: string; endTime: string; hours: string; capacity: string; groupId: number | null; note: string };

function SlotFields({ v, setV, types, type, withDate }: { v: SlotFieldValues; setV: (p: Partial<SlotFieldValues>) => void; types: DutyType[]; type?: DutyType; withDate?: boolean }) {
  return (
    <div className="grid gap-3 sm:grid-cols-6">
      <div className="sm:col-span-3">
        <label className="label" htmlFor="s-type">Dienstart</label>
        <select id="s-type" className="input" value={v.typeId} onChange={(e) => setV({ typeId: Number(e.target.value) })}>
          {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </div>
      {withDate && (
        <div className="sm:col-span-3">
          <label className="label" htmlFor="s-date">Datum</label>
          <input id="s-date" type="date" className="input" required value={v.date} onChange={(e) => setV({ date: e.target.value })} />
        </div>
      )}
      <div className="sm:col-span-2"><label className="label" htmlFor="s-st">Beginn</label><input id="s-st" type="time" className="input" value={v.startTime} onChange={(e) => setV({ startTime: e.target.value })} /></div>
      <div className="sm:col-span-2"><label className="label" htmlFor="s-et">Ende</label><input id="s-et" type="time" className="input" value={v.endTime} onChange={(e) => setV({ endTime: e.target.value })} /></div>
      <div className="sm:col-span-1"><label className="label" htmlFor="s-h">Std.</label><input id="s-h" className="input" inputMode="decimal" placeholder={type ? fmtH(type.defaultMinutes) : ''} value={v.hours} onChange={(e) => setV({ hours: e.target.value })} /></div>
      <div className="sm:col-span-1"><label className="label" htmlFor="s-c">Familien</label><input id="s-c" className="input" inputMode="numeric" placeholder={type ? String(type.capacity) : ''} value={v.capacity} onChange={(e) => setV({ capacity: e.target.value })} /></div>
      <div className="sm:col-span-2"><label className="label" htmlFor="s-g">Gruppe (optional)</label><GroupSelect value={v.groupId} onChange={(g) => setV({ groupId: g })} emptyLabel="–" className="input" /></div>
      <div className="sm:col-span-4"><label className="label" htmlFor="s-n">Hinweis</label><input id="s-n" className="input" value={v.note} onChange={(e) => setV({ note: e.target.value })} placeholder="z. B. Schlüssel liegt im Büro" /></div>
    </div>
  );
}

function SeriesTab() {
  const series = useSeries();
  const types = useDutyTypes();
  const { deleteSeries } = useDutyActions();
  const [editing, setEditing] = useState<DutySeries | 'new' | null>(null);
  return (
    <>
      <div className="mb-4 flex justify-end"><button className="btn-primary" onClick={() => setEditing('new')}><Plus className="size-4" />Serie</button></div>
      {editing && <SeriesForm key={editing === 'new' ? 'new' : editing.id} initial={editing === 'new' ? undefined : editing} types={types.data ?? []} onDone={() => setEditing(null)} />}
      <section className="card p-0">
        {series.isPending ? <Loading /> : series.data?.length ? (
          <ul className="divide-y divide-slate-100">
            {series.data.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm">
                <Repeat className="size-4 text-slate-500" />
                <span className="font-semibold text-slate-900">{s.typeName}</span>
                <span className="text-slate-600">
                  {s.intervalWeeks === 1 ? 'jeden' : `alle ${s.intervalWeeks} Wochen`} {WEEKDAY_NAMES[s.weekday]}
                  {s.startTime ? `, ${s.startTime}${s.endTime ? `–${s.endTime}` : ''}` : ''}
                </span>
                <span className="text-xs text-slate-500">ab {fmtDate(s.validFrom)}{s.validTo ? ` bis ${fmtDate(s.validTo)}` : ''} · {s.capacity} Fam. · {fmtH(s.minutes)} Std.</span>
                <span className="ml-auto flex gap-1">
                  <button className="btn-ghost size-8 px-0" aria-label="Bearbeiten" onClick={() => setEditing(s)}><Pencil className="size-4" /></button>
                  <button className="btn-ghost size-8 px-0 text-slate-500 hover:text-danger" aria-label="Löschen" onClick={() => confirm('Serie löschen? Künftige freie Termine entfallen, Termine mit Eintragungen bleiben.') && deleteSeries.mutate(s.id)}><Trash2 className="size-4" /></button>
                </span>
              </li>
            ))}
          </ul>
        ) : <Empty>Noch keine wiederkehrenden Dienste.</Empty>}
      </section>
      <ErrorText error={series.error ?? deleteSeries.error} />
    </>
  );
}

function SeriesForm({ initial, types, onDone }: { initial?: DutySeries; types: DutyType[]; onDone: () => void }) {
  const { createSeries, updateSeries } = useDutyActions();
  const active = types.filter((t) => !t.archivedAt || t.id === initial?.typeId);
  const [v, setV] = useState({
    typeId: initial?.typeId ?? active[0]?.id ?? 0,
    weekday: initial?.weekday ?? 5,
    intervalWeeks: initial?.intervalWeeks ?? 1,
    validFrom: initial?.validFrom ?? todayIso(),
    validTo: initial?.validTo ?? '',
    skipClosed: initial?.skipClosed ?? true,
    startTime: initial?.startTime ?? '',
    endTime: initial?.endTime ?? '',
    hours: initial ? String(initial.minutes / 60).replace('.', ',') : '',
    capacity: initial ? String(initial.capacity) : '',
    groupId: initial?.groupId ?? null,
    note: initial?.note ?? '',
  });
  const save = initial ? updateSeries : createSeries;
  if (!active.length) return <div className="card mb-4"><Empty>Lege zuerst eine Dienstart an.</Empty></div>;
  return (
    <form
      className="card mb-4 space-y-3 border-brand-200"
      onSubmit={(e) => {
        e.preventDefault();
        const json: SeriesInput = {
          typeId: v.typeId, weekday: v.weekday, intervalWeeks: v.intervalWeeks, validFrom: v.validFrom, validTo: v.validTo || null, skipClosed: v.skipClosed,
          startTime: v.startTime || null, endTime: v.endTime || null, groupId: v.groupId, note: v.note || null,
          ...(v.hours ? { minutes: Math.round(Number(v.hours.replace(',', '.')) * 60) } : {}), ...(v.capacity ? { capacity: Number(v.capacity) } : {}),
        };
        if (initial) updateSeries.mutate({ seriesId: initial.id, json }, { onSuccess: onDone });
        else createSeries.mutate(json, { onSuccess: onDone });
      }}
    >
      <CardHeader title={initial ? 'Serie bearbeiten' : 'Neue Serie'} description={initial ? 'Künftige freie Termine werden neu angelegt; Termine mit Eintragungen bleiben unverändert.' : 'Termine werden für die nächsten 6 Monate angelegt und laufend fortgeschrieben.'}>
        <button type="button" className="btn-ghost size-8 px-0" onClick={onDone} aria-label="Schließen"><X className="size-4" /></button>
      </CardHeader>
      <div className="grid gap-3 sm:grid-cols-6">
        <div className="sm:col-span-2">
          <label className="label" htmlFor="r-wd">Wochentag</label>
          <select id="r-wd" className="input" value={v.weekday} onChange={(e) => setV({ ...v, weekday: Number(e.target.value) })}>
            {[1, 2, 3, 4, 5, 6, 7].map((d) => <option key={d} value={d}>{WEEKDAY_NAMES[d]}</option>)}
          </select>
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="r-int">Rhythmus</label>
          <select id="r-int" className="input" value={v.intervalWeeks} onChange={(e) => setV({ ...v, intervalWeeks: Number(e.target.value) })}>
            <option value={1}>jede Woche</option><option value={2}>alle 2 Wochen</option><option value={3}>alle 3 Wochen</option><option value={4}>alle 4 Wochen</option>
          </select>
        </div>
        <div className="sm:col-span-1"><label className="label" htmlFor="r-from">ab</label><input id="r-from" type="date" className="input" required value={v.validFrom} onChange={(e) => setV({ ...v, validFrom: e.target.value })} /></div>
        <div className="sm:col-span-1"><label className="label" htmlFor="r-to">bis</label><input id="r-to" type="date" className="input" min={v.validFrom} value={v.validTo} onChange={(e) => setV({ ...v, validTo: e.target.value })} /></div>
      </div>
      <SlotFields v={v} setV={(p) => setV({ ...v, ...p })} types={active} type={active.find((t) => t.id === v.typeId)} />
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" className="accent-brand-600" checked={v.skipClosed} onChange={(e) => setV({ ...v, skipClosed: e.target.checked })} />
        an Schließtagen und Feiertagen auslassen
      </label>
      <div className="flex gap-2"><button className="btn-primary" disabled={save.isPending}>Speichern</button><button type="button" className="btn-secondary" onClick={onDone}>Abbrechen</button></div>
      <ErrorText error={save.error} />
    </form>
  );
}

function Types() {
  const types = useDutyTypes();
  const { updateType } = useDutyActions();
  const [editing, setEditing] = useState<DutyType | 'new' | null>(null);
  return (
    <>
      <div className="mb-4 flex justify-end"><button className="btn-primary" onClick={() => setEditing('new')}><Plus className="size-4" />Dienstart</button></div>
      {editing && <TypeForm key={editing === 'new' ? 'new' : editing.id} initial={editing === 'new' ? undefined : editing} onDone={() => setEditing(null)} />}
      <section className="card p-0">
        {types.isPending ? <Loading /> : types.data?.length ? (
          <ul className="divide-y divide-slate-100">
            {types.data.map((t) => (
              <li key={t.id} className={`flex flex-wrap items-center gap-3 px-5 py-3 text-sm ${t.archivedAt ? 'opacity-60' : ''}`}>
                <span className="font-semibold text-slate-900">{t.name}</span>
                <span className="text-xs text-slate-500">
                  {fmtH(t.defaultMinutes)} Std. · {t.capacity} {t.capacity === 1 ? 'Familie' : 'Familien'}
                  {t.showsInRoster ? ' · im Dienstplan' : ''}
                  {!t.countsHours ? ' · zählt nicht für Pflichtstunden' : ''}
                  {t.archivedAt ? ' · archiviert' : ''}
                </span>
                {t.description && <span className="w-full text-xs text-slate-500">{t.description}</span>}
                <span className="ml-auto flex gap-1">
                  <button className="btn-ghost size-8 px-0" aria-label="Bearbeiten" onClick={() => setEditing(t)}><Pencil className="size-4" /></button>
                  <button className="btn-ghost h-8 text-xs" onClick={() => updateType.mutate({ typeId: t.id, archived: !t.archivedAt })}>{t.archivedAt ? 'Reaktivieren' : 'Archivieren'}</button>
                </span>
              </li>
            ))}
          </ul>
        ) : <Empty hint="Dienstarten sind die wiederkehrenden Aufgaben, für die sich Familien eintragen – mit der Zahl an Stunden, die sie aufs Konto bringen.">Noch keine Dienstarten – z. B. Putzdienst, Aushilfe in der Betreuung, Einkauf, Garten.</Empty>}
      </section>
      <ErrorText error={types.error ?? updateType.error} />
    </>
  );
}

function TypeForm({ initial, onDone }: { initial?: DutyType; onDone: () => void }) {
  const { createType, updateType } = useDutyActions();
  const [v, setV] = useState({
    name: initial?.name ?? '',
    description: initial?.description ?? '',
    hours: initial ? String(initial.defaultMinutes / 60).replace('.', ',') : '2',
    capacity: initial?.capacity ?? 1,
    showsInRoster: initial?.showsInRoster ?? false,
    countsHours: initial?.countsHours ?? true,
  });
  const save = initial ? updateType : createType;
  return (
    <form
      className="card mb-4 space-y-3 border-brand-200"
      onSubmit={(e) => {
        e.preventDefault();
        const json: TypeInput = { name: v.name, description: v.description || null, defaultMinutes: Math.round(Number(v.hours.replace(',', '.')) * 60), capacity: v.capacity, showsInRoster: v.showsInRoster, countsHours: v.countsHours };
        if (initial) updateType.mutate({ typeId: initial.id, ...json }, { onSuccess: onDone });
        else createType.mutate(json, { onSuccess: onDone });
      }}
    >
      <CardHeader title={initial ? 'Dienstart bearbeiten' : 'Neue Dienstart'}><button type="button" className="btn-ghost size-8 px-0" onClick={onDone} aria-label="Schließen"><X className="size-4" /></button></CardHeader>
      <div className="grid gap-3 sm:grid-cols-6">
        <div className="sm:col-span-4"><label className="label" htmlFor="t-name">Name</label><input id="t-name" className="input" required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} placeholder="z. B. Putzdienst" /></div>
        <div className="sm:col-span-1"><label className="label" htmlFor="t-h">Std.</label><input id="t-h" className="input" inputMode="decimal" required value={v.hours} onChange={(e) => setV({ ...v, hours: e.target.value })} /></div>
        <div className="sm:col-span-1"><label className="label" htmlFor="t-c">Familien</label><input id="t-c" type="number" min={1} max={50} className="input" value={v.capacity} onChange={(e) => setV({ ...v, capacity: Number(e.target.value) })} /></div>
        <div className="sm:col-span-6"><label className="label" htmlFor="t-d">Beschreibung</label><input id="t-d" className="input" value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} placeholder="Was ist zu tun?" /></div>
      </div>
      <label className="flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" className="accent-brand-600" checked={v.showsInRoster} onChange={(e) => setV({ ...v, showsInRoster: e.target.checked })} />Aushilfe in der Betreuung – im Dienstplan zeigen</label>
      <label className="flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" className="accent-brand-600" checked={v.countsHours} onChange={(e) => setV({ ...v, countsHours: e.target.checked })} />zählt für die Pflichtstunden</label>
      <div className="flex gap-2"><button className="btn-primary" disabled={save.isPending}>Speichern</button><button type="button" className="btn-secondary" onClick={onDone}>Abbrechen</button></div>
      <ErrorText error={save.error} />
    </form>
  );
}
