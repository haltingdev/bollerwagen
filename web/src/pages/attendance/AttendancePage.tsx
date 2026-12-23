import { Check, ChevronDown, ChevronLeft, ChevronRight, LogOut, Phone, Plus, RotateCcw, X } from 'lucide-react';
import { useState } from 'react';
import type { DayChild } from '../../api';
import { CardHeader, DownloadLink, Empty, ErrorText, exportUrl, Loading, PageHeader, RequirePermission, Stats } from '../../components/ui';
import { can, useUser } from '../../lib/auth';
import { addDays, fmtDate, todayIso } from '../../lib/dates';
import { GROUP_COLOR, GroupBadge, GroupSelect } from '../../lib/groups';
import { useAttendanceActions, useAttendanceLive, useDay } from './queries';
import { fmtTime, ReportChip, ReportForm } from './reports';

export function AttendancePage() {
  return (
    <RequirePermission perm="attendance.view">
      <Attendance />
    </RequirePermission>
  );
}

const GROUP_KEY = 'kita.anwesenheit.gruppe';
const readGroup = () => {
  try {
    const v = localStorage.getItem(GROUP_KEY);
    return v ? Number(v) : null;
  } catch {
    return null;
  }
};

function Attendance() {
  const me = useUser();
  const canRecord = can(me, 'attendance.record');
  const [date, setDate] = useState(todayIso());
  const [groupId, setGroupIdState] = useState<number | null>(readGroup);
  const setGroupId = (g: number | null) => {
    setGroupIdState(g);
    try {
      if (g) localStorage.setItem(GROUP_KEY, String(g));
      else localStorage.removeItem(GROUP_KEY);
    } catch {
      /* e.g. private mode */
    }
  };
  const day = useDay(date, groupId);
  const [reporting, setReporting] = useState(false);
  useAttendanceLive();

  const weekday = new Date(`${date}T00:00:00`).toLocaleDateString('de-DE', { weekday: 'long' });
  const s = day.data?.summary;

  return (
    <>
      <PageHeader
        title="Anwesenheit"
        description="Wer ist heute da? Meldungen der Erziehungsberechtigten erscheinen direkt beim Kind."
        help={{
          label: 'Anwesenheit abhaken',
          text: (
            <>Die Liste hält fest, welche Kinder heute da sind – <strong>Da</strong> beim Kommen, <strong>Abgeholt</strong> beim Gehen, <strong>Fehlt</strong>, wenn ein Kind ohne Meldung nicht kommt. „Noch offen“ sind Kinder, die weder abgehakt noch gemeldet sind.</>
          ),
        }}
      >
        <button className="btn-secondary size-9 px-0" onClick={() => setDate(addDays(date, -1))} aria-label="Vortag">
          <ChevronLeft className="size-4" />
        </button>
        <div className="min-w-36 text-center">
          <div className="font-display text-base font-semibold text-slate-900">{date === todayIso() ? 'Heute' : weekday}</div>
          <div className="text-xs text-slate-500">{fmtDate(date)}</div>
        </div>
        <button className="btn-secondary size-9 px-0" onClick={() => setDate(addDays(date, 1))} aria-label="Folgetag">
          <ChevronRight className="size-4" />
        </button>
        {date !== todayIso() && (
          <button className="btn-ghost" onClick={() => setDate(todayIso())}>
            Heute
          </button>
        )}
        <GroupSelect value={groupId} onChange={setGroupId} emptyLabel="Alle Gruppen" className="input w-auto" />
        <DownloadLink
          href={exportUrl('get_attendance_month', 'csv', { month: date.slice(0, 7), groupId }, `Anwesenheit ${date.slice(0, 7)}`)}
          title="Anwesenheit des Monats je Kind und Werktag (für Abrechnung und Nachweise)"
        >
          Monat (CSV)
        </DownloadLink>
      </PageHeader>

      {day.isPending ? (
        <Loading />
      ) : day.error ? (
        <ErrorText error={day.error} />
      ) : day.data?.closed ? (
        <div className="card text-center">
          <p className="font-display text-lg font-semibold text-slate-900">Kita geschlossen</p>
          <p className="text-sm text-slate-500">
            {day.data.closed.kind === 'feiertag' ? 'Feiertag' : 'Schließzeit'}: {day.data.closed.name}
          </p>
        </div>
      ) : (
        day.data &&
        s && (
          <>
            <Stats
              items={[
                { label: 'Erwartet', value: s.expected, hint: s.total !== s.expected ? `von ${s.total} in Betreuung` : undefined },
                { label: 'Da', value: s.present, hint: s.pickedUp ? `${s.pickedUp} schon abgeholt` : undefined },
                { label: 'Abwesend gemeldet', value: s.sick },
                { label: 'Noch offen', value: s.open, emphasis: s.open > 0, hint: s.unacknowledged ? `${s.unacknowledged} ${s.unacknowledged === 1 ? 'neue Meldung' : 'neue Meldungen'}` : undefined },
              ]}
            />

            <section className="card">
              <CardHeader title={`Kinder (${day.data.children.length})`}>
                {canRecord && !reporting && (
                  <button className="btn-secondary" onClick={() => setReporting(true)}>
                    <Plus className="size-4" />
                    Meldung erfassen
                  </button>
                )}
              </CardHeader>
              {reporting && <TeamReport kids={day.data.children} date={date} onDone={() => setReporting(false)} />}
              {day.data.children.length === 0 ? (
                <Empty>Für diesen Tag sind keine Kinder in Betreuung{groupId ? ' in dieser Gruppe' : ''}.</Empty>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {day.data.children.map((k) => (
                    <ChildRow key={k.id} k={k} date={date} canRecord={canRecord} />
                  ))}
                </ul>
              )}
            </section>
          </>
        )
      )}
    </>
  );
}

