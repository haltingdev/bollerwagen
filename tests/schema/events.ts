import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { audiences, groups, subjects, users } from './core.js';

export const EVENT_REPEAT = ['none', 'weekly', 'monthly'] as const;

export const events = sqliteTable(
  'events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    title: text('title').notNull(),
    startDate: text('start_date').notNull(),
    endDate: text('end_date').notNull(),
    allDay: integer('all_day', { mode: 'boolean' }).notNull().default(true),
    startTime: text('start_time'),
    endTime: text('end_time'),
    isPrivate: integer('is_private', { mode: 'boolean' }).notNull().default(false),
    location: text('location'),
    description: text('description'),
    audienceId: integer('audience_id').references(() => audiences.id, { onDelete: 'set null' }),
    subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
    repeat: text('repeat', { enum: EVENT_REPEAT }).notNull().default('none'),
    repeatUntil: text('repeat_until'),
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (t) => [index('events_dates_idx').on(t.startDate, t.endDate)],
);

export const eventGroups = sqliteTable(
  'event_groups',
  {
    eventId: integer('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    groupId: integer('group_id')
      .notNull()
      .references(() => groups.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.groupId] })],
);

export const eventParticipants = sqliteTable(
  'event_participants',
  {
    eventId: integer('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.userId] })],
);

export const eventTags = sqliteTable(
  'event_tags',
  {
    eventId: integer('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    tag: text('tag').notNull(),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.tag] }), index('event_tags_tag_idx').on(t.tag)],
);
