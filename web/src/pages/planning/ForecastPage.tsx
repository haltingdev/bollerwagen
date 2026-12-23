import { Link } from '@tanstack/react-router';
import { Fragment, useState } from 'react';
import { DownloadLink, ErrorText, exportUrl, Loading, PageHeader, Pill, RequirePermission, Stats } from '../../components/ui';
import { can, useUser } from '../../lib/auth';
import { GROUP_COLOR } from '../../lib/groups';
import { CATEGORY_LABEL, monthLabel, monthLong, num, PROBLEM_LABEL, signed, useDetail, useForecast, usePlanningActions, useRule, type Detail, type Forecast, type View } from './queries';
import { ViewPicker } from './ViewPicker';

export function ForecastPage() {
  return (
    <RequirePermission perm="planning.view">
      <ForecastView />
    </RequirePermission>
  );
}

/** Scope without the hours in brackets, for narrow select fields */
const short = (label: string | undefined) => (label ?? '').replace(/\s*\(.*\)$/, '');

const tone = (diff: number) => (diff < -0.005 ? 'text-danger' : diff > 0.005 ? 'text-success' : 'text-slate-700');

function ForecastView() {
  const [view, setView] = useState<View>({});
  const [month, setMonth] = useState<string | null>(null);
  const f = useForecast(view);
  const rule = useRule();
  const d = f.data;
  const first = d?.months[0];
  const selected = month ?? first?.date ?? null;
  return (
    <>
      <PageHeader
        title="Belegung & Personal"
        description="Kinder je Monat (mit Zusagen) und Personalbedarf nach dem Betreuungsschlüssel, verglichen mit den vertraglichen Stunden des Teams."
      >
        <ViewPicker view={view} onChange={setView} />
        <DownloadLink
          href={exportUrl('get_staffing_forecast', 'csv', { scenario: view.scenario ?? null, includeOffers: view.includeOffers ? 'true' : null }, 'Belegung und Personal')}
          title="Vorschau je Monat als Tabelle (Excel) für Träger oder Jugendamt"
        >
          CSV
        </DownloadLink>
      </PageHeader>
      {rule.data && rule.data.problems.length > 0 && (
        <div className="notice-warning mb-6 px-3 py-2 text-sm">
          Die Regel für den Personalbedarf ist unvollständig ({rule.data.problems.length} Werte fehlen).{' '}
          <Link to="/planung/regel" className="font-medium underline">Regel ergänzen</Link>
        </div>
      )}
      {f.isPending ? <Loading /> : d && first ? (
        <>
          <Stats
            items={[
              { label: 'Kinder', value: first.children.total, hint: `${monthLong(first.date)}${first.children.planned ? ` · ${first.children.planned} geplant` : ''}` },
              { label: 'Bedarf pädagogisch', value: `${num(first.need.totalFte)} VZÄ`, hint: `${num(first.need.hours, 1)} Std./Woche` },
              { label: 'Team pädagogisch', value: `${num(first.staff.fte)} VZÄ`, hint: `${num(first.staff.hours, 1)} Std./Woche` },
              {
                label: 'Differenz',
                value: <span className={tone(first.diffFte)}>{signed(first.diffFte)}</span>,
                hint:
                  first.absence.fte > 0
                    ? `nach Ausfällen ${signed(first.absence.diffFte)}`
                    : first.diffFte < 0
                      ? `fehlen ${num(-first.diffFte * d.rule.fullTimeHours, 1)} Std./Woche`
                      : 'VZÄ über Bedarf',
                emphasis: true,
              },
            ]}
          />
          <MonthTable d={d} selected={selected} onSelect={setMonth} />
          <p className="mt-2 mb-8 text-xs text-slate-500">
            Regel: {d.rule.label}
            {d.rule.custom ? ' (angepasst)' : ''} · 1 VZÄ = {num(d.rule.fullTimeHours, 1)} Std./Woche · Stichtag ist jeweils der Monatserste. Monat anklicken für die Rechnung im Einzelnen.
          </p>
          {selected && <MonthDetail date={selected} view={view} />}
        </>
      ) : null}
      <ErrorText error={f.error} />
    </>
  );
}

