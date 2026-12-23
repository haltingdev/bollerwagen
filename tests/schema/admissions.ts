import { sql } from 'drizzle-orm';
import { index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { groups, subjects, users } from './core.js';

export const APPLICATION_STATUS = ['eingegangen', 'gesichtet', 'hospitation', 'gespraech', 'angebot', 'zugesagt', 'warteliste', 'abgesagt', 'zurueckgezogen'] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUS)[number];
export const APPLICATION_SOURCES = ['formular', 'mail', 'telefon', 'persoenlich', 'sonstiges'] as const;

export const applications = sqliteTable(
  'applications',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
    tokenHash: text('token_hash').notNull().unique(),
    tokenExpiresAt: text('token_expires_at'),
    status: text('status', { enum: APPLICATION_STATUS }).notNull().default('eingegangen'),
    source: text('source', { enum: APPLICATION_SOURCES }).notNull().default('formular'),
    childFirstName: text('child_first_name').notNull(),
    childLastName: text('child_last_name').notNull(),
    childBirthDate: text('child_birth_date'),
    desiredStart: text('desired_start').notNull(),
    careHours: real('care_hours'),
    groupWishId: integer('group_wish_id').references(() => groups.id, { onDelete: 'set null' }),
    contactName: text('contact_name').notNull(),
    contactEmail: text('contact_email').notNull(),
    contactPhone: text('contact_phone'),
    secondName: text('second_name'),
    secondEmail: text('second_email'),
    secondPhone: text('second_phone'),
    street: text('street'),
    postalCode: text('postal_code'),
    city: text('city'),
    siblingInKita: integer('sibling_in_kita', { mode: 'boolean' }).notNull().default(false),
    association: integer('association', { mode: 'boolean' }).notNull().default(false),
    motivation: text('motivation'),
    involvement: text('involvement'),
    questions: text('questions'),
    consentAt: text('consent_at').notNull(),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text('updated_at'),
    childId: integer('child_id'),
  },
  (t) => [index('applications_status_idx').on(t.status), index('applications_start_idx').on(t.desiredStart)],
);

export const applicationEvents = sqliteTable(
  'application_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    applicationId: integer('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['status', 'termin', 'mail', 'familie'] }).notNull(),
    fromStatus: text('from_status'),
    toStatus: text('to_status'),
    note: text('note'),
    byUserId: integer('by_user_id').references(() => users.id, { onDelete: 'set null' }),
    at: text('at').notNull(),
  },
  (t) => [index('application_events_app_idx').on(t.applicationId)],
);

export const APPOINTMENT_KINDS = ['hospitation', 'kennenlernen', 'gespraech'] as const;
export const APPOINTMENT_STATUS = ['vorgeschlagen', 'bestaetigt', 'abgelehnt', 'abgesagt', 'stattgefunden'] as const;

export const applicationAppointments = sqliteTable(
  'application_appointments',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    applicationId: integer('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: APPOINTMENT_KINDS }).notNull(),
    date: text('date').notNull(),
    startTime: text('start_time').notNull(),
    endTime: text('end_time'),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'set null' }),
    location: text('location'),
    note: text('note'),
    status: text('status', { enum: APPOINTMENT_STATUS }).notNull().default('vorgeschlagen'),
    familyNote: text('family_note'),
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    respondedAt: text('responded_at'),
  },
  (t) => [index('application_appointments_date_idx').on(t.date)],
);
