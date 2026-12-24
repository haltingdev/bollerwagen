import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useState } from 'react';
import { api, call, type AudienceRule, type EventDetail } from '../../api';
import { AudiencePicker, Chip, teamAudience } from '../../components/AudiencePicker';
import { CardHeader, ErrorText } from '../../components/ui';
import { can, useUser } from '../../lib/auth';
import { GROUP_COLOR, useGroups } from '../../lib/groups';
import { useEventTags, type EventInput } from './queries';
import { Tag } from 'lucide-react';

export function EventForm({
  initial,
  defaultDate,
  saving,
  error,
  onSave,
  onCancel,
}: {
  initial?: EventDetail;
  defaultDate: string;
  saving?: boolean;
  error?: unknown;
  onSave: (e: EventInput) => void;
  onCancel: () => void;
}) {
  const me = useUser();
  const manage = can(me, 'events.manage');
  const groups = useGroups();
  // without events.manage only for the own groups, so a new event starts with them
  const startGroups = manage ? [] : me.teamGroupIds;
  // people for meetings/accompaniment (only available to lead/board)
  const staff = useQuery({ queryKey: ['vacation', 'staff'], queryFn: () => call(api.vacation.staff.$get()), enabled: manage });

  const [v, setV] = useState({
    title: initial?.title ?? '',
    isPrivate: initial?.isPrivate ?? false,
    startDate: initial?.startDate ?? defaultDate,
    endDate: initial?.endDate ?? defaultDate,
    allDay: initial?.allDay ?? true,
    startTime: initial?.startTime ?? '',
    endTime: initial?.endTime ?? '',
    location: initial?.location ?? '',
    description: initial?.description ?? '',
    audience: initial ? (initial.audience ?? []) : manage ? ([] as AudienceRule[]) : teamAudience(startGroups),
    groupIds: initial?.groupIds ?? startGroups,
    participantIds: initial?.participantIds ?? ([] as number[]),
    tags: initial?.tags ?? ([] as string[]),
    repeat: initial?.repeat ?? 'none',
    repeatUntil: initial?.repeatUntil ?? '',
  });
  const toggle = <T,>(list: T[], x: T) => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x]);
  const isPrivate = v.isPrivate;
  // team: the audience follows the groups until it is changed by hand
  const [audienceTouched, setAudienceTouched] = useState(!!initial);
  const setGroups = (groupIds: number[]) => setV({ ...v, groupIds, audience: !manage && !audienceTouched ? teamAudience(groupIds) : v.audience });

  return (
    <form
      className="card space-y-4 border-brand-200"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({
          ...v,
          startTime: v.allDay ? null : v.startTime || null,
          endTime: v.allDay ? null : v.endTime || null,
          repeatUntil: v.repeat === 'none' ? null : v.repeatUntil || null,
          audience: isPrivate ? [] : v.audience,
        });
      }}
    >
      <CardHeader title={initial ? 'Termin bearbeiten' : 'Neuer Termin'}>
        <button type="button" className="btn-ghost size-8 px-0" onClick={onCancel} aria-label="Schließen">
          <X className="size-4" />
        </button>
      </CardHeader>

      <div className="grid gap-3 sm:grid-cols-6">
        <div className="sm:col-span-6">
          <label className="label" htmlFor="ev-title">Titel</label>
          <input id="ev-title" className="input" required value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} placeholder="z. B. Sommerfest" />
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="ev-start">Von</label>
          <input
            id="ev-start"
            className="input"
            type="date"
            required
            value={v.startDate}
            onChange={(e) => setV({ ...v, startDate: e.target.value, endDate: v.endDate < e.target.value ? e.target.value : v.endDate })}
          />
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="ev-end">Bis</label>
          <input id="ev-end" className="input" type="date" required min={v.startDate} value={v.endDate} onChange={(e) => setV({ ...v, endDate: e.target.value })} />
        </div>
        <label className="flex items-end gap-2 pb-2 text-sm text-slate-700 sm:col-span-2">
          <input type="checkbox" className="accent-brand-600" checked={v.allDay} onChange={(e) => setV({ ...v, allDay: e.target.checked })} />
          ganztägig
        </label>
        {!v.allDay && (
          <>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="ev-st">Beginn</label>
              <input id="ev-st" className="input" type="time" step={300} required value={v.startTime} onChange={(e) => setV({ ...v, startTime: e.target.value })} />
            </div>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="ev-et">Ende</label>
              <input id="ev-et" className="input" type="time" step={300} value={v.endTime} onChange={(e) => setV({ ...v, endTime: e.target.value })} />
            </div>
          </>
        )}
        <div className="sm:col-span-6">
          <label className="label" htmlFor="ev-loc">Ort</label>
          <input id="ev-loc" className="input" value={v.location} onChange={(e) => setV({ ...v, location: e.target.value })} />
        </div>
        <div className="sm:col-span-6">
          <label className="label" htmlFor="ev-desc">Beschreibung / Hinweise</label>
          <textarea
            id="ev-desc"
            className="input h-auto min-h-20 py-2"
            value={v.description}
            onChange={(e) => setV({ ...v, description: e.target.value })}
            placeholder={v.tags.includes('Ausflug') ? 'z. B. Wechselkleidung mitgeben, bitte bis 8:30 bringen' : ''}
          />
        </div>
      </div>

      <TagInput value={v.tags} onChange={(tags) => setV({ ...v, tags })} />

      {!isPrivate && (
        <div className="grid gap-4 border-t border-slate-100 pt-4 sm:grid-cols-2">
          <fieldset>
            <legend className="label">Betrifft Gruppen {manage ? '(leer = ganze Kita)' : '(eigene Gruppe wählen)'}</legend>
            <div className="flex flex-wrap gap-2">
              {groups.data?.filter((g) => manage || me.teamGroupIds.includes(g.id) || v.groupIds.includes(g.id)).map((g) => (
                <Chip key={g.id} active={v.groupIds.includes(g.id)} onClick={() => setGroups(toggle(v.groupIds, g.id))}>
                  <span className={`size-2 rounded-full ${GROUP_COLOR[g.color].dot}`} />
                  {g.name}
                </Chip>
              ))}
            </div>
            {!manage && me.teamGroupIds.length === 0 && (
              <p className="text-xs text-slate-500">Du bist noch keiner Gruppe zugeordnet. Termine kannst du nur für deine eigenen Gruppen anlegen.</p>
            )}
          </fieldset>
          <AudiencePicker
            value={v.audience}
            {...(manage ? {} : { ownGroupIds: me.teamGroupIds, emptyLabel: 'sichtbar für das Team und die Familien der gewählten Gruppen' })}
            onChange={(audience) => {
              setAudienceTouched(true);
              setV({ ...v, audience });
            }}
          />
        </div>
      )}

      {manage && (
        <fieldset className="border-t border-slate-100 pt-4">
          <label className="mb-3 flex items-start gap-2 text-sm text-slate-700">
            <input type="checkbox" className="mt-0.5 accent-brand-600" checked={isPrivate} onChange={(e) => setV({ ...v, isPrivate: e.target.checked })} />
            <span>
              <span className="font-medium">Nur sichtbar für Beteiligte</span>
              <span className="block text-xs text-slate-500">z. B. für Mitarbeitergespräche – außer den Beteiligten und dir sieht niemand den Termin, auch nicht Leitung oder Vorstand.</span>
            </span>
          </label>
          <legend className="label">{isPrivate ? 'Beteiligte (mindestens eine Person)' : 'Beteiligte / Begleitpersonen (optional)'}</legend>
          <div className="flex flex-wrap gap-2">
            {staff.data?.map((s) => (
              <Chip key={s.id} active={v.participantIds.includes(s.id)} onClick={() => setV({ ...v, participantIds: toggle(v.participantIds, s.id) })}>
                {s.name}
              </Chip>
            ))}
          </div>
        </fieldset>
      )}

      <div className="grid gap-3 border-t border-slate-100 pt-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="ev-rep">Wiederholung</label>
          <select id="ev-rep" className="input" value={v.repeat} onChange={(e) => setV({ ...v, repeat: e.target.value as typeof v.repeat })}>
            <option value="none">keine</option>
            <option value="weekly">wöchentlich</option>
            <option value="monthly">monatlich (gleicher Tag)</option>
          </select>
        </div>
        {v.repeat !== 'none' && (
          <div>
            <label className="label" htmlFor="ev-until">bis einschließlich (leer = unbegrenzt)</label>
            <input id="ev-until" className="input" type="date" min={v.startDate} value={v.repeatUntil} onChange={(e) => setV({ ...v, repeatUntil: e.target.value })} />
          </div>
        )}
      </div>

      <div className="flex gap-2">
        <button className="btn-primary" disabled={saving || (!manage && v.groupIds.length === 0)}>Speichern</button>
        <button type="button" className="btn-secondary" onClick={onCancel}>Abbrechen</button>
      </div>
      <ErrorText error={error} />
    </form>
  );
}