function MonthTable({ d, selected, onSelect }: { d: Forecast; selected: string | null; onSelect: (m: string) => void }) {
  const ms = d.months;
  const groups = ms[0]?.groups ?? [];
  const cell = 'px-2.5 py-2 text-right tabular-nums';
  const head = (m: (typeof ms)[number]) => (
    <th key={m.date} className="px-1 py-2 text-right font-medium">
      <button
        type="button"
        onClick={() => onSelect(m.date)}
        aria-pressed={m.date === selected}
        className={`rounded-md px-1.5 py-0.5 whitespace-nowrap ${m.date === selected ? 'bg-brand-700 text-white' : 'hover:bg-slate-100'}`}
      >
        {monthLabel(m.date)}
      </button>
    </th>
  );
  const row = (label: React.ReactNode, f: (m: (typeof ms)[number]) => React.ReactNode, cls = '') => (
    <tr className={`border-b border-slate-100 ${cls}`}>
      <th scope="row" className="sticky left-0 bg-white px-4 py-2 text-left font-normal whitespace-nowrap text-slate-600">{label}</th>
      {ms.map((m) => (
        <td key={m.date} className={`${cell} ${m.date === selected ? 'bg-brand-50/60' : ''}`}>{f(m)}</td>
      ))}
    </tr>
  );
  return (
    <div className="card overflow-x-auto p-0">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-xs text-slate-500">
            <th className="sticky left-0 bg-white px-4 py-2 text-left font-medium">Monat</th>
            {ms.map(head)}
          </tr>
        </thead>
        <tbody>
          {row(<span className="font-medium text-slate-800">Kinder</span>, (m) => <span className="font-medium">{m.children.total}</span>)}
          {groups.map((g) => (
            <Fragment key={g.groupId}>
              {row(
                <span className="pl-3"><span className={`mr-2 inline-block size-2 rounded-full ${GROUP_COLOR[g.color as keyof typeof GROUP_COLOR]?.dot ?? 'bg-slate-400'}`} />{g.name}</span>,
                (m) => {
                  const x = m.groups.find((y) => y.groupId === g.groupId);
                  if (!x) return '–';
                  const over = x.capacity != null && x.children > x.capacity;
                  return <span className={over ? 'font-semibold text-danger' : ''} title={x.capacity == null ? 'Plätze nicht gepflegt' : `${x.free} frei`}>{x.children}{x.capacity != null ? <span className="text-slate-400">/{x.capacity}</span> : null}</span>;
                },
              )}
            </Fragment>
          ))}
          {ms.some((m) => m.withoutGroup.children > 0) && row(<span className="pl-3 text-slate-500">ohne Gruppe</span>, (m) => m.withoutGroup.children || '–')}
          {row(<span className="font-medium text-slate-800">Bedarf (VZÄ)</span>, (m) => num(m.need.totalFte), 'border-t border-slate-200')}
          {row('Team (VZÄ)', (m) => num(m.staff.fte))}
          {row(<span className="font-medium text-slate-800">Differenz</span>, (m) => <span className={`font-semibold ${tone(m.diffFte)}`}>{signed(m.diffFte)}</span>)}
          {ms.some((m) => m.absence.fte > 0) && (
            <>
              {row(<span className="text-slate-500">Ausfälle (VZÄ)</span>, (m) => (m.absence.fte > 0 ? <span className="text-slate-500">−{num(m.absence.fte)}</span> : '–'))}
              {row(<span className="text-slate-500">nach Ausfällen</span>, (m) => <span className={tone(m.absence.diffFte)}>{signed(m.absence.diffFte)}</span>)}
            </>
          )}
          {ms[0]?.leadership.needFte != null && row('Leitung Bedarf / Team', (m) => <span className="whitespace-nowrap">{num(m.leadership.needFte)} / {num(m.leadership.staffFte)}</span>, 'text-slate-500')}
          {ms.some((m) => Object.values(m.problems).some((n) => n > 0)) &&
            row(
              <span className="text-warning">Fehlende Angaben</span>,
              (m) => {
                const n = m.problems.noBirthDate + m.problems.noScope + m.problems.noRatio + m.problems.staffWithoutHours;
                return n ? <span className="text-warning">{n}</span> : '–';
              },
            )}
        </tbody>
      </table>
    </div>
  );
}

