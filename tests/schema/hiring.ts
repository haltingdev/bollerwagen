import { sql } from 'drizzle-orm';
import { index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { files, subjects, users } from './core.js';

export const POSTING_KINDS = ['fachkraft', 'assistenz', 'aushilfe', 'fsj_bfd', 'praktikum', 'ausbildung', 'kueche', 'sonstiges'] as const;
export type PostingKind = (typeof POSTING_KINDS)[number];
export const POSTING_STATUS = ['entwurf', 'offen', 'geschlossen'] as const;

export const jobPostings = sqliteTable('job_postings', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  title: text('title').notNull(),
  kind: text('kind', { enum: POSTING_KINDS }).notNull().default('fachkraft'),
  hoursMin: real('hours_min'),
  hoursMax: real('hours_max'),
  startDate: text('start_date'),
  fixedTermUntil: text('fixed_term_until'),
  description: text('description').notNull().default(''),
  status: text('status', { enum: POSTING_STATUS }).notNull().default('entwurf'),
  createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  publishedAt: text('published_at'),
  closedAt: text('closed_at'),
});

export const JOB_APPLICATION_STATUS = ['eingegangen', 'pruefung', 'gespraech', 'probetag', 'angebot', 'eingestellt', 'absage', 'zurueckgezogen'] as const;
export type JobApplicationStatus = (typeof JOB_APPLICATION_STATUS)[number];
export const JOB_APPLICATION_SOURCES = ['formular', 'mail', 'telefon', 'persoenlich', 'sonstiges'] as const;

export const jobApplications = sqliteTable(
  'job_applications',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    postingId: integer('posting_id').references(() => jobPostings.id, { onDelete: 'set null' }),
    subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
    tokenHash: text('token_hash').notNull().unique(),
    tokenExpiresAt: text('token_expires_at'),
    status: text('status', { enum: JOB_APPLICATION_STATUS }).notNull().default('eingegangen'),
    source: text('source', { enum: JOB_APPLICATION_SOURCES }).notNull().default('formular'),
    name: text('name').notNull(),
    email: text('email').notNull(),
    phone: text('phone'),
    earliestStart: text('earliest_start'),
    hoursWish: real('hours_wish'),
    qualification: text('qualification'),
    message: text('message'),
    poolConsent: integer('pool_consent', { mode: 'boolean' }).notNull().default(false),
    consentAt: text('consent_at').notNull(),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text('updated_at'),
    staffUserId: integer('staff_user_id').references(() => users.id, { onDelete: 'set null' }),
  },
  (t) => [index('job_applications_status_idx').on(t.status), index('job_applications_posting_idx').on(t.postingId)],
);

export const jobApplicationFiles = sqliteTable(
  'job_application_files',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    applicationId: integer('application_id')
      .notNull()
      .references(() => jobApplications.id, { onDelete: 'cascade' }),
    fileId: integer('file_id')
      .notNull()
      .references(() => files.id, { onDelete: 'cascade' }),
  },
  (t) => [index('job_application_files_app_idx').on(t.applicationId)],
);

export const jobApplicationEvents = sqliteTable(
  'job_application_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    applicationId: integer('application_id')
      .notNull()
      .references(() => jobApplications.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['status', 'termin', 'mail', 'bewerber'] }).notNull(),
    fromStatus: text('from_status'),
    toStatus: text('to_status'),
    note: text('note'),
    byUserId: integer('by_user_id').references(() => users.id, { onDelete: 'set null' }),
    at: text('at').notNull(),
  },
  (t) => [index('job_application_events_app_idx').on(t.applicationId)],
);

export const JOB_APPOINTMENT_KINDS = ['gespraech', 'probetag'] as const;
export const JOB_APPOINTMENT_STATUS = ['vorgeschlagen', 'bestaetigt', 'abgelehnt', 'abgesagt', 'stattgefunden'] as const;

export const jobAppointments = sqliteTable(
  'job_appointments',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    applicationId: integer('application_id')
      .notNull()
      .references(() => jobApplications.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: JOB_APPOINTMENT_KINDS }).notNull(),
    date: text('date').notNull(),
    startTime: text('start_time').notNull(),
    endTime: text('end_time'),
    location: text('location'),
    note: text('note'),
    participantIds: text('participant_ids').notNull().default(''),
    status: text('status', { enum: JOB_APPOINTMENT_STATUS }).notNull().default('vorgeschlagen'),
    applicantNote: text('applicant_note'),
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    respondedAt: text('responded_at'),
  },
  (t) => [index('job_appointments_date_idx').on(t.date)],
);

export const ONBOARDING_RESPONSIBLE = ['leitung', 'vorstand', 'team', 'person'] as const;
export type OnboardingResponsible = (typeof ONBOARDING_RESPONSIBLE)[number];

export const staffOnboardingItems = sqliteTable(
  'staff_onboarding_items',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    hint: text('hint'),
    responsible: text('responsible', { enum: ONBOARDING_RESPONSIBLE }).notNull().default('leitung'),
    dueDate: text('due_date'),
    position: integer('position').notNull().default(0),
    note: text('note'),
    doneAt: text('done_at'),
    doneBy: integer('done_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (t) => [index('staff_onboarding_user_idx').on(t.userId)],
);
