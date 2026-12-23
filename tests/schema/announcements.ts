import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { audiences, subjects, users } from './core.js';

export const announcements = sqliteTable(
  'announcements',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    body: text('body').notNull(),
    audienceId: integer('audience_id').references(() => audiences.id, { onDelete: 'set null' }),
    requiresAck: integer('requires_ack', { mode: 'boolean' }).notNull().default(false),
    pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
    allowComments: integer('allow_comments', { mode: 'boolean' }).notNull().default(false),
    publishedAt: text('published_at'),
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text('updated_at'),
  },
  (t) => [index('announcements_published_idx').on(t.publishedAt)],
);

export const announcementReads = sqliteTable(
  'announcement_reads',
  {
    announcementId: integer('announcement_id')
      .notNull()
      .references(() => announcements.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    readAt: text('read_at').notNull(),
    acknowledgedAt: text('acknowledged_at'),
  },
  (t) => [primaryKey({ columns: [t.announcementId, t.userId] })],
);

export const POLL_KINDS = ['single', 'multiple'] as const;
export const POLL_RESULTS = ['immer', 'nach_abstimmung', 'nach_ende'] as const;

export const polls = sqliteTable(
  'polls',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    announcementId: integer('announcement_id')
      .notNull()
      .references(() => announcements.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: POLL_KINDS }).notNull().default('single'),
    anonymous: integer('anonymous', { mode: 'boolean' }).notNull().default(false),
    closesAt: text('closes_at'),
    closedAt: text('closed_at'),
    showResults: text('show_results', { enum: POLL_RESULTS }).notNull().default('nach_abstimmung'),
  },
  (t) => [uniqueIndex('polls_announcement_idx').on(t.announcementId)],
);

export const pollOptions = sqliteTable('poll_options', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  pollId: integer('poll_id')
    .notNull()
    .references(() => polls.id, { onDelete: 'cascade' }),
  label: text('label').notNull(),
  position: integer('position').notNull(),
});

export const pollVotes = sqliteTable(
  'poll_votes',
  {
    optionId: integer('option_id')
      .notNull()
      .references(() => pollOptions.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (t) => [primaryKey({ columns: [t.optionId, t.userId] })],
);
