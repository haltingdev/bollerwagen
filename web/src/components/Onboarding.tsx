/**
 * Onboarding without help pages, on two levels:
 * - Kita, once after setup: GettingStarted, a checklist on the overview for everyone who sets up the kita.
 *   Shared state; the server ticks off most steps based on the data. Once complete it does not come back;
 *   it can be hidden (the account menu shows it again).
 * - Person: WelcomeTour at the first login (2–4 steps depending on roles, push last) and AreaIntro at the first
 *   visit of an area. What was seen is stored with the account; the account menu can reset both.
 */
import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import { ArrowRight, Check, Circle, Lightbulb, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Me } from '../api';
import { can, useUser, type Permission } from '../lib/auth';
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

interface Intro {
  key: string;
  /** path of the page (exact) */
  path: string;
  perm: Permission;
  /** e.g. reports only for guardians, not for the team */
  unless?: Permission;
  title: string;
  text: ReactNode;
}

/** Short intro per area, at the first visit of the page */
const INTROS: Intro[] = [
  {
    key: 'area.attendance',
    path: '/anwesenheit',
    perm: 'attendance.view',
    title: 'So funktioniert die Anwesenheit',
    text: 'Die Tagesliste zeigt, welche Kinder heute in der Kita sind – damit ihr jederzeit wisst, wer da ist und wer schon abgeholt wurde. Meldungen der Familien (abwesend, später, andere Abholung) stehen direkt beim Kind.',
  },
  {
    key: 'area.reports',
    path: '/meldungen',
    perm: 'attendance.report',
    unless: 'attendance.view',
    title: 'Kind melden',
    text: 'Über Meldungen sagst du dem Team Bescheid, wenn dein Kind nicht kommt, später kommt oder von jemand anderem abgeholt wird – ohne Anruf. Das Team sieht die Meldung sofort auf seiner Tagesliste.',
  },
  {
    key: 'area.duties',
    path: '/dienste',
    perm: 'duties.view',
    title: 'Familiendienste',
    text: 'In einer Elterninitiative übernimmt jede Familie im Kita-Jahr eine Anzahl Stunden Dienst, z. B. Putzen oder Aushilfe in der Betreuung. Hier tragt ihr euch für Dienste ein und seht, wie viele Stunden noch offen sind.',
  },
  {
    key: 'area.duties-planning',
    path: '/dienste/planung',
    perm: 'duties.manage',
    title: 'Dienste planen',
    text: 'Jede Familie leistet im Kita-Jahr eine Anzahl Stunden Dienst (Putzen, Kochen, Aushilfe …). Hier planst du diese Dienste, damit sich die Familien eintragen können. Du legst fest, welche Arten von Diensten es gibt und wann sie anfallen; freie Plätze lassen sich auch reihum verteilen.',
  },
  {
    key: 'area.tasks',
    path: '/aufgaben',
    perm: 'tasks.create',
    title: 'Aufgaben',
    text: 'Das Board sammelt alles, was in der Kita erledigt werden muss – vom tropfenden Wasserhahn bis zum Sommerfest –, damit nichts verloren geht und jede und jeder mithelfen kann. Anschaffungen gibt der Vorstand frei, bevor gekauft wird.',
  },
  {
    key: 'area.documents',
    path: '/dokumente',
    perm: 'documents.view',
    title: 'Dokumente',
    text: 'Die gemeinsame Ablage der Kita für Satzung, Protokolle und Formulare, damit alle die aktuelle Fassung finden. Jeder Ordner legt fest, wer ihn sieht; ältere Fassungen eines Dokuments bleiben erhalten.',
  },
  {
    key: 'area.wiki',
    path: '/wiki',
    perm: 'wiki.view',
    title: 'Wiki',
    text: 'Das Wiki hält Wissen fest, das sonst in Köpfen steckt: Abläufe, Checklisten, Einarbeitung. So bleibt es erhalten, auch wenn Menschen wechseln. Jede Seite kann gemeinsam bearbeitet werden; frühere Fassungen bleiben im Verlauf.',
  },
  {
    key: 'area.announcements',
    path: '/mitteilungen',
    perm: 'announcements.view',
    title: 'Mitteilungen',
    text: 'Hier kommen Ankündigungen der Kita an – statt verstreut in Chats und E-Mails –, manchmal mit Umfrage. Ist etwas wichtig, bittet die Mitteilung um eine Lesebestätigung; die Zahl in der Seitenleiste zeigt, was noch offen ist.',
  },
  {
    key: 'area.calendar',
    path: '/kalender',
    perm: 'calendar.view',
    title: 'Kalender',
    text: 'Alle Termine der Kita an einem Ort: Ausflüge, Elternabende, Schließtage und Feiertage. Unter „Mein Konto“ kannst du den Kalender auf dein Handy holen, dann bleibt er dort von selbst aktuell.',
  },
  {
    key: 'area.vacation',
    path: '/urlaub',
    perm: 'vacation.request',
    title: 'Urlaub',
    text: 'Dein Urlaubskonto: wie viele Tage du hast, was verplant ist und was noch frei ist. Hier beantragst du Urlaub; die Entscheidung kommt als Benachrichtigung. Schließzeiten der Kita gehen ohne Antrag vom Konto ab.',
  },
  {
    key: 'area.roster',
    path: '/dienstplan',
    perm: 'roster.view',
    title: 'Dienstplan',
    text: 'Der Dienstplan zeigt, wer im Team wann arbeitet, Woche für Woche. Jede Woche entsteht aus einer festen Vorlage und wird für das Team sichtbar, sobald sie veröffentlicht ist.',
  },
  {
    key: 'area.admissions',
    path: '/akquise',
    perm: 'admissions.manage',
    title: 'Bewerbungen',
    text: 'Hier landen alle Familien, die einen Platz suchen – aus dem Bewerbungsformular oder von Hand eingetragen. Du begleitest jede Bewerbung von Hospitation und Kennenlernen bis zur Zusage; die Familie sieht den Stand über einen persönlichen Link.',
  },
  {
    key: 'area.children',
    path: '/familien',
    perm: 'families.manage',
    title: 'Familien',
    text: 'Hier stehen alle Kinder mit ihren Erziehungsberechtigten – die Grundlage für Anwesenheit, Gruppen und Familiendienste. Ordnest du einem Kind seine Erziehungsberechtigten zu, entsteht die Familie von selbst. Abholberechtigte und Notfallkontakte pflegen die Familien selbst.',
  },
];

