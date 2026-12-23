import { useState } from 'react';
import { Empty, ErrorText, Loading, PageHeader, RequirePermission } from '../../components/ui';
import { fmtDate, todayIso } from '../../lib/dates';
import { useGroups } from '../../lib/groups';
import { monthLabel, num, signed, useDetail, useForecast, usePlanningActions, useRule, useScenarios, useStaff, type Scenario, type ScenarioChange } from './queries';

export function ScenariosPage() {
  return (
    <RequirePermission perm="planning.view">
      <Scenarios />
    </RequirePermission>
  );
}

function Scenarios() {
  const list = useScenarios();
  const { createScenario } = usePlanningActions();
  const [selected, setSelected] = useState<number | null>(null);
  const [name, setName] = useState('');
  const current = list.data?.find((s) => s.id === selected) ?? list.data?.[0] ?? null;
  return (
    <>
      <PageHeader title="Szenarien" description="Was wäre, wenn: Kinder dazu oder weg, Team ändert Stunden, mehr Plätze. Echte Daten bleiben unverändert." />
      <div className="grid gap-6 lg:grid-cols-[260px_1fr]">
        <div className="space-y-3">
          <ul className="card divide-y divide-slate-100 p-0">
            {(list.data ?? []).map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => setSelected(s.id)}
                  aria-current={current?.id === s.id}
                  className={`block w-full px-4 py-2.5 text-left text-sm ${current?.id === s.id ? 'bg-brand-50 font-medium text-brand-800' : 'hover:bg-slate-50'}`}
                >
                  {s.name}
                  <span className="block text-xs font-normal text-slate-500">{s.changes.length === 1 ? '1 Änderung' : `${s.changes.length} Änderungen`}</span>
                </button>
              </li>
            ))}
            {list.data?.length === 0 && <li className="px-4 py-3 text-sm text-slate-500">Noch keine Szenarien.</li>}
          </ul>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!name.trim()) return;
              createScenario.mutate({ name: name.trim(), changes: [] }, { onSuccess: (s) => { setSelected(s.id); setName(''); } });
            }}
          >
            <input className="input" placeholder="Neues Szenario" aria-label="Name des neuen Szenarios" value={name} onChange={(e) => setName(e.target.value)} />
            <button className="btn-primary" disabled={!name.trim() || createScenario.isPending}>Anlegen</button>
          </form>
          <ErrorText error={createScenario.error} />
        </div>
        <div className="min-w-0">
          {list.isPending ? <Loading /> : current ? <Editor key={current.id} s={current} /> : <Empty hint="Lege links ein Szenario an, z. B. „Krippe aufstocken 2027“.">Kein Szenario ausgewählt.</Empty>}
        </div>
      </div>
    </>
  );
}

const KIND_LABEL: Record<ScenarioChange['kind'], string> = {
  add_child: 'Kind kommt dazu',
  end_child: 'Kind geht',
  change_child: 'Kind ändert Umfang/Gruppe',
  skip_application: 'Zusage fällt weg',
  add_staff: 'Person kommt dazu',
  end_staff: 'Person geht',
  change_staff: 'Person ändert Stunden',
  capacity: 'Plätze einer Gruppe ändern',
};

