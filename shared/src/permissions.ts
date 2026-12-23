/**
 * Permissions are derived from roles and settings. Server and web app check only permissions,
 * never roles, so that switches in the settings take effect at once.
 */
export const PERMISSIONS = [
  'users.manage', // manage users and roles
  'settings.manage', // change the settings of the kita
  'vacation.request', // request own vacation
  'vacation.calendar', // see the team calendar
  'vacation.viewAll', // see all requests and vacation accounts
  'vacation.decide', // approve/reject, enter and cancel for others
  'vacation.manage', // maintain entitlements, working days, closures, public holidays
  'roster.view', // see the roster
  'roster.edit', // edit the roster and its template, publish weeks
  'members.manage', // create and edit members of the association, maintain memberships
  'families.view', // see children and guardians (including contact details)
  'families.manage', // create and edit children and guardians
  'groups.manage', // create, edit and archive groups; assign the team to groups
  'attendance.view', // see the list of the day and all reports
  'attendance.record', // tick off attendance, confirm reports
  'attendance.report', // submit reports (guardians for their own children, the team for all)
  'calendar.view', // see the calendar (content depends on further permissions)
  'events.create', // create events and trips for the own groups
  'events.manage', // create and edit all events, staff reviews
  'children.own', // own children: overview, consents, contact persons, change requests
  'duties.view', // see the guardians' duties, sign up (own family)
  'duties.manage', // duty types, slots, assignment, required hours and corrections
  'announcements.view', // read announcements (depending on the audience), vote
  'announcements.create', // announcements to the team and the families of the own groups
  'announcements.send', // announcements to any audience
  'tasks.create', // create tasks (e.g. report defects), help out
  'tasks.manage', // edit and assign all visible tasks, manage projects
  'purchases.approve', // approve purchases
  'documents.view', // read documents (depending on the audience)
  'documents.upload', // upload documents to visible folders, edit own ones
  'documents.manage', // manage folders and all visible documents; with families.view also documents about children
  'documents.personnel', // see and manage documents about persons (personnel files)
  'wiki.view', // read the wiki (depending on the audience of the page)
  'wiki.edit', // edit and create wiki pages (depending on the edit audience)
  'wiki.manage', // page structure, permissions, deleting; edit all visible pages
  'admissions.manage', // see and edit applications for a place, appointments, offers, place planning
  'hiring.manage', // advertise jobs, handle job applications, hiring
  'planning.view', // plan occupancy and staffing: forecast, scenarios, ratio of the day, rule of the federal state
  'reviews.manage', // conduct staff reviews: questionnaires, answers (by name), feedback
  'reviews.own', // see own feedback from staff reviews
  'comments.moderate', // remove comments of others
  'audit.view', // view the audit log
  'import.run', // import children, guardians, team and members from CSV/Excel, and undo it
  'data.export', // export all data of the kita with all files (including health data and personnel files)
  'health.view', // see health information (allergies, notes) about children (special category, Art. 9 GDPR)
  'health.manage', // change health information in the kita (with consent) and delete it (also old data without consent)
] as const;

export type Permission = (typeof PERMISSIONS)[number];
