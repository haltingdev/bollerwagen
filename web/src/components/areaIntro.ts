/**
 * Short intro of an area at the first visit of its page. PageHeader shows it in place of the description
 * until it is dismissed; what was seen is stored with the account (lib/onboarding).
 */
import { useRouterState } from '@tanstack/react-router';
import { can, useUser, type Permission } from '../lib/auth';
import { useOnboarding, useOnboardingActions } from '../lib/onboarding';

interface Intro {
  key: string;
  /** path of the page (exact) */
  path: string;
  perm: Permission;
  /** e.g. reports only for guardians, not for the team */
  unless?: Permission;
  title: string;
  text: string;
}

/** Short intro per area, at the first visit of the page */
const INTROS: Intro[] = [
  {
    key: 'area.attendance',
    path: '/anwesenheit',
    perm: 'attendance.view',
    title: 'So funktioniert die Anwesenheit',
    text: 'Die Tagesliste zeigt, welche Kinder heute in der Kita sind, damit ihr jederzeit wisst, wer da ist und wer schon abgeholt wurde. Meldungen der Familien (abwesend, später, andere Abholung) stehen direkt beim Kind.',
  },
  {
    key: 'area.reports',
    path: '/meldungen',
    perm: 'attendance.report',
    unless: 'attendance.view',
    title: 'Kind melden',
    text: 'Über Meldungen sagst du dem Team Bescheid, wenn dein Kind nicht kommt, später kommt oder von jemand anderem abgeholt wird, ohne Anruf. Das Team sieht die Meldung sofort auf seiner Tagesliste.',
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
    text: 'Das Board sammelt alles, was in der Kita erledigt werden muss, vom tropfenden Wasserhahn bis zum Sommerfest, damit nichts verloren geht und jede und jeder mithelfen kann. Anschaffungen gibt der Vorstand frei, bevor gekauft wird.',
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
    text: 'Hier kommen Ankündigungen der Kita an, statt verstreut in Chats und E-Mails, manchmal mit Umfrage. Ist etwas wichtig, bittet die Mitteilung um eine Lesebestätigung; die Zahl in der Seitenleiste zeigt, was noch offen ist.',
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
    text: 'Hier landen alle Familien, die einen Platz suchen, aus dem Bewerbungsformular oder von Hand eingetragen. Du begleitest jede Bewerbung von Hospitation und Kennenlernen bis zur Zusage; die Familie sieht den Stand über einen persönlichen Link.',
  },
  {
    key: 'area.children',
    path: '/familien',
    perm: 'families.manage',
    title: 'Familien',
    text: 'Hier stehen alle Kinder mit ihren Erziehungsberechtigten, die Grundlage für Anwesenheit, Gruppen und Familiendienste. Ordnest du einem Kind seine Erziehungsberechtigten zu, entsteht die Familie von selbst. Abholberechtigte und Notfallkontakte pflegen die Familien selbst.',
  },
];

/** The intro of the current page, if the person has not dismissed it yet */
export function useAreaIntro(): { title: string; text: string; dismiss: () => void } | null {
  const user = useUser();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const onboarding = useOnboarding();
  const { setFlag } = useOnboardingActions();
  const data = onboarding.data;
  // only after the general tour, so that the two don't appear at once
  if (!data || !data.flags.includes('tour.welcome')) return null;
  const intro = INTROS.find((i) => i.path === path && can(user, i.perm) && !(i.unless && can(user, i.unless)));
  if (!intro || data.flags.includes(intro.key)) return null;
  return { title: intro.title, text: intro.text, dismiss: () => setFlag.mutate({ key: intro.key, on: true }) };
}
