/**
 * Types for hono/client from the API contract.
 *
 * Reads openapi.json and writes src/api-contract.gen.ts: a Hono schema with all operations, so that
 * `hc<ApiType>` and every call are typed.
 *
 *   npm run contract              write
 *   npm run contract -- --check   only check (CI)
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

type Schema = Record<string, any>;
const root = resolve(import.meta.dirname, '..');
const spec = JSON.parse(readFileSync(resolve(root, '../openapi.json'), 'utf8'));
const out = resolve(root, 'src/api-contract.gen.ts');

const key = (k: string) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k));

function ts(s: Schema | undefined): string {
  if (!s || !Object.keys(s).length) return 'unknown';
  if (s.$ref === '#/components/schemas/JsonValue') return 'JSONValue';
  if (s.$ref) {
    const name = String(s.$ref).replace('#/components/schemas/', '');
    if (!spec.components?.schemas?.[name]) throw new Error(`Unknown reference ${s.$ref}`);
    return name;
  }
  if (s.not) return 'never';
  if (s.anyOf) return s.anyOf.map(ts).join(' | ');
  if ('const' in s) return JSON.stringify(s.const);
  if (s.enum) return s.enum.map((v: unknown) => JSON.stringify(v)).join(' | ');
  switch (s.type) {
    case 'string':
      return s.format === 'binary' ? 'File' : 'string';
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'null':
      return 'null';
    case 'array':
      if (s.prefixItems) return `[${s.prefixItems.map(ts).join(', ')}]`;
      return `(${ts(s.items)})[]`;
    case 'object': {
      const req = new Set<string>(s.required ?? []);
      const props = Object.entries((s.properties ?? {}) as Record<string, Schema>).map(([k, v]) => `${key(k)}${req.has(k) ? '' : '?'}: ${ts(v)}`);
      const ap = s.additionalProperties;
      const index = ap === true ? '[key: string]: unknown' : ap ? `[key: string]: ${ts(ap)}` : undefined;
      if (index && props.length) return `{ ${props.join('; ')} } & { ${index} }`;
      return `{ ${[...props, ...(index ? [index] : [])].join('; ')} }`;
    }
  }
  throw new Error(`Unsupported schema ${JSON.stringify(s).slice(0, 200)}`);
}

const honoPath = (p: string) => p.replace(/\{([^}]+)\}/g, ':$1');
const lines: string[] = [];
for (const [path, methods] of Object.entries(spec.paths as Record<string, Record<string, Schema>>)) {
  const ms: string[] = [];
  for (const [method, op] of Object.entries(methods)) {
    const input: string[] = [];
    for (const where of ['path', 'query', 'header'] as const) {
      const ps = ((op.parameters ?? []) as Schema[]).filter((p) => p.in === where);
      if (ps.length) input.push(`${where === 'path' ? 'param' : where}: { ${ps.map((p) => `${key(p.name)}${p.required ? '' : '?'}: ${ts(p.schema)}`).join('; ')} }`);
    }
    const body = op.requestBody?.content as Record<string, { schema: Schema }> | undefined;
    if (body?.['application/json']) input.push(`json: ${ts(body['application/json'].schema)}`);
    if (body?.['multipart/form-data']) input.push(`form: ${ts(body['multipart/form-data'].schema)}`);
    const endpoints: string[] = [];
    for (const [code, r] of Object.entries(op.responses as Record<string, Schema>)) {
      if (code === '4XX') continue;
      const json = r.content?.['application/json']?.schema;
      const raw = r.content?.['application/octet-stream']?.schema;
      const format = r['x-format'] ?? 'json';
      const output = json ? ts(json) : raw ? ts(raw) : '{}';
      const status = r['x-status'] === 'any' ? 'ContentfulStatusCode' : code;
      endpoints.push(`{ input: { ${input.join('; ')} }; output: ${output}; outputFormat: ${JSON.stringify(format)}; status: ${status} }`);
    }
    ms.push(`    $${method}: ${endpoints.join('\n      | ')};`);
  }
  lines.push(`  ${JSON.stringify(honoPath(path))}: {\n${ms.join('\n')}\n  };`);
}

const file = `// Generated from openapi.json (npm run contract); do not edit by hand.
import type { Hono } from 'hono';
import type { BlankEnv } from 'hono/types';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { JSONValue } from 'hono/utils/types';

${Object.entries(spec.components.schemas as Record<string, Schema>)
  .filter(([n]) => n !== 'JsonValue')
  .map(([n, sc]) => `export type ${n} = ${ts(sc)};`)
  .join('\n')}

export type ApiSchema = {
${lines.join('\n')}
};

export type ApiType = Hono<BlankEnv, ApiSchema, '/'>;
`;

if (process.argv.includes('--check')) {
  let current = '';
  try {
    current = readFileSync(out, 'utf8');
  } catch {}
  if (current !== file) {
    console.error('src/api-contract.gen.ts is out of date: run npm run contract');
    process.exit(1);
  }
  console.log('Web types match the API contract.');
} else {
  writeFileSync(out, file);
  console.log(`src/api-contract.gen.ts written (${Math.round(file.length / 1024)} KB).`);
}
