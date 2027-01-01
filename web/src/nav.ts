import {
  BriefcaseBusiness,
  ListChecks,
  Archive,
  Baby,
  Briefcase,
  School,
  UsersRound,
  Bell,
  Building2,
  CreditCard,
  FileSpreadsheet,
  DatabaseBackup,
  FileCheck, FileLock, HeartPulse,
  BookOpen,
  CalendarRange,
  ClipboardCheck,
  Megaphone,
  MessageSquareHeart,
  CalendarClock,
  HeartHandshake,
  HandHeart,
  Home,
  Shuffle,
  UserPlus,
  Grid3x3,
  FolderOpen,
  SquareCheckBig,
  Newspaper,
  Smile,
  Wallet,
  History,
  UserRound,
  CalendarDays,
  ClipboardList,
  Inbox,
  Plug,
  Shapes,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  Users,
  Thermometer,
  Timer,
  ChartColumn,
  GitBranch,
  Scale,
  Clock3,
  type LucideIcon,
} from 'lucide-react';
import type { Me } from './api';
import { can, type Permission } from './lib/auth';
import type { KitaSettings } from './lib/kita';

/**
 * Navigation by area. Add new areas here (and a route in router.tsx).
 * `perm`: who sees the entry (permission, see shared/src/permissions.ts).
 */
export interface NavItem {
  to: string;
  /** further paths that belong to this entry (e.g. /kinder/12 under families) */
  also?: string[];
  label: string;
  /** one permission or several (one of them is enough); empty list: everyone signed in */
  perm: Permission | Permission[];
  icon: LucideIcon;
  description?: string;
  /** hide if the user has this permission (e.g. reports for the team, which uses the attendance page) */
  hideWith?: Permission;
  /** terms for the global search (synonyms, everyday words) */
  keywords?: string[];
  /** show only if the kita settings allow it (hidden while they load) */
  when?: (s: KitaSettings) => boolean;
  /**
   * Tab of another page (its `to`): not in the sidebar, but a tab at the top of that page.
   * If the person cannot see the main page, the entry is in the sidebar as usual.
   */
  tabOf?: string;
  /** label as a tab (main page and tab pages), otherwise `label` */
  tab?: string;
}

/** Parent area in the navigation, roughly by audience */
export interface NavArea {
  label: string;
  /** icon of the area in the sidebar */
  icon?: LucideIcon;
  /** short explanation (start page) */
  hint?: string;
  items: NavItem[];
}


