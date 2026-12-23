import { sql } from 'drizzle-orm';
import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { users } from './core.js';

export const QUESTION_KINDS = ['text', 'skala'] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];

export const reviewQuestions = sqliteTable('review_questions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  text: text('text').notNull(),
  selfText: text('self_text'),
  kind: text('kind', { enum: QUESTION_KINDS }).notNull().default('text'),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const reviews = sqliteTable(
  'reviews',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    employeeId: integer('employee_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    with360: integer('with_360', { mode: 'boolean' }).notNull().default(true),
    withSelf: integer('with_self', { mode: 'boolean' }).notNull().default(false),
    questions: text('questions', { mode: 'json' }).$type<{ id: number; text: string; selfText?: string | null; kind: QuestionKind }[]>().notNull().default(sql`'[]'`),
    dueDate: text('due_date'),
    questionnaireClosedAt: text('questionnaire_closed_at'),
    meetingDate: text('meeting_date'),
    meetingTime: text('meeting_time'),
    location: text('location'),
    feedback: text('feedback'),
    feedbackSharedAt: text('feedback_shared_at'),
    closedAt: text('closed_at'),
    answersDeletedAt: text('answers_deleted_at'),
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text('updated_at'),
  },
  (t) => [index('reviews_employee_idx').on(t.employeeId)],
);

export const reviewRequests = sqliteTable(
  'review_requests',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    reviewId: integer('review_id')
      .notNull()
      .references(() => reviews.id, { onDelete: 'cascade' }),
    respondentId: integer('respondent_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    isSelf: integer('is_self', { mode: 'boolean' }).notNull().default(false),
    answers: text('answers', { mode: 'json' }).$type<Record<string, string>>().notNull().default(sql`'{}'`),
    submittedAt: text('submitted_at'),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (t) => [uniqueIndex('review_requests_review_respondent_idx').on(t.reviewId, t.respondentId), index('review_requests_respondent_idx').on(t.respondentId)],
);
