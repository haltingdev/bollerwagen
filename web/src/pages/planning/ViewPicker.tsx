import { useScenarios, type View } from './queries';

/** Real data or a scenario; include open offers of places */
export function ViewPicker({ view, onChange }: { view: View; onChange: (v: View) => void }) {
  const scenarios = useScenarios();
  return (
    <>
      <label className="flex items-center gap-2 text-sm text-slate-600">
        Stand
        <select
          className="input w-auto"
          value={view.scenario ?? ''}
          onChange={(e) => onChange({ ...view, scenario: e.target.value ? Number(e.target.value) : null })}
        >
          <option value="">Echte Daten</option>
          {(scenarios.data ?? []).map((s) => (
            <option key={s.id} value={s.id}>Szenario: {s.name}</option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-2 text-sm text-slate-600">
        <input type="checkbox" checked={!!view.includeOffers} onChange={(e) => onChange({ ...view, includeOffers: e.target.checked })} />
        offene Angebote mitrechnen
      </label>
    </>
  );
}
