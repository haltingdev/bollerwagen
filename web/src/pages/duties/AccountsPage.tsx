import { ChevronDown, Plus, Trash2 } from 'lucide-react';
import { useSearch } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import type { DutyAccount } from '../../api';
import { DownloadLink, Empty, ErrorText, exportUrl, Loading, PageHeader, RequirePermission } from '../../components/ui';
import { fmtDate, todayIso } from '../../lib/dates';
import { fmtH, useAccountDetail, useAccounts, useDutyActions } from './queries';

export function AccountsPage() {
  return (
    <RequirePermission perm="duties.manage">
      <Accounts />
    </RequirePermission>
  );
}

function Accounts() {
  const [year, setYear] = useState<number | undefined>();
  const data = useAccounts(year);
  // from the search: /dienste/konten?familie=ID opens this family's account
  const search = useSearch({ strict: false }) as { familie?: number | string };
  const linkedId = search.familie ? Number(search.familie) : null;
  const [showInactive, setShowInactive] = useState(false);
  const [open, setOpen] = useState<number | null>(linkedId);
  const linkedInactive = !!data.data?.accounts.some((a) => a.familyId === linkedId && !a.active);
  useEffect(() => {
    if (linkedInactive) setShowInactive(true);
  }, [linkedInactive]);
  const y = data.data?.year;
  const rows = (data.data?.accounts ?? []).filter((a) => showInactive || a.active);
  const sum = (k: keyof Pick<DutyAccount, 'target' | 'credited' | 'planned' | 'open'>) => rows.reduce((n, a) => n + a[k], 0);
  return (
    <>
      <PageHeader
        title="Stundenkonten"
        help={{
          label: 'Was sind Stundenkonten?',
          text: (
            <>Jede Familie hat ein Stundenkonto, damit ihr seht, wer seine Dienste schon geleistet hat und wem noch Stunden fehlen. <strong>Offen</strong> ist, was vom <strong>Soll</strong> nach geleisteten (inkl. Korrekturen) und geplanten Diensten noch fehlt. Das Soll änderst du mit Klick auf die Zahl.</>
          ),
        }}
        description={`Wie viele Pflichtstunden jede Familie schon geleistet hat. Dienste zählen nach dem Termin von selbst; Korrekturen trägst du über den Pfeil am Zeilenende ein. Standard: ${data.data?.defaultHours ?? '…'} Std. je Familie (Einstellungen → Familiendienste).`}>
        {y && (
          <div className="flex items-center gap-1">
            <button className="btn-secondary h-9" onClick={() => setYear(y.year - 1)}>‹</button>
            <span className="font-display min-w-24 text-center font-semibold">Kita-Jahr {y.label}</span>
            <button className="btn-secondary h-9" onClick={() => setYear(y.year + 1)}>›</button>
          </div>
        )}
        {y && (
          <DownloadLink href={exportUrl('list_duty_accounts', 'csv', { year: y.year }, `Stundenkonten ${y.label.replace('/', '-')}`)} title="Stundenkonten aller Familien für die Abrechnung">
            CSV
          </DownloadLink>
        )}
      </PageHeader>
      <label className="mb-3 flex items-center gap-2 text-sm text-slate-600">
        <input type="checkbox" className="accent-brand-600" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
        auch ehemalige Familien
      </label>
      {data.isPending ? <Loading /> : rows.length ? (
        <div className="card overflow-x-auto p-0">
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs font-medium text-slate-500">
                <th className="px-4 py-3">Familie</th>
                <th className="px-3 py-3 text-right">Soll</th>
                <th className="px-3 py-3 text-right">Geleistet</th>
                <th className="px-3 py-3 text-right">Geplant</th>
                <th className="px-3 py-3 text-right">Offen</th>
                <th className="w-40 px-3 py-3" />
                <th className="w-10" />
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <AccountRow key={a.familyId} a={a} year={y!.year} linked={a.familyId === linkedId} open={open === a.familyId} onToggle={() => setOpen(open === a.familyId ? null : a.familyId)} />
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-slate-200 bg-slate-50/60 text-xs font-semibold text-slate-600">
                <td className="px-4 py-2.5">{rows.length} Familien</td>
                <td className="px-3 py-2.5 text-right">{fmtH(sum('target'))}</td>
                <td className="px-3 py-2.5 text-right">{fmtH(sum('credited'))}</td>
                <td className="px-3 py-2.5 text-right">{fmtH(sum('planned'))}</td>
                <td className="px-3 py-2.5 text-right">{fmtH(sum('open'))}</td>
                <td colSpan={2} />
              </tr>
            </tfoot>
          </table>
        </div>
      ) : <div className="card"><Empty>Keine Familien.</Empty></div>}
      <ErrorText error={data.error} />
    </>
  );
}

