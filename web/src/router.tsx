import { ExportPage } from './pages/ExportPage';
import { ImportPage } from './pages/setup/ImportPage';
import { SetupWizardPage } from './pages/setup/SetupWizardPage';
import { createRootRoute, createRoute, createRouter, redirect, useRouterState } from '@tanstack/react-router';
import { Layout } from './components/Layout';
import { ErrorText, Loading } from './components/ui';
import { useMe } from './lib/auth';
import { AccountPage } from './pages/AccountPage';
import { ApplyPage } from './pages/admissions/ApplyPage';
import { HelloPage } from './pages/HelloPage';
import { JobApplyPage, JobsPage, JobStatusPage } from './pages/hiring/PublicJobs';
import { JobApplicationsPage } from './pages/hiring/JobApplicationsPage';
import { PostingsPage } from './pages/hiring/PostingsPage';
import { OnboardingPage } from './pages/hiring/Onboarding';
import { AdmissionsPage } from './pages/admissions/AdmissionsPage';
import { ManualApplicationPage } from './pages/admissions/ManualApplicationPage';
import { PlacesPage } from './pages/admissions/PlacesPage';
import { ForecastPage } from './pages/planning/ForecastPage';
import { ScenariosPage } from './pages/planning/ScenariosPage';
import { DayPage } from './pages/planning/DayPage';
import { RulePage } from './pages/planning/RulePage';
import { PermissionsPage } from './pages/PermissionsPage';
import { IntegrationsPage } from './pages/integrations/IntegrationsPage';
import { ConsentPage } from './pages/integrations/ConsentPage';
import { rememberReturn } from './lib/returnTo';
import { ReviewsPage } from './pages/reviews/ReviewsPage';
import { MyFeedbackPage, QuestionnairePage } from './pages/reviews/QuestionnairePage';
import { WikiMediaPage } from './pages/wiki/WikiMedia';
import { WikiTrashPage } from './pages/wiki/WikiTrash';
import { WikiEditPage, WikiHistoryPage, WikiNewPage, WikiStartPage, WikiViewPage } from './pages/wiki/WikiPages';
import { StatusPage } from './pages/admissions/StatusPage';
import { DocumentsPage } from './pages/documents/DocumentsPage';
import { TasksPage } from './pages/tasks/TasksPage';
import { AnnouncementDetailPage } from './pages/announcements/AnnouncementDetailPage';
import { AnnouncementsPage } from './pages/announcements/AnnouncementsPage';
import { MyChildrenPage } from './pages/mine/MyChildrenPage';
import { AuditPage } from './pages/AuditPage';
import { NotificationsPage } from './pages/NotificationsPage';
import { HomePage } from './pages/HomePage';
import { AdmissionsSettingsPage, BackupSettingsPage, HiringSettingsPage, ConsentSettingsPage, DocumentTypeSettingsPage, DutySettingsPage, HealthRetentionSettingsPage, KitaProfilePage, ReviewSettingsPage, WorkTimeSettingsPage } from './pages/KitaSettingsPage';
import { SettingsOverviewPage } from './pages/SettingsOverviewPage';
import { ChildDetailPage } from './pages/families/ChildDetailPage';
import { FamiliesPage } from './pages/families/FamiliesPage';
import { AccountsPage } from './pages/duties/AccountsPage';
import { MyDutiesPage } from './pages/duties/MyDutiesPage';
import { PlanningPage } from './pages/duties/PlanningPage';
import { MembersPage } from './pages/members/MembersPage';
import { PersonPage } from './pages/PersonPage';
import { AttendancePage } from './pages/attendance/AttendancePage';
import { MyReportsPage } from './pages/attendance/MyReportsPage';
import { KitaCalendarPage } from './pages/calendar/KitaCalendarPage';
import { GroupsPage } from './pages/organisation/GroupsPage';
import { LinkLoginPage, LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { SetupPage } from './pages/SetupPage';
import { DevMailboxPage } from './pages/dev/DevMailboxPage';
import { TemplatePage } from './pages/roster/TemplatePage';
import { WeekPage } from './pages/roster/WeekPage';
import { UsersPage } from './pages/UsersPage';
import { SubscriptionPage } from './pages/SubscriptionPage';
import { CalendarPage } from './pages/vacation/CalendarPage';
import { MyVacationPage } from './pages/vacation/MyVacationPage';
import { RequestsPage } from './pages/vacation/RequestsPage';
import { SettingsPage } from './pages/vacation/SettingsPage';
import { TimePage } from './pages/vacation/TimePage';
import { SickPage, SickTeamPage } from './pages/vacation/SickPage';
import { OvertimePage } from './pages/vacation/OvertimePage';

/** Without a login every URL shows the login form; afterwards it goes on at the same page. */
function Root() {
  const me = useMe();
  const path = useRouterState({ select: (s) => s.location.pathname });
  // sign-in link from the email: always redeem it, even if someone is already signed in
  if (path === '/login/link') return <LinkLoginPage />;
  // first setup of a new kita (setup link)
  if (path === '/einrichtung') return <SetupPage />;
  // redeem an invitation (email for a new account, or an invitation link with a role)
  if (path === '/registrieren') return <RegisterPage />;
  // development only: view mails sent locally (e.g. sign-in links)
  if (path === '/dev/postfach') return <DevMailboxPage />;
  // public pages of admissions (without login)
  if (path === '/bewerbung') return <ApplyPage />;
  if (path === '/bewerbung/status') return <StatusPage />;
  // public page of the kita, if turned on (kita profile)
  if (path === '/hallo') return <HelloPage />;
  // public pages of hiring (without login)
  if (path === '/stellen') return <JobsPage />;
  if (path === '/stellen/status') return <JobStatusPage />;
  if (path === '/stellen/initiativ') return <JobApplyPage id={null} />;
  if (/^\/stellen\/\d+$/.test(path)) return <JobApplyPage id={Number(path.split('/')[2])} />;
  if (me.isPending) return <Loading />;
  if (me.error) return <div className="p-6"><ErrorText error={me.error} /></div>;
  // consent for an app (OAuth): a page of its own without navigation; after signing in it goes on here
  if (path === '/zugriff-erlauben') {
    if (me.data) return <ConsentPage />;
    rememberReturn(window.location.pathname + window.location.search);
    return <LoginPage />;
  }
  if (!me.data) return <LoginPage />;
  return <Layout />;
}

const root = createRootRoute({
  component: Root,
  notFoundComponent: () => <p className="text-sm text-slate-500">Seite nicht gefunden.</p>,
});

const route = (path: string, component: () => React.ReactNode) => createRoute({ getParentRoute: () => root, path, component });
/** redirects a former address (bookmarks, old links) to the new one */
const moved = (path: string, to: string) =>
  createRoute({ getParentRoute: () => root, path, beforeLoad: () => { throw redirect({ to, replace: true }); } });

const routeTree = root.addChildren([
  route('/', HomePage),
  route('/konto', AccountPage),
  route('/benachrichtigungen', NotificationsPage),
  route('/protokoll', AuditPage),
  route('/nutzer', UsersPage),
  route('/einstellungen', SettingsOverviewPage),
  route('/einstellungen/kita', KitaProfilePage),
  route('/einstellungen/arbeitszeit', WorkTimeSettingsPage),
  route('/einstellungen/einverstaendnisse', ConsentSettingsPage),
  route('/einstellungen/gesundheitsdaten', HealthRetentionSettingsPage),
  route('/einstellungen/dokumentarten', DocumentTypeSettingsPage),
  route('/einstellungen/bewerbungen', AdmissionsSettingsPage),
  route('/einstellungen/gespraeche', ReviewSettingsPage),
  route('/einstellungen/dienste', DutySettingsPage),
  route('/einstellungen/datensicherung', BackupSettingsPage),
  route('/einstellungen/abo', SubscriptionPage),
  route('/einstellungen/rechte', PermissionsPage),
  route('/einstellungen/schnittstellen', IntegrationsPage),
  route('/einstellungen/import', ImportPage),
  route('/einstellungen/export', ExportPage),
  route('/einrichten', SetupWizardPage),
  route('/gespraeche', ReviewsPage),
  route('/mein-feedback', MyFeedbackPage),
  route('/fragebogen/$id', QuestionnairePage),
  route('/gruppen', GroupsPage),
  route('/personen/$id', PersonPage),
  route('/kalender', KitaCalendarPage),
  route('/anwesenheit', AttendancePage),
  route('/meldungen', MyReportsPage),
  route('/meine-kinder', MyChildrenPage),
  route('/mitteilungen', AnnouncementsPage),
  route('/aufgaben', TasksPage),
  route('/dokumente', DocumentsPage),
  route('/wiki', WikiStartPage),
  route('/wiki/neu', WikiNewPage),
  route('/wiki/medien', WikiMediaPage),
  route('/wiki/papierkorb', WikiTrashPage),
  route('/wiki/$id', WikiViewPage),
  route('/wiki/$id/bearbeiten', WikiEditPage),
  route('/wiki/$id/verlauf', WikiHistoryPage),
  route('/akquise', AdmissionsPage),
  route('/akquise/plaetze', PlacesPage),
  route('/akquise/neu', ManualApplicationPage),
  route('/personal/bewerbungen', JobApplicationsPage),
  route('/personal/stellen', PostingsPage),
  route('/personal/einarbeitung', OnboardingPage),
  route('/einstellungen/personalgewinnung', HiringSettingsPage),
  route('/planung', ForecastPage),
  route('/planung/szenarien', ScenariosPage),
  route('/planung/tag', DayPage),
  route('/planung/regel', RulePage),
  route('/mitteilungen/$id', AnnouncementDetailPage),
  // area members, children and families (children and guardians are on the families page)
  route('/mitglieder', MembersPage),
  route('/familien', FamiliesPage),
  route('/kinder/$id', ChildDetailPage),
  moved('/kinder', '/familien'),
  moved('/erziehungsberechtigte', '/familien'),
  // area duties of the guardians
  route('/dienste', MyDutiesPage),
  route('/dienste/planung', PlanningPage),
  route('/dienste/konten', AccountsPage),
  // area roster
  route('/dienstplan', WeekPage),
  route('/dienstplan/vorlage', TemplatePage),
  // area vacation
  route('/urlaub', MyVacationPage),
  route('/urlaub/kalender', CalendarPage),
  route('/urlaub/arbeitszeit', TimePage),
  route('/urlaub/krank', SickPage),
  route('/urlaub/krankmeldungen', SickTeamPage),
  route('/urlaub/ueberstunden', OvertimePage),
  route('/urlaub/antraege', RequestsPage),
  route('/urlaub/verwaltung', SettingsPage),
]);

export const router = createRouter({ routeTree });