const STATUS_STYLE = {
  da: 'bg-emerald-500 text-white',
  fehlt: 'bg-slate-500 text-white',
  abgeholt: 'bg-sky-500 text-white',
} as const;

function ChildRow({ k, date, canRecord }: { k: DayChild; date: string; canRecord: boolean }) {
  const { mark, ack } = useAttendanceActions();
  const [showPickup, setShowPickup] = useState(false);
  const sick = k.reports.some((r) => r.kind === 'krank');
  const st = k.status?.status;
  const set = (status: 'da' | 'fehlt' | 'abgeholt' | null) => mark.mutate({ date, childId: k.id, status });
  const color = k.group ? GROUP_COLOR[k.group.color] : GROUP_COLOR.slate;

  return (
    <li className={`flex flex-wrap items-center gap-x-4 gap-y-2 py-3 ${sick && !st ? 'opacity-70' : ''}`}>
      <span className={`inline-flex size-10 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${color.badge}`}>{k.firstName[0]}</span>
      <div className="min-w-40 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-slate-900">
            {k.firstName} {k.lastName}
          </span>
          <GroupBadge group={k.group} />
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          {k.reports.map((r) => (
            <span key={r.id} className="inline-flex flex-wrap items-center gap-1">
              <ReportChip r={r} />
              {r.lateAt ? (
                <span className="badge tone-warning" title="Erst gemeldet oder geändert, als die Liste heute schon lief">
                  {r.updatedAt ? 'geändert' : 'nachgemeldet'} {fmtTime(r.lateAt)}
                </span>
              ) : (
                r.updatedAt && !r.acknowledgedAt && <span className="badge tone-neutral">geändert</span>
              )}
              {canRecord && !r.acknowledgedAt && (
                <button className="badge tone-strong hover:bg-brand-800" onClick={() => ack.mutate(r.id)} title={`Gemeldet von ${r.reporterName ?? '–'}`}>
                  <Check className="size-3" />
                  gesehen
                </button>
              )}
            </span>
          ))}
          {k.pickupPersons.length > 0 && (
            <button className="inline-flex items-center gap-0.5 text-xs text-slate-500 hover:text-slate-800" onClick={() => setShowPickup((v) => !v)} aria-expanded={showPickup}>
              Kontaktpersonen ({k.pickupPersons.filter((p) => p.canPickUp).length} abholberechtigt{k.pickupPersons.some((p) => p.isEmergency) ? ', Notfall' : ''})
              <ChevronDown className={`size-3.5 transition-transform ${showPickup ? '' : '-rotate-90'}`} />
            </button>
          )}
        </div>
        {showPickup && (
          <ul className="mt-1.5 space-y-0.5 text-xs text-slate-600">
            {k.pickupPersons.map((p) => (
              <li key={p.id} className="flex items-center gap-2">
                <span className={p.canPickUp ? '' : 'text-slate-500'}>{p.name}</span>
                {p.relation && <span className="text-slate-500">({p.relation})</span>}
                {!p.canPickUp && <span className="text-[11px] text-slate-500">nicht abholberechtigt</span>}
                {p.isEmergency && <span className="badge tone-danger">Notfall</span>}
                {p.phone && (
                  <a href={`tel:${p.phone.replace(/\s/g, '')}`} className="inline-flex items-center gap-1 text-brand-700">
                    <Phone className="size-3" />
                    {p.phone}
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex items-center gap-1.5">
        {k.status && (
          <span className="mr-1 text-xs text-slate-500" title={k.status.recordedBy ? `von ${k.status.recordedBy}` : undefined}>
            {k.status.arrivedAt && `ab ${k.status.arrivedAt.replace(/^0/, '')}`}
            {k.status.leftAt && ` · bis ${k.status.leftAt.replace(/^0/, '')}`}
          </span>
        )}
        {canRecord ? (
          <>
            <StatusButton active={st === 'da'} onClick={() => set(st === 'da' ? null : 'da')} label="Da" icon={Check} style={STATUS_STYLE.da} disabled={mark.isPending} />
            <StatusButton active={st === 'fehlt'} onClick={() => set(st === 'fehlt' ? null : 'fehlt')} label="Fehlt" icon={X} style={STATUS_STYLE.fehlt} disabled={mark.isPending} />
            <StatusButton
              active={st === 'abgeholt'}
              onClick={() => set(st === 'abgeholt' ? 'da' : 'abgeholt')}
              label="Abgeholt"
              icon={LogOut}
              style={STATUS_STYLE.abgeholt}
              disabled={mark.isPending || (st !== 'da' && st !== 'abgeholt')}
            />
            {st && (
              <button className="btn-ghost size-8 px-0 text-slate-500" onClick={() => set(null)} aria-label="Zurücksetzen" title="Zurücksetzen">
                <RotateCcw className="size-3.5" />
              </button>
            )}
          </>
        ) : (
          st && <span className={`badge ${STATUS_STYLE[st]}`}>{st}</span>
        )}
      </div>
      <ErrorText error={mark.error ?? ack.error} />
    </li>
  );
}

function StatusButton({
  active,
  onClick,
  label,
  icon: Icon,
  style,
  disabled,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  icon: typeof Check;
  style: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      className={`inline-flex h-9 items-center gap-1 rounded-lg px-3 text-sm font-semibold transition disabled:opacity-40 ${
        active ? style : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
      }`}
    >
      <Icon className="size-4" />
      <span className="hidden sm:inline">{label}</span>
    </button>
  );
}

/** The team enters a report, e.g. after a phone call */
function TeamReport({ kids, date, onDone }: { kids: DayChild[]; date: string; onDone: () => void }) {
  const { report } = useAttendanceActions();
  const [childId, setChildId] = useState<number | null>(null);
  return (
    <div className="mb-4 space-y-4 rounded-xl bg-slate-50 p-4">
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <label className="label" htmlFor="tr-child">Kind</label>
          <select id="tr-child" className="input" value={childId ?? ''} onChange={(e) => setChildId(e.target.value ? Number(e.target.value) : null)}>
            <option value="">– auswählen –</option>
            {kids.map((k) => (
              <option key={k.id} value={k.id}>
                {k.firstName} {k.lastName}
              </option>
            ))}
          </select>
        </div>
        <button className="btn-ghost" onClick={onDone}>
          Schließen
        </button>
      </div>
      {childId && (
        <ReportForm
          key={`${childId}-${date}`}
          childId={childId}
          allowPast
          saving={report.isPending}
          error={report.error}
          onSubmit={(r) => report.mutate(r, { onSuccess: onDone })}
          onCancel={onDone}
        />
      )}
    </div>
  );
}
