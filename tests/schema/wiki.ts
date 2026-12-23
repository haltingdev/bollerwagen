import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex, type AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import { audiences, files, subjects, users } from './core.js';

export const wikiPages = sqliteTable(
  'wiki_pages',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
    parentId: integer('parent_id').references((): AnySQLiteColumn => wikiPages.id),
    title: text('title').notNull(),
    body: text('body').notNull().default(''),
    version: integer('version').notNull().default(1),
    audienceId: integer('audience_id').references(() => audiences.id, { onDelete: 'set null' }),
    editAudienceId: integer('edit_audience_id').references(() => audiences.id, { onDelete: 'set null' }),
    sortOrder: integer('sort_order').notNull().default(0),
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedBy: integer('updated_by').references(() => users.id, { onDelete: 'set null' }),
    updatedAt: text('updated_at'),
    isTemplate: integer('is_template', { mode: 'boolean' }).notNull().default(false),
    deletedAt: text('deleted_at'),
    deletedBy: integer('deleted_by').references(() => users.id, { onDelete: 'set null' }),
  },
  (t) => [index('wiki_pages_parent_idx').on(t.parentId)],
);

export const wikiRevisions = sqliteTable(
  'wiki_revisions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    pageId: integer('page_id')
      .notNull()
      .references(() => wikiPages.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    summary: text('summary'),
    authorId: integer('author_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (t) => [uniqueIndex('wiki_revisions_page_version_idx').on(t.pageId, t.version)],
);

export const wikiPageFiles = sqliteTable(
  'wiki_page_files',
  {
    pageId: integer('page_id')
      .notNull()
      .references(() => wikiPages.id, { onDelete: 'cascade' }),
    fileId: integer('file_id')
      .notNull()
      .references(() => files.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.pageId, t.fileId] })],
);
