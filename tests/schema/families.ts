import { sql } from 'drizzle-orm';
import { integer, primaryKey, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { groups, users } from './core.js';

export const children = sqliteTable('children', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  firstName: text('first_name').notNull(),
  lastName: text('last_name').notNull(),
  birthDate: text('birth_date'),
  startDate: text('start_date'),
  endDate: text('end_date'),
  careHours: real('care_hours'),
  notes: text('notes'),
  allergies: text('allergies'),
  careNotes: text('care_notes'),
  voucher: text('voucher'),
  integrationStatus: integer('integration_status', { mode: 'boolean' }).notNull().default(false),
  careScope: text('care_scope'),
  staffingFlags: text('staffing_flags', { mode: 'json' }).$type<string[]>().notNull().default(sql`'[]'`),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const childGuardians = sqliteTable(
  'child_guardians',
  {
    childId: integer('child_id')
      .notNull()
      .references(() => children.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    relation: text('relation'),
  },
  (t) => [primaryKey({ columns: [t.childId, t.userId] })],
);

export const childGroups = sqliteTable(
  'child_groups',
  {
    childId: integer('child_id')
      .notNull()
      .references(() => children.id, { onDelete: 'cascade' }),
    validFrom: text('valid_from').notNull(),
    groupId: integer('group_id')
      .notNull()
      .references(() => groups.id),
    validTo: text('valid_to'),
  },
  (t) => [primaryKey({ columns: [t.childId, t.validFrom] })],
);

export const pickupPersons = sqliteTable('pickup_persons', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  childId: integer('child_id')
    .notNull()
    .references(() => children.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  phone: text('phone'),
  relation: text('relation'),
  note: text('note'),
  validUntil: text('valid_until'),
  canPickUp: integer('can_pick_up', { mode: 'boolean' }).notNull().default(true),
  isEmergency: integer('is_emergency', { mode: 'boolean' }).notNull().default(false),
  createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const guardianSharing = sqliteTable('guardian_sharing', {
  userId: integer('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  shares: integer('shares', { mode: 'boolean' }).notNull().default(false),
  changedAt: text('changed_at'),
  blockedAt: text('blocked_at'),
  blockedBy: integer('blocked_by').references(() => users.id, { onDelete: 'set null' }),
  blockNote: text('block_note'),
});

export const families = sqliteTable('families', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  note: text('note'),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const familyMembers = sqliteTable(
  'family_members',
  {
    familyId: integer('family_id')
      .notNull()
      .references(() => families.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    primaryContact: integer('primary_contact', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.familyId, t.userId] })],
);

export const familyChildren = sqliteTable(
  'family_children',
  {
    familyId: integer('family_id')
      .notNull()
      .references(() => families.id, { onDelete: 'cascade' }),
    childId: integer('child_id')
      .notNull()
      .references(() => children.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.familyId, t.childId] })],
);

export const childConsents = sqliteTable(
  'child_consents',
  {
    childId: integer('child_id')
      .notNull()
      .references(() => children.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    granted: integer('granted', { mode: 'boolean' }).notNull(),
    changedBy: integer('changed_by').references(() => users.id, { onDelete: 'set null' }),
    changedAt: text('changed_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.childId, t.kind] })],
);

export const CHANGE_REQUEST_STATUS = ['offen', 'erledigt', 'abgelehnt'] as const;

export const childChangeRequests = sqliteTable('child_change_requests', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  childId: integer('child_id')
    .notNull()
    .references(() => children.id, { onDelete: 'cascade' }),
  requestedBy: integer('requested_by').references(() => users.id, { onDelete: 'set null' }),
  message: text('message').notNull(),
  consentKind: text('consent_kind'),
  status: text('status', { enum: CHANGE_REQUEST_STATUS }).notNull().default('offen'),
  response: text('response'),
  handledBy: integer('handled_by').references(() => users.id, { onDelete: 'set null' }),
  handledAt: text('handled_at'),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
});
