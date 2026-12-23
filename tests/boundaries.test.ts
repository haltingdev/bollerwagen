/**
 * Boundaries of the web app and of the shared rules. Needs no server.
 *
 * - An area (`pages/<area>/`) imports its own files, `components/`, `lib/`, `api.ts`, `nav*.ts`, the pages directly in
 *   `pages/`, and from other areas only their `index.ts`.
 * - Pages directly in `pages/`, and `components/`, also reach areas only through `index.ts`; `lib/` knows no pages.
 * - `router.tsx` puts everything together and may import every page.
 * - Nothing from outside `web/src`: the types of the API come from `api-contract.gen.ts`, shared rules from
 *   `@bollerwagen/shared`.
 * - `shared/src` is pure: no packages, no `node:`, only its own files.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { expect, it } from 'vitest';

const WEB = resolve(import.meta.dirname, '../web/src');
const SHARED = resolve(import.meta.dirname, '../shared/src');

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? tsFiles(p) : /\.tsx?$/.test(p) ? [p] : [];
  });
}

/** An import of a file: relative (resolved to a file, a folder to its index.ts) or by the name of a package */
interface Import {
  to: string;
  bare: boolean;
}
const IMPORT = /(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;

function resolveFile(base: string): string {
  if (existsSync(base) && statSync(base).isDirectory()) return join(base, 'index.ts');
  for (const ext of ['', '.ts', '.tsx']) if (existsSync(base + ext) && statSync(base + ext).isFile()) return base + ext;
  return base.replace(/\.js$/, '.ts');
}

function importsOf(file: string): Import[] {
  return [...readFileSync(file, 'utf8').matchAll(IMPORT)].map((m) => {
    const spec = (m[1] ?? m[2])!;
    if (!spec.startsWith('.')) return { to: spec, bare: true };
    return { to: resolveFile(resolve(dirname(file), spec)), bare: false };
  });
}

function webViolations() {
  const out: string[] = [];
  for (const file of tsFiles(WEB)) {
    const from = relative(WEB, file);
    const [area, mod] = from.split('/');
    const fromModule = area === 'pages' && from.split('/').length > 2 ? mod : null;
    for (const imp of importsOf(file)) {
      if (imp.bare) continue;
      const to = relative(WEB, imp.to);
      if (to.startsWith('..')) {
        out.push(`${from} → ${relative(resolve(WEB, '..'), imp.to)}`);
        continue;
      }
      const parts = to.split('/');
      if (parts[0] !== 'pages') continue;
      if (area === 'lib') {
        out.push(`${from} → ${to}`);
        continue;
      }
      const toModule = parts.length > 2 ? parts[1] : null;
      if (!toModule || toModule === fromModule || from === 'router.tsx') continue;
      if (parts.slice(2).join('/') !== 'index.ts') out.push(`${from} → ${to}`);
    }
  }
  return out;
}

function sharedViolations() {
  const out: string[] = [];
  for (const file of tsFiles(SHARED)) {
    for (const imp of importsOf(file)) {
      if (imp.bare || relative(SHARED, imp.to).startsWith('..')) out.push(`${relative(SHARED, file)} → ${imp.bare ? imp.to : relative(SHARED, imp.to)}`);
    }
  }
  return out;
}

it('the web app reaches other areas only through index.ts', () => {
  expect(webViolations()).toEqual([]);
});

it('shared stays pure', () => {
  expect(tsFiles(SHARED).length).toBeGreaterThan(3);
  expect(sharedViolations()).toEqual([]);
});

it('the check recognises imports', () => {
  const home = importsOf(join(WEB, 'pages/HomePage.tsx')).map((i) => relative(WEB, i.to));
  expect(home).toContain('pages/dashboard/index.ts');
  expect(home).toContain('components/ui.tsx');
  expect(importsOf(join(WEB, 'api.ts')).map((i) => relative(WEB, i.to))).toContain('api-contract.gen.ts');
});
