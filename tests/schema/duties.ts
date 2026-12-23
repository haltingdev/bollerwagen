import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { groups, subjects, users } from './core.js';
import { families } from './families.js';

export const dutyTypes = sqliteTable('duty_types', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  description: text('description'),
  defaultMinutes: integer('default_minutes').notNull().default(120),
  capacity: integer('capacity').notNull().default(1),
  showsInRoster: integer('shows_in_roster', { mode: 'boolean' }).notNull().default(false),
  countsHours: integer('counts_hours', { mode: 'boolean' }).notNull().default(true),
  archivedAt: text('archived_at'),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const dutySeries = sqliteTable('duty_series', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  typeId: integer('type_id')
    .notNull()
    .references(() => dutyTypes.id, { onDelete: 'cascade' }),
  weekday: integer('weekday').notNull(),
  intervalWeeks: integer('interval_weeks').notNull().default(1),
  startTime: text('start_time'),
  endTime: text('end_time'),
  minutes: integer('minutes').notNull(),
  capacity: integer('capacity').notNull(),
  groupId: integer('group_id').references(() => groups.id),
  validFrom: text('valid_from').notNull(),
  validTo: text('valid_to'),
  skipClosed: integer('skip_closed', { mode: 'boolean' }).notNull().default(true),
  note: text('note'),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const dutySlots = sqliteTable(
  'duty_slots',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
    typeId: integer('type_id')
      .notNull()
      .references(() => dutyTypes.id, { onDelete: 'cascade' }),
    seriesId: integer('series_id').references(() => dutySeries.id, { onDelete: 'set null' }),
    date: text('date').notNull(),
    startTime: text('start_time'),
    endTime: text('end_time'),
    minutes: integer('minutes').notNull(),
    capacity: integer('capacity').notNull(),
    groupId: integer('group_id').references(() => groups.id),
    note: text('note'),
    neededAt: text('needed_at'),
    neededBy: integer('needed_by'),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (t) => [index('duty_slots_date_idx').on(t.date), uniqueIndex('duty_slots_series_date_idx').on(t.seriesId, t.date)],
);

export const ASSIGNMENT_STATUS = ['geplant', 'ausgefallen'] as const;

export const dutyAssignments = sqliteTable(
  'duty_assignments',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    slotId: integer('slot_id')
      .notNull()
      .references(() => dutySlots.id, { onDelete: 'cascade' }),
    familyId: integer('family_id')
      .notNull()
      .references(() => families.id, { onDelete: 'cascade' }),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    status: text('status', { enum: ASSIGNMENT_STATUS }).notNull().default('geplant'),
    minutes: integer('minutes'),
    assignedBy: integer('assigned_by').references(() => users.id, { onDelete: 'set null' }),
    offeredAt: text('offered_at'),
    confirmedAt: text('confirmed_at'),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (t) => [uniqueIndex('duty_assignments_slot_family_idx').on(t.slotId, t.familyId), index('duty_assignments_family_idx').on(t.familyId)],
);

export const dutyObligations = sqliteTable(
  'duty_obligations',
  {
    familyId: integer('family_id')
      .notNull()
      .references(() => families.id, { onDelete: 'cascade' }),
    kitaYear: integer('kita_year').notNull(),
    hours: real('hours').notNull(),
    note: text('note'),
  },
  (t) => [primaryKey({ columns: [t.familyId, t.kitaYear] })],
);

export const dutyHours = sqliteTable(
  'duty_hours',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    familyId: integer('family_id')
      .notNull()
      .references(() => families.id, { onDelete: 'cascade' }),
    date: text('date').notNull(),
    minutes: integer('minutes').notNull(),
    note: text('note').notNull(),
    taskId: integer('task_id'),
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (t) => [index('duty_hours_family_idx').on(t.familyId, t.date)],
);
