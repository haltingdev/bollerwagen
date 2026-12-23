import { Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import type { RosterTemplate } from '../../api';
import { Avatar, Empty, ErrorText, Loading, PageHeader, RequirePermission } from '../../components/ui';
import { GROUP_COLOR, GroupSelect, useGroups } from '../../lib/groups';
import { ShiftEditor } from './ShiftEditor';
import { effectiveGroup, ShiftGroupDot } from './WeekPage';
import { fmtHours, fmtTime, shiftMinutes, useSaveTemplateDay, useTemplate, WEEKDAY_NAMES } from './queries';

const WEEKDAYS = [1, 2, 3, 4, 5];

export function TemplatePage() {
  return (
    <RequirePermission perm="roster.edit">
      <Template />
    </RequirePermission>
  );
}

function Template() {
  const template = useTemplate();
  const save = useSaveTemplateDay();
  const [sel, setSel] = useState<{ userId: number; weekday: number } | null>(null);
  const [groupFilter, setGroupFilter] = useState<number | null>(null);
  const hasGroups = !!useGroups().data?.length;

  return (
    <>
      <PageHeader
        title="Vorlage"
        description="Die übliche Woche: wer an welchem Wochentag wann arbeitet. Zum Ändern auf eine Zelle klicken. Neue Wochen im Dienstplan entstehen daraus; schon angelegte Wochen bleiben, wie sie sind."
      >
        {hasGroups && <GroupSelect value={groupFilter} onChange={setGroupFilter} emptyLabel="Alle Gruppen" className="input w-auto" />}
      </PageHeader>
      {template.isPending ? (
        <Loading />
      ) : template.data ? (
        <>
          <TemplateGrid data={template.data} groupFilter={groupFilter} selected={sel} onSelect={setSel} />
          {sel && (
            <ShiftEditor
              key={`${sel.userId}-${sel.weekday}`}
              title={`${template.data.staff.find((s) => s.id === sel.userId)?.name ?? ''} · jeden ${WEEKDAY_NAMES[sel.weekday]}`}
              initial={template.data.shifts.filter((s) => s.userId === sel.userId && s.weekday === sel.weekday)}
              saving={save.isPending}
              error={save.error}
              onSave={(shifts) => save.mutate({ ...sel, shifts }, { onSuccess: () => setSel(null) })}
              onClose={() => setSel(null)}
            />
          )}
        </>
      ) : (
        <ErrorText error={template.error} />
      )}
    </>
  );
}

function TemplateGrid({
  data,
  groupFilter,
  selected,
  onSelect,
}: {
  data: RosterTemplate;
  groupFilter: number | null;
  selected: { userId: number; weekday: number } | null;
  onSelect: (s: { userId: number; weekday: number }) => void;
}) {
  const groupsById = new Map((useGroups(true).data ?? []).map((g) => [g.id, g]));
  if (data.staff.length === 0) return <div className="card"><Empty>Keine Mitarbeiter angelegt.</Empty></div>;
  const person = (userId: number) => data.staff.find((p) => p.id === userId)!;
  const inFilter = (s: { userId: number; groupId: number | null }) => !groupFilter || effectiveGroup(s, person(s.userId)) === groupFilter;
  const staff = groupFilter
    ? data.staff.filter((p) => p.groups.some((g) => g.groupId === groupFilter) || data.shifts.some((s) => s.userId === p.id && inFilter(s)))
    : data.staff;
  const cell = (userId: number, weekday: number) => data.shifts.filter((s) => s.userId === userId && s.weekday === weekday && inFilter(s));
  if (staff.length === 0) return <div className="card"><Empty>Niemand aus dieser Gruppe in der Vorlage.</Empty></div>;
  const minutes = (list: { start: string; end: string }[]) => list.reduce((sum, s) => sum + shiftMinutes(s), 0);

  return (
    <div className="card overflow-x-auto p-0">
      <table className="w-full min-w-[640px] border-collapse text-sm">
        <thead>
          <tr className="border-b border-slate-200">
            <th className="px-4 py-3 text-left text-xs font-medium text-slate-500">Mitarbeiter</th>
            {WEEKDAYS.map((wd) => (
              <th key={wd} className="px-2 py-3 text-left text-sm font-semibold text-slate-700">
                {WEEKDAY_NAMES[wd]}
              </th>
            ))}
            <th className="w-14 px-3 py-3 text-right text-xs font-medium text-slate-500">Std.</th>
          </tr>
        </thead>
        <tbody>
          {staff.map((p) => (
            <tr key={p.id} className="border-b border-slate-100 last:border-b-0">
              <td className="px-4 py-2">
                <span className="flex items-center gap-2.5 leading-tight font-medium text-slate-800">
                  <span className="hidden xl:inline-flex">
                    <Avatar name={p.name} size="sm" />
                  </span>
                  {p.name}
                </span>
              </td>
              {WEEKDAYS.map((wd) => {
                const shifts = cell(p.id, wd);
                const isSel = selected?.userId === p.id && selected.weekday === wd;
                return (
                  <td key={wd} className="px-1 py-1 align-top">
                    <button
                      type="button"
                      onClick={() => onSelect({ userId: p.id, weekday: wd })}
                      className={`group relative flex min-h-12 w-full cursor-pointer flex-col items-start justify-center gap-1 rounded-xl px-1 py-1 text-left ring-brand-200 transition hover:bg-brand-50/50 hover:ring-1 ${
                        isSel ? 'bg-brand-50 ring-2 ring-brand-400' : ''
                      }`}
                      aria-label={`${p.name}, ${WEEKDAY_NAMES[wd]} bearbeiten`}
                    >
                      <Pencil className="absolute top-1.5 right-1.5 size-3 text-brand-500 opacity-0 transition group-hover:opacity-100" />
                      {shifts.length ? (
                        shifts.map((s) => (
                          <span key={s.id} className="inline-flex items-center gap-1 rounded-lg bg-violet-50 px-2 py-0.5 text-xs font-semibold whitespace-nowrap text-violet-800">
                            {fmtTime(s.start)}–{fmtTime(s.end)}
                            <ShiftGroupDot shift={s} person={p} groupsById={groupsById} />
                          </span>
                        ))
                      ) : (
                        <>
                          <span className="text-xs text-slate-500 group-hover:hidden">frei</span>
                          <span className="hidden items-center gap-0.5 text-xs font-medium text-brand-700 group-hover:inline-flex">
                            <Plus className="size-3" />
                            Dienst
                          </span>
                        </>
                      )}
                    </button>
                  </td>
                );
              })}
              <td className="px-3 py-2 text-right font-semibold whitespace-nowrap text-slate-700">
                {fmtHours(minutes(data.shifts.filter((s) => s.userId === p.id && inFilter(s))))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
