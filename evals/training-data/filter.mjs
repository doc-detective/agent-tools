#!/usr/bin/env node
// Grades generated training records (see BRIEF.md) with the eval graders and keeps
// the ones that score complete. Kept records come out as chat examples, prompted
// exactly as the eval's `--backend openai` runner prompts the model.
//
//   node evals/training-data/filter.mjs <records.jsonl> [--out <kept.jsonl>] [--rejects <rejects.jsonl>] [--concurrency <n>]
//
// Defaults: <records>.kept.jsonl and <records>.rejects.jsonl beside the input, concurrency 2.
// Environment: as for the spec-generation and inline evals (DD_REPO, MANNI_PREFIX,
// DD_NODE_DIR; see evals/README.md).

import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, extname, isAbsolute, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { skillPrompt } from '../lib/openai-run.mjs';
import { tempWorkspace, removeWorkspace } from '../lib/claude-run.mjs';
import * as spec from '../spec-generation/grade.mjs';
import * as inline from '../inline/grade.mjs';
import { evalPages, overlaps } from './from-examples.mjs';

// The eval runners' instructions; a test keeps them in step with run-eval.mjs.
export const SPEC_INSTRUCTION = 'You have no tools: you can\'t read files, run commands, or validate. '
  + 'Reply with only the complete Doc Detective test spec as one JSON object, with no other text.';
export const DOC_INSTRUCTION = 'You have no tools: you can\'t read files, run commands, or validate. The user has already passed `--apply`. '
  + 'Reply with only the complete updated document, every original line included, with no other text and no code fence around it.';

const EXT = { md: '.md', mdx: '.mdx', adoc: '.adoc', rst: '.rst', html: '.html', dita: '.dita' };
const SLICES = ['web', 'http', 'cli', 'dd-docs'];
// The grader's slice: `http` runs like `web` (test servers), `cli` like `manni` (no servers, a git workspace).
const GRADE_SLICE = { web: 'web', http: 'web', cli: 'manni', 'dd-docs': 'dd-docs' };

const nameOf = r => basename(r.doc_path, extname(r.doc_path));
const specPathOf = r => `tests/${nameOf(r)}.spec.json`;
// A generate answer may come as the spec object itself rather than its JSON text.
const answerOf = r => r.answer && typeof r.answer === 'object' && !Array.isArray(r.answer) ? JSON.stringify(r.answer, null, 2) : r.answer;

const leaves = p => isAbsolute(p) || /^[a-z]:/i.test(p) || normalize(p).split(/[\\/]/).includes('..');

/** Why a record can't be used, or null. `pages` are eval pages a record must not copy. */
export function checkRecord(r, pages = []) {
  if (!['generate', 'inline'].includes(r?.task)) return '`task` must be `generate` or `inline`.';
  if (!SLICES.includes(r.slice)) return `\`slice\` must be one of ${SLICES.map(s => `\`${s}\``).join(', ')}.`;
  if (!EXT[r.format]) return `\`format\` must be one of ${Object.keys(EXT).map(s => `\`${s}\``).join(', ')}.`;
  if (typeof r.doc_path !== 'string' || extname(r.doc_path) !== EXT[r.format]) return `\`doc_path\` must end in \`${EXT[r.format]}\`.`;
  if (leaves(r.doc_path)) return `\`doc_path\` \`${r.doc_path}\` leaves the workspace.`;
  if (typeof r.doc !== 'string' || !r.doc.trim()) return '`doc` is empty.';
  if (pages.length && overlaps(r.doc, pages)) return '`doc` copies wording from an eval page.';
  if (typeof answerOf(r) !== 'string' || !answerOf(r).trim()) return '`answer` is empty.';
  if (String(r.reasoning ?? '').trim().split(/\s+/).length > 150) return '`reasoning` is over 150 words.';
  for (const p of Object.keys(r.workspace ?? {}))
    if (leaves(p)) return `\`workspace\` path \`${p}\` leaves the workspace.`;
  if (r.task === 'generate') {
    let json; try { json = JSON.parse(answerOf(r)); } catch {}
    if (!json || typeof json !== 'object' || Array.isArray(json)) return '`answer` must be one JSON object.';
  }
  if (!r.spec && !Array.isArray(r.expected?.steps)) return '`expected.steps` is missing.';
  return null;
}

/** The record as the eval runner's system, user, and assistant messages. */
export function messages(r) {
  const think = `<think>\n${String(r.reasoning ?? '').trim()}\n</think>\n\n`;
  if (r.task === 'generate') {
    const out = specPathOf(r);
    return [
      { role: 'system', content: skillPrompt(['doc-detective-generate'], SPEC_INSTRUCTION) },
      { role: 'user', content: `/doc-detective:doc-detective-generate ${r.doc_path} --output ${out}\n\n`
        + `The spec will be saved to \`${out}\` and run from the repository root.\n\n<file path="${r.doc_path}">\n${r.doc}\n</file>` },
      { role: 'assistant', content: think + answerOf(r) },
    ];
  }
  const skills = r.spec ? ['doc-detective-inline'] : ['doc-detective-inline', 'doc-detective-generate'];
  const sp = specPathOf(r);
  return [
    { role: 'system', content: skillPrompt(skills, DOC_INSTRUCTION) },
    { role: 'user', content: [`/doc-detective:doc-detective-inline ${r.spec ? `${sp} ` : ''}${r.doc_path} --apply`,
      ...(r.spec ? [`<file path="${sp}">\n${JSON.stringify(r.spec, null, 2)}\n</file>`] : []),
      `<file path="${r.doc_path}">\n${r.doc}\n</file>`].join('\n\n') },
    { role: 'assistant', content: think + answerOf(r) },
  ];
}