/** in the order of the staffing rule, unknown keys last: the server does not promise an order */
function inOrder(values: Record<string, number>, rule: { key: string }[]) {
  const place = (k: string) => (rule.findIndex((x) => x.key === k) + 1 || rule.length + 1);
  return Object.entries(values).sort(([a], [b]) => place(a) - place(b));
}

function MonthDetail({ date, view }: { date: string; view: View }) {
  const user = useUser();
  const d = useDetail(date, view);
  const rule = useRule();
  const r = rule.data?.rule;
  const canEdit = can(user, 'families.manage');
  if (d.isPending || !r) return <Loading />;
  if (!d.data) return <ErrorText error={d.error} />;
  const x = d.data;
  const s = x.summary;
  const band = (k: string | null) => r.ageBands.find((b) => b.key === k)?.label ?? '–';
  const surchargeLabel = (k: string) => r.surcharges.find((z) => z.key === k)?.label ?? k;
  const problemsShown = s.problems.noBirthDate + s.problems.noScope + s.problems.noRatio + s.problems.staffWithoutHours > 0;
  return (
    <section aria-labelledby="detail-title">
      <h2 id="detail-title" className="section-title mb-3">Rechnung {monthLong(date)}</h2>
      <div className="mb-6 grid gap-4 lg:grid-cols-3">
        <div className="card text-sm">
          <h3 className="mb-2 font-semibold">Bedarf</h3>
          <dl className="space-y-1">
            <div className="flex justify-between"><dt className="text-slate-500">Grundbedarf nach Alter und Umfang</dt><dd className="tabular-nums">{num(s.need.baseFte, 3)}</dd></div>
            {inOrder(s.need.surcharges, r.surcharges).map(([k, v]) => (
              <div key={k} className="flex justify-between"><dt className="text-slate-500">Zuschlag {surchargeLabel(k)}</dt><dd className="tabular-nums">{num(v, 3)}</dd></div>
            ))}
            <div className="flex justify-between border-t border-slate-100 pt-1 font-medium"><dt>Gesamt</dt><dd className="tabular-nums">{num(s.need.totalFte, 3)} VZÄ</dd></div>
            {s.leadership.needFte != null && <div className="flex justify-between text-slate-500"><dt>Leitung (getrennt)</dt><dd className="tabular-nums">{num(s.leadership.needFte, 3)} VZÄ</dd></div>}
          </dl>
        </div>
        <div className="card text-sm">
          <h3 className="mb-2 font-semibold">Kinder nach Alter</h3>
          <ul className="space-y-1">
            {inOrder(s.children.byAgeBand, r.ageBands).map(([k, n]) => (
              <li key={k} className="flex justify-between"><span className="text-slate-500">{k === 'unknown' ? 'ohne Angabe' : band(k)}</span><span className="tabular-nums">{n}</span></li>
            ))}
          </ul>
          <h3 className="mt-3 mb-2 font-semibold">nach Umfang</h3>
          <ul className="space-y-1">
            {inOrder(s.children.byScope, r.scopes).map(([k, n]) => (
              <li key={k} className="flex justify-between"><span className="text-slate-500">{r.scopes.find((z) => z.key === k)?.label ?? 'ohne Angabe'}</span><span className="tabular-nums">{n}</span></li>
            ))}
          </ul>
        </div>
        <div className="card text-sm">
          <h3 className="mb-2 font-semibold">Gruppen</h3>
          <ul className="space-y-1.5">
            {s.groups.map((g) => (
              <li key={g.groupId}>
                <div className="flex justify-between gap-2">
                  <span className="font-medium">{g.name}</span>
                  <span className="tabular-nums">{g.children}{g.capacity != null ? ` von ${g.capacity}` : ''} Kinder</span>
                </div>
                <div className="flex justify-between gap-2 text-xs text-slate-500 tabular-nums">
                  <span>Bedarf {num(g.needFte)} VZÄ</span>
                  <span className={g.staffFte - g.needFte < -0.005 ? 'text-danger' : ''}>Stammteam {num(g.staffFte)} VZÄ</span>
                </div>
              </li>
            ))}
            {s.poolFte > 0 && <li className="flex justify-between text-slate-500"><span>ohne Stammgruppe</span><span className="tabular-nums">{num(s.poolFte)} VZÄ</span></li>}
          </ul>
        </div>
      </div>
      {problemsShown && (
        <div className="notice-warning mb-4 px-3 py-2 text-sm">
          Fehlende Angaben zählen nicht im Bedarf mit:
          {s.problems.noBirthDate > 0 && ` ${s.problems.noBirthDate} ohne Geburtsdatum,`}
          {s.problems.noScope > 0 && ` ${s.problems.noScope} ohne Betreuungsumfang,`}
          {s.problems.noRatio > 0 && ` ${s.problems.noRatio} ohne Schlüssel in der Regel,`}
          {s.problems.staffWithoutHours > 0 && ` ${s.problems.staffWithoutHours} im Team ohne Wochenarbeitszeit`}.
        </div>
      )}
      <ChildTable x={x} canEdit={canEdit} band={band} surchargeLabel={surchargeLabel} />
      <StaffTable x={x} />
    </section>
  );
}

