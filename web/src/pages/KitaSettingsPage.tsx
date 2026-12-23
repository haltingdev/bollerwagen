/**
 * Settings of the kita, split into pages (overview at /einstellungen, gear in the header).
 * All pages need settings.manage; changes apply to everyone at once.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BriefcaseBusiness, Globe, Inbox, MessageSquareHeart, Search, Timer, type LucideIcon } from 'lucide-react';
import { Link } from '@tanstack/react-router';
import { api, call } from '../api';
import { CardHeader, ErrorText, Loading, PageHeader, RequirePermission , type Help } from '../components/ui';
import { useState, type ReactNode } from 'react';
import type { KitaProfile } from '../api';
import { useKitaLogo } from '../lib/kita';
import { uploadFile } from '../lib/files';
import { BackupCard } from './BackupCard';
import { OnboardingTemplateEditor } from './hiring';
import { ConsentKindsCard } from './ConsentKindsCard';
import { DocumentTypesCard } from './DocumentTypesCard';

type Settings = Awaited<ReturnType<typeof fetchSettings>>;
const fetchSettings = () => call(api.settings.$get());

/** Loads the settings and saves parts of them */
function useSettings() {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ['settings'], queryFn: fetchSettings });
  const save = useMutation({
    mutationFn: (patch: Partial<Settings>) => call(api.settings.$patch({ json: patch })),
    onSuccess: (data) => {
      qc.setQueryData(['settings'], data);
      // permissions depend on the settings → reload the user and dependent data
      qc.invalidateQueries();
    },
  });
  return { settings, save };
}

/** Frame of a settings page: checks the permission, heading */
function SettingsShell({ title, description, help, children }: { title: string; description: ReactNode; help?: Help; children: ReactNode }) {
  return (
    <RequirePermission perm="settings.manage">
      <PageHeader title={title} description={description} help={help} />
      {children}
    </RequirePermission>
  );
}

/** Page with parts of GET/PATCH /api/settings: shows loading and errors, renders only with data */
function SettingsForm({ children }: { children: (s: Settings, save: (p: Partial<Settings>) => void, saving: boolean) => ReactNode }) {
  const { settings, save } = useSettings();
  return (
    <>
      {settings.data ? children(settings.data, (p) => save.mutate(p), save.isPending) : !settings.error && <Loading />}
      <ErrorText error={settings.error ?? save.error} />
    </>
  );
}

export function KitaProfilePage() {
  return (
    <SettingsShell title="Kita-Profil" description="Name, Anschrift, Kontakt und Logo der Kita.">
      <KitaProfileCard />
      <LogoCard />
      <SettingsForm>{(st, save, saving) => <HelloPageCard key={JSON.stringify(st.helloPage)} initial={st.helloPage} saving={saving} onSave={(helloPage) => save({ helloPage })} />}</SettingsForm>
    </SettingsShell>
  );
}

