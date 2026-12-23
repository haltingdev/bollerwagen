import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { audiences, groups, subjects, users } from './core.js';

export const PROJECT_STATUS = ['aktiv', 'abgeschlossen', 'archiviert'] as const;

export const projects = sqliteTable('projects', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
  title: text('title').notNull(),
  description: text('description'),
  status: text('status', { enum: PROJECT_STATUS }).notNull().default('aktiv'),
  audienceId: integer('audience_id').references(() => audiences.id, { onDelete: 'set null' }),
  createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const TASK_STATUS = ['offen', 'in_arbeit', 'erledigt'] as const;
export const TASK_PRIORITY = ['niedrig', 'normal', 'hoch'] as const;
export const TASK_CATEGORIES = ['reparatur', 'anschaffung', 'organisation', 'garten', 'putzen', 'sonstiges'] as const;

export const tasks = sqliteTable(
  'tasks',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
    projectId: integer('project_id').references(() => projects.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    description: text('description'),
    category: text('category', { enum: TASK_CATEGORIES }).notNull().default('sonstiges'),
    priority: text('priority', { enum: TASK_PRIORITY }).notNull().default('normal'),
    status: text('status', { enum: TASK_STATUS }).notNull().default('offen'),
    sortOrder: real('sort_order').notNull().default(0),
    dueDate: text('due_date'),
    groupId: integer('group_id').references(() => groups.id),
    room: text('room'),
    helpWanted: integer('help_wanted', { mode: 'boolean' }).notNull().default(false),
    audienceId: integer('audience_id').references(() => audiences.id, { onDelete: 'set null' }),
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    completedAt: text('completed_at'),
    completedBy: integer('completed_by').references(() => users.id, { onDelete: 'set null' }),
  },
  (t) => [index('tasks_status_idx').on(t.status, t.sortOrder), index('tasks_project_idx').on(t.projectId)],
);

export const taskAssignees = sqliteTable(
  'task_assignees',
  {
    taskId: integer('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    assignedBy: integer('assigned_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (t) => [primaryKey({ columns: [t.taskId, t.userId] })],
);

export const PURCHASE_APPROVAL = ['offen', 'freigegeben', 'abgelehnt'] as const;
export const PURCHASE_STATUS = ['offen', 'bestellt', 'gekauft'] as const;

export const taskPurchases = sqliteTable('task_purchases', {
  taskId: integer('task_id')
    .primaryKey()
    .references(() => tasks.id, { onDelete: 'cascade' }),
  estimatedCost: real('estimated_cost'),
  actualCost: real('actual_cost'),
  approval: text('approval', { enum: PURCHASE_APPROVAL }).notNull().default('offen'),
  approvalNote: text('approval_note'),
  approvedBy: integer('approved_by').references(() => users.id, { onDelete: 'set null' }),
  approvedAt: text('approved_at'),
  purchaseStatus: text('purchase_status', { enum: PURCHASE_STATUS }).notNull().default('offen'),
  link: text('link'),
});
