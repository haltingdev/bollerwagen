// The licences of all libraries in the image and the web app, as web/public/licences.txt:
//   node scripts/licences.mjs           # write the file, after every change of a dependency
//   node scripts/licences.mjs --check   # fail if it is out of date
// Development tools are left out, they are not delivered.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(root, 'web/public/licences.txt');
const FILE = /^(licen[cs]e|copying|notice|unlicense|copyright)/i;

/** For libraries that name the MIT licence but bring no text */
const mit = (holders) => `MIT License

Copyright (c) ${holders}

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

/** Texts of the licence files in a folder */
const texts = (dir) =>
  readdirSync(dir, { withFileTypes: true })
    .filter((f) => f.isFile() && FILE.test(f.name))
    .map((f) => f.name)
    .sort()
    .map((f) => readFileSync(join(dir, f), 'utf8').replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').trim());

/** Crates that end up in the server on Linux */
function crates() {
  const cargo = (...args) => execFileSync('cargo', args, { cwd: join(root, 'server'), encoding: 'utf8', maxBuffer: 1 << 28 });
  const used = new Set();
  for (const platform of ['x86_64-unknown-linux-gnu', 'aarch64-unknown-linux-gnu']) {
    const tree = cargo('tree', '--locked', '--edges', 'normal', '--prefix', 'none', '--no-dedupe', '--target', platform, '--format', '{p}');
    for (const line of tree.split('\n')) {
      const [name, version] = line.split(' ');
      if (name) used.add(`${name} ${version.slice(1)}`);
    }
  }
  return JSON.parse(cargo('metadata', '--locked', '--format-version', '1'))
    .packages.filter((p) => p.name !== 'bollerwagen-server' && used.has(`${p.name} ${p.version}`))
    .map((p) => {
      const own = texts(dirname(p.manifest_path));
      if (!own.length && !/\bMIT\b/.test(p.license ?? '')) throw new Error(`${p.name} ${p.version}: no licence text (${p.license})`);
      const holders = p.authors.map((a) => a.replace(/ *<.*>/, '')).join(', ') || `the authors of ${p.name}`;
      return { name: p.name, version: p.version, licence: p.license ?? '', url: p.repository ?? '', texts: own.length ? own : [mit(holders)] };
    });
}

/** Packages the web app is built from */
function packages() {
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')).packages;
  return Object.entries(lock)
    .filter(([path, p]) => path.includes('node_modules/') && !p.dev && !p.link && !p.optional && existsSync(join(root, path)))
    .map(([path, p]) => {
      const { repository, author } = JSON.parse(readFileSync(join(root, path, 'package.json'), 'utf8'));
      const url = (typeof repository === 'string' ? repository : (repository?.url ?? '')).replace(/^git\+/, '');
      const own = texts(join(root, path));
      const name = path.split('node_modules/').pop();
      if (!own.length && p.license !== 'MIT') throw new Error(`${path}: no licence text (${p.license})`);
      const holder = (typeof author === 'string' ? author : (author?.name ?? '')).replace(/ *[<(].*/, '') || `the authors of ${name}`;
      return { name, version: p.version, licence: p.license ?? '', url, texts: own.length ? own : [mit(holder)] };
    });
}

const all = [...crates(), ...packages()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : 1));
const byText = new Map();
for (const p of all) for (const t of p.texts) byText.set(t, [...(byText.get(t) ?? []), `${p.name} ${p.version}`]);

const line = '='.repeat(80);
const out = [
  'Bollerwagen uses the following libraries. Thank you to everyone who writes them.',
  '',
  ...all.map((p) => `${p.name} ${p.version} (${p.licence})${p.url ? ` ${p.url}` : ''}`),
  ...[...byText].flatMap(([text, users]) => ['', line, [...new Set(users)].join(', '), line, '', text]),
  '',
].join('\n');

if (process.argv.includes('--check')) {
  if (!existsSync(target) || readFileSync(target, 'utf8') !== out) {
    console.error('web/public/licences.txt is out of date: node scripts/licences.mjs');
    process.exit(1);
  }
} else {
  writeFileSync(target, out);
  console.log(`${all.length} libraries, ${byText.size} different texts, ${Math.round(out.length / 1024)} KB`);
}
