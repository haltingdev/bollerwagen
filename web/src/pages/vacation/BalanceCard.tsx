import type { Balance } from '../../api';
import { StatTile } from '../../components/ui';
import { fmtNum } from '../../lib/dates';

/**
 * Vacation account: large tile with the days available plus a breakdown with bars.
 * Colours match the status colours (approved = green, requested = amber).
 */
export function BalanceCard({ balance: b }: { balance: Balance }) {
  const segments = [
    { label: 'Schließzeit', value: b.closureDays, bar: 'bg-sky-400' },
    { label: 'Genommen', value: b.taken, bar: 'bg-emerald-400' },
    { label: 'Beantragt', value: b.pending, bar: 'bg-amber-300' },
  ];
  const pct = (n: number) => (b.total > 0 ? `${Math.max(0, Math.min(100, (n / b.total) * 100))}%` : '0%');

  return (
    <div>
      {!b.entitlementSet && (
        <p className="mb-3 notice-warning px-3 py-2 text-sm">
          Für {b.year} ist noch kein Urlaubsanspruch hinterlegt.
        </p>
      )}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <StatTile
          emphasis
          label={`Verfügbar ${b.year}`}
          value={fmtNum(b.available)}
          hint={`von ${fmtNum(b.total)} Tagen insgesamt`}
        />
        <div className="card flex flex-col justify-between gap-5">
          <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
            <Mini label="Anspruch" value={b.entitlement} sub={b.carriedOver ? `+ ${fmtNum(b.carriedOver)} Übertrag` : undefined} />
            <Mini label="Schließzeit" value={b.closureDays} />
            <Mini label="Genommen" value={b.taken} sub={b.sickCredit ? `${fmtNum(b.sickCredit)} wegen Krankheit gutgeschrieben` : undefined} />
            <Mini label="Beantragt" value={b.pending} />
          </div>
          {b.total > 0 && (
            <div>
              <div className="flex h-2.5 overflow-hidden rounded-full bg-brand-100" role="img" aria-label="Verteilung des Urlaubs">
                {segments.map((s) => (
                  <div key={s.label} className={s.bar} style={{ width: pct(s.value) }} title={`${s.label}: ${fmtNum(s.value)}`} />
                ))}
              </div>
              <div className="mt-2 flex justify-between text-xs text-slate-500">
                <span>verplant {fmtNum(b.closureDays + b.taken + b.pending)}</span>
                <span className="text-brand-700">frei {fmtNum(b.available)}</span>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Mini({ label, value, sub }: { label: string; value: number; sub?: string }) {
  return (
    <div className="min-w-0">
      <div className="truncate text-xs font-medium text-slate-500">{label}</div>
      <div className="font-display mt-1 text-2xl font-semibold text-slate-900 tabular-nums">{fmtNum(value)}</div>
      {sub && <div className="text-xs text-slate-500">{sub}</div>}
    </div>
  );
}
