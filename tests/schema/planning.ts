import { sql } from 'drizzle-orm';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { users } from './core.js';

export const STAFF_CATEGORIES = ['paedagogisch', 'leitung', 'keine'] as const;
export type StaffCategory = (typeof STAFF_CATEGORIES)[number];

export const staffPlanning = sqliteTable('staff_planning', {
  userId: integer('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  category: text('category', { enum: STAFF_CATEGORIES }).notNull(),
  sharePct: integer('share_pct').notNull().default(100),
  note: text('note'),
});

export const planningScenarios = sqliteTable('planning_scenarios', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  note: text('note'),
  changes: text('changes', { mode: 'json' }).$type<unknown[]>().notNull().default(sql`'[]'`),
  createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: text('updated_at'),
});