function ChildTable({ x, canEdit, band, surchargeLabel }: { x: Detail; canEdit: boolean; band: (k: string | null) => string; surchargeLabel: (k: string) => string }) {
  const rule = useRule().data!.rule;
  const { setChild } = usePlanningActions();
  return (
    <div className="card mb-6 overflow-x-auto p-0">
      <table className="w-full min-w-[760px] text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-left text-xs font-medium text-slate-500">
            <th className="px-4 py-2.5">Kind</th>
            <th className="px-3 py-2.5 text-right">Bedarf VZÄ</th>
            <th className="px-3 py-2.5">Alter</th>
            <th className="px-3 py-2.5">Umfang</th>
            <th className="px-3 py-2.5">Merkmale</th>
          </tr>
        </thead>
        <tbody>
          {x.children.map((c) => {
            const editable = canEdit && c.source === 'child' && c.id != null;
            return (
              <tr key={c.key} className="border-b border-slate-100 align-top">
                <td className="px-4 py-2 whitespace-nowrap">
                  {c.source === 'child' && c.id ? <Link to="/kinder/$id" params={{ id: String(c.id) }} className="font-medium hover:underline">{c.name}</Link> : <span className="font-medium">{c.name}</span>}
                  {c.source !== 'child' && <Pill className="tone-info ml-2">{c.source === 'application' ? 'Zusage' : 'Szenario'}</Pill>}
                  {c.problem && <div className="text-xs text-warning">{PROBLEM_LABEL[c.problem]}</div>}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {num(c.totalFte, 3)}
                  {c.surcharges.length > 0 && <div className="text-xs text-slate-500">inkl. {c.surcharges.map((z) => `${surchargeLabel(z.key)} ${num(z.fte, 3)}`).join(', ')}</div>}
                </td>
                <td className="px-3 py-2 text-slate-600">{band(c.ageBand)}</td>
                <td className="px-3 py-2">
                  {editable ? (
                    <select
                      aria-label={`Betreuungsumfang ${c.name}`}
                      className="input w-auto py-1 text-sm"
                      value={c.scopeSet ? (c.scope ?? '') : ''}
                      onChange={(e) => setChild.mutate({ id: c.id!, careScope: e.target.value || null, flags: c.flags })}
                    >
                      <option value="">{!c.scopeSet && c.scope ? `${short(rule.scopes.find((s) => s.key === c.scope)?.label)} (aus Std.)` : 'aus Wochenstunden'}</option>
                      {rule.scopes.map((s) => <option key={s.key} value={s.key}>{short(s.label)}</option>)}
                    </select>
                  ) : (
                    <span className="text-slate-600">{rule.scopes.find((s) => s.key === c.scope)?.label ?? '–'}</span>
                  )}
                </td>
                <td className="min-w-[17rem] px-3 py-2">
                  <div className="flex flex-wrap gap-1.5">
                    {rule.flags.map((fl) => {
                      const on = c.flags.includes(fl.key);
                      if (!editable && !on) return null;
                      return editable ? (
                        <button
                          key={fl.key}
                          type="button"
                          title={fl.hint}
                          aria-pressed={on}
                          onClick={() => setChild.mutate({ id: c.id!, careScope: c.scopeSet ? c.scope : null, flags: on ? c.flags.filter((k) => k !== fl.key) : [...c.flags, fl.key] })}
                          className={`badge cursor-pointer transition ${on ? 'tone-brand' : 'border border-dashed border-slate-300 bg-transparent text-slate-500 hover:border-slate-400 hover:text-slate-700'}`}
                        >
                          {fl.label}
                        </button>
                      ) : (
                        <Pill key={fl.key} className="tone-brand">{fl.label}</Pill>
                      );
                    })}
                    {!editable && c.flags.length === 0 && <span className="text-xs text-slate-500">–</span>}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {x.children.length === 0 && <p className="p-4 text-sm text-slate-500">Keine Kinder in diesem Monat.</p>}
    </div>
  );
}

function StaffTable({ x }: { x: Detail }) {
  return (
    <div className="card overflow-x-auto p-0">
      <table className="w-full min-w-[560px] text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-left text-xs font-medium text-slate-500">
            <th className="px-4 py-2.5">Team</th>
            <th className="px-3 py-2.5">Anrechnung</th>
            <th className="px-3 py-2.5 text-right">Std./Woche</th>
            <th className="px-3 py-2.5 text-right">VZÄ</th>
            <th className="px-3 py-2.5 text-right">Ausfall</th>
          </tr>
        </thead>
        <tbody>
          {x.staff.map((s) => (
            <tr key={s.key} className="border-b border-slate-100">
              <td className="px-4 py-2 font-medium">
                {s.name}
                {s.source === 'scenario' && <Pill className="tone-info ml-2">Szenario</Pill>}
              </td>
              <td className="px-3 py-2 text-slate-600">{CATEGORY_LABEL[s.category]}{s.sharePct !== 100 ? ` · ${s.sharePct} %` : ''}</td>
              <td className="px-3 py-2 text-right tabular-nums">{s.weeklyHours == null ? <span className="text-warning">fehlt</span> : num(s.weeklyHours, 1)}</td>
              <td className="px-3 py-2 text-right tabular-nums">{num(s.fte, 3)}</td>
              <td className="px-3 py-2 text-right text-slate-500 tabular-nums">{s.absentShare > 0 ? `${Math.round(s.absentShare * 100)} %` : '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="border-t border-slate-100 px-4 py-2.5 text-xs text-slate-500">
        Ausfall: Anteil der Arbeitstage im Monat mit eingetragenem Urlaub oder Krankheit (beantragter Urlaub zählt noch nicht). Wochenarbeitszeit pflegen unter <Link to="/urlaub/verwaltung" className="underline">Urlaub & Schließzeiten</Link>, Anrechnung unter <Link to="/planung/regel" className="underline">Regel & Team</Link>.
      </p>
    </div>
  );
}