function Editor({ s }: { s: Scenario }) {
  const { updateScenario, deleteScenario } = usePlanningActions();
  const real = useForecast({});
  const sim = useForecast({ scenario: s.id });
  const kids = useDetail(`${todayIso().slice(0, 7)}-01`, {});
  const staff = useStaff();
  const groups = useGroups();
  const rule = useRule();
  const childName = (id: number) => kids.data?.children.find((c) => c.id === id && c.source === 'child')?.name ?? `Kind ${id}`;
  const staffName = (id: number) => staff.data?.find((p) => p.id === id)?.name ?? `Person ${id}`;
  const groupName = (id: number | null | undefined) => (id ? (groups.data?.find((g) => g.id === id)?.name ?? '') : '');
  const scopeLabel = (k: string | null | undefined) => rule.data?.rule.scopes.find((x) => x.key === k)?.label ?? k ?? '';
  const describe = (c: ScenarioChange): string => {
    switch (c.kind) {
      case 'add_child': return `${c.label}, geb. ${fmtDate(c.birthDate)}, ab ${fmtDate(c.from)}${c.to ? ` bis ${fmtDate(c.to)}` : ''} · ${scopeLabel(c.scope)}${c.groupId ? ` · ${groupName(c.groupId)}` : ''}`;
      case 'end_child': return `${childName(c.childId)} ab ${fmtDate(c.from)}`;
      case 'change_child': return `${childName(c.childId)} ab ${fmtDate(c.from)}${c.scope !== undefined ? ` · ${scopeLabel(c.scope)}` : ''}${c.groupId ? ` · ${groupName(c.groupId)}` : ''}`;
      case 'skip_application': return `Bewerbung ${c.applicationId}`;
      case 'add_staff': return `${c.label}, ${num(c.weeklyHours, 1)} Std./Woche ab ${fmtDate(c.from)}${c.to ? ` bis ${fmtDate(c.to)}` : ''}${c.category === 'leitung' ? ' · Leitung' : ''}`;
      case 'end_staff': return `${staffName(c.userId)} ab ${fmtDate(c.from)}`;
      case 'change_staff': return `${staffName(c.userId)} ab ${fmtDate(c.from)}: ${num(c.weeklyHours, 1)} Std./Woche`;
      case 'capacity': return `${groupName(c.groupId)} ab ${fmtDate(c.from)}: ${c.capacity ?? 'ohne Angabe'} Plätze`;
    }
  };
  const save = (changes: ScenarioChange[]) => updateScenario.mutate({ id: s.id, changes });
  return (
    <div className="space-y-6">
      <div className="card">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">{s.name}</h2>
            {s.note && <p className="text-sm text-slate-500">{s.note}</p>}
          </div>
          <button
            type="button"
            className="link-danger text-sm"
            onClick={() => {
              if (confirm(`Szenario „${s.name}“ löschen?`)) deleteScenario.mutate(s.id);
            }}
          >
            Szenario löschen
          </button>
        </div>
        <ul className="mb-4 divide-y divide-slate-100 text-sm">
          {s.changes.map((c) => (
            <li key={c.id} className="flex items-start justify-between gap-3 py-2">
              <div>
                <span className="font-medium">{KIND_LABEL[c.kind]}</span>
                <span className="block text-slate-600">{describe(c)}</span>
              </div>
              <button type="button" className="btn-ghost text-xs" onClick={() => save(s.changes.filter((x) => x.id !== c.id))}>Entfernen</button>
            </li>
          ))}
          {s.changes.length === 0 && <li className="py-2 text-slate-500">Noch keine Änderungen – unten hinzufügen.</li>}
        </ul>
        <AddChange
          onAdd={(c) => save([...s.changes, c])}
          kids={(kids.data?.children ?? []).filter((c) => c.source === 'child' && c.id != null).map((c) => ({ id: c.id!, name: c.name }))}
          staff={(staff.data ?? []).filter((p) => p.active).map((p) => ({ id: p.id, name: p.name }))}
          groups={(groups.data ?? []).map((g) => ({ id: g.id, name: g.name }))}
          scopes={rule.data?.rule.scopes ?? []}
        />
        <ErrorText error={updateScenario.error} />
      </div>
      <div className="card overflow-x-auto p-0">
        <h3 className="px-4 pt-4 font-semibold">Vergleich mit den echten Daten</h3>
        {real.data && sim.data ? (
          <table className="mt-2 w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs text-slate-500">
                <th className="sticky left-0 bg-white px-4 py-2 text-left font-medium">Monat</th>
                {sim.data.months.map((m) => <th key={m.date} className="px-2.5 py-2 text-right font-medium whitespace-nowrap">{monthLabel(m.date)}</th>)}
              </tr>
            </thead>
            <tbody>
              {[
                { label: 'Kinder echt', f: (i: number) => real.data.months[i]?.children.total ?? '–' },
                { label: 'Kinder Szenario', f: (i: number) => sim.data.months[i]?.children.total ?? '–' },
                { label: 'Differenz echt (VZÄ)', f: (i: number) => { const v = real.data.months[i]?.diffFte; return v == null ? '–' : <span className={v < -0.005 ? 'text-danger' : ''}>{signed(v)}</span>; } },
                { label: 'Differenz Szenario (VZÄ)', f: (i: number) => { const v = sim.data.months[i]?.diffFte; return v == null ? '–' : <span className={`font-semibold ${v < -0.005 ? 'text-danger' : 'text-success'}`}>{signed(v)}</span>; } },
              ].map((r) => (
                <tr key={r.label} className="border-b border-slate-100">
                  <th scope="row" className="sticky left-0 bg-white px-4 py-2 text-left font-normal whitespace-nowrap text-slate-600">{r.label}</th>
                  {sim.data.months.map((m, i) => <td key={m.date} className="px-2.5 py-2 text-right tabular-nums">{r.f(i)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        ) : <Loading />}
      </div>
    </div>
  );
}

type Opt = { id: number; name: string };

function AddChange({ onAdd, kids, staff, groups, scopes }: { onAdd: (c: ScenarioChange) => void; kids: Opt[]; staff: Opt[]; groups: Opt[]; scopes: { key: string; label: string }[] }) {
  const [kind, setKind] = useState<ScenarioChange['kind']>('add_child');
  const [v, setV] = useState<Record<string, string>>({});
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value });
  const id = () => Math.random().toString(36).slice(2, 10);
  const groupId = v.groupId ? Number(v.groupId) : null;
  const build = (): ScenarioChange | null => {
    const from = v.from;
    if (!from) return null;
    switch (kind) {
      case 'add_child':
        return v.label && v.birthDate && v.scope ? { kind, id: id(), label: v.label, birthDate: v.birthDate, from, to: v.to || null, scope: v.scope, groupId } : null;
      case 'end_child':
        return v.childId ? { kind, id: id(), childId: Number(v.childId), from } : null;
      case 'change_child':
        return v.childId && (v.scope || groupId) ? { kind, id: id(), childId: Number(v.childId), from, ...(v.scope ? { scope: v.scope } : {}), ...(groupId ? { groupId } : {}) } : null;
      case 'add_staff':
        return v.label && Number(v.hours) > 0 ? { kind, id: id(), label: v.label, weeklyHours: Number(v.hours), category: v.category === 'leitung' ? 'leitung' : 'paedagogisch', from, to: v.to || null, groupId } : null;
      case 'end_staff':
        return v.userId ? { kind, id: id(), userId: Number(v.userId), from } : null;
      case 'change_staff':
        return v.userId && v.hours !== undefined && v.hours !== '' ? { kind, id: id(), userId: Number(v.userId), from, weeklyHours: Number(v.hours) } : null;
      case 'capacity':
        return groupId && v.capacity ? { kind, id: id(), groupId, from, capacity: Number(v.capacity) } : null;
      default:
        return null;
    }
  };
  const change = build();
  const field = (label: string, el: React.ReactNode) => (
    <label className="block text-sm">
      <span className="label">{label}</span>
      {el}
    </label>
  );
  const kidSelect = field('Kind', <select className="input" value={v.childId ?? ''} onChange={set('childId')}><option value="">auswählen</option>{kids.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}</select>);
  const staffSelect = field('Person', <select className="input" value={v.userId ?? ''} onChange={set('userId')}><option value="">auswählen</option>{staff.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}</select>);
  const groupSelect = field('Gruppe', <select className="input" value={v.groupId ?? ''} onChange={set('groupId')}><option value="">keine/unverändert</option>{groups.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}</select>);
  const scopeSelect = (optional: boolean) => field('Betreuungsumfang', <select className="input" value={v.scope ?? ''} onChange={set('scope')}><option value="">{optional ? 'unverändert' : 'auswählen'}</option>{scopes.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}</select>);
  return (
    <form
      className="rounded-xl border border-slate-200 bg-slate-50/60 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (change) {
          onAdd(change);
          setV({});
        }
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {field('Änderung', <select className="input" value={kind} onChange={(e) => { setKind(e.target.value as ScenarioChange['kind']); setV({}); }}>{(Object.keys(KIND_LABEL) as ScenarioChange['kind'][]).filter((k) => k !== 'skip_application').map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select>)}
        {field(kind === 'end_child' || kind === 'end_staff' ? 'Ab (erster Tag ohne)' : 'Ab', <input type="date" className="input" value={v.from ?? ''} onChange={set('from')} />)}
        {(kind === 'add_child' || kind === 'add_staff') && field('Bis (optional)', <input type="date" className="input" value={v.to ?? ''} onChange={set('to')} />)}
        {kind === 'add_child' && (
          <>
            {field('Bezeichnung', <input className="input" placeholder="z. B. Geschwisterkind" value={v.label ?? ''} onChange={set('label')} />)}
            {field('Geburtsdatum', <input type="date" className="input" value={v.birthDate ?? ''} onChange={set('birthDate')} />)}
            {scopeSelect(false)}
            {groupSelect}
          </>
        )}
        {kind === 'end_child' && kidSelect}
        {kind === 'change_child' && (<>{kidSelect}{scopeSelect(true)}{groupSelect}</>)}
        {kind === 'add_staff' && (
          <>
            {field('Bezeichnung', <input className="input" placeholder="z. B. neue Fachkraft" value={v.label ?? ''} onChange={set('label')} />)}
            {field('Std./Woche', <input type="number" step="0.5" min="0" className="input" value={v.hours ?? ''} onChange={set('hours')} />)}
            {field('Anrechnung', <select className="input" value={v.category ?? 'paedagogisch'} onChange={set('category')}><option value="paedagogisch">Pädagogisch</option><option value="leitung">Leitung</option></select>)}
            {groupSelect}
          </>
        )}
        {kind === 'end_staff' && staffSelect}
        {kind === 'change_staff' && (<>{staffSelect}{field('Neue Std./Woche', <input type="number" step="0.5" min="0" className="input" value={v.hours ?? ''} onChange={set('hours')} />)}</>)}
        {kind === 'capacity' && (<>{groupSelect}{field('Plätze', <input type="number" min="0" className="input" value={v.capacity ?? ''} onChange={set('capacity')} />)}</>)}
      </div>
      <div className="mt-3 flex justify-end">
        <button className="btn-primary" disabled={!change}>Hinzufügen</button>
      </div>
    </form>
  );
}
