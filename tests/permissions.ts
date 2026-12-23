/** The rights a role has without settings of the kita, as the tests expect them; the server's own table is `server/src/permissions.rs`. */
import type { Permission } from '@bollerwagen/shared/permissions';

const EVERYONE: Permission[] = ['calendar.view', 'announcements.view', 'tasks.create', 'documents.view', 'wiki.view'];

const BOARD: Permission[] = [
  ...EVERYONE,
  'users.manage', 'settings.manage', 'vacation.manage', 'vacation.viewAll', 'vacation.calendar', 'vacation.decide', 'roster.edit', 'roster.view',
  'members.manage', 'families.manage', 'families.view', 'health.view', 'health.manage', 'groups.manage', 'attendance.view', 'events.manage', 'events.create',
  'duties.view', 'duties.manage', 'announcements.send', 'announcements.create', 'tasks.manage', 'purchases.approve', 'documents.upload', 'documents.manage',
  'documents.personnel', 'wiki.edit', 'wiki.manage', 'admissions.manage', 'planning.view', 'hiring.manage', 'reviews.manage', 'comments.moderate', 'audit.view',
  'import.run', 'data.export',
];

const DEFAULTS: Record<string, Permission[]> = {
  vorstand: BOARD,
  admin: [
    ...EVERYONE,
    'users.manage', 'settings.manage', 'vacation.manage', 'vacation.viewAll', 'vacation.calendar', 'roster.view', 'members.manage', 'families.manage', 'families.view',
    'health.view', 'health.manage', 'groups.manage', 'attendance.view', 'wiki.edit', 'wiki.manage', 'comments.moderate', 'audit.view', 'import.run', 'data.export',
  ],
  mitarbeiter: [
    ...EVERYONE,
    'vacation.request', 'vacation.calendar', 'roster.view', 'families.view', 'health.view', 'attendance.view', 'attendance.record', 'attendance.report',
    'events.create', 'duties.view', 'announcements.create', 'documents.upload', 'wiki.edit', 'reviews.own',
  ],
  erziehungsberechtigt: [...EVERYONE, 'attendance.report', 'children.own', 'duties.view'],
  vereinsmitglied: [...EVERYONE, 'wiki.edit'],
};

/** The rights of a person with these roles, sorted */
export const defaultPermissions = (roles: string[]): string[] => [...new Set(roles.flatMap((r) => DEFAULTS[r] ?? []))].sort();
