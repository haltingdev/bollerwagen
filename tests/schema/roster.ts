import { sql } from 'drizzle-orm';
import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { groups, users } from './core.js';

export const rosterTemplate = sqliteTable(
  'roster_template',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    weekday: integer('weekday').notNull(),
    start: text('start').notNull(),
    end: text('end').notNull(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'set null' }),
  },
  (t) => [index('roster_template_user_idx').on(t.userId)],
);

export const rosterWeeks = sqliteTable('roster_weeks', {
  weekStart: text('week_start').primaryKey(),
  published: integer('published', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const rosterShifts = sqliteTable(
  'roster_shifts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    date: text('date').notNull(),
    start: text('start').notNull(),
    end: text('end').notNull(),
    note: text('note'),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'set null' }),
  },
  (t) => [index('roster_shifts_date_idx').on(t.date)],
);
