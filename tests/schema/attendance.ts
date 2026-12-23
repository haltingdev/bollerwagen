import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { users } from './core.js';
import { children, pickupPersons } from './families.js';

export const REPORT_KINDS = ['krank', 'spaeter', 'abholung', 'sonstiges'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

export const absenceReports = sqliteTable(
  'absence_reports',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    childId: integer('child_id')
      .notNull()
      .references(() => children.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: REPORT_KINDS }).notNull(),
    startDate: text('start_date').notNull(),
    endDate: text('end_date').notNull(),
    time: text('time'),
    pickupPersonId: integer('pickup_person_id').references(() => pickupPersons.id, { onDelete: 'set null' }),
    pickupName: text('pickup_name'),
    note: text('note'),
    reportedBy: integer('reported_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text('updated_at'),
    acknowledgedBy: integer('acknowledged_by').references(() => users.id, { onDelete: 'set null' }),
    acknowledgedAt: text('acknowledged_at'),
    cancelledAt: text('cancelled_at'),
  },
  (t) => [index('absence_reports_dates_idx').on(t.startDate, t.endDate), index('absence_reports_child_idx').on(t.childId)],
);

export const ATTENDANCE_STATUS = ['da', 'fehlt', 'abgeholt'] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUS)[number];

export const attendance = sqliteTable(
  'attendance',
  {
    childId: integer('child_id')
      .notNull()
      .references(() => children.id, { onDelete: 'cascade' }),
    date: text('date').notNull(),
    status: text('status', { enum: ATTENDANCE_STATUS }).notNull(),
    arrivedAt: text('arrived_at'),
    leftAt: text('left_at'),
    recordedBy: integer('recorded_by').references(() => users.id, { onDelete: 'set null' }),
    recordedAt: text('recorded_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.childId, t.date] })],
);
