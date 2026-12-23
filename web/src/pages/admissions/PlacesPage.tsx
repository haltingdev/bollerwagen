import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { can, useUser } from '../../lib/auth';
import { Empty, ErrorText, Loading, PageHeader, RequirePermission } from '../../components/ui';
import { fmtDate } from '../../lib/dates';
import { GROUP_COLOR } from '../../lib/groups';
import { usePlaces } from './queries';

export function PlacesPage() {
  return (
    <RequirePermission perm="admissions.manage">
      <Places />
    </RequirePermission>
  );
}

/** Free places per group on a reference date (default: start of the next kita year) */
function Places() {
  const user = useUser();
  const [date, setDate] = useState<string | undefined>();
  const q = usePlaces(date);
  const d = q.data;
  return (
    <>
      <PageHeader title="Platzplanung" description="Plätze je Gruppe minus betreute Kinder und Zusagen, die noch nicht übernommen sind. Angebote sind noch offen und zählen nicht als belegt.">
        <label className="flex items-center gap-2 text-sm text-slate-600">
          Stichtag
          <input type="date" className="input w-auto" value={date ?? d?.date ?? ''} onChange={(e) => setDate(e.target.value || undefined)} />
        </label>
      </PageHeader>
      {q.isPending ? <Loading /> : d ? (
        <div className="card overflow-x-auto p-0">
          <table className="w-full min-w-[560px] text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs font-medium text-slate-500">
                <th className="px-4 py-3">Gruppe am {fmtDate(d.date)}</th>
                <th className="px-3 py-3 text-right">Plätze</th>
                <th className="px-3 py-3 text-right">Betreut</th>
                <th className="px-3 py-3 text-right">Zugesagt</th>
                <th className="px-3 py-3 text-right">Frei</th>
                <th className="px-3 py-3 text-right">Angebote offen</th>
              </tr>
            </thead>
            <tbody>
              {d.groups.map((g) => (
                <tr key={g.groupId} className="border-b border-slate-100">
                  <td className="px-4 py-2.5 font-medium text-slate-800"><span className={`mr-2 inline-block size-2 rounded-full ${GROUP_COLOR[g.color as keyof typeof GROUP_COLOR]?.dot ?? 'bg-slate-400'}`} />{g.name}</td>
                  <td className="px-3 py-2.5 text-right">{g.capacity ?? '–'}</td>
                  <td className="px-3 py-2.5 text-right">{g.occupied}</td>
                  <td className="px-3 py-2.5 text-right">{g.promised}</td>
                  <td className={`px-3 py-2.5 text-right font-semibold ${g.free === null ? 'text-slate-500' : g.free > 0 ? 'text-success' : g.free < 0 ? 'text-danger' : 'text-slate-700'}`}>{g.free ?? 'Plätze nicht gepflegt'}</td>
                  <td className="px-3 py-2.5 text-right text-slate-500">{g.offered}</td>
                </tr>
              ))}
              {(d.withoutGroup.occupied > 0 || d.withoutGroup.promised > 0 || d.withoutGroup.offered > 0) && (
                <tr className="text-slate-500">
                  <td className="px-4 py-2.5 text-slate-500">ohne Gruppe</td>
                  <td />
                  <td className="px-3 py-2.5 text-right">{d.withoutGroup.occupied}</td>
                  <td className="px-3 py-2.5 text-right">{d.withoutGroup.promised}</td>
                  <td />
                  <td className="px-3 py-2.5 text-right">{d.withoutGroup.offered}</td>
                </tr>
              )}
            </tbody>
          </table>
          {d.groups.length === 0 && <Empty>Noch keine Gruppen angelegt.</Empty>}
        </div>
      ) : null}
      {can(user, 'planning.view') && (
        <p className="mt-3 text-sm text-slate-500">
          Monat für Monat mit Personalbedarf und Szenarien: <Link to="/planung" className="text-brand-700 underline">Belegung & Personal</Link>
        </p>
      )}
      <ErrorText error={q.error} />
    </>
  );
}
