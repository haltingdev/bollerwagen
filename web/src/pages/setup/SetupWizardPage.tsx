/**
 * Setup wizard (/einrichten) right after the first login: seven steps, each can be skipped and continued later
 * (state per kita, `wizardStep`). The steps use the same parts as the settings; afterwards the getting-started
 * checklist stays on the overview.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowLeft, ArrowRight, Check, CircleCheck, FileSpreadsheet, Hand, Loader2, Mail, PenLine, Send } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, call, type User } from '../../api';
import { ImportFlow } from '../../components/ImportFlow';
import { ErrorText, Loading, RequirePermission } from '../../components/ui';
import { can, useUser } from '../../lib/auth';
import { useKitaName } from '../../lib/kita';
import { useOnboarding, useOnboardingActions, WIZARD_STEPS, type WizardStep } from '../../lib/onboarding';
import { KitaProfileCard } from '../KitaSettingsPage';
import { Groups } from '../organisation';
import { ModulesSection } from '../PermissionsPage';

const STEPS: Record<WizardStep, { title: string; lead: string }> = {
  profile: { title: 'Kita-Profil', lead: 'Name, Anschrift und Kontakt erscheinen in der App und als Absender von E-Mails.' },
  modules: { title: 'Bereiche', lead: 'Schaltet aus, was ihr nicht braucht – es verschwindet aus dem Menü. Ihr könnt das jederzeit ändern; Daten gehen dabei nicht verloren.' },
  groups: { title: 'Gruppen', lead: 'Legt eure Gruppen an. Kinder, Team, Termine und Mitteilungen lassen sich dann Gruppen zuordnen.' },
  rights: { title: 'Rechte', lead: 'Jede Rolle hat sinnvolle Voreinstellungen. Anpassen müsst ihr nur, wenn es bei euch anders läuft.' },
  people: { title: 'Kinder & Personen', lead: 'Übernehmt eure vorhandenen Listen, tragt alles von Hand ein oder macht das später.' },
  invites: { title: 'Einladungen', lead: 'Wer jetzt einen Zugang bekommen soll, wählt ihr hier aus. Niemand wird automatisch eingeladen.' },
  finish: { title: 'Feinschliff', lead: 'Fast geschafft. Diese Dinge lassen sich auch später noch einrichten.' },
};

export function SetupWizardPage() {
  return (
    <RequirePermission perm="settings.manage">
      <Wizard />
    </RequirePermission>
  );
}

function Wizard() {
  const onboarding = useOnboarding();
  const { updateChecklist } = useOnboardingActions();
  const kitaName = useKitaName();
  const navigate = useNavigate();
  const saved = onboarding.data?.checklist?.wizardStep as WizardStep | null | undefined;
  const [step, setStep] = useState<WizardStep | null>(null);
  // on the first load, go on where it was left
  useEffect(() => {
    if (step === null && onboarding.data) setStep(saved && WIZARD_STEPS.includes(saved) ? saved : 'profile');
  }, [onboarding.data, saved, step]);
  if (!step) return <Loading />;

  const index = WIZARD_STEPS.indexOf(step);
  const go = (s: WizardStep) => {
    setStep(s);
    updateChecklist.mutate({ wizardStep: s });
    window.scrollTo({ top: 0 });
  };
  const finish = () =>
    updateChecklist.mutate({ wizardDone: true }, { onSuccess: () => void navigate({ to: '/' }) });

  return (
    <div className="grid gap-8 lg:grid-cols-[13rem_1fr]">
      <nav aria-label="Schritte der Einrichtung" className="min-w-0 lg:sticky lg:top-6 lg:self-start">
        <p className="eyebrow mb-3">Einrichtung · {kitaName}</p>
        <ol className="flex gap-1 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible">
          {WIZARD_STEPS.map((s, i) => (
            <li key={s}>
              <button
                type="button"
                onClick={() => go(s)}
                aria-current={s === step ? 'step' : undefined}
                className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm whitespace-nowrap ${s === step ? 'bg-brand-50 font-semibold text-brand-800' : 'text-slate-600 hover:bg-slate-100'}`}
              >
                <span className={`inline-flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${i < index ? 'tone-strong' : s === step ? 'bg-brand-700 text-white' : 'bg-slate-100 text-slate-500'}`}>
                  {i < index ? <Check className="size-3.5" strokeWidth={3} /> : i + 1}
                </span>
                {STEPS[s].title}
              </button>
            </li>
          ))}
        </ol>
      </nav>

      <div className="min-w-0">
        <p className="text-sm text-slate-500">
          Schritt {index + 1} von {WIZARD_STEPS.length}
        </p>
        <h1 className="mt-1 text-[28px] leading-tight font-semibold">{STEPS[step].title}</h1>
        <p className="mt-2 mb-7 max-w-2xl text-[15px] text-slate-500">{STEPS[step].lead}</p>

        {step === 'profile' && <KitaProfileCard />}
        {step === 'modules' && <ModulesStep />}
        {step === 'groups' && <Groups />}
        {step === 'rights' && <RightsStep />}
        {step === 'people' && <PeopleStep onNext={() => go('invites')} />}
        {step === 'invites' && <InvitesStep />}
        {step === 'finish' && <FinishStep />}

        <div className="mt-10 flex flex-wrap items-center gap-3 border-t border-slate-200 pt-6">
          {index > 0 && (
            <button className="btn-secondary" onClick={() => go(WIZARD_STEPS[index - 1]!)}>
              <ArrowLeft className="size-4" /> Zurück
            </button>
          )}
          <span className="flex-1" />
          <Link to="/" className="btn-ghost text-sm" title="Der Stand bleibt erhalten – über die Checkliste „Erste Schritte“ geht es weiter.">
            Später weitermachen
          </Link>
          {step === 'finish' ? (
            <button className="btn-primary" disabled={updateChecklist.isPending} onClick={finish}>
              <CircleCheck className="size-4" /> Einrichtung abschließen
            </button>
          ) : (
            <button className="btn-primary" onClick={() => go(WIZARD_STEPS[index + 1]!)}>
              Weiter <ArrowRight className="size-4" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function ModulesStep() {
  const { updateChecklist } = useOnboardingActions();
  // whoever saw this step has reviewed the areas (getting-started checklist)
  useEffect(() => {
    updateChecklist.mutate({ modulesReviewed: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <ModulesSection />;
}

const ROLES: Array<{ role: string; text: string }> = [
  { role: 'Vorstand', text: 'alles: Konten, Rechte, Einstellungen, Abo, Urlaub genehmigen, Anschaffungen freigeben' },
  { role: 'Leitung', text: 'Kinder, Familien und Gruppen pflegen, Dienstplan, alle Termine und Mitteilungen, Import' },
  { role: 'Mitarbeiter', text: 'Anwesenheit, Kinder sehen, eigenen Urlaub beantragen, Termine und Mitteilungen für eigene Gruppen' },
  { role: 'Erziehungsberechtigte', text: 'eigene Kinder abwesend melden und pflegen, Familiendienste, Mitteilungen und Termine lesen' },
  { role: 'Vereinsmitglied', text: 'Mitteilungen, Termine, Wiki und Dokumente des Vereins' },
];

function RightsStep() {
  return (
    <div className="space-y-4">
      <ul className="card divide-y divide-slate-100 py-1">
        {ROLES.map((r) => (
          <li key={r.role} className="grid gap-1 py-3 text-sm sm:grid-cols-[11rem_1fr]">
            <span className="font-semibold text-slate-900">{r.role}</span>
            <span className="text-slate-600">{r.text}</span>
          </li>
        ))}
      </ul>
      <p className="text-sm text-slate-500">
        Genaue Rechte je Rolle stehen in der{' '}
        <Link to="/einstellungen/rechte" className="font-medium text-brand-700 hover:underline">
          Rechte-Tabelle
        </Link>
        . Eine Person kann mehrere Rollen haben – zum Beispiel Vorstand und Erziehungsberechtigte.
      </p>
    </div>
  );
}

function Choice({ icon, title, text, active, onClick }: { icon: ReactNode; title: string; text: string; active?: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={`card flex items-start gap-3 !p-4 text-left ring-2 ${active ? 'ring-brand-600' : 'ring-transparent hover:ring-slate-200'}`}>
      <span className="icon-chip tone-neutral shrink-0">{icon}</span>
      <span>
        <span className="block font-semibold text-slate-900">{title}</span>
        <span className="mt-0.5 block text-sm text-slate-500">{text}</span>
      </span>
    </button>
  );
}

function PeopleStep({ onNext }: { onNext: () => void }) {
  const user = useUser();
  const [mode, setMode] = useState<'import' | 'manual' | null>(can(user, 'import.run') ? 'import' : null);
  return (
    <div className="space-y-6">
      <div className="grid gap-3 xl:grid-cols-3">
        {can(user, 'import.run') && <Choice icon={<FileSpreadsheet className="size-[18px]" />} title="Aus Datei übernehmen" text="Kinderliste, Team oder Mitglieder als CSV oder Excel – mit Vorschau." active={mode === 'import'} onClick={() => setMode('import')} />}
        <Choice icon={<PenLine className="size-[18px]" />} title="Von Hand eintragen" text="Kinder, Erziehungsberechtigte und Team einzeln anlegen." active={mode === 'manual'} onClick={() => setMode('manual')} />
        <Choice icon={<Hand className="size-[18px]" />} title="Später" text="Erst umschauen – die Checkliste auf der Übersicht erinnert daran." onClick={onNext} />
      </div>
      {mode === 'import' && <ImportFlow />}
      {mode === 'manual' && (
        <ul className="card divide-y divide-slate-100 py-1 text-sm">
          {[
            { to: '/familien', label: 'Kinder anlegen', text: 'mit Gruppe, Geburtsdatum und Betreuungsbeginn' },
            { to: '/familien', label: 'Erziehungsberechtigte anlegen', text: 'und den Kindern zuordnen – daraus entstehen die Familien' },
            { to: '/nutzer', label: 'Team anlegen', text: 'mit Rolle Mitarbeiter oder Leitung' },
          ].map((l) => (
            <li key={l.to} className="flex flex-wrap items-center gap-3 py-3">
              <span className="min-w-0 flex-1">
                <span className="font-medium text-slate-900">{l.label}</span> <span className="text-slate-500">{l.text}</span>
              </span>
              <Link to={l.to} className="btn-secondary h-8 text-xs" target="_blank">
                Öffnen
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const AUDIENCES: Array<{ key: string; label: string; roles: string[] }> = [
  { key: 'team', label: 'Team', roles: ['vorstand', 'leitung', 'mitarbeiter'] },
  { key: 'guardians', label: 'Erziehungsberechtigte', roles: ['erziehungsberechtigt'] },
  { key: 'members', label: 'Vereinsmitglieder', roles: ['vereinsmitglied'] },
];

function InvitesStep() {
  const kitaName = useKitaName();
  const me = useUser();
  const qc = useQueryClient();
  const users = useQuery({ queryKey: ['users'], queryFn: () => call(api.users.$get()) });
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [sent, setSent] = useState<number[]>([]);
  const open = useMemo(() => (users.data ?? []).filter((u) => u.active && !u.hasLogin && !u.invitation && u.id !== me.id), [users.data, me.id]);
  const invited = (users.data ?? []).filter((u) => !u.hasLogin && u.invitation);
  const groups = AUDIENCES.map((a) => ({ ...a, people: open.filter((u) => u.roles.some((r) => a.roles.includes(r)) && !AUDIENCES.slice(0, AUDIENCES.indexOf(a)).some((b) => u.roles.some((r) => b.roles.includes(r)))) }));
  const send = useMutation({
    mutationFn: async (ids: number[]) => {
      for (const id of ids) {
        await call(api.users[':id'].invite.$post({ param: { id: String(id) } }));
        setSent((s) => [...s, id]);
      }
    },
    onSettled: () => (setPicked(new Set()), void qc.invalidateQueries({ queryKey: ['users'] })),
  });
  if (users.isPending) return <Loading />;
  if (!users.data) return <ErrorText error={users.error} />;
  const toggle = (ids: number[], on: boolean) => setPicked((p) => new Set([...[...p].filter((x) => !ids.includes(x)), ...(on ? ids : [])]));

  return (
    <div className="space-y-6">
      {open.length === 0 ? (
        <div className="card text-sm text-slate-600">
          {invited.length || sent.length ? 'Alle angelegten Personen sind eingeladen oder haben schon einen Zugang.' : 'Noch niemand angelegt, der eingeladen werden könnte. Legt zuerst Team und Familien an (Schritt „Kinder & Personen“).'}
        </div>
      ) : (
        groups
          .filter((g) => g.people.length)
          .map((g) => {
            const ids = g.people.map((u) => u.id);
            const all = ids.every((id) => picked.has(id));
            return (
              <section key={g.key}>
                <div className="mb-2 flex items-center justify-between gap-3">
                  <h2 className="text-base font-semibold text-slate-900">
                    {g.label} <span className="font-normal text-slate-500">({g.people.length} ohne Zugang)</span>
                  </h2>
                  <button className="btn-ghost h-8 text-xs" onClick={() => toggle(ids, !all)}>
                    {all ? 'Keine auswählen' : 'Alle auswählen'}
                  </button>
                </div>
                <ul className="card grid gap-x-6 py-1 sm:grid-cols-2">
                  {g.people.map((u: User) => (
                    <li key={u.id} className="border-b border-slate-100 py-2.5 last:border-b-0">
                      <label className="flex cursor-pointer items-center gap-3 text-sm">
                        <input type="checkbox" className="accent-brand-700" checked={picked.has(u.id)} onChange={(e) => toggle([u.id], e.target.checked)} />
                        <span className="min-w-0">
                          <span className="block truncate font-medium text-slate-800">{u.name}</span>
                          <span className="block truncate text-slate-500">{u.email}</span>
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })
      )}

      {open.length > 0 && (
        <details className="card text-sm">
          <summary className="cursor-pointer font-medium text-slate-800">
            <Mail className="mr-1.5 inline size-4" /> So sieht die Einladung aus
          </summary>
          <div className="mt-3 rounded-lg bg-slate-50 p-4 whitespace-pre-line text-slate-700">
            {`Betreff: Dein Zugang zu ${kitaName}\n\nHallo …,\n\n${me.name} hat für dich ein Konto angelegt. Mit diesem Link legst du dein Passwort fest und meldest dich an (gültig 7 Tage, nur einmal verwendbar):\n\n[persönlicher Link]\n\nDanach meldest du dich mit deiner E-Mail-Adresse und deinem Passwort an.`}
          </div>
        </details>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button className="btn-primary" disabled={!picked.size || send.isPending} onClick={() => send.mutate([...picked])}>
          {send.isPending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
          {picked.size ? `${picked.size} ${picked.size === 1 ? 'Einladung' : 'Einladungen'} senden` : 'Einladungen senden'}
        </button>
        {sent.length > 0 && <span className="text-sm text-slate-600">{sent.length} verschickt.</span>}
        {invited.length > 0 && <span className="text-sm text-slate-500">{invited.length} schon eingeladen, Anmeldung steht noch aus.</span>}
      </div>
      <ErrorText error={send.error} />
    </div>
  );
}

function FinishStep() {
  const user = useUser();
  const items = [
    { to: '/einstellungen/einverstaendnisse', label: 'Einverständniserklärungen', text: 'z. B. Fotos in der Kita, Fotos nach außen – Familien erklären sie für ihr Kind', show: can(user, 'settings.manage') },
    { to: '/einstellungen/dienste', label: 'Familiendienste', text: 'Pflichtstunden je Familie und Beginn des Kita-Jahres', show: can(user, 'settings.manage') },
    { to: '/dienstplan/vorlage', label: 'Dienstplan-Vorlage', text: 'die übliche Woche des Teams', show: can(user, 'roster.edit') },
    { to: '/urlaub/verwaltung', label: 'Urlaub & Schließzeiten', text: 'Bundesland für die gesetzlichen Feiertage, Schließzeiten, Urlaubsansprüche', show: can(user, 'settings.manage') && can(user, 'vacation.manage') },
  ].filter((i) => i.show);
  return (
    <ul className="card divide-y divide-slate-100 py-1 text-sm">
      {items.map((l) => (
        <li key={l.to} className="flex flex-wrap items-center gap-3 py-3">
          <span className="min-w-0 flex-1">
            <span className="font-medium text-slate-900">{l.label}</span> <span className="text-slate-500">– {l.text}</span>
          </span>
          <Link to={l.to} className="btn-secondary h-8 text-xs">
            Öffnen
          </Link>
        </li>
      ))}
    </ul>
  );
}
