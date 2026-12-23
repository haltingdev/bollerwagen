import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { users } from './core.js';

export const MEMBERSHIP_TYPES = ['ordentlich', 'foerdernd'] as const;

export const memberships = sqliteTable('memberships', {
  userId: integer('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  memberNumber: text('member_number').unique(),
  type: text('type', { enum: MEMBERSHIP_TYPES }).notNull().default('ordentlich'),
  joinedAt: text('joined_at'),
  leftAt: text('left_at'),
  notes: text('notes'),
});