export const NAV: NavArea[] = [
  {
    label: 'Kita',
    icon: School,
    hint: 'Alltag in der Kita: Termine, Betreuung, Kinder, Familien und Familiendienste',
    items: [
      { to: '/kalender', label: 'Kalender', tab: 'Kita-Kalender', perm: 'calendar.view', icon: CalendarRange, description: 'Termine, Ausflüge, Schließzeiten', keywords: ['termine', 'ausflug', 'schließzeit', 'ferien', 'feiertag', 'elternabend'] },
      { to: '/urlaub/kalender', label: 'Teamkalender', tabOf: '/kalender', perm: 'vacation.calendar', icon: CalendarDays, description: 'Wer ist wann nicht da', keywords: ['abwesenheit', 'wer fehlt', 'team'] },
      { to: '/mitteilungen', label: 'Mitteilungen', perm: 'announcements.view', icon: Newspaper, description: 'Ankündigungen und Umfragen', keywords: ['ankündigung', 'umfrage', 'abstimmung', 'news', 'info', 'rundschreiben'] },
      { to: '/meine-kinder', label: 'Meine Kinder', perm: 'children.own', icon: Smile, description: 'Gruppe, Kontaktpersonen, Einverständniserklärungen', keywords: ['kind', 'einverständnis', 'abholung', 'kontakt', 'abholberechtigte'] },
      { to: '/aufgaben', label: 'Aufgaben', perm: 'tasks.create', icon: SquareCheckBig, description: 'Board mit allem, was ansteht, zum Mithelfen', keywords: ['todo', 'reparatur', 'anschaffung', 'helfen', 'board'] },
      { to: '/dokumente', label: 'Dokumente', perm: 'documents.view', icon: FolderOpen, description: 'Satzung, Protokolle, Formulare', keywords: ['dateien', 'satzung', 'protokoll', 'formular', 'ordner', 'download'] },
      { to: '/wiki', label: 'Wiki', perm: 'wiki.view', icon: BookOpen, description: 'Abläufe, Checklisten, Einarbeitung', keywords: ['wissen', 'anleitung', 'ablauf', 'checkliste', 'einarbeitung', 'übergabe', 'handbuch'] },
      { to: '/anwesenheit', label: 'Anwesenheit', perm: 'attendance.view', icon: ClipboardCheck, description: 'Tagesliste zum Abhaken', keywords: ['tagesliste', 'abhaken', 'wer ist da', 'krank', 'fehlt'] },
      { to: '/meldungen', label: 'Meldungen', perm: 'attendance.report', hideWith: 'attendance.view', icon: Megaphone, description: 'Abwesend, später, andere Abholung melden', keywords: ['abwesend', 'abwesenheit', 'krank', 'krankmeldung', 'später', 'abholung', 'abmelden', 'fehlt'] },
      { to: '/familien', also: ['/kinder', '/erziehungsberechtigte'], label: 'Familien', perm: 'families.view', icon: Home, description: 'Kinder, Erziehungsberechtigte und Familien', keywords: ['kind', 'kinder', 'gruppe', 'betreuungszeit', 'geburtstag', 'erziehungsberechtigte', 'eltern', 'kontakt', 'telefon', 'mutter', 'vater', 'haushalt', 'pflichtstunden'] },
      { to: '/dienste', label: 'Familiendienste', tab: 'Dienste', perm: 'duties.view', icon: HandHeart, description: 'Eintragen, tauschen, Pflichtstunden', keywords: ['elterndienst', 'putzen', 'kochen', 'garten', 'pflichtstunden', 'tauschen', 'aushilfe'] },
      { to: '/dienste/planung', label: 'Dienste planen', tab: 'Planen', tabOf: '/dienste', perm: 'duties.manage', icon: Shuffle, description: 'Dienstarten, Serien, Termine, reihum verteilen', keywords: ['dienstart', 'serie', 'verteilen', 'reihum', 'putzplan'] },
      { to: '/dienste/konten', label: 'Stundenkonten', tabOf: '/dienste', perm: 'duties.manage', icon: Wallet, description: 'Soll, geleistet, Korrekturen je Familie', keywords: ['stundenkonto', 'pflichtstunden', 'soll', 'korrektur'] },
    ],
  },
  {
    label: 'Mitarbeiter',
    icon: UsersRound,
    hint: 'Dienstplan, Urlaub und Arbeitszeit des Teams',
    items: [
      { to: '/dienstplan', label: 'Dienstplan', tab: 'Woche', perm: 'roster.view', icon: CalendarClock, description: 'Wer arbeitet wann', keywords: ['schicht', 'wochenplan', 'arbeitszeit', 'wer arbeitet'] },
      { to: '/dienstplan/vorlage', label: 'Dienstplan-Vorlage', tab: 'Vorlage', tabOf: '/dienstplan', perm: 'roster.edit', icon: ClipboardList, description: 'Regeldienstplan für jede Woche', keywords: ['regeldienst', 'schichtvorlage'] },
      { to: '/urlaub', label: 'Urlaub & Zeit', tab: 'Urlaub', perm: 'vacation.request', icon: Sun, description: 'Urlaub beantragen, krank melden, Arbeitszeit', keywords: ['urlaubsantrag', 'frei', 'urlaubskonto', 'resturlaub', 'mein urlaub'] },
      { to: '/urlaub/krank', label: 'Krankmeldung', tabOf: '/urlaub', perm: 'vacation.request', icon: Thermometer, description: 'Krank melden, verlängern, Kind krank', keywords: ['krank', 'krankmeldung', 'krankschreibung', 'au', 'kind krank', 'arbeitsunfähig'] },
      { to: '/urlaub/arbeitszeit', label: 'Arbeitszeit', tabOf: '/urlaub', perm: 'vacation.request', icon: Timer, when: (s) => s.timeTrackingMode !== 'off', description: 'Arbeitszeit eintragen, Überstundenkonto', keywords: ['überstunden', 'stunden', 'zeiterfassung', 'ü-frei', 'arbeitszeit', 'stundenzettel'] },
      { to: '/mein-feedback', label: 'Mein Feedback', perm: 'reviews.own', icon: MessageSquareHeart, description: 'Termine und Feedback aus Mitarbeitergesprächen', keywords: ['feedback', 'mitarbeitergespräch', 'gespräch', 'beurteilung'] },
    ],
  },
  {
    label: 'Organisation',
    icon: Briefcase,
    hint: 'Entscheiden und organisieren, für Vorstand, Leitung und Dienstkoordination je nach Rechten',
    items: [
      { to: '/urlaub/antraege', label: 'Abwesenheiten', tab: 'Urlaubsanträge', perm: 'vacation.decide', icon: Inbox, description: 'Urlaubsanträge entscheiden, Krankmeldungen des Teams', keywords: ['genehmigen', 'ablehnen', 'urlaubsantrag', 'urlaubsanträge', 'abwesenheit'] },
      { to: '/urlaub/krankmeldungen', label: 'Krankmeldungen', tabOf: '/urlaub/antraege', perm: ['vacation.viewAll', 'roster.edit'], icon: Thermometer, description: 'Wer ist krank, fehlende AU, Krankheitstage', keywords: ['krank', 'krankmeldung', 'au', 'arbeitsunfähig', 'kind krank', 'fehlzeiten'] },
      { to: '/urlaub/ueberstunden', label: 'Überstunden', perm: 'vacation.viewAll', icon: Timer, when: (s) => s.timeTrackingMode !== 'off', description: 'Überstundenkonten und Arbeitszeit des Teams, Korrekturen', keywords: ['überstunden', 'arbeitszeit', 'stundenkonto', 'zeiterfassung', 'korrektur'] },
      { to: '/urlaub/verwaltung', label: 'Urlaub & Schließzeiten', perm: 'vacation.manage', icon: SlidersHorizontal, description: 'Ansprüche, Arbeitstage, Schließzeiten, Feiertage und Bundesland', keywords: ['urlaubsanspruch', 'arbeitstage', 'schließtage', 'feiertage', 'bundesland', 'schließzeit'] },
      { to: '/gespraeche', label: 'Mitarbeitergespräche', perm: 'reviews.manage', icon: MessageSquareHeart, description: 'Feedback, Fragebögen (360 Grad), Gesprächstermine', keywords: ['mitarbeitergespräch', '360', 'feedback', 'fragebogen', 'beurteilung'] },
      { to: '/akquise', label: 'Bewerbungen', perm: 'admissions.manage', icon: UserPlus, description: 'Bewerbungen, Hospitationen, Zusagen', keywords: ['bewerbung', 'warteliste', 'hospitation', 'platzvergabe', 'aufnahme', 'anmeldung'] },
      { to: '/personal/bewerbungen', label: 'Personalgewinnung', tab: 'Bewerbungen', perm: 'hiring.manage', icon: BriefcaseBusiness, description: 'Stellen ausschreiben, Bewerbungen von Fachkräften, Gespräche, Einstellung', keywords: ['stelle', 'stellenanzeige', 'ausschreibung', 'jobs', 'erzieher', 'fachkraft', 'personalsuche', 'bewerbung', 'probetag', 'einstellung'] },
      { to: '/personal/einarbeitung', label: 'Einarbeitung', tabOf: '/personal/bewerbungen', perm: 'hiring.manage', icon: ListChecks, description: 'Checklisten für neue Teammitglieder', keywords: ['einarbeitung', 'onboarding', 'checkliste', 'probezeit', 'führungszeugnis', 'masernschutz', 'neue kollegin', 'neuer kollege'] },
      { to: '/personal/stellen', label: 'Stellen', tabOf: '/personal/bewerbungen', perm: 'hiring.manage', icon: BriefcaseBusiness, description: 'Stellen anlegen, veröffentlichen, schließen', keywords: ['stelle', 'ausschreibung', 'stellenanzeige', 'jobs'] },
      { to: '/akquise/plaetze', label: 'Platzplanung', tabOf: '/akquise', perm: 'admissions.manage', icon: Grid3x3, description: 'Freie Plätze je Gruppe zum Stichtag', keywords: ['freie plätze', 'platzplanung', 'stichtag', 'belegung'] },
      { to: '/planung', label: 'Belegung & Personal', tab: 'Vorschau', perm: 'planning.view', icon: ChartColumn, description: 'Belegung je Monat, Personalbedarf nach Betreuungsschlüssel', keywords: ['belegung', 'belegungsrechner', 'betreuungsschlüssel', 'personalschlüssel', 'personalbedarf', 'vzä', 'kita-gutschein', 'platzplanung', 'stellen'] },
      { to: '/planung/szenarien', label: 'Szenarien', tabOf: '/planung', perm: 'planning.view', icon: GitBranch, description: 'Was wäre, wenn: Kinder, Team, Plätze', keywords: ['szenario', 'was wäre wenn', 'simulation', 'planspiel'] },
      { to: '/planung/tag', label: 'Tagesschlüssel', tabOf: '/planung', perm: 'planning.view', icon: Clock3, description: 'Kinder je Fachkraft heute laut Tagesliste und Dienstplan', keywords: ['fachkraft-kind-relation', 'tagesschlüssel', 'unterbesetzung', 'besetzung'] },
      { to: '/planung/regel', label: 'Regel & Team', tabOf: '/planung', perm: 'planning.view', icon: Scale, description: 'Schlüssel des Bundeslands mit Quellen, Anrechnung des Teams', keywords: ['kitafög', 'vokitafög', 'schlüssel', 'regel', 'zuschlag', 'anrechnung', 'auszubildende'] },
      { to: '/mitglieder', label: 'Vereinsmitglieder', perm: 'members.manage', icon: UserRound, description: 'Mitglieder des Trägervereins', keywords: ['verein', 'mitgliedschaft', 'beitritt'] },
    ],
  },
];