/** Default suggestions plus tags already in use */
const SUGGESTED_TAGS = ['Ausflug', 'Elternabend', 'Fest', 'Teamsitzung', 'Fortbildung', 'Verein', 'Eingewöhnung'];

function TagInput({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const used = useEventTags();
  const [text, setText] = useState('');
  const suggestions = [...new Set([...(used.data ?? []).map((t) => t.tag), ...SUGGESTED_TAGS])].filter(
    (t) => !value.some((v) => v.toLowerCase() === t.toLowerCase()),
  );
  const add = (t: string) => {
    const tag = t.trim();
    if (tag && !value.some((v) => v.toLowerCase() === tag.toLowerCase())) onChange([...value, tag]);
    setText('');
  };
  return (
    <div className="border-t border-slate-100 pt-4">
      <label className="label" htmlFor="ev-tag">Schlagworte (z. B. Ausflug, Elternabend – im Kalender filterbar)</label>
      <div className="flex flex-wrap items-center gap-2">
        {value.map((t) => (
          <span key={t} className="inline-flex items-center gap-1 rounded-full bg-brand-100 px-2.5 py-1 text-sm font-medium text-brand-800">
            <Tag className="size-3" />
            {t}
            <button type="button" onClick={() => onChange(value.filter((x) => x !== t))} aria-label={`${t} entfernen`} className="ml-0.5 text-brand-700 hover:text-brand-900">
              <X className="size-3" />
            </button>
          </span>
        ))}
        <input
          id="ev-tag"
          className="input h-8 w-44"
          value={text}
          placeholder="Schlagwort + Enter"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',') {
              e.preventDefault();
              add(text);
            }
          }}
          onBlur={() => text && add(text)}
        />
      </div>
      {suggestions.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {suggestions.slice(0, 10).map((t) => (
            <button key={t} type="button" onClick={() => add(t)} className="rounded-full border border-dashed border-slate-300 px-2 py-0.5 text-xs text-slate-500 hover:border-brand-400 hover:text-brand-700">
              + {t}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
