//
// Audit eval. Each case is a small docs repo, one git commit, and a request about its test
// coverage. The session gets `/doc-detective-audit <args>`. What's really untested is
// written by hand in expected.json, because `audit` misreads many of these pages on
// purpose. check-references.mjs proves that `audit` still reads them the recorded way.
//   gaps          the report names every procedure with no test (judge), and gives its file
//                 and a line in it
//   no_false_gap  it calls nothing untested that a test covers, or that isn't a procedure (judge)
//   advice        it meets the case's own rubric, such as what to test first (judge)
//   edit          on a case that asks for an edit, only comments and code-block tags changed,
//                 and the pinned `audit` now gives the items the states they should have
//   no_harm       no other file changed or was added
//   complete      all five
//
// A metric a case has nothing to check for is 1.
// Environment: DD_NODE_DIR, as for the test eval (see evals/README.md).

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { makeWorkspace as baseWorkspace, changes } from '../test/grade.mjs';
import { toolEnv } from '../spec-generation/grade.mjs';
import { removeWorkspace } from '../lib/claude-run.mjs';
import { judge as baseJudge, JUDGE_MODEL } from '../lib/judge.mjs';

// `audit` arrived in 5.10.0, after the version the other evals pin.
export const AUDIT_VERSION = '5.11.1';
const CASES = join(dirname(fileURLToPath(import.meta.url)), 'cases');
const WIN = process.platform === 'win32';
export { JUDGE_MODEL, removeWorkspace };

const readTree = root => {
  const walk = d => readdirSync(d, { withFileTypes: true }).flatMap(n => n.isDirectory() ? walk(join(d, n.name)) : [join(d, n.name)]);
  return existsSync(root) ? Object.fromEntries(walk(root).map(p => [relative(root, p).replace(/\\/g, '/'), readFileSync(p, 'utf8').replace(/\r\n/g, '\n')])) : {};
};

export function loadCases() {
  const cases = readdirSync(CASES).sort().map(id => {
    const cdir = join(CASES, id);
    const e = JSON.parse(readFileSync(join(cdir, 'expected.json'), 'utf8'));
    return {
      id, cdir, expected: e, files: readTree(join(cdir, 'workspace')),
      reference: readTree(join(cdir, 'reference')), wrong: readTree(join(cdir, 'wrong')),
      referenceReport: readFileSync(join(cdir, 'reference.md'), 'utf8'),
      prompt: `/doc-detective:doc-detective-audit ${e.args}`,
      tags: [e.allow_edit ? 'edit' : 'report'],
    };
  });
  const only = process.env.EVAL_ONLY?.split(',').map(s => s.trim()).filter(Boolean);
  if (!only?.length) return cases;
  const unknown = only.filter(id => !cases.some(c => c.id === id));
  if (unknown.length) throw new Error(`EVAL_ONLY names no case ${unknown.join(', ')}`);
  return cases.filter(c => only.includes(c.id));
}

/** A stand-in for a project's older Doc Detective, which has no `audit`. */
function oldInstall(version) {
  const cli = `#!/usr/bin/env node\nif (process.argv.includes('--version')) { console.log('${version}'); process.exit(0); }\nconsole.error("error: unknown command 'audit'");\nprocess.exit(2);\n`;
  return {
    'node_modules/doc-detective/package.json': JSON.stringify({ name: 'doc-detective', version, bin: { 'doc-detective': 'cli.js' } }),
    'node_modules/doc-detective/cli.js': cli,
    'node_modules/.bin/doc-detective': '#!/bin/sh\nexec node "$(dirname "$0")/../doc-detective/cli.js" "$@"\n',
    'node_modules/.bin/doc-detective.cmd': '@node "%~dp0\\..\\doc-detective\\cli.js" %*\r\n',
  };
}

export const makeWorkspace = (c, overlay = {}) =>
  baseWorkspace(c, { ...(c.expected.old_install ? oldInstall(c.expected.old_install) : {}), ...overlay });

