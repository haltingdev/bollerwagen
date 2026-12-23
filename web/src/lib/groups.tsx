/** Groups: query and display (colour, badge), the same everywhere. */
import { useQuery } from '@tanstack/react-query';
import { api, call, type Group } from '../api';

export const useGroups = (includeArchived = false) =>
  useQuery({
    queryKey: ['groups', includeArchived],
    queryFn: () => call(api.groups.$get({ query: includeArchived ? { archived: '1' } : {} })),
    staleTime: 60_000,
  });

/** Tailwind classes per group colour (as literals, so that Tailwind finds them) */
export const GROUP_COLOR: Record<Group['color'], { badge: string; dot: string; soft: string; label: string }> = {
  brand: { badge: 'bg-brand-100 text-brand-800', dot: 'bg-brand-500', soft: 'bg-brand-50', label: 'Grün' },
  sky: { badge: 'bg-sky-100 text-sky-800', dot: 'bg-sky-500', soft: 'bg-sky-50', label: 'Blau' },
  amber: { badge: 'bg-amber-100 text-amber-800', dot: 'bg-amber-500', soft: 'bg-amber-50', label: 'Gelb' },
  rose: { badge: 'bg-rose-100 text-rose-800', dot: 'bg-rose-500', soft: 'bg-rose-50', label: 'Rosa' },
  violet: { badge: 'bg-violet-100 text-violet-800', dot: 'bg-violet-500', soft: 'bg-violet-50', label: 'Lila' },
  emerald: { badge: 'bg-emerald-100 text-emerald-800', dot: 'bg-emerald-500', soft: 'bg-emerald-50', label: 'Smaragd' },
  orange: { badge: 'bg-orange-100 text-orange-800', dot: 'bg-orange-500', soft: 'bg-orange-50', label: 'Orange' },
  slate: { badge: 'bg-slate-100 text-slate-700', dot: 'bg-slate-500', soft: 'bg-slate-50', label: 'Grau' },
};

export const AGE_RANGE_LABEL = { krippe: 'Krippe', elementar: 'Elementar', gemischt: 'Altersgemischt' } as const;

export function GroupBadge({ group }: { group: { name: string; color: Group['color'] } | null | undefined }) {
  if (!group) return <span className="text-slate-500">–</span>;
  return (
    <span className={`badge whitespace-nowrap ${GROUP_COLOR[group.color].badge}`}>
      <span className={`size-1.5 rounded-full ${GROUP_COLOR[group.color].dot}`} />
      {group.name}
    </span>
  );
}

/** Picks a group; `allowEmpty` = none/all as the first option */
export function GroupSelect({
  value,
  onChange,
  emptyLabel,
  id,
  className = 'input',
}: {
  value: number | null;
  onChange: (id: number | null) => void;
  emptyLabel: string;
  id?: string;
  className?: string;
}) {
  const groups = useGroups();
  return (
    <select id={id} className={className} value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      <option value="">{emptyLabel}</option>
      {groups.data?.map((g) => (
        <option key={g.id} value={g.id}>
          {g.name}
        </option>
      ))}
    </select>
  );
}
