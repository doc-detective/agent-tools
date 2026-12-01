#!/usr/bin/env node
// Collects what an offline model needs to write training data for the generate and
// inline skills (see BRIEF.md): the skills, the spec schema, the test site, manni's
// docs and help, Doc Detective's docs, the train-split eval cases as examples, and the
// held-out cases' titles to avoid.
//
//   node evals/training-data/build-bundle.mjs [--out <dir>]   (default: .tmp/training-bundle)
//
// Environment:
//   DD_REPO        doc-detective checkout (test/server and docs/fern)
//   MANNI_DOCS     manni docs folder, e.g. <manni>/docs/src/content/docs
//   MANNI_PREFIX   npm prefix with the pinned manni linked, for its --help output

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { REPO, PLUGIN_DIR } from '../lib/claude-run.mjs';
import { toolEnv } from '../spec-generation/grade.mjs';

const WIN = process.platform === 'win32';
const outArg = process.argv.indexOf('--out');
const OUT = resolve(outArg > 0 ? process.argv[outArg + 1] : join(REPO, '.tmp', 'training-bundle'));
const need = name => process.env[name] || (console.error(`Couldn't build the bundle: set \`${name}\`.`), process.exit(2));
const DD_REPO = need('DD_REPO'), MANNI_DOCS = need('MANNI_DOCS');
need('MANNI_PREFIX');

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const copy = (from, to) => cpSync(from, join(OUT, to), { recursive: true, filter: s => !/node_modules/.test(s) });

// 1. Skills, as the eval's system prompt sees them: the built plugin's SKILL.md and references.
for (const s of ['doc-detective-generate', 'doc-detective-inline']) {
  const dir = join(PLUGIN_DIR, 'skills', s);
  copy(join(dir, 'SKILL.md'), join('skills', s, 'SKILL.md'));
  if (existsSync(join(dir, 'references'))) copy(join(dir, 'references'), join('skills', s, 'references'));
}
cpSync(join(REPO, 'evals', 'training-data', 'BRIEF.md'), join(OUT, 'BRIEF.md'));

// 2. Schema.
const { schemas } = createRequire(import.meta.url)('doc-detective-common');
writeFileSync(join(OUT, 'spec_v3.schema.json'), JSON.stringify(schemas.spec_v3, null, 2));

// 3. Test site: the pages on :8092 and the server source that defines the API on :8093.
copy(join(DD_REPO, 'test', 'server', 'public'), 'test-site');
cpSync(join(DD_REPO, 'test', 'server', 'index.js'), join(OUT, 'test-site', 'server.js'));

// 4. manni: docs and every command's --help.
copy(MANNI_DOCS, join('manni', 'docs'));
const manni = args => execFileSync(WIN ? 'manni.cmd' : 'manni', [...args, '--help'], { env: toolEnv(), shell: WIN, encoding: 'utf8' });
const help = [];
const walk = path => {
  const text = manni(path);
  help.push(`$ manni ${[...path, '--help'].join(' ')}\n${text}`);
  const cmds = text.split(/^Commands:\s*$/m)[1] ?? '';
  for (const m of cmds.matchAll(/^ {2}([a-z][\w-]*)/gm)) if (m[1] !== 'help') walk([...path, m[1]]);
};
walk([]);
writeFileSync(join(OUT, 'manni', 'help.txt'), help.join('\n'));

// 5. Doc Detective's docs.
copy(join(DD_REPO, 'docs', 'fern', 'pages'), 'doc-detective-docs');

// 6–7. Train-split cases as examples; held-out cases by title only.
const state = f => JSON.parse(readFileSync(join(REPO, '.claude', 'hillclimb', f, '_state.json'), 'utf8'));
const title = dir => {
  const f = readdirSync(dir).find(n => /^doc\./.test(n));
  return readFileSync(join(dir, f), 'utf8').match(/^#\s+(.+)$|^title:\s*(.+)$|^=+\s*\n?(.+)$|<title>(.+?)<\/title>/m)?.slice(1).find(Boolean)?.trim() ?? '';
};
const specDir = id => {
  const [slice, ...rest] = id.split('-');
  const sub = slice === 'web' ? 'cases' : slice === 'manni' ? 'cases-manni' : 'cases-dd-docs';
  const name = slice === 'dd' ? rest.slice(1).join('-') : rest.join('-');
  return join(REPO, 'evals', 'spec-generation', sub, name);
};
const inlineDir = id => join(REPO, 'evals', 'inline', 'cases', id);
const holdout = [], dropped = [];
for (const [flow, dirOf] of [['spec-generation', specDir], ['inline', inlineDir]]) {
  const s = state(flow);
  for (const id of s.train_ids) copy(dirOf(id), join('examples', flow, id));
  for (const id of s.test_ids) {
    // Framed to the generator as docs we already have tests for.
    holdout.push(`${id}\t${title(dirOf(id))}`);
    // A held-out case cut from a real page: drop that page, whose inline tests are the answer.
    let source;
    try { source = JSON.parse(readFileSync(join(dirOf(id), 'expected.json'), 'utf8')).source?.split('@')[0]; } catch {}
    const page = source && [['doc-detective/docs/fern/pages/', 'doc-detective-docs/'], ['manni/docs/src/content/docs/', 'manni/docs/']]
      .map(([from, to]) => source.startsWith(from) && to + source.slice(from.length)).find(Boolean);
    if (page && existsSync(join(OUT, page))) { rmSync(join(OUT, page)); dropped.push(page); }
  }
}
console.log(`Left out ${dropped.length} held-out source pages.`);
writeFileSync(join(OUT, 'existing-tests.txt'), holdout.join('\n') + '\n');

console.log(`Wrote the bundle to ${OUT}.`);
