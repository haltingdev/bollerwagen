import { sql } from 'drizzle-orm';
import { index, integer, sqliteTable, text, uniqueIndex, type AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import { audiences, files, subjects, users } from './core.js';
import { children } from './families.js';

export const folders = sqliteTable(
  'folders',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    parentId: integer('parent_id').references((): AnySQLiteColumn => folders.id),
    name: text('name').notNull(),
    audienceId: integer('audience_id').references(() => audiences.id, { onDelete: 'set null' }),
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (t) => [index('folders_parent_idx').on(t.parentId)],
);

export const documents = sqliteTable(
  'documents',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
    folderId: integer('folder_id').references(() => folders.id),
    title: text('title').notNull(),
    description: text('description'),
    audienceId: integer('audience_id').references(() => audiences.id, { onDelete: 'set null' }),
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text('updated_at'),
    childId: integer('child_id').references(() => children.id, { onDelete: 'cascade' }),
    personId: integer('person_id').references(() => users.id, { onDelete: 'cascade' }),
    typeKey: text('type_key'),
    guardianVisible: integer('guardian_visible', { mode: 'boolean' }).notNull().default(false),
    sensitive: integer('sensitive', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [index('documents_folder_idx').on(t.folderId), index('documents_child_idx').on(t.childId), index('documents_person_idx').on(t.personId)],
);

export const documentVersions = sqliteTable(
  'document_versions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    documentId: integer('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    fileId: integer('file_id')
      .notNull()
      .references(() => files.id),
    note: text('note'),
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (t) => [uniqueIndex('document_versions_doc_version_idx').on(t.documentId, t.version)],
);