/**
 * Settings: reached through the gear in the header (overview at /einstellungen), not in the sidebar.
 * Same fields as menu entries.
 */
export interface SettingsArea extends NavArea {
  /** pages of the area show a way back to the settings overview at the top */
  crumb?: boolean;
}

/** area is turned on */
const on = (module: string) => (s: KitaSettings) => !(s.modulesOff as string[]).includes(module);

export const SETTINGS: SettingsArea[] = [
  {
    label: 'Persönliche Einstellungen',
    items: [
      { to: '/konto', label: 'Mein Konto', tab: 'Konto', perm: [], icon: UserRound, description: 'Kontaktdaten, Passwort, Zugangsschlüssel, Kalender-Abo und Benachrichtigungen', keywords: ['profil', 'passwort', 'kalender', 'abo', 'ical', 'zugangsschlüssel', 'passkey'] },
      { to: '/benachrichtigungen', label: 'Benachrichtigungen', tabOf: '/konto', perm: [], icon: Bell, description: 'Was per E-Mail oder aufs Handy kommt', keywords: ['e-mail', 'mail', 'benachrichtigung', 'hinweis'] },
    ],
  },
  {
    label: 'Kita',
    crumb: true,
    items: [
      { to: '/einstellungen/kita', label: 'Kita-Profil', perm: 'settings.manage', icon: Building2, description: 'Name, Anschrift, Kontakt, Trägerverein und Logo', keywords: ['kita', 'kita-einstellungen', 'stammdaten', 'logo', 'name', 'adresse', 'anschrift', 'iban', 'verein', 'öffnungszeiten'] },
      { to: '/gruppen', label: 'Gruppen', perm: 'groups.manage', icon: Shapes, description: 'Gruppen, Plätze und wer im Team dazugehört', keywords: ['gruppe', 'plätze', 'team'] },
      { to: '/einstellungen/einverstaendnisse', label: 'Einverständniserklärungen', perm: 'settings.manage', icon: FileCheck, description: 'Was Erziehungsberechtigte für ihr Kind erklären', keywords: ['einverständniserklärung', 'einverständnis', 'einwilligung', 'foto', 'sonnencreme', 'erlaubnis'] },
      { to: '/einstellungen/gesundheitsdaten', label: 'Gesundheitsdaten', perm: 'settings.manage', icon: HeartPulse, description: 'Löschfristen für Allergien, Hinweise und Krankmeldungen (Art. 9 DSGVO)', keywords: ['gesundheit', 'allergie', 'löschfrist', 'krankmeldung', 'dsgvo', 'art. 9', 'datenminimierung', 'aufräumen'] },
      { to: '/einstellungen/dokumentarten', label: 'Dokumentarten', perm: 'settings.manage', icon: FileLock, when: on('dokumente'), description: 'Dokumente zu Kindern und Personen, Löschfristen', keywords: ['löschfrist', 'betreuungsvertrag', 'arbeitsvertrag', 'aufbewahrung', 'personalakte', 'dokumentart'] },
      { to: '/einstellungen/bewerbungen', label: 'Bewerbungen', perm: 'settings.manage', icon: Inbox, when: on('akquise'), description: 'Bewerbungsformular öffnen und schließen, Aufbewahrung', keywords: ['bewerbung', 'formular', 'aufbewahrung', 'platzvergabe'] },
    ],
  },
  {
    label: 'Team & Familien',
    crumb: true,
    items: [
      { to: '/einstellungen/arbeitszeit', label: 'Arbeitszeit', perm: 'settings.manage', icon: Timer, when: on('urlaub'), description: 'Ob und wie das Team Überstunden und Arbeitszeit erfasst', keywords: ['überstunden', 'arbeitszeit', 'zeiterfassung', 'arbeitszeitprotokoll'] },
      { to: '/einstellungen/gespraeche', label: 'Mitarbeitergespräche', perm: 'settings.manage', icon: MessageSquareHeart, when: on('gespraeche'), description: 'Fragebögen (360 Grad) und Aufbewahrung der Antworten', keywords: ['360', 'fragebogen', 'feedback', 'aufbewahrung'] },
      { to: '/einstellungen/personalgewinnung', label: 'Personalgewinnung', perm: 'settings.manage', icon: BriefcaseBusiness, when: on('personal'), description: 'Initiativbewerbungen, Aufbewahrung von Bewerbungen auf Stellen', keywords: ['bewerbung', 'stelle', 'initiativbewerbung', 'aufbewahrung', 'agg', 'bewerberpool'] },
      { to: '/einstellungen/dienste', label: 'Familiendienste', perm: 'settings.manage', icon: HandHeart, when: on('elterndienste'), description: 'Pflichtstunden je Familie und Beginn des Kita-Jahres', keywords: ['pflichtstunden', 'kita-jahr', 'elterndienst'] },
    ],
  },
  {
    label: 'Zugang & Rechte',
    crumb: true,
    items: [
      { to: '/nutzer', label: 'Nutzer & Rollen', perm: 'users.manage', icon: Users, description: 'Konten anlegen, einladen und Rollen vergeben', keywords: ['konto', 'rolle', 'zugang', 'passwort', 'admin', 'benutzer', 'login', 'einladung'] },
      { to: '/einstellungen/rechte', label: 'Bereiche & Rechte', perm: 'settings.manage', icon: ShieldCheck, description: 'Bereiche an- und ausschalten und festlegen, welche Rolle was darf', keywords: ['rechte', 'berechtigung', 'rolle', 'module', 'bereiche', 'ausschalten'] },
    ],
  },
  {
    label: 'Daten & Anbindungen',
    crumb: true,
    items: [
      { to: '/einstellungen/abo', label: 'Abo', perm: 'settings.manage', icon: CreditCard, when: (s) => !!s.subscription, description: 'Testphase, Tarif, Rechnungen und Zahlungsart', keywords: ['abo', 'rechnung', 'bezahlen', 'zahlung', 'tarif', 'kündigen', 'kündigung', 'testphase', 'preis', 'lesemodus'] },
      { to: '/einstellungen/import', label: 'Import', perm: 'import.run', icon: FileSpreadsheet, description: 'Kinderliste, Team und Mitglieder aus CSV oder Excel übernehmen', keywords: ['import', 'excel', 'csv', 'liste', 'übernehmen', 'kinderliste', 'tabelle', 'hochladen'] },
      { to: '/einstellungen/export', label: 'Daten exportieren', perm: 'data.export', icon: Archive, description: 'Alle Daten und Dateien als ZIP, für eure Unterlagen oder einen Umzug', keywords: ['export', 'exportieren', 'herunterladen', 'zip', 'download', 'kündigung', 'dsgvo', 'datenübertragbarkeit', 'csv', 'excel', 'umzug'] },
      { to: '/einstellungen/datensicherung', label: 'Datensicherung', perm: 'settings.manage', icon: DatabaseBackup, description: 'Stand der Sicherung, vorhandene Sicherungen, von Hand sichern', keywords: ['backup', 'sicherung', 'wiederherstellung'] },
      { to: '/einstellungen/schnittstellen', label: 'Schnittstellen', perm: 'settings.manage', icon: Plug, description: 'Webhooks, API und KI-Assistenten (MCP)', keywords: ['api', 'webhook', 'mcp', 'ki', 'claude', 'chatgpt', 'automatisierung', 'n8n', 'zapier', 'schnittstelle', 'integration'] },
      { to: '/protokoll', label: 'Protokoll', perm: 'audit.view', icon: History, description: 'Wer hat wann was geändert', keywords: ['audit', 'änderungen', 'verlauf', 'log'] },
    ],
  },
];

