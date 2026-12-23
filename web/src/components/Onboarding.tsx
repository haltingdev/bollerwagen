/**
 * Onboarding without help pages, on two levels:
 * - Kita, once after setup: GettingStarted, a checklist on the overview for everyone who sets up the kita.
 *   Shared state; the server ticks off most steps based on the data. Once complete it does not come back;
 *   it can be hidden (the account menu shows it again).
 * - Person: WelcomeTour at the first login (2–4 steps depending on roles, push last) and an intro at the first
 *   visit of an area (areaIntro.ts, shown by PageHeader). What was seen is stored with the account; the account menu can reset both.
 */
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowRight, Check, Circle, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Me } from '../api';
import { can, useUser } from '../lib/auth';
import { useKitaName } from '../lib/kita';
import { useOnboarding, useOnboardingActions, type Onboarding } from '../lib/onboarding';
import { PushTourStep, pushStepWanted } from './PushSetup';

interface TourStep {
  title: string;
  body: ReactNode;
  link?: { to: string; label: string };
}

/** Steps of the tour for the person's roles: welcome plus at most three matching topics */
function tourSteps(user: Me, kitaName: string): TourStep[] {
  const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);
  // Shortcuts only with keyboard/mouse; on a phone the navigation is behind the menu button
  const desktop = typeof window !== 'undefined' && window.matchMedia('(min-width: 768px) and (pointer: fine)').matches;
  const topics: TourStep[] = [];
  if (can(user, 'settings.manage'))
    topics.push({
      title: 'Kita einrichten',
      body: 'Die geführte Einrichtung bringt dich Schritt für Schritt durch Kita-Profil, Bereiche, Gruppen, eure Listen und die Einladungen. Was erledigt ist, hakt die Checkliste „Erste Schritte“ auf der Übersicht ab.',
      link: { to: '/einrichten', label: 'Zur Einrichtung' },
    });
  if (can(user, 'attendance.report') && !can(user, 'attendance.view'))
    topics.push({
      title: 'Kind abwesend melden',
      body: 'Ist dein Kind krank oder aus anderem Grund nicht da, kommt es später oder holt es jemand anderes ab, meldest du das auf der Übersicht unter „Kind melden“. Das Team sieht es sofort auf seiner Tagesliste.',
      link: { to: '/meldungen', label: 'Zu den Meldungen' },
    });
  if (can(user, 'attendance.view'))
    topics.push({
      title: 'Anwesenheit',
      body: 'Die Anwesenheitsliste zeigt jederzeit, welche Kinder in der Kita sind. Du hakst ab, wer kommt und wer abgeholt wird; Meldungen der Familien stehen direkt beim Kind.',
      link: { to: '/anwesenheit', label: 'Zur Anwesenheit' },
    });
  if (can(user, 'vacation.request'))
    topics.push({
      title: 'Urlaub und Krankmeldung',
      body: 'Unter „Urlaub & Zeit“ beantragst du Urlaub und meldest dich krank – krank melden geht auch direkt auf der Übersicht. Leitung und Vorstand erfahren es sofort.',
      link: { to: '/urlaub', label: 'Zu Urlaub & Zeit' },
    });
  if (can(user, 'duties.view'))
    topics.push({
      title: 'Familiendienste',
      body: 'Jede Familie leistet im Kita-Jahr eine Anzahl Stunden Dienst, z. B. Putzen oder Aushilfe. Unter „Familiendienste“ trägst du dich ein und siehst, wie viele Stunden noch offen sind.',
      link: { to: '/dienste', label: 'Zu den Diensten' },
    });
  if (can(user, 'calendar.view'))
    topics.push({
      title: 'Termine im eigenen Kalender',
      body: 'Damit du keinen Kita-Termin verpasst, kannst du den Kita-Kalender in den Kalender deines Handys holen. Das geht unter „Mein Konto“ (dein Bild oben rechts); neue Termine und Schließtage erscheinen dann von selbst.',
      link: { to: '/konto', label: 'Zu meinem Konto' },
    });
  // Push last, so that the permission prompt only comes once people know what it is about
  const push: TourStep[] = pushStepWanted() ? [{ title: 'Benachrichtigungen aufs Handy', body: <PushTourStep /> }] : [];
  return [
    {
      title: `Willkommen bei ${kitaName}`,
      body: (
        <>
          {desktop ? 'Links' : 'Im Menü (☰ oben links)'} findest du die Bereiche, die für deine Rollen freigeschaltet sind, oben die Suche
          {desktop ? ` (${isMac ? '⌘' : 'Strg+'}K)` : ''}, Benachrichtigungen, die Einstellungen (Zahnrad) und dein Konto. Wo ein{' '}
          <span className="inline-flex size-5 items-center justify-center rounded-full border border-slate-300 align-middle text-[11px] font-semibold text-slate-500">?</span>{' '}
          steht, gibt es eine kurze Erklärung.
        </>
      ),
    },
    ...topics.slice(0, push.length ? 2 : 3),
    ...push,
  ];
}