/** Intro of an area at the first visit: above the page content until dismissed */
export function AreaIntro() {
  const user = useUser();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const onboarding = useOnboarding();
  const { setFlag } = useOnboardingActions();
  const data = onboarding.data;
  // only after the general tour, so that the two don't appear at once
  if (!data || !data.flags.includes('tour.welcome')) return null;
  const intro = INTROS.find((i) => i.path === path && can(user, i.perm) && !(i.unless && can(user, i.unless)));
  if (!intro || data.flags.includes(intro.key)) return null;
  const dismiss = () => setFlag.mutate({ key: intro.key, on: true });
  return (
    <aside className="mb-6 flex items-start gap-3 rounded-(--radius-card) border border-brand-200 bg-brand-50/60 p-4" aria-label={`Kurz erklärt: ${intro.title}`}>
      <span className="icon-chip size-8 tone-brand">
        <Lightbulb className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-semibold text-slate-900">{intro.title}</div>
        <p className="mt-0.5 text-sm leading-relaxed text-slate-600">{intro.text}</p>
        <button type="button" className="btn-secondary mt-3 h-8 text-xs" onClick={dismiss}>
          Verstanden
        </button>
      </div>
      <button type="button" className="btn-ghost -mt-1 -mr-1 size-8 px-0" onClick={dismiss} aria-label="Hinweis schließen">
        <X className="size-4" />
      </button>
    </aside>
  );
}
