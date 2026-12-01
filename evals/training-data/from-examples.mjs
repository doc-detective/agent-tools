#!/usr/bin/env node
// Turns Doc Detective's docs-as-tests examples (docs/docs-as-tests/examples/<name>/ in a
// doc-detective checkout) into chat examples shaped like filter.mjs's kept records. Each
// example's prose.*, inline.* and standalone.spec.json say the same thing, and the docs
// CI checks that, so these aren't re-graded.
//
//   node evals/training-data/from-examples.mjs [--examples <dir>] [--out <file.jsonl>]
//
// Defaults: $DD_REPO/docs/docs-as-tests/examples and .tmp/examples.kept.jsonl.
// Per example: one generate record (prose → spec, format rotated across examples), and
// for every format an inline record without the spec and one with it. Examples whose
// wording overlaps an eval case's page are left out.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO } from '../lib/claude-run.mjs';
import { messages } from './filter.mjs';

const FORMATS = ['md', 'mdx', 'adoc', 'html', 'rst', 'dita'];

/** Filter-shaped records for one example's files ({ 'prose.md': text, … }). */
export function recordsFor(name, files, index) {
  const specText = files['standalone.spec.json'];
  if (!specText) return [];
  const spec = JSON.parse(specText);
  const formats = FORMATS.filter(f => files[`prose.${f}`] && files[`inline.${f}`]);
  if (!formats.length) return [];
  // Steps were checked by the docs CI, not written as `expected`; checkRecord only needs the array.
  const base = f => ({ task: 'inline', slice: 'dd-docs', format: f, doc_path: `docs/${name}.${f}`, doc: files[`prose.${f}`],
    spec: null, workspace: {}, expected: { steps: [], must_not: [] }, reasoning: '' });
  const g = formats[index % formats.length];
  const recs = [{ ...base(g), id: `ex-gen-${name}`, task: 'generate', answer: JSON.stringify(spec, null, 2) }];
  // Custom fileTypes change the comment syntax, which the page alone doesn't show.
  if (/"fileTypes"/.test(files['doc-detective.json'] ?? '')) return recs;
  for (const f of formats) recs.push({ ...base(f), id: `ex-inl-${name}-${f}`, answer: files[`inline.${f}`] });
  for (const f of formats) recs.push({ ...base(f), id: `ex-inls-${name}-${f}`, spec, answer: files[`inline.${f}`] });
  return recs;
}

/** The page without its Doc Detective markup (`test`, `step`, `ignore` comments, MDX or HTML), so it shows the facts but not the tests. */
export function stripTests(text) {
  return text.replace(/^[ \t]*(?:\{\/\*\s*(?:test|step|ignore)\b[\s\S]*?\*\/\}|<!--\s*(?:test|step|ignore)\b[\s\S]*?-->)[ \t]*\r?\n?/gm, '');
}

/** True when the text shares a line of 40+ characters, other than a markup declaration, with any of the pages. */
export function overlaps(text, pages) {
  const long = s => s.split(/\r?\n/).map(l => l.trim()).filter(l => l.length >= 40 && !/^<[!?]/.test(l));
  const seen = new Set(pages.flatMap(long));
  return long(text).some(l => seen.has(l));
}

/** Every eval case's page, held out or not. */
export function evalPages() {
  const pages = [];
  for (const root of ['spec-generation', 'inline'].map(f => join(REPO, 'evals', f)))
    for (const sub of readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory() && d.name.startsWith('cases')).map(d => d.name))
      for (const c of readdirSync(join(root, sub), { withFileTypes: true }).filter(d => d.isDirectory()))
        for (const f of readdirSync(join(root, sub, c.name)).filter(n => /^doc\./.test(n)))
          pages.push(readFileSync(join(root, sub, c.name, f), 'utf8'));
  return pages;
}

function main(argv) {
  const opt = (flag, dflt) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : dflt; };
  const dir = opt('--examples', process.env.DD_REPO && join(process.env.DD_REPO, 'docs', 'docs-as-tests', 'examples'));
  if (!dir || !existsSync(dir)) { console.error('Couldn\'t find the examples: pass `--examples <dir>` or set `DD_REPO`.'); process.exit(2); }
  const out = resolve(opt('--out', join(REPO, '.tmp', 'examples.kept.jsonl')));
  const pages = evalPages();
  const lines = [], dropped = [];
  readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).sort((a, b) => a.name.localeCompare(b.name)).forEach((d, i) => {
    const files = Object.fromEntries(readdirSync(join(dir, d.name), { withFileTypes: true }).filter(e => e.isFile())
      .map(e => [e.name, readFileSync(join(dir, d.name, e.name), 'utf8')]));
    if (Object.entries(files).some(([n, t]) => n.startsWith('prose.') && overlaps(t, pages))) { dropped.push(d.name); return; }
    for (const r of recordsFor(d.name, files, i))
      lines.push(JSON.stringify({ id: r.id, task: r.task, slice: r.slice, format: r.format, messages: messages(r) }));
  });
  writeFileSync(out, lines.join('\n') + '\n');
  if (dropped.length) console.log(`Left out ${dropped.length} examples that overlap eval pages: ${dropped.join(', ')}.`);
  console.log(`Wrote ${lines.length} records to ${out}.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