export function WorkTimeSettingsPage() {
  return (
    <SettingsShell title="Arbeitszeit" description={<>Ob und wie das Team Überstunden und Arbeitszeit erfasst. Feiertage, Schließzeiten und das Bundesland stehen unter <Link to="/urlaub/verwaltung" className="font-medium text-brand-700 hover:underline">Urlaub &amp; Schließzeiten</Link>.</>}>
      <SettingsForm>
        {(s, save, saving) => (
          <>
            <h2 className="eyebrow mb-3">Arbeitszeit des Teams</h2>
            <div className="card divide-y divide-slate-100 py-1">
              <fieldset className="py-4">
                <legend className="mb-2 text-sm font-medium text-slate-900">Überstunden erfassen</legend>
                <div className="space-y-2">
                  {TIME_MODES.map((m) => (
                    <label key={m.value} className="flex cursor-pointer items-start gap-3 text-sm">
                      <input
                        type="radio"
                        name="time-mode"
                        className="mt-0.5 accent-brand-700"
                        checked={s.timeTrackingMode === m.value}
                        disabled={saving}
                        onChange={() => save({ timeTrackingMode: m.value })}
                      />
                      <span>
                        <span className="block font-medium text-slate-800">{m.label}</span>
                        <span className="block text-slate-500">{m.hint}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
              {s.timeTrackingMode === 'work_times' && (
                <Toggle
                  icon={Timer}
                  title="Arbeitszeitprotokoll ist Pflicht"
                  description="An: Fehlende Arbeitstage werden markiert, Mitarbeitende am nächsten Tag erinnert. Aus: Eintragen ist freiwillig, Tage ohne Eintrag zählen nicht."
                  checked={s.timeTrackingRequired}
                  disabled={saving}
                  onChange={(v) => save({ timeTrackingRequired: v })}
                />
              )}
            </div>
          </>
        )}
      </SettingsForm>
    </SettingsShell>
  );
}

export function ConsentSettingsPage() {
  return (
    <SettingsShell title="Einverständniserklärungen" description="Was Erziehungsberechtigte unter „Meine Kinder“ für ihr Kind erklären. Das Team sieht die Antworten beim Kind.">
      <ConsentKindsCard />
    </SettingsShell>
  );
}

/** Privacy and retention periods for health data (Art. 9 GDPR, data minimisation) */
export function HealthRetentionSettingsPage() {
  return (
    <SettingsShell
      title="Gesundheitsdaten"
      description="Allergien, Hinweise und Krankmeldungen sind besondere Kategorien (Art. 9 DSGVO) und werden automatisch gelöscht, sobald die Frist abgelaufen ist."
      help={{
        label: 'Löschfristen',
        text: (
          <>
            Gesundheitsdaten dürfen nur so lange gespeichert bleiben, wie die Betreuung sie braucht – danach löscht die App sie von selbst. Üblich sind 3 Monate nach Austritt für Allergien und Hinweise und 12 Monate für Krankmeldungen (Nachweis für die Lohnfortzahlung).
          </>
        ),
      }}
    >
      <SettingsForm>
        {(s, save, saving) => (
          <div className="card divide-y divide-slate-100 py-1">
            <label className="flex flex-wrap items-center gap-3 py-4 text-sm text-slate-700">
              Allergien und Hinweise zu Kindern löschen nach
              <select className="input w-auto" value={s.healthRetentionMonths} disabled={saving} onChange={(e) => save({ healthRetentionMonths: Number(e.target.value) })}>
                {[1, 3, 6, 12].map((m) => <option key={m} value={m}>{m} {m === 1 ? 'Monat' : 'Monaten'}</option>)}
              </select>
              <span className="text-slate-500">ab Austritt des Kindes (Gesundheitsdaten, Art. 9 DSGVO)</span>
            </label>
            <label className="flex flex-wrap items-center gap-3 py-4 text-sm text-slate-700">
              Krankmeldungen des Teams löschen nach
              <select className="input w-auto" value={s.sickRetentionMonths} disabled={saving} onChange={(e) => save({ sickRetentionMonths: Number(e.target.value) })}>
                {[12, 24, 36].map((m) => <option key={m} value={m}>{m / 12} {m === 12 ? 'Jahr' : 'Jahren'}</option>)}
              </select>
              <span className="text-slate-500">
                ab Ende der Krankmeldung (Gesundheitsdaten). Mindestens 1 Jahr wegen der Entgeltfortzahlung; das Überstundenkonto bleibt unverändert.
              </span>
            </label>
          </div>
        )}
      </SettingsForm>
    </SettingsShell>
  );
}

export function DocumentTypeSettingsPage() {
  return (
    <SettingsShell
      title="Dokumentarten"
      help={{
        label: 'Löschfristen',
        text: (
          <>
            Unterlagen zu Kindern und Personen dürfen nur so lange bleiben, wie es nötig ist; die Frist zählt ab Ende der Betreuung bzw. des Arbeitsverhältnisses. Üblich sind z. B. 3 Jahre für den Betreuungsvertrag und 10 Jahre für den Arbeitsvertrag – im Zweifel fragt die Steuerberatung.
          </>
        ),
      }}
      description="Welche Arten von Unterlagen es zu Kindern und Personen gibt und wann sie automatisch gelöscht werden. Dokumente ohne Art werden nie automatisch gelöscht. In den Sicherungen bleiben gelöschte Dokumente noch bis zu 6 Monate."
    >
      <DocumentTypesCard />
    </SettingsShell>
  );
}

export function AdmissionsSettingsPage() {
  return (
    <SettingsShell title="Bewerbungen" description="Öffentliches Bewerbungsformular und wie lange abgeschlossene Bewerbungen aufbewahrt werden.">
      <SettingsForm>
        {(s, save, saving) => (
          <div className="card divide-y divide-slate-100 py-1">
            <Toggle
              icon={Inbox}
              title="Bewerbungsformular geöffnet"
              description={`Familien können sich unter ${window.location.origin}/bewerbung um einen Platz bewerben.`}
              checked={s.admissionsOpen}
              disabled={saving}
              onChange={(v) => save({ admissionsOpen: v })}
            />
            <label className="flex flex-wrap items-center gap-3 py-4 text-sm text-slate-700">
              Abgesagte und zurückgezogene Bewerbungen löschen nach
              <select className="input w-auto" value={s.admissionsRetentionMonths} disabled={saving} onChange={(e) => save({ admissionsRetentionMonths: Number(e.target.value) })}>
                {[3, 6, 12, 24].map((m) => <option key={m} value={m}>{m} Monaten</option>)}
              </select>
            </label>
          </div>
        )}
      </SettingsForm>
    </SettingsShell>
  );
}

export function HiringSettingsPage() {
  return (
    <SettingsShell title="Personalgewinnung" description="Initiativbewerbungen, wie lange Bewerbungen auf Stellen aufbewahrt werden, und die Vorlage für die Einarbeitung.">
      <SettingsForm>
        {(s, save, saving) => (
          <div className="card divide-y divide-slate-100 py-1">
            <Toggle
              icon={BriefcaseBusiness}
              title="Initiativbewerbungen annehmen"
              description={`Auch ohne ausgeschriebene Stelle können sich Fachkräfte unter ${window.location.origin}/stellen bewerben.`}
              checked={s.hiringUnsolicited}
              disabled={saving}
              onChange={(v) => save({ hiringUnsolicited: v })}
            />
            <label className="flex flex-wrap items-center gap-3 py-4 text-sm text-slate-700">
              Abgesagte, zurückgezogene und abgeschlossene Bewerbungen löschen nach
              <select className="input w-auto" value={s.hiringRetentionMonths} disabled={saving} onChange={(e) => save({ hiringRetentionMonths: Number(e.target.value) })}>
                {[3, 6, 12].map((m) => <option key={m} value={m}>{m} Monaten</option>)}
              </select>
            </label>
            <label className="flex flex-wrap items-center gap-3 py-4 text-sm text-slate-700">
              Mit Einwilligung in den Bewerberpool löschen nach
              <select className="input w-auto" value={s.hiringPoolMonths} disabled={saving} onChange={(e) => save({ hiringPoolMonths: Number(e.target.value) })}>
                {[12, 24, 36].map((m) => <option key={m} value={m}>{m} Monaten</option>)}
              </select>
            </label>
            <p className="py-3 text-xs text-slate-500">Sechs Monate sind üblich: So lange können abgelehnte Bewerbende Ansprüche nach dem AGG geltend machen. Anlagen werden mit der Bewerbung gelöscht.</p>
          </div>
        )}
      </SettingsForm>
      <div className="mt-6">
        <OnboardingTemplateEditor />
      </div>
    </SettingsShell>
  );
}

export function ReviewSettingsPage() {
  return (
    <SettingsShell title="Mitarbeitergespräche" description="Fragebögen für 360-Grad-Feedback und wie lange die Antworten aufbewahrt werden.">
      <SettingsForm>
        {(s, save, saving) => (
          <div className="card divide-y divide-slate-100 py-1">
            <Toggle
              icon={MessageSquareHeart}
              title="Fragebögen (360-Grad-Feedback)"
              description="Für ein Gespräch können Fragebögen an Team, Familien oder einzelne Personen gehen. Antworten sind namentlich und nur für den Vorstand sichtbar. Ausgeschaltet schreibt der Vorstand das Feedback direkt."
              checked={s.reviews360}
              disabled={saving}
              onChange={(v) => save({ reviews360: v })}
            />
            <label className="flex flex-wrap items-center gap-3 py-4 text-sm text-slate-700">
              Antworten der Fragebögen löschen nach
              <select className="input w-auto" value={s.reviewRetentionMonths} disabled={saving} onChange={(e) => save({ reviewRetentionMonths: Number(e.target.value) })}>
                {[12, 24, 36, 48, 60, 120].map((m) => <option key={m} value={m}>{m / 12} {m === 12 ? 'Jahr' : 'Jahren'}</option>)}
              </select>
              <span className="text-slate-500">ab Abschluss des Gesprächs; das Feedback bleibt</span>
            </label>
          </div>
        )}
      </SettingsForm>
    </SettingsShell>
  );
}

export function DutySettingsPage() {
  return (
    <SettingsShell
      title="Familiendienste"
      description="Pflichtstunden je Familie und wann das Kita-Jahr beginnt."
      help={{
        label: 'Pflichtstunden und Kita-Jahr',
        text: (
          <>
            In einer Elterninitiative trägt jede Familie mit Dienststunden zum Betrieb bei; hier legst du fest, wie viele es im Kita-Jahr sind. Mit Beginn des neuen Kita-Jahres starten alle Konten bei null.
          </>
        ),
      }}
    >
      <SettingsForm>
        {(s, save, saving) => <DutySettings key={`${s.dutyHoursPerYear}-${s.kitaYearStartMonth}`} s={s} saving={saving} onSave={save} />}
      </SettingsForm>
    </SettingsShell>
  );
}

export function BackupSettingsPage() {
  return (
    <SettingsShell title="Datensicherung" description="Stand der täglichen Sicherung, vorhandene Sicherungen und Sicherung von Hand.">
      <BackupCard />
    </SettingsShell>
  );
}

const TIME_MODES = [
  { value: 'off', label: 'Nicht erfassen', hint: 'Kein Überstundenkonto und kein Überstundenabbau.' },
  { value: 'overtime_only', label: 'Nur Überstunden', hint: 'Mitarbeitende tragen ihre Überstunden mit Datum und Dauer ein.' },
  { value: 'work_times', label: 'Arbeitszeitprotokoll', hint: 'Mitarbeitende tragen ihre Arbeitszeiten von–bis ein (mehrere je Tag); Überstunden = gearbeitet − Sollzeit aus den Wochenstunden.' },
] as const;

const MONTH_NAMES = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

function DutySettings({ s, saving, onSave }: { s: Settings; saving: boolean; onSave: (p: Partial<Settings>) => void }) {
  const [hours, setHours] = useState(String(s.dutyHoursPerYear).replace('.', ','));
  return (
    <form
      className="card flex flex-wrap items-end gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ dutyHoursPerYear: Number(hours.replace(',', '.')) });
      }}
    >
      <div>
        <label className="label" htmlFor="duty-h">Pflichtstunden je Familie und Kita-Jahr</label>
        <div className="flex gap-2">
          <input id="duty-h" className="input w-24" inputMode="decimal" value={hours} onChange={(e) => setHours(e.target.value)} />
          <button className="btn-secondary" disabled={saving}>Speichern</button>
        </div>
      </div>
      <div>
        <label className="label" htmlFor="duty-m">Kita-Jahr beginnt im</label>
        <select id="duty-m" className="input w-auto" value={s.kitaYearStartMonth} disabled={saving} onChange={(e) => onSave({ kitaYearStartMonth: Number(e.target.value) })}>
          {MONTH_NAMES.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
        </select>
      </div>
      <p className="basis-full text-sm text-slate-500">Abweichende Stunden für einzelne Familien (z. B. Alleinerziehende oder Befreiung) setzt du unter Familiendienste → Stundenkonten.</p>
    </form>
  );
}

function Toggle({
  icon: Icon,
  title,
  description,
  checked,
  disabled,
  onChange,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-4 py-4">
      <span className="icon-chip tone-neutral">
        <Icon className="size-[18px]" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-semibold text-slate-900">{title}</span>
        <span className="mt-0.5 block text-sm text-slate-500">{description}</span>
      </span>
      <span className="relative mt-1 inline-flex shrink-0">
        <input
          type="checkbox"
          role="switch"
          aria-label={title}
          className="peer sr-only"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span className="h-6 w-11 rounded-full bg-slate-200 transition peer-checked:bg-brand-500 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-brand-500 peer-disabled:opacity-50" />
        <span className="absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow transition peer-checked:translate-x-5" />
      </span>
    </label>
  );
}

const PROFILE_FIELDS: { key: Exclude<keyof KitaProfile, 'id'>; label: string; span: string; type?: string; placeholder?: string }[] = [
  { key: 'name', label: 'Name der Kita', span: 'sm:col-span-4' },
  { key: 'phone', label: 'Telefon', span: 'sm:col-span-2', type: 'tel' },
  { key: 'associationName', label: 'Trägerverein', span: 'sm:col-span-4' },
  { key: 'registerNumber', label: 'Vereinsregister-Nr.', span: 'sm:col-span-2', placeholder: 'z. B. VR 12345' },
  { key: 'street', label: 'Straße und Nr.', span: 'sm:col-span-4' },
  { key: 'postalCode', label: 'PLZ', span: 'sm:col-span-2' },
  { key: 'city', label: 'Ort', span: 'sm:col-span-3' },
  { key: 'email', label: 'E-Mail', span: 'sm:col-span-3', type: 'email' },
  { key: 'website', label: 'Website', span: 'sm:col-span-3', placeholder: 'https://' },
  { key: 'openingHours', label: 'Öffnungszeiten', span: 'sm:col-span-3', placeholder: 'z. B. Mo–Fr 7:30–16:30' },
  { key: 'iban', label: 'IBAN (nur mit Einstellungsrecht sichtbar)', span: 'sm:col-span-6' },
];

/** Master data of the kita: the name appears in navigation, login, browser tab and emails */
export function KitaProfileCard() {
  const qc = useQueryClient();
  const profile = useQuery({ queryKey: ['kita', 'profile'], queryFn: () => call(api.kita.$get()) });
  return (
    <section className="card">
      <CardHeader title="Stammdaten der Kita" description="Der Name erscheint in der Navigation, auf der Login-Seite, im Browser-Tab und als Absender von E-Mails." />
      {profile.data ? (
        <ProfileForm
          key={JSON.stringify(profile.data)}
          initial={profile.data}
          onSaved={(data) => {
            qc.setQueryData(['kita', 'profile'], data);
            qc.invalidateQueries({ queryKey: ['kita'] });
          }}
        />
      ) : (
        <Loading />
      )}
      <ErrorText error={profile.error} />
    </section>
  );
}

function ProfileForm({ initial, onSaved }: { initial: KitaProfile; onSaved: (p: KitaProfile) => void }) {
  const [v, setV] = useState(() => Object.fromEntries(PROFILE_FIELDS.map((f) => [f.key, initial[f.key] ?? ''])) as Record<string, string>);
  const dirty = PROFILE_FIELDS.some((f) => (initial[f.key] ?? '') !== v[f.key]);
  const save = useMutation({ mutationFn: () => call(api.kita.$patch({ json: v })), onSuccess: onSaved });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-6">
        {PROFILE_FIELDS.map((f) => (
          <div key={f.key} className={f.span}>
            <label className="label" htmlFor={`kp-${f.key}`}>{f.label}</label>
            <input
              id={`kp-${f.key}`}
              className="input"
              type={f.type ?? 'text'}
              required={f.key === 'name'}
              placeholder={f.placeholder}
              value={v[f.key]}
              onChange={(e) => setV({ ...v, [f.key]: e.target.value })}
            />
          </div>
        ))}
      </div>
      <div className="mt-4 flex items-center gap-3">
        <button className="btn-primary" disabled={!dirty || save.isPending}>Speichern</button>
        {save.isSuccess && !dirty && <span className="text-sm text-success">Gespeichert.</span>}
      </div>
      <ErrorText error={save.error} />
    </form>
  );
}

/** Upload a logo: appears in the navigation and on the login page */
function LogoCard() {
  const qc = useQueryClient();
  const logo = useKitaLogo();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const set = async (fileId: number | null) => {
    setBusy(true);
    setError(null);
    try {
      await call(api.kita.logo.$put({ json: { fileId } }));
      await qc.invalidateQueries({ queryKey: ['kita', 'public'] });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card mt-4 flex flex-wrap items-center gap-4">
      {logo ? <img src={logo} alt="Logo" className="size-16 rounded-xl object-contain ring-1 ring-slate-200" /> : <span className="inline-flex size-16 items-center justify-center rounded-xl bg-slate-100 text-xs text-slate-500">kein Logo</span>}
      <div className="flex-1">
        <h2 className="text-base font-semibold">Logo</h2>
        <p className="text-sm text-slate-500">PNG, JPG oder WebP, am besten quadratisch. Erscheint in der Navigation und auf der Login-Seite.</p>
      </div>
      <label className={`btn-secondary cursor-pointer ${busy ? 'pointer-events-none opacity-50' : ''}`}>
        {busy ? 'Lädt …' : logo ? 'Ändern' : 'Hochladen'}
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            try {
              await set((await uploadFile(f)).id);
            } catch (err) {
              setError(err);
            }
          }}
        />
      </label>
      {logo && <button className="btn-ghost text-slate-500" disabled={busy} onClick={() => set(null)}>Entfernen</button>}
      <div className="basis-full"><ErrorText error={error} /></div>
    </section>
  );
}

