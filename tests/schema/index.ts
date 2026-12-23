/**
 * The tables as typed SQL for the tests: they read and write the database of the test server through these definitions.
 * Only the tests use them; the schema itself is in `migrations`. `schema.test.ts` compares both, in both directions.
 */
export * from './core.js';
export * from './admissions.js';
export * from './announcements.js';
export * from './attendance.js';
export * from './documents.js';
export * from './duties.js';
export * from './events.js';
export * from './families.js';
export * from './hiring.js';
export * from './import.js';
export * from './members.js';
export * from './onboarding.js';
export * from './planning.js';
export * from './reviews.js';
export * from './roster.js';
export * from './tasks.js';
export * from './vacation.js';
export * from './wiki.js';