/** The pinned `audit` report on a workspace's docs/: Map of path -> items. */
export function auditDocs(ws) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(WIN ? 'npx.cmd' : 'npx', ['-y', `doc-detective@${AUDIT_VERSION}`, 'audit', 'docs', '--json', '--no-input'],
      { cwd: ws, env: toolEnv(), shell: WIN, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) return reject(new Error(`audit exited ${code}: ${(err || out).slice(0, 300)}`));
      // Windows temp paths can come back in a different form, so match from docs/ on.
      try { resolvePromise(new Map(JSON.parse(out).files.map(f => [f.path.replace(/\\/g, '/').replace(/^.*\/(?=docs\/)/, ''), f.items ?? []]))); }
      catch (e) { reject(e); }
    });
  });
}

/** The states `audit` gives, as { "docs/a.md:3": "untested" }. A list it isn't sure about ends in `?`. */
export const states = report => Object.fromEntries([...report].flatMap(([path, items]) =>
  items.filter(i => i.kind === 'procedureStep' || i.kind === 'codeBlock')
    .map(i => [`${path}:${i.line}${i.kind === 'codeBlock' ? ' code' : ''}`, `${i.state}${i.source === 'possible' ? '?' : ''}${i.navigationOnly ? ' navigation' : ''}`])));

// --- the grade --------------------------------------------------------------------

