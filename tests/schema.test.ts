/**
 * The tables in `schema/` are written by hand for the tests: here they are compared with the database after all migrations.
 * Not here: the search index, which the server fills itself, and the list of applied migrations.
 */
import { is, sql } from 'drizzle-orm';
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { expect, it } from 'vitest';
import { setup } from './helpers.js';
import * as schema from './schema/index.js';

/** What a value written through drizzle needs to know about a column */
const describeColumn = (name: string, type: string, notNull: boolean, primaryKey: boolean, hasDefault: boolean) =>
  `${name} ${type.toLowerCase()}${notNull ? ' not null' : ''}${primaryKey ? ' primary key' : ''}${hasDefault ? ' default' : ''}`;

it('has every table and column of the database, and no others', async () => {
  const { db } = await setup();
  const rows = await db.all<[string, string, string, number, string | null, number]>(sql`
    SELECT t.name, c.name, c.type, c."notnull", c.dflt_value, c.pk FROM sqlite_master t JOIN pragma_table_info(t.name) c
    WHERE t.type = 'table' AND t.name NOT GLOB 'sqlite_*' AND t.name NOT GLOB '__drizzle*' AND t.name NOT GLOB 'search_*'`);
  const inDatabase: Record<string, string[]> = {};
  for (const [table, name, type, notNull, dflt, pk] of rows) (inDatabase[table] ??= []).push(describeColumn(name, type, notNull === 1, pk > 0, dflt !== null));

  const inSchema: Record<string, string[]> = {};
  for (const table of Object.values(schema as Record<string, unknown>).filter((v) => is(v, SQLiteTable))) {
    const { name, columns, primaryKeys } = getTableConfig(table);
    const composite = new Set(primaryKeys.flatMap((k) => k.columns.map((c) => c.name)));
    // drizzle also counts defaults it fills in itself; those are not in the database
    inSchema[name] = columns.map((c) => describeColumn(c.name, c.getSQLType(), c.notNull, c.primary || composite.has(c.name), c.default !== undefined));
  }
  const sorted = (tables: Record<string, string[]>) => Object.fromEntries(Object.entries(tables).sort().map(([t, c]) => [t, c.sort()]));
  expect(sorted(inSchema)).toEqual(sorted(inDatabase));
});
