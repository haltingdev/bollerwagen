/**
 * Checks answers of the server against the API descriptions: `openapi.json` in the root of the repository for the
 * internal API, and for the public API (`/api/v1`) the description the server itself hands out. An answer that does
 * not fit fails the test that asked for it.
 *
 * A path no description knows may only answer 404: tests ask for such paths on purpose, but an operation that works
 * has to be described.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';

type Json = Record<string, any>;
interface Operation {
  method: string;
  path: string;
  segments: string[];
  responses: Json;
}

/** Not part of the described API: test endpoints, JSON-RPC, the mailbox for development */
const EXEMPT = /^\/api\/(__test|mcp|dev)(\/|$)/;
const PUBLIC = '/api/v1';

const isParameter = (s: string) => s.startsWith('{');
const pointer = (s: string) => encodeURIComponent(s.replace(/~/g, '~0').replace(/\//g, '~1'));

export class Contract {
  private readonly operations: Operation[];
  private readonly ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: false });
  private readonly validators = new Map<string, ValidateFunction>();

  constructor(private readonly spec: Json) {
    this.ajv.addSchema(spec, 'spec');
    this.operations = Object.entries(spec.paths as Json).flatMap(([path, methods]) =>
      Object.entries(methods as Json).map(([method, op]) => ({ method: method.toUpperCase(), path, segments: path.split('/'), responses: (op as Json).responses })),
    );
  }

  /** The operation for a path without prefix and query; fixed segments win over parameters */
  find(method: string, path: string): Operation | undefined {
    const parts = path.split('/');
    const fits = (o: Operation) => o.method === method && o.segments.length === parts.length && o.segments.every((s, i) => (isParameter(s) ? parts[i] !== '' : s === parts[i]));
    const rank = (o: Operation) => o.segments.map((s) => (isParameter(s) ? '1' : '0')).join('');
    return this.operations.filter(fits).sort((a, b) => rank(a).localeCompare(rank(b)))[0];
  }

  /** What does not fit, or null */
  async problem(method: string, path: string, res: Response): Promise<string | null> {
    const op = this.find(method, path);
    if (!op) return res.status === 404 ? null : `${method} ${path} answers ${res.status}, but the operation is not described`;
    const at = `${method} ${op.path} → ${res.status}`;
    const code = this.responseFor(op, res.status);
    if (!code) return `${at}: status not described (${Object.keys(op.responses).join(', ')})`;
    const base = ['paths', op.path, op.method.toLowerCase(), 'responses', code];
    const { $ref, ...inline } = op.responses[code] as Json;
    const response: Json = $ref ? this.spec.components.responses[$ref.split('/').at(-1)] : inline;
    const where = $ref ? ['components', 'responses', $ref.split('/').at(-1)] : base;

    const isJson = /^application\/json\b/.test(res.headers.get('content-type') ?? '');
    const schema = response.content?.['application/json']?.schema;
    if (!schema) {
      // files, streams and empty answers
      return isJson && response.content === undefined ? `${at}: JSON, but no content is described` : null;
    }
    const type = res.headers.get('content-type')?.split(';')[0]!.trim() ?? '';
    if (!isJson && response.content[type]) return null;
    if (!isJson) return `${at}: JSON is described, the answer is ${res.headers.get('content-type') ?? 'without type'}`;
    const validate = this.validator([...where, 'content', 'application/json', 'schema']);
    const body: unknown = await res.clone().json();
    if (validate(body)) return null;
    // the errors deepest inside the value say most about unions
    const errors = [...(validate.errors ?? [])].sort((a, b) => b.instancePath.length - a.instancePath.length).slice(0, 5);
    return `${at}: ${errors.map((e) => `${e.instancePath || '/'} ${e.message} ${JSON.stringify(e.params)}`).join('; ')}\n${JSON.stringify(body).slice(0, 1000)}`;
  }

  /** `x-status: any`: the described answer stands for every success; errors of the server look like those of the client */
  private responseFor(op: Operation, status: number): string | undefined {
    if (op.responses[status]) return String(status);
    if (status >= 400) return ['4XX', 'default'].find((c) => op.responses[c]);
    return Object.keys(op.responses).find((c) => c === '2XX' || (c.startsWith('2') && op.responses[c]['x-status'] === 'any'));
  }

  private validator(path: string[]): ValidateFunction {
    const ref = `spec#/${path.map(pointer).join('/')}`;
    let v = this.validators.get(ref);
    if (!v) this.validators.set(ref, (v = this.ajv.compile({ $ref: ref })));
    return v;
  }
}

const internal = new Contract(JSON.parse(readFileSync(resolve(import.meta.dirname, '../openapi.json'), 'utf8')));
let publicApi: Promise<Contract> | undefined;

/** Throws if the answer to this request does not fit the description of the API */
export async function checkAnswer(base: string, method: string, pathWithQuery: string, res: Response): Promise<void> {
  const path = pathWithQuery.split(/[?#]/)[0]!;
  if (!path.startsWith('/api/') || EXEMPT.test(path)) return;
  let problem: string | null;
  if (path === PUBLIC || path.startsWith(`${PUBLIC}/`)) {
    if (path === `${PUBLIC}/openapi.json`) return;
    publicApi ??= fetch(`${base}${PUBLIC}/openapi.json`).then(async (r) => new Contract((await r.json()) as Json));
    problem = await (await publicApi).problem(method, path.slice(PUBLIC.length), res);
  } else {
    problem = await internal.problem(method, path.slice('/api'.length), res);
  }
  if (problem) throw new Error(`Answer does not fit the API description: ${problem}`);
}
