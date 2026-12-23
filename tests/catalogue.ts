/** The list of operations of the public API and the assistant tools, as the server reads it */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

interface Input {
  t: string;
  values?: string[];
  fields?: Record<string, Input>;
  item?: Input;
}
export interface Operation {
  name: string;
  method: string;
  path: string;
  summary: string;
  description?: string;
  /** path of the internal API, if it differs */
  target?: { method: string; path: string };
  handler?: boolean;
  input: Record<string, Input>;
}

export const OPERATIONS = (JSON.parse(readFileSync(resolve(import.meta.dirname, '../server/src/integrations/operations.json'), 'utf8')) as { operations: Operation[] }).operations;

export const pathParams = (op: Operation) => [...op.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);

/** Allowed values of an input; fields inside others with a dot (`poll.kind`) */
export function valuesOf(operation: string, field: string): string[] {
  const op = OPERATIONS.find((o) => o.name === operation);
  const input = field.split('.').reduce<Input | undefined>((i, f) => i?.fields?.[f], { t: 'object', fields: op?.input });
  if (!input?.values) throw new Error(`${operation}: ${field} has no list of values`);
  return input.values;
}