/** A case folder for the record, shaped like the eval's own, and the case the grader takes. */
function toCase(r, cdir) {
  const ext = EXT[r.format], name = nameOf(r);
  writeFileSync(join(cdir, `doc${ext}`), r.doc);
  for (const [p, text] of Object.entries(r.workspace ?? {})) {
    const f = join(cdir, 'workspace', p);
    mkdirSync(resolve(f, '..'), { recursive: true });
    writeFileSync(f, text);
  }
  if (r.task === 'generate')
    return { id: r.id, name, slice: GRADE_SLICE[r.slice], cdir, docFile: `doc${ext}`, docPath: r.doc_path, expected: r.expected };
  return { id: r.id, name, cdir, docFile: `doc${ext}`, ext, spec: r.spec ?? null, expected: r.spec ? null : r.expected, config: {} };
}

/** Grade one record: { grade, explanation }. */
export async function gradeRecord(r) {
  const cdir = tempWorkspace('training-case');
  try {
    const c = toCase(r, cdir);
    if (r.task === 'inline') return inline.gradeRun(c, { text: answerOf(r), dry: await inline.dryRun(c, answerOf(r)) });
    if (spec.usesServers(c)) await spec.ensureServers();
    const ws = spec.makeWorkspace(c);
    try {
      writeFileSync(join(ws, specPathOf(r)), answerOf(r));
      const found = spec.findSpec(ws, c);
      return spec.gradeRun(c, { spec: found, dd: await spec.runDocDetective(c, ws, found.path) });
    } finally { removeWorkspace(ws); }
  } finally { removeWorkspace(cdir); }
}

/** Kept when it completes, and for inline, when every checkable step sits after its text. */
export const keep = (r, g) => g.grade.complete === 1 && (r.task !== 'inline' || g.grade.placement === 1);

/** The command's arguments, or { error } for a usage error. */
export function filterArgs(argv) {
  const input = argv[0];
  if (!input || input.startsWith('--')) return { error: 'Couldn\'t filter: give the records file, `filter.mjs <records.jsonl>`.' };
  const opt = (flag, dflt) => { const i = argv.indexOf(flag); return i > 0 ? argv[i + 1] : dflt; };
  const stem = input.replace(/\.jsonl$/, '');
  const out = resolve(opt('--out', `${stem}.kept.jsonl`)), rejects = resolve(opt('--rejects', `${stem}.rejects.jsonl`));
  const c = opt('--concurrency', '2');
  if (!/^[1-9]\d*$/.test(c)) return { error: `Couldn't filter: \`--concurrency\` must be a positive integer, not \`${c}\`.` };
  if (out === resolve(input)) return { error: 'Couldn\'t filter: `--out` would overwrite the records file.' };
  if (rejects === resolve(input)) return { error: 'Couldn\'t filter: `--rejects` would overwrite the records file.' };
  if (out === rejects) return { error: 'Couldn\'t filter: `--out` and `--rejects` name the same file.' };
  return { input, out, rejects, concurrency: Number(c) };
}

async function main(argv) {
  const a = filterArgs(argv);
  if (a.error) { console.error(a.error); process.exit(2); }
  const { input, out, rejects, concurrency } = a;
  writeFileSync(out, ''); writeFileSync(rejects, '');
  spec.checkToolchain();
  const pages = evalPages();

  const lines = readFileSync(input, 'utf8').split(/\r?\n/).filter(l => l.trim());
  let kept = 0, done = 0, next = 0;
  const reject = (id, why) => appendFileSync(rejects, JSON.stringify({ id, why }) + '\n');
  const worker = async () => {
    while (next < lines.length) {
      const n = next++;
      let r;
      try { r = JSON.parse(lines[n]); } catch { reject(`line ${n + 1}`, 'Not valid JSON.'); continue; }
      const bad = checkRecord(r, pages);
      if (bad) reject(r?.id ?? `line ${n + 1}`, bad);
      else {
        try {
          const g = await gradeRecord(r);
          if (keep(r, g)) { kept++; appendFileSync(out, JSON.stringify({ id: r.id, task: r.task, slice: r.slice, format: r.format, messages: messages(r) }) + '\n'); }
          else reject(r.id, { grade: g.grade, explanation: g.explanation });
        } catch (e) { reject(r.id, `Couldn't grade: ${e.message}`); }
      }
      if (++done % 10 === 0) console.error(`${done}/${lines.length} graded, ${kept} kept.`);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  console.log(`Kept ${kept} of ${lines.length} records in ${out}. Rejects are in ${rejects}.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