export function WelcomeTour() {
  const user = useUser();
  const kitaName = useKitaName();
  const onboarding = useOnboarding();
  const { setFlag } = useOnboardingActions();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const ref = useRef<HTMLDialogElement>(null);

  const unseen = onboarding.data && !onboarding.data.flags.includes('tour.welcome');
  useEffect(() => {
    if (unseen) {
      setIndex(0);
      setOpen(true);
    }
  }, [unseen]);
  useEffect(() => {
    const d = ref.current;
    if (open && d && !d.open) d.showModal();
  }, [open]);

  const steps = tourSteps(user, kitaName);
  const step = steps[Math.min(index, steps.length - 1)]!;
  const last = index >= steps.length - 1;

  const close = (to?: string) => {
    ref.current?.close();
    setOpen(false);
    setIndex(0);
    if (!onboarding.data?.flags.includes('tour.welcome')) setFlag.mutate({ key: 'tour.welcome', on: true });
    if (to) void navigate({ to });
  };

  if (!open) return null;
  return (
    <dialog
      ref={ref}
      aria-labelledby="tour-title"
      className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-2xl border border-slate-200 bg-white p-0 text-slate-800 shadow-xl backdrop:bg-slate-900/30 backdrop:backdrop-blur-[2px]"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div className="p-6">
        <div className="flex items-start justify-between gap-4">
          <div className="text-xs font-medium text-slate-500" aria-live="polite">
            Einführung · {index + 1} von {steps.length}
          </div>
          <button type="button" className="btn-ghost -mt-1.5 -mr-2 size-8 px-0" onClick={() => close()} aria-label="Einführung schließen">
            <X className="size-4" />
          </button>
        </div>
        <h2 id="tour-title" className="font-display mt-2 text-xl font-semibold text-slate-900">
          {step.title}
        </h2>
        <div className="mt-2 text-[15px] leading-relaxed text-slate-600">{step.body}</div>
        {step.link && step.link.to !== '/' && (
          <button type="button" className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-brand-700 hover:underline" onClick={() => close(step.link!.to)}>
            {step.link.label} <ArrowRight className="size-3.5" />
          </button>
        )}
        <div className="mt-6 flex items-center gap-1.5" aria-hidden>
          {steps.map((_, i) => (
            <span key={i} className={`h-1.5 rounded-full transition-all ${i === index ? 'w-5 bg-brand-600' : 'w-1.5 bg-slate-200'}`} />
          ))}
        </div>
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-slate-100 px-6 py-3">
        <button type="button" className="btn-ghost -ml-2" onClick={() => close()}>
          {last ? 'Schließen' : 'Überspringen'}
        </button>
        <div className="flex gap-2">
          {index > 0 && (
            <button type="button" className="btn-secondary" onClick={() => setIndex(index - 1)}>
              Zurück
            </button>
          )}
          {last ? (
            <button type="button" className="btn-primary" onClick={() => close()} autoFocus>
              Los geht’s
            </button>
          ) : (
            <button type="button" className="btn-primary" onClick={() => setIndex(index + 1)} autoFocus>
              Weiter
            </button>
          )}
        </div>
      </div>
    </dialog>
  );
}

type StepKey = NonNullable<Onboarding['checklist']>['steps'][number]['key'];

const CHECKLIST: Record<StepKey, { title: string; text: string; to: string; action: string }> = {
  profile: { title: 'Kita-Profil ausfüllen', text: 'Anschrift und Kontakt stehen in E-Mails und auf der Anmeldeseite.', to: '/einstellungen/kita', action: 'Profil öffnen' },
  groups: { title: 'Gruppen anlegen', text: 'Kinder und Team werden Gruppen zugeordnet, z. B. „Sonnen“ und „Wolken“.', to: '/gruppen', action: 'Gruppen öffnen' },
  team: { title: 'Team einladen', text: 'Konten für Leitung und Mitarbeitende anlegen – die Einladung kommt per E-Mail.', to: '/nutzer', action: 'Nutzer & Rollen' },
  children: { title: 'Kinder erfassen', text: 'Mit Gruppe und Betreuungsbeginn; daraus entstehen Anwesenheitsliste und Familien.', to: '/familien', action: 'Familien öffnen' },
  guardians: { title: 'Erziehungsberechtigte einladen', text: 'Mit Konto melden sie ihr Kind ab, tragen sich für Dienste ein und lesen Mitteilungen.', to: '/familien', action: 'Familien öffnen' },
  modules: { title: 'Bereiche prüfen', text: 'Was eure Kita nicht braucht, schaltet ihr aus – Daten bleiben erhalten.', to: '/einstellungen/rechte', action: 'Bereiche & Rechte' },
};

