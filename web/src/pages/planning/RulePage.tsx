import { Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { ErrorText, Loading, PageHeader, Pill, RequirePermission } from '../../components/ui';
import { can, useUser } from '../../lib/auth';
import { CATEGORY_LABEL, useRule, usePlanningActions, useStaff, type Rule, type StaffRow } from './queries';

export function RulePage() {
  return (
    <RequirePermission perm="planning.view">
      <RuleView />
      <StaffCard />
    </RequirePermission>
  );
}

const numIn = (v: number | null | undefined) => (v == null ? '' : String(v).replace('.', ','));
const parse = (s: string) => {
  const n = Number(s.replace(',', '.'));
  return s.trim() === '' || !Number.isFinite(n) ? null : n;
};

function RuleView() {
  const user = useUser();
  const q = useRule();
  const { saveRule, resetRule } = usePlanningActions();
  const [draft, setDraft] = useState<Rule | null>(null);
  // the inputs are uncontrolled: a new key after discarding/saving resets them
  const [rev, setRev] = useState(0);
  useEffect(() => setDraft(q.data ? structuredClone(q.data.rule) : null), [q.data]);
  const editable = can(user, 'settings.manage');
  if (q.isPending || !draft) return <Loading />;
  const info = q.data!;
  const preset = info.preset;
  const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
  const changed = differs(draft, info.rule);
  const setRatio = (band: string, scope: string, v: string) =>
    setDraft({ ...draft, childrenPerFte: { ...draft.childrenPerFte, [band]: { ...draft.childrenPerFte[band], [scope]: parse(v) } } });
  const ratioScopes = draft.scopes.filter((s) => !s.baseScope);
  return (
    <>
      <PageHeader
        title="Regel & Team"
        description="Woraus sich der Personalbedarf errechnet: Kinder je Vollzeitstelle nach Alter und Betreuungsumfang, Zuschläge und Leitung, jeweils mit Quelle. Jeder Wert lässt sich für die Kita anpassen."
      />
      {!info.federalState && (
        <div className="notice-warning mb-6 px-3 py-2 text-sm">
          Kein Bundesland eingestellt – dann gibt es keine Vorlage. <Link to="/urlaub/verwaltung" className="font-medium underline">Bundesland festlegen</Link>
        </div>
      )}
      <div className="card mb-6" key={`${rev}-${JSON.stringify(info.rule)}`}>
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold">
              {draft.label}
              {info.custom ? <Pill className="tone-warning">angepasst</Pill> : <Pill className="tone-success">Vorlage</Pill>}
            </h2>
            {draft.asOf && <p className="text-sm text-slate-500">Rechtsstand ab {new Date(`${draft.asOf}T12:00:00`).toLocaleDateString('de-DE')}</p>}
          </div>
          {editable && info.custom && (
            <button type="button" className="btn-secondary" onClick={() => confirm('Eigene Werte verwerfen und die Vorlage des Bundeslands verwenden?') && resetRule.mutate()}>
              Auf Vorlage zurücksetzen
            </button>
          )}
        </div>
        {info.problems.length > 0 && (
          <ul className="notice-warning mb-4 list-inside list-disc px-3 py-2 text-sm">
            {info.problems.map((p) => <li key={p}>{p}</li>)}
          </ul>
        )}
        <h3 className="mb-2 text-sm font-semibold">Kinder je Vollzeitstelle</h3>
        <div className="mb-5 overflow-x-auto">
          <table className="w-full min-w-[480px] text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                <th className="py-2 pr-3 font-medium">Alter</th>
                {ratioScopes.map((s) => <th key={s.key} className="px-2 py-2 font-medium">{s.label}</th>)}
              </tr>
            </thead>
            <tbody>
              {draft.ageBands.map((b) => (
                <tr key={b.key} className="border-b border-slate-100">
                  <th scope="row" className="py-2 pr-3 text-left font-normal">{b.label}</th>
                  {ratioScopes.map((s) => {
                    const v = draft.childrenPerFte[b.key]?.[s.key] ?? null;
                    const p = preset.childrenPerFte[b.key]?.[s.key] ?? null;
                    return (
                      <td key={s.key} className="px-2 py-1.5">
                        {editable ? (
                          <input
                            className={`input w-24 tabular-nums ${p != null && v !== p ? 'border-warning' : ''}`}
                            inputMode="decimal"
                            aria-label={`Kinder je Vollzeitstelle, ${b.label}, ${s.label}`}
                            defaultValue={numIn(v)}
                            onBlur={(e) => setRatio(b.key, s.key, e.target.value)}
                          />
                        ) : (
                          <span className="tabular-nums">{numIn(v) || '–'}</span>
                        )}
                        {p != null && v !== p && <span className="ml-1 text-xs text-slate-500">Vorlage {numIn(p)}</span>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          {draft.scopes.filter((s) => s.baseScope).map((s) => (
            <p key={s.key} className="mt-2 text-xs text-slate-500">{s.label}: Schlüssel wie {draft.scopes.find((x) => x.key === s.baseScope)?.label}, dazu Zuschlag.</p>
          ))}
        </div>
        <div className="mb-5 grid gap-4 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="label">Wochenstunden einer Vollzeitstelle</span>
            <input className="input w-32" inputMode="decimal" disabled={!editable} defaultValue={numIn(draft.fullTimeHours)} onBlur={(e) => setDraft({ ...draft, fullTimeHours: parse(e.target.value) ?? draft.fullTimeHours })} />
          </label>
          <label className="block text-sm">
            <span className="label">Leitung: eine Vollzeitstelle je … Kinder (leer = nicht rechnen)</span>
            <input className="input w-32" inputMode="decimal" disabled={!editable} defaultValue={numIn(draft.leadershipChildrenPerFte)} onBlur={(e) => setDraft({ ...draft, leadershipChildrenPerFte: parse(e.target.value) })} />
          </label>
        </div>
        <h3 className="mb-2 text-sm font-semibold">Betreuungsumfang (Stunden je Tag)</h3>
        <ul className="mb-5 grid gap-1 text-sm text-slate-600 sm:grid-cols-2">
          {draft.scopes.map((s) => <li key={s.key}>{s.label.replace(/\s*\(.*\)$/, '')}: {s.above > 0 ? `über ${numIn(s.above)}` : 'bis'}{s.upTo != null ? `${s.above > 0 ? ' bis' : ''} ${numIn(s.upTo)}` : ''} Std.</li>)}
        </ul>
        {draft.surcharges.length > 0 && (
          <>
            <h3 className="mb-2 text-sm font-semibold">Zuschläge (Stellen je Kind)</h3>
            <table className="mb-5 w-full text-sm">
              <tbody>
                {draft.surcharges.map((s, i) => (
                  <tr key={s.key} className="border-b border-slate-100">
                    <td className="py-1.5 pr-3">
                      {s.label}
                      {s.minShare && <span className="text-xs text-slate-500"> · ab {Math.round(s.minShare.share * 100)} % der Kinder</span>}
                    </td>
                    <td className="py-1.5 pr-3 text-xs text-slate-500">{s.source}</td>
                    <td className="py-1.5 text-right">
                      {editable ? (
                        <input
                          className="input w-24 text-right tabular-nums"
                          inputMode="decimal"
                          aria-label={`Zuschlag ${s.label}`}
                          defaultValue={numIn(s.fte)}
                          onBlur={(e) => setDraft({ ...draft, surcharges: draft.surcharges.map((x, j) => (j === i ? { ...x, fte: parse(e.target.value) ?? x.fte } : x)) })}
                        />
                      ) : (
                        <span className="tabular-nums">{numIn(s.fte)}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        {draft.notes.length > 0 && (
          <ul className="mb-4 list-inside list-disc space-y-1 text-sm text-slate-600">
            {draft.notes.map((n) => <li key={n}>{n}</li>)}
          </ul>
        )}
        {draft.sources.length > 0 && (
          <>
            <h3 className="mb-1 text-sm font-semibold">Quellen</h3>
            <ul className="mb-4 space-y-0.5 text-sm">
              {draft.sources.map((s) => <li key={s.url}><a href={s.url} target="_blank" rel="noreferrer" className="text-brand-700 underline">{s.label}</a></li>)}
            </ul>
          </>
        )}
        {editable && (
          <div className="flex items-center justify-end gap-3 border-t border-slate-100 pt-4">
            {changed && <span className="text-sm text-slate-500">Nicht gespeichert</span>}
            <button type="button" className="btn-secondary" disabled={!changed} onClick={() => { setDraft(structuredClone(info.rule)); setRev((r) => r + 1); }}>Verwerfen</button>
            <button type="button" className="btn-primary" disabled={!changed || saveRule.isPending} onClick={() => saveRule.mutate({ ...draft, label: info.custom || !changed ? draft.label : `${draft.label}, angepasst` })}>
              Speichern
            </button>
          </div>
        )}
        <ErrorText error={saveRule.error ?? resetRule.error} />
      </div>
    </>
  );
}

function StaffCard() {
  const q = useStaff();
  return (
    <div className="card overflow-x-auto p-0">
      <div className="px-4 pt-4">
        <h2 className="text-base font-semibold">Anrechnung des Teams</h2>
        <p className="text-sm text-slate-500">Wer zählt mit welchem Anteil? Standard: Rolle Mitarbeiter = pädagogisch 100 %, Rolle Leitung = Leitung. Auszubildende z. B. mit ihrem anerkannten Anteil.</p>
      </div>
      {q.isPending ? <Loading /> : (
        <table className="mt-3 w-full min-w-[560px] text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
              <th className="px-4 py-2 font-medium">Person</th>
              <th className="px-3 py-2 font-medium">Zählt als</th>
              <th className="px-3 py-2 font-medium">Anteil</th>
              <th className="px-3 py-2 font-medium">Notiz</th>
            </tr>
          </thead>
          <tbody>
            {(q.data ?? []).filter((s) => s.active).map((s) => <StaffLine key={s.id} s={s} />)}
          </tbody>
        </table>
      )}
      <ErrorText error={q.error} />
    </div>
  );
}

function StaffLine({ s }: { s: StaffRow }) {
  const { setStaff } = usePlanningActions();
  const save = (patch: Partial<Pick<StaffRow, 'category' | 'sharePct' | 'note'>>) =>
    setStaff.mutate({ id: s.id, category: patch.category ?? s.category, sharePct: patch.sharePct ?? s.sharePct, note: patch.note !== undefined ? patch.note : s.note });
  return (
    <tr className="border-b border-slate-100">
      <td className="px-4 py-2 font-medium">
        {s.name}
        {!s.configured && <span className="ml-2 text-xs font-normal text-slate-500">Standard</span>}
      </td>
      <td className="px-3 py-2">
        <select className="input w-auto py-1" aria-label={`Zählt als, ${s.name}`} value={s.category} onChange={(e) => save({ category: e.target.value as StaffRow['category'] })}>
          {(Object.keys(CATEGORY_LABEL) as StaffRow['category'][]).map((k) => <option key={k} value={k}>{CATEGORY_LABEL[k]}</option>)}
        </select>
      </td>
      <td className="px-3 py-2">
        <span className="flex items-center gap-1">
          <input
            className="input w-20 py-1 text-right tabular-nums"
            type="number"
            min={0}
            max={100}
            aria-label={`Anteil in Prozent, ${s.name}`}
            defaultValue={s.sharePct}
            onBlur={(e) => {
              const n = Math.round(Number(e.target.value));
              if (Number.isFinite(n) && n >= 0 && n <= 100 && n !== s.sharePct) save({ sharePct: n });
            }}
          />
          %
        </span>
      </td>
      <td className="px-3 py-2">
        <input className="input py-1" aria-label={`Notiz, ${s.name}`} defaultValue={s.note ?? ''} placeholder="z. B. Ausbildung 2. Jahr" onBlur={(e) => e.target.value !== (s.note ?? '') && save({ note: e.target.value || null })} />
      </td>
    </tr>
  );
}