function AccountRow({ a, year, linked, open, onToggle }: { a: DutyAccount; year: number; linked: boolean; open: boolean; onToggle: () => void }) {
  const { setTarget } = useDutyActions();
  const ref = useRef<HTMLTableRowElement>(null);
  useEffect(() => {
    if (linked) ref.current?.scrollIntoView({ block: 'center' });
  }, [linked]);
  const pct = (n: number) => (a.target ? Math.min(100, (n / a.target) * 100) : 100);
  return (
    <>
      <tr ref={ref} className={`border-b border-slate-100 ${a.active ? '' : 'opacity-60'} ${linked ? 'bg-brand-50' : ''}`}>
        <td className="px-4 py-2.5 font-medium text-slate-800">{a.familyName}</td>
        <td className="px-3 py-2.5 text-right">
          <button
            className={`rounded px-1 hover:bg-slate-100 ${a.targetOverridden ? 'font-semibold text-warning' : 'text-slate-700'}`}
            title={a.targetOverridden ? 'abweichend vom Standard – klicken zum Ändern' : 'Standard – klicken zum Ändern'}
            onClick={() => {
              const v = prompt(`Pflichtstunden für ${a.familyName} (leer = Standard)`, a.targetOverridden ? fmtH(a.target) : '');
              if (v === null) return;
              setTarget.mutate({ familyId: a.familyId, year, hours: v.trim() === '' ? null : Number(v.replace(',', '.')) });
            }}
          >
            {fmtH(a.target)}
          </button>
        </td>
        <td className="px-3 py-2.5 text-right text-slate-800">{fmtH(a.credited)}{a.corrections !== 0 && <span className="ml-1 text-xs text-slate-500">({a.corrections > 0 ? '+' : ''}{fmtH(a.corrections)})</span>}</td>
        <td className="px-3 py-2.5 text-right text-slate-500">{fmtH(a.planned)}</td>
        <td className={`px-3 py-2.5 text-right font-semibold ${a.open > 0 ? 'text-slate-900' : 'text-success'}`}>{a.target === 0 ? 'befreit' : fmtH(a.open)}</td>
        <td className="px-3 py-2.5">
          {a.target > 0 && (
            <div className="flex h-2 overflow-hidden rounded-full bg-slate-100">
              <div className="bg-brand-500" style={{ width: `${pct(a.credited)}%` }} />
              <div className="bg-brand-200" style={{ width: `${Math.max(0, pct(a.credited + a.planned) - pct(a.credited))}%` }} />
            </div>
          )}
        </td>
        <td className="pr-2">
          <button className="btn-ghost size-8 px-0" onClick={onToggle} aria-expanded={open} aria-label="Buchungen"><ChevronDown className={`size-4 transition ${open ? 'rotate-180' : ''}`} /></button>
        </td>
      </tr>
      {open && (
        <tr className="border-b border-slate-100 bg-slate-50/50">
          <td colSpan={7} className="px-4 py-3"><Bookings familyId={a.familyId} year={year} /></td>
        </tr>
      )}
      {setTarget.error ? <tr><td colSpan={7}><ErrorText error={setTarget.error} /></td></tr> : null}
    </>
  );
}

function Bookings({ familyId, year }: { familyId: number; year: number }) {
  const d = useAccountDetail(familyId, year);
  const { addCorrection, deleteCorrection } = useDutyActions();
  const [v, setV] = useState({ date: todayIso(), hours: '', note: '' });
  if (!d.data) return <ErrorText error={d.error} />;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div>
        <h3 className="eyebrow mb-1.5">Dienste</h3>
        <ul className="space-y-1 text-sm">
          {d.data.duties.map((x) => (
            <li key={x.slotId} className="flex gap-2">
              <span className="w-20 text-xs text-slate-500">{fmtDate(x.date)}</span>
              <span className={`flex-1 ${x.status === 'ausgefallen' ? 'text-slate-500 line-through' : 'text-slate-700'}`}>{x.label}{x.userName ? ` · ${x.userName}` : ''}</span>
              <span className="text-xs text-slate-500">{x.status === 'ausgefallen' ? 'ausgefallen' : !x.countsHours ? 'zählt nicht' : x.past ? `${fmtH(x.minutes)} Std.` : `geplant, ${fmtH(x.minutes)} Std.`}</span>
            </li>
          ))}
          {d.data.duties.length === 0 && <li className="text-slate-500">keine</li>}
        </ul>
      </div>
      <div>
        <h3 className="eyebrow mb-1.5">Korrekturen</h3>
        <ul className="space-y-1 text-sm">
          {d.data.corrections.map((c) => (
            <li key={c.id} className="flex items-center gap-2">
              <span className="w-20 text-xs text-slate-500">{fmtDate(c.date)}</span>
              <span className="flex-1 text-slate-700">{c.note}<span className="ml-1 text-xs text-slate-500">{c.createdBy ? `· ${c.createdBy}` : ''}</span></span>
              <span className={`font-medium ${c.minutes < 0 ? 'text-danger' : 'text-slate-800'}`}>{c.minutes > 0 ? '+' : ''}{fmtH(c.minutes)}</span>
              <button className="text-slate-300 hover:text-danger" aria-label="Korrektur löschen" onClick={() => confirm('Korrektur löschen?') && deleteCorrection.mutate({ familyId, cid: c.id })}><Trash2 className="size-3.5" /></button>
            </li>
          ))}
        </ul>
        <form
          className="mt-2 flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            addCorrection.mutate({ familyId, date: v.date, minutes: Math.round(Number(v.hours.replace(',', '.')) * 60), note: v.note }, { onSuccess: () => setV({ ...v, hours: '', note: '' }) });
          }}
        >
          <input type="date" className="input h-8 w-auto" value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} aria-label="Datum" />
          <input className="input h-8 w-20" inputMode="decimal" placeholder="± Std." required value={v.hours} onChange={(e) => setV({ ...v, hours: e.target.value })} aria-label="Stunden (negativ zum Abziehen)" />
          <input className="input h-8 min-w-40 flex-1" placeholder="Grund, z. B. Hilfe beim Umzug" required value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} aria-label="Grund" />
          <button className="btn-secondary h-8" disabled={addCorrection.isPending}><Plus className="size-3.5" />Buchen</button>
        </form>
        <ErrorText error={addCorrection.error ?? deleteCorrection.error} />
      </div>
    </div>
  );
}