/** Getting-started checklist for the overview (only for those who set up the kita, until everything is done or it is hidden) */
export function GettingStarted() {
  const onboarding = useOnboarding();
  const { updateChecklist } = useOnboardingActions();
  const checklist = onboarding.data?.checklist;
  if (!checklist || checklist.hidden || checklist.completedAt) return null;
  const list = checklist.steps;
  const done = list.filter((s) => s.done).length;
  const next = list.find((s) => !s.done)?.key;

  return (
    <section className="card mb-8" aria-labelledby="getting-started">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="getting-started" className="text-base font-semibold">
            Erste Schritte
          </h2>
          <p className="mt-0.5 text-sm text-slate-500">
            Einrichtung der Kita · {done} von {list.length} erledigt · hakt sich selbst ab, sobald die Daten da sind
          </p>
        </div>
        <div className="flex items-center gap-2">
          {!checklist.wizardDoneAt && (
            <Link to="/einrichten" className="btn-secondary h-8 text-xs">
              Geführte Einrichtung{checklist.wizardStep ? ' fortsetzen' : ''}
            </Link>
          )}
          <button type="button" className="btn-ghost h-8 text-xs" onClick={() => updateChecklist.mutate({ hidden: true })} title="Blendet die Checkliste für alle aus, die die Kita einrichten. Wieder einblenden: dein Bild oben rechts → „Erste Schritte zeigen“.">
            Ausblenden
          </button>
        </div>
      </div>
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuemin={0} aria-valuemax={list.length} aria-valuenow={done} aria-label="Fortschritt">
        <div className="h-full rounded-full bg-brand-600 transition-all" style={{ width: `${(done / list.length) * 100}%` }} />
      </div>
      <ol className="mt-4 divide-y divide-slate-100">
        {list.map((s) => {
          const c = CHECKLIST[s.key];
          return (
            <li key={s.key} className="flex items-start gap-3 py-3">
              {s.done ? (
                <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full tone-strong">
                  <Check className="size-3.5" strokeWidth={3} />
                  <span className="sr-only">erledigt:</span>
                </span>
              ) : (
                <Circle className="mt-0.5 size-5 shrink-0 text-slate-300" aria-label="offen:" />
              )}
              <div className="min-w-0 flex-1">
                <div className={`text-sm font-medium ${s.done ? 'text-slate-500 line-through decoration-slate-300' : 'text-slate-900'}`}>{c.title}</div>
                {!s.done && <p className="mt-0.5 text-sm text-slate-500">{c.text}</p>}
              </div>
              {!s.done && (
                <Link to={c.to} className={`${s.key === next ? 'btn-primary' : 'btn-secondary'} h-8 shrink-0 text-xs`}>
                  {c.action}
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** Entry in the account menu: show a hidden, unfinished checklist on the overview again */
export function GettingStartedToggle({ className, icon, onDone }: { className: string; icon: ReactNode; onDone: () => void }) {
  const onboarding = useOnboarding();
  const { updateChecklist } = useOnboardingActions();
  const navigate = useNavigate();
  const checklist = onboarding.data?.checklist;
  if (!checklist?.hidden || checklist.completedAt) return null;
  return (
    <button
      type="button"
      role="menuitem"
      className={className}
      onClick={() => {
        updateChecklist.mutate({ hidden: false });
        onDone();
        void navigate({ to: '/' });
      }}
    >
      {icon}
      Erste Schritte zeigen
    </button>
  );
}

/** Entry in the account menu: show the tour and the area intros again */
export function RestartTour({ className, icon, onDone }: { className: string; icon: ReactNode; onDone: () => void }) {
  const { reset } = useOnboardingActions();
  return (
    <button
      type="button"
      role="menuitem"
      className={className}
      onClick={() => {
        reset.mutate();
        onDone();
      }}
    >
      {icon}
      Einführung erneut ansehen
    </button>
  );
}
