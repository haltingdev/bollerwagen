#!/usr/bin/env node
/**
 * Migrations only add. During an update without downtime the previous version keeps running for a few
 * seconds on the new schema, and going back means starting the old image. So a migration must not remove or
 * rename anything the previous version still uses.
 *
 * Checks all migrations after EXEMPT_UP_TO (the older ones predate this rule).
 * Exceptions only with a reason in the SQL of the migration, for example:
 *   -- previous-version-checked: column foo has not been read or written since v1.4
 *
 * Usage: node scripts/check-migrations.mjs [folder] [exempt-up-to]   (default: migrations, 26)
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = resolve(process.argv[2] ?? join(ROOT, 'migrations'));
/** Last migration before the rule existed (0026_review_self) */
const EXEMPT_UP_TO = process.argv[3] !== undefined ? Number(process.argv[3]) : 26;
/** The German marker stays valid for migrations written before the switch to English */
const WAIVER = /^--\s*(?:previous-version-checked|vorversion-geprueft):\s*\S.{10,}/im;

const RULES = [
  { re: /\bDROP\s+(TABLE|VIEW|TRIGGER)\b/i, why: 'removes a table, view or trigger' },
  { re: /\bALTER\s+TABLE\b[^;]*\bDROP\b/i, why: 'removes a column' },
  { re: /\bRENAME\b/i, why: 'renames (the previous version only knows the old name)' },
  // Changing a type or constraint in SQLite means a rebuild: create __new_x, copy, drop the old table, rename
  { re: /`__new_|"__new_|\b__new_/, why: 'rebuilds a table (change of a type or constraint)' },
  // NOT NULL without DEFAULT: inserts of the previous version (without the new column) fail
  { re: /\bALTER\s+TABLE\b[^;]*\bADD\b(?![^;]*\bDEFAULT\b)[^;]*\bNOT\s+NULL\b/i, why: 'adds a required column without a default' },
];

const journal = JSON.parse(readFileSync(join(DIR, 'meta/_journal.json'), 'utf8'));
const problems = [];
// Only migrations with a newer timestamp than the last applied one are run: one with an older `when` than its
// predecessor would be skipped silently.
for (let i = 1; i < journal.entries.length; i++) {
  const [prev, cur] = [journal.entries[i - 1], journal.entries[i]];
  if (cur.when <= prev.when) problems.push(`${cur.tag}.sql: timestamp in the journal is not newer than ${prev.tag}, it would be skipped`);
}
for (const e of journal.entries) {
  if (e.idx <= EXEMPT_UP_TO) continue;
  const file = `${e.tag}.sql`;
  const sql = readFileSync(join(DIR, file), 'utf8');
  if (WAIVER.test(sql)) continue;
  // ignore comments
  const code = sql.replace(/--[^\n]*/g, '');
  for (const r of RULES) if (r.re.test(code)) problems.push(`${file}: ${r.why}`);
}

if (problems.length) {
  console.error('Migrations must only add: during an update the previous version still runs on the new schema.');
  for (const p of problems) console.error(`  ✗ ${p}`);
  console.error(
    '\nTo fix: split it over two releases (first stop using it, remove it one version later), ' +
      'or, if the previous version provably no longer uses what is removed, give the reason in the migration:\n' +
      '  -- previous-version-checked: <reason>',
  );
  process.exit(1);
}
console.log(`Migrations only add (${DIR.split('/').slice(-3, -1).join('/')}): ok (${journal.entries.filter((e) => e.idx > EXEMPT_UP_TO).length} checked)`);