/** Settings pages the person sees; tab pages (`tabOf`) only with `tabs: true`, as in `navFor` */
export function settingsFor(user: Me, settings: KitaSettings | undefined, opts: { tabs?: boolean } = {}): SettingsArea[] {
  return withoutTabs(SETTINGS, user, settings, opts);
}

function withoutTabs<A extends NavArea>(areas: A[], user: Me, settings: KitaSettings | undefined, opts: { tabs?: boolean }): A[] {
  const show = visible(user, settings);
  const shown = new Set(areas.flatMap((a) => a.items).filter(show).map((i) => i.to));
  return areas
    .map((a) => ({ ...a, items: a.items.filter((i) => shown.has(i.to) && (opts.tabs || !i.tabOf || !shown.has(i.tabOf))) }))
    .filter((a) => a.items.length > 0);
}

/** Settings page for a path (also sub-pages), with its area */
export function findSetting(path: string): { area: SettingsArea; item: NavItem } | undefined {
  for (const area of SETTINGS)
    for (const item of area.items) if (path === item.to || path.startsWith(`${item.to}/`)) return { area, item };
  return undefined;
}

/**
 * Common actions for the search (they lead to the page where they are done).
 * Same fields as menu entries, `perm`/`hideWith` as there.
 */
export const ACTIONS: NavItem[] = [
  { to: '/meldungen', label: 'Kind abwesend melden', perm: 'attendance.report', hideWith: 'attendance.view', icon: Megaphone, keywords: ['abwesend', 'krank', 'später', 'abholung', 'meldung'] },
  { to: '/urlaub/krank', label: 'Krank melden', perm: 'vacation.request', icon: Thermometer, keywords: ['krank', 'krankmeldung', 'kind krank'] },
  { to: '/urlaub', label: 'Urlaub beantragen', perm: 'vacation.request', icon: Sun, keywords: ['frei', 'urlaubsantrag'] },
  { to: '/kalender', label: 'Termin anlegen', perm: 'events.create', icon: CalendarRange, keywords: ['termin', 'ausflug', 'elternabend', 'neu'] },
  { to: '/mitteilungen', label: 'Mitteilung schreiben', perm: 'announcements.create', icon: Newspaper, keywords: ['ankündigung', 'umfrage', 'neu'] },
  { to: '/aufgaben', label: 'Aufgabe anlegen', perm: 'tasks.create', icon: SquareCheckBig, keywords: ['todo', 'reparatur', 'neu'] },
  { to: '/dienste', label: 'Für einen Dienst eintragen', perm: 'duties.view', icon: HandHeart, keywords: ['elterndienst', 'putzen', 'eintragen'] },
  { to: '/dokumente', label: 'Dokument hochladen', perm: 'documents.upload', icon: FolderOpen, keywords: ['datei', 'upload', 'neu'] },
  { to: '/akquise/neu', label: 'Bewerbung eintragen', perm: 'admissions.manage', icon: UserPlus, keywords: ['bewerbung', 'aufnahme', 'anmeldung', 'warteliste', 'platz', 'neu'] },
];


