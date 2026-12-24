import { Globe, Lock } from 'lucide-react';
import type { AudienceRule } from '../api';
import { GROUP_COLOR, useGroups } from '../lib/groups';

const ROLE_OPTIONS = [
  { key: 'mitarbeiter', label: 'Team' },
  { key: 'erziehungsberechtigt', label: 'Erziehungsberechtigte' },
  { key: 'vereinsmitglied', label: 'Mitglieder' },
  { key: 'vorstand', label: 'Vorstand' },
];

const same = (a: AudienceRule, b: AudienceRule) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Picks an audience (shared by events, announcements, documents …).
 * Empty selection = everyone with access to the app. Several entries: visible to anyone who matches one of them.
 */
const ALL_USERS = 'alle mit Zugang zur App';

/** What staff may choose without rights for all audiences: the team, and the families of these groups */
export const teamAudience = (groupIds: number[]): AudienceRule[] => [
  { kind: 'rolle', roleKey: 'mitarbeiter' },
  ...groupIds.map((groupId) => ({ kind: 'gruppe_familien' as const, groupId })),
];

export function AudiencePicker({
  value,
  onChange,
  ownGroupIds,
  legend = 'Sichtbar für',
  emptyLabel = ALL_USERS,
}: {
  value: AudienceRule[];
  onChange: (v: AudienceRule[]) => void;
  /** Offers only the team and these groups, and what is chosen already, so that it can be taken out */
  ownGroupIds?: number[];
  legend?: string;
  emptyLabel?: string;
}) {
  const groups = useGroups();
  const toggle = (r: AudienceRule) => onChange(value.some((v) => same(v, r)) ? value.filter((v) => !same(v, r)) : [...value, r]);
  const has = (r: AudienceRule) => value.some((v) => same(v, r));
  const shownRoles = ROLE_OPTIONS.filter((o) => !ownGroupIds || o.key === 'mitarbeiter' || has({ kind: 'rolle', roleKey: o.key }));
  const shownGroups = (groups.data ?? []).filter(
    (g) => !ownGroupIds || ownGroupIds.includes(g.id) || has({ kind: 'gruppe_familien', groupId: g.id }) || has({ kind: 'gruppe_team', groupId: g.id }),
  );
  return (
    <fieldset>
      <legend className="label">{legend}</legend>
      <p className="mb-2 text-xs text-slate-500">
        {emptyLabel !== ALL_USERS ? (
          value.length === 0 && <>Nichts ausgewählt: {emptyLabel}.</>
        ) : value.length === 0 ? (
          <>
            <span className="font-medium text-slate-700">Nichts ausgewählt: sichtbar für alle mit Zugang zur App</span> (Team, Familien, Mitglieder). Zum Einschränken
            unten auswählen.
          </>
        ) : (
          <>Nur für die Ausgewählten sichtbar. Ohne Auswahl sehen es alle mit Zugang zur App.</>
        )}
      </p>
      <div className="space-y-2">
        <div className="flex flex-wrap gap-2">
          {shownRoles.map((o) => {
            const r: AudienceRule = { kind: 'rolle', roleKey: o.key };
            return <Chip key={o.key} active={has(r)} onClick={() => toggle(r)}>{o.label}</Chip>;
          })}
        </div>
        {shownGroups.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {shownGroups.flatMap((g) => {
              const fam: AudienceRule = { kind: 'gruppe_familien', groupId: g.id };
              const team: AudienceRule = { kind: 'gruppe_team', groupId: g.id };
              const dot = <span className={`size-2 rounded-full ${GROUP_COLOR[g.color].dot}`} />;
              return [
                <Chip key={`f${g.id}`} active={has(fam)} onClick={() => toggle(fam)}>{dot}Familien {g.name}</Chip>,
                <Chip key={`t${g.id}`} active={has(team)} onClick={() => toggle(team)}>{dot}Team {g.name}</Chip>,
              ];
            })}
          </div>
        )}
      </div>
    </fieldset>
  );
}

export function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm transition ${
        active ? 'border-brand-500 bg-brand-50 font-medium text-brand-800' : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
      }`}
    >
      {children}
    </button>
  );
}

const ROLE_LABEL: Record<string, string> = { mitarbeiter: 'Team', leitung: 'Leitung', erziehungsberechtigt: 'Erziehungsberechtigte', vereinsmitglied: 'Mitglieder', vorstand: 'Vorstand', dienstkoordination: 'Dienstkoordination' };

/** Readable audience, e.g. "Vorstand, Familien Sonnen"; null = everyone signed in */
export function audienceLabel(rules: AudienceRule[] | null, groupName: (id: number) => string) {
  if (!rules) return ALL_USERS;
  return (
    rules
      .map((r) =>
        r.kind === 'alle'
          ? 'alle'
          : r.kind === 'rolle'
            ? (ROLE_LABEL[r.roleKey] ?? r.roleKey)
            : r.kind === 'gruppe_team'
              ? `Team ${groupName(r.groupId)}`
              : r.kind === 'gruppe_familien'
                ? `Familien ${groupName(r.groupId)}`
                : r.kind === 'familie'
                  ? 'eine Familie'
                  : 'einzelne Person',
      )
      .join(', ') || 'niemand außer Beteiligten'
  );
}

/**
 * Access badge: lock + who, or a globe for everyone signed in.
 * `inherited`: the audience comes from the parent folder/project (dashed).
 */
export function AudienceBadge({ rules, inherited = false, compact = false }: { rules: AudienceRule[] | null; inherited?: boolean; compact?: boolean }) {
  const groups = useGroups(true);
  const label = audienceLabel(rules, (id) => groups.data?.find((g) => g.id === id)?.name ?? '?');
  const open = rules === null;
  const Icon = open ? Globe : Lock;
  return (
    <span
      title={`Sichtbar für ${label}${inherited ? ' (geerbt)' : ''}`}
      className={`badge ${
        open ? 'tone-muted' : 'bg-warning-soft text-warning-strong ring-1 ring-warning-line'
      } ${inherited ? 'border border-dashed border-current/30 ring-0' : ''}`}
    >
      <Icon className="size-3 shrink-0" aria-hidden />
      {!(compact && open) && <span className="truncate">{open ? 'alle' : label}</span>}
    </span>
  );
}