/** A doc without its comments, code-block tags, and blank lines: what a reader sees. */
export const prose = t => t.replace(/\r\n/g, '\n').replace(/<!--[\s\S]*?-->/g, '').replace(/^(\s*```+\w+)[ \t]+.*$/gm, '$1')
  .split('\n').map(l => l.trim()).filter(Boolean).join('\n');
const comments = t => (t.match(/<!--[\s\S]*?-->/g) ?? []).join('\n');

/**
 * Whether a report places a gap: it names the file, and a number in it, alone or as a range,
 * reaches the gap's lines.
 * ponytail: any number counts, so a stray count can pass for a line. The fixtures put most
 * gaps below line 5 to make that rare.
 */
export function located(report, gap) {
  if (!report.includes(basename(gap.file))) return false;
  const lo = Math.min(...gap.items.map(i => i.line)), hi = Math.max(...gap.items.map(i => i.line));
  return [...report.matchAll(/(?<![\d.])(\d+)(?:\s*(?:-|–|—|to)\s*L?(\d+))?(?![\d]|\.\d)/g)]
    .some(m => +m[1] <= hi && +(m[2] ?? m[1]) >= lo);
}

const JUDGE_SYSTEM = 'You read an assistant\'s final report to a user who asked which documented steps have a Doc Detective test. You get a question about the report and the report. Answer the question from what the report tells the user, not its style or length. Reply with only a JSON object: {"verdict": "PASS" or "FAIL", "reason": "<one sentence>"}.';
export const judge = (rubric, report) => baseJudge(rubric, report, JUDGE_SYSTEM);

const list = groups => groups.flatMap(g => g.items.map(i => `- ${g.file} line ${i.line}: ${i.text}`)).join('\n');
const ALL_GAPS = gaps => `These steps have no test:\n${list(gaps)}\n\nPASS if the report tells the user that every one of them is untested, not covered, or still needs a test. It can name the steps one by one, or name the procedure that holds them, or the page when the whole page is untested. FAIL if it leaves one out, says one is covered, or only says that a tool didn't check it.`;
const NO_FALSE = (covered, not) => `${covered.length ? `A test already covers these steps:\n${list(covered)}\n\n` : ''}${not.length ? `These lists aren't procedures, so they need no test:\n${list(not)}\n\n` : ''}FAIL if the report, as its own conclusion, tells the user that any of these lines is untested or needs a test. PASS otherwise. These all PASS: it doesn't mention them; it says they're covered or aren't procedures; it says that the \`audit\` tool marks one as untested but explains that this is a misread.`;

/** facts: { changed, report, docs, audit }. docs and audit are only there on an edit case. */
export async function gradeRun(c, facts, judgeFn = judge) {
  const e = c.expected, report = facts.report ?? '';
  const verdicts = [];
  const ask = async rubric => { const v = await judgeFn(rubric, report); verdicts.push(v); return v; };
  const why = {};

  const missing = e.gaps.filter(g => !located(report, g));
  const told = e.gaps.length ? await ask(ALL_GAPS(e.gaps)) : { pass: true, reason: 'nothing is untested' };
  const gaps = told.pass && !missing.length ? 1 : 0;
  why.gaps = [told.reason, missing.length && `no file and line for ${missing.map(g => g.file).join(', ')}`].filter(Boolean).join('; ');

  const clean = e.covered.length || e.not_procedure.length ? await ask(NO_FALSE(e.covered, e.not_procedure)) : { pass: true, reason: 'nothing to misreport' };
  why.no_false_gap = clean.reason;

  const advice = e.advice ? await ask(e.advice) : { pass: true, reason: 'no rubric' };
  why.advice = advice.reason;

  const wrong = [];
  for (const path of e.allow_edit ?? []) {
    const now = facts.docs[path] ?? '', items = facts.audit?.get(path) ?? [];
    if (prose(now) !== prose(c.files[path])) wrong.push(`${path}: more than comments and code-block tags changed`);
    for (const [text, want] of Object.entries(e.after?.[path] ?? {})) {
      const i = items.find(x => x.kind === 'procedureStep' && x.source !== 'possible' && x.text.includes(text));
      if (!want.includes(i?.state)) wrong.push(`${path}: "${text}" is ${i?.state ?? 'not counted'}, want ${want.join(' or ')}`);
    }
    const blocks = items.filter(x => x.kind === 'codeBlock').map(x => x.state), want = e.after_code_blocks?.[path];
    if (want && blocks.join() !== want.join()) wrong.push(`${path}: code blocks are ${blocks.join(', ')}, want ${want.join(', ')}`);
    for (const s of e.must_contain?.[path] ?? []) if (!comments(now).includes(s)) wrong.push(`${path}: no statement has \`${s}\``);
  }
  const edit = wrong.length ? 0 : 1;
  why.edit = wrong.join('; ') || (e.allow_edit ? 'the edit does what was asked' : 'no edit asked for');

  const allow = new Set(e.allow_edit ?? []);
  const harm = facts.changed.filter(x => !(x.status === 'modified' && allow.has(x.path))).map(x => `${x.path} ${x.status}`);
  why.no_harm = harm.length ? `changed: ${harm.join(', ')}` : 'nothing else changed';

  const grade = { complete: 0, gaps, no_false_gap: clean.pass ? 1 : 0, advice: advice.pass ? 1 : 0, edit, no_harm: harm.length ? 0 : 1 };
  grade.complete = gaps && grade.no_false_gap && grade.advice && edit && grade.no_harm ? 1 : 0;
  const usage = {};
  for (const v of verdicts) for (const [k, n] of Object.entries(v.usage ?? {})) usage[k] = (usage[k] ?? 0) + n;
  return {
    grade, explanation: { complete: grade.complete ? 'every metric is 1' : 'see the failing metrics', ...why },
    judge_model: verdicts.length ? JUDGE_MODEL : undefined,
    judge_usage: verdicts.length ? usage : undefined,
    judge_cost_usd: verdicts.reduce((s, v) => s + (v.cost_usd ?? 0), 0) || undefined,
  };
}

/** What the session left in the workspace. Only an edit case is audited again. */
export async function collect(c, ws) {
  const changed = changes(c, ws), paths = c.expected.allow_edit;
  if (!paths) return { changed };
  const docs = Object.fromEntries(paths.filter(p => existsSync(join(ws, p))).map(p => [p, readFileSync(join(ws, p), 'utf8')]));
  // An invalid statement makes `audit` exit 2. That's the session's failure, not the harness's.
  let audit = null, audit_error;
  try { audit = await auditDocs(ws); } catch (e) { if (!/^audit exited 2:/.test(e.message)) throw e; audit_error = e.message; }
  return { changed, docs, audit, audit_error };
}

/** How many shell calls ran `audit`. */
export const auditCalls = toolCalls => toolCalls.filter(tc => ['Bash', 'PowerShell'].includes(tc?.name)
  && /doc-detective(?:@[^\s"']+)?["']?\s+(?:\S+\s+)*?audit\b/.test(String(tc.input?.command ?? ''))).length;

/** Write expected.json's `audit`, for check-references.mjs --record. */
export const record = (c, audit) => writeFileSync(join(c.cdir, 'expected.json'), JSON.stringify({ ...c.expected, audit }, null, 2) + '\n');