/** May the user see the entry (permission, hideWith, setting)? */
export const visible = (user: Me, settings: KitaSettings | undefined) => (i: NavItem) =>
  ([i.perm].flat().length === 0 || can(user, ...[i.perm].flat())) && !(i.hideWith && can(user, i.hideWith)) && (!i.when || (!!settings && i.when(settings)));

/**
 * Areas with the entries the person sees. Tab pages (`tabOf`) are missing if their main page is visible;
 * with `tabs: true` they are included (search).
 */
export function navFor(user: Me, settings: KitaSettings | undefined, opts: { tabs?: boolean } = {}): NavArea[] {
  return withoutTabs(NAV, user, settings, opts);
}

/** Tabs at the top of a page: main page and its visible tab pages, only on exactly these paths, from two tabs on */
export function tabsFor(path: string, user: Me, settings: KitaSettings | undefined): NavItem[] {
  const all = [...NAV, ...SETTINGS].flatMap((a) => a.items);
  const here = all.find((i) => i.to === path);
  if (!here) return [];
  const main = here.tabOf ?? here.to;
  const show = visible(user, settings);
  const tabs = all.filter((i) => (i.to === main || i.tabOf === main) && show(i));
  return tabs.length > 1 && tabs[0]?.to === main ? tabs : [];
}

/** Area and entry for a path (keeps the area open in the sidebar), also for sub-pages such as /kinder/12 */
export function findNav(path: string): { area: NavArea; item: NavItem } | undefined {
  let best: { area: NavArea; item: NavItem; to: string } | undefined;
  for (const area of NAV)
    for (const item of area.items)
      for (const to of [item.to, ...(item.also ?? [])])
        if ((path === to || path.startsWith(`${to}/`)) && (!best || to.length > best.to.length)) best = { area, item, to };
  return best && { area: best.area, item: best.item };
}
