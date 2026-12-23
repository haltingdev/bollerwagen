import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { groups, users } from './core.js';

export const LEAVE_STATUS = ['beantragt', 'genehmigt', 'abgelehnt', 'storniert'] as const;
export type LeaveStatus = (typeof LEAVE_STATUS)[number];

export const LEAVE_KINDS = ['vacation', 'overtime_off', 'sick', 'child_sick'] as const;
export const SICK_KINDS = ['sick', 'child_sick'] as const;
export type SickKind = (typeof SICK_KINDS)[number];
export type LeaveKind = (typeof LEAVE_KINDS)[number];

export const leaveRequests = sqliteTable(
  'leave_requests',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    startDate: text('start_date').notNull(),
    endDate: text('end_date').notNull(),
    startHalf: integer('start_half', { mode: 'boolean' }).notNull().default(false),
    endHalf: integer('end_half', { mode: 'boolean' }).notNull().default(false),
    status: text('status', { enum: LEAVE_STATUS }).notNull().default('beantragt'),
    kind: text('kind', { enum: LEAVE_KINDS }).notNull().default('vacation'),
    sickNote: integer('sick_note', { mode: 'boolean' }).notNull().default(false),
    comment: text('comment'),
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
    decidedBy: integer('decided_by').references(() => users.id, { onDelete: 'set null' }),
    decidedAt: text('decided_at'),
    decisionNote: text('decision_note'),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (t) => [index('leave_requests_user_idx').on(t.userId), index('leave_requests_dates_idx').on(t.startDate, t.endDate)],
);

export const workSchedules = sqliteTable(
  'work_schedules',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    validFrom: text('valid_from').notNull(),
    weekdays: text('weekdays').notNull(),
    weeklyMinutes: integer('weekly_minutes'),
  },
  (t) => [primaryKey({ columns: [t.userId, t.validFrom] })],
);

export const overtimeEntries = sqliteTable(
  'overtime_entries',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    date: text('date').notNull(),
    minutes: integer('minutes').notNull(),
    note: text('note'),
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (t) => [index('overtime_entries_user_idx').on(t.userId, t.date)],
);

export const timeEntries = sqliteTable(
  'time_entries',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    date: text('date').notNull(),
    start: text('start').notNull(),
    end: text('end').notNull(),
    note: text('note'),
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (t) => [index('time_entries_user_idx').on(t.userId, t.date)],
);

export const vacationEntitlements = sqliteTable(
  'vacation_entitlements',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    year: integer('year').notNull(),
    days: real('days').notNull(),
    carriedOver: real('carried_over').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.userId, t.year] })],
);

export const closures = sqliteTable('closures', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  startDate: text('start_date').notNull(),
  endDate: text('end_date').notNull(),
  name: text('name').notNull(),
});

export const HOLIDAY_SOURCES = ['manual', 'state'] as const;

export const holidays = sqliteTable('holidays', {
  date: text('date').primaryKey(),
  name: text('name').notNull(),
  source: text('source', { enum: HOLIDAY_SOURCES }).notNull().default('manual'),
});

export const holidayExclusions = sqliteTable('holiday_exclusions', {
  date: text('date').primaryKey(),
});

export const STAFF_GROUP_KINDS = ['stamm', 'springer'] as const;

export const staffGroups = sqliteTable(
  'staff_groups',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    groupId: integer('group_id')
      .notNull()
      .references(() => groups.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: STAFF_GROUP_KINDS }).notNull().default('stamm'),
    validFrom: text('valid_from'),
    validTo: text('valid_to'),
  },
  (t) => [primaryKey({ columns: [t.userId, t.groupId] })],
);