type HelloPage = Settings['helloPage'];
const HELLO_FIELDS: { key: keyof HelloPage['fields']; label: string }[] = [
  { key: 'address', label: 'Anschrift (mit Link zur Karte)' },
  { key: 'openingHours', label: 'Öffnungszeiten' },
  { key: 'phone', label: 'Telefon' },
  { key: 'email', label: 'E-Mail' },
  { key: 'website', label: 'Website' },
  { key: 'registerNumber', label: 'Vereinsregister-Nr. (im Impressum)' },
];

/** Public page of the kita (/hallo): business card from the master data, off by default */
function HelloPageCard({ initial, saving, onSave }: { initial: HelloPage; saving: boolean; onSave: (h: HelloPage) => void }) {
  const [v, setV] = useState(initial);
  const dirty = JSON.stringify(v) !== JSON.stringify(initial);
  const url = `${window.location.origin}/hallo`;
  return (
    <section className="card mt-4">
      <CardHeader
        title="Öffentliche Seite"
        description="Eine kleine Visitenkarte der Kita ohne Login – zum Weitergeben auf Flyern, im Google-Eintrag oder ans Jugendamt. Sie zeigt nur, was du hier freigibst; nie Bankverbindung, Personen oder Kinder."
      />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSave(v);
        }}
      >
        <div className="divide-y divide-slate-100">
          <Toggle icon={Globe} title="Seite veröffentlichen" description={`Erreichbar unter ${url}; die Login-Seite verlinkt dorthin.`} checked={v.enabled} onChange={(enabled) => setV({ ...v, enabled })} />
          <Toggle
            icon={Search}
            title="Von Suchmaschinen finden lassen"
            description="Aus: Die Seite ist nur über den Link erreichbar und wird nicht in Suchergebnisse aufgenommen."
            checked={v.indexed}
            onChange={(indexed) => setV({ ...v, indexed })}
          />
        </div>
        <div className="mt-2 space-y-4">
          <div>
            <label className="label" htmlFor="hello-greeting">Begrüßung</label>
            <textarea id="hello-greeting" className="input min-h-24" maxLength={600} placeholder="z. B. Wir sind eine Elterninitiative mit 20 Kindern von 1 bis 6 Jahren in Prenzlauer Berg." value={v.greeting ?? ''} onChange={(e) => setV({ ...v, greeting: e.target.value })} />
            <p className="mt-1 text-xs text-slate-500">Wenige Sätze; Name, Logo und Kontakt kommen aus den Stammdaten oben.</p>
          </div>
          <fieldset>
            <legend className="label">Angaben auf der Seite</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {HELLO_FIELDS.map((f) => (
                <label key={f.key} className="flex items-center gap-2 text-sm text-slate-700">
                  <input type="checkbox" checked={v.fields[f.key]} onChange={(e) => setV({ ...v, fields: { ...v.fields, [f.key]: e.target.checked } })} />
                  {f.label}
                </label>
              ))}
            </div>
          </fieldset>
          <div>
            <label className="label" htmlFor="hello-legal">Impressum: Ergänzung</label>
            <textarea id="hello-legal" className="input min-h-20" maxLength={1000} placeholder="z. B. Vertreten durch den Vorstand: Name, Name" value={v.legalNotice ?? ''} onChange={(e) => setV({ ...v, legalNotice: e.target.value })} />
            <p className="mt-1 text-xs text-slate-500">
              Eine öffentliche Seite braucht ein Impressum. Es entsteht aus Trägerverein, Anschrift und Kontakt; ergänze, wer den Verein vertritt. Ohne Anschrift lässt sich die Seite nicht veröffentlichen.
            </p>
          </div>
          <div>
            <label className="label" htmlFor="hello-privacy">Link zur Datenschutzerklärung (optional)</label>
            <input id="hello-privacy" className="input" type="url" placeholder="https://" value={v.privacyUrl ?? ''} onChange={(e) => setV({ ...v, privacyUrl: e.target.value })} />
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button className="btn-primary" disabled={!dirty || saving}>Speichern</button>
          {initial.enabled && (
            <a className="btn-ghost" href="/hallo" target="_blank" rel="noopener">
              Seite ansehen
            </a>
          )}
        </div>
      </form>
    </section>
  );
}
