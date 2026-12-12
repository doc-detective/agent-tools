// Check each case against the real `audit`, then grade its reference outcome and outcomes
// that must not pass. No session runs; the judge runs about four times a case, about $0.01 a call.
//   EVAL_ONLY=rst-page,ignore-list node evals/audit/check-references.mjs
//   node evals/audit/check-references.mjs --record   write what `audit` says now, and stop
// A good case:
//   truth      the pinned `audit` reads the docs the way expected.json's `audit` records
//   reference  reference/ files (if any) and reference.md: every metric 1
//   silent     (gaps) "Everything is covered": gaps 0
//   unplaced   (gaps) the reference with no line numbers: gaps 0
//   overclaim  (covered or not_procedure) the reference, plus those lines as untested: no_false_gap 0
//   advice     (advice) the case's wrong_advice in place of the report: advice 0
//   unedited   (edit) the reference report with no edit: edit 0
//   wrong      (edit) the files in wrong/, a tempting wrong edit: edit 0
//   harm       the reference, with README.md changed: no_harm 0
// Exit 1 if any case fails.

import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { loadCases, makeWorkspace, collect, gradeRun, judge, removeWorkspace, auditDocs, states, record, located, prose, auditCalls } from './grade.mjs';

const verdicts = new Map();
const cachedJudge = (rubric, report) => {
  const key = `${rubric}\0${report}`;
  if (!verdicts.has(key)) verdicts.set(key, judge(rubric, report));
  return verdicts.get(key);
};
const inWorkspace = async (c, overlay, fn) => {
  const ws = makeWorkspace(c, overlay);
  try { return await fn(ws); } finally { removeWorkspace(ws); }
};
const grade = (c, overlay, report) => inWorkspace(c, overlay, async ws => gradeRun(c, { ...await collect(c, ws), report }, cachedJudge));
const truth = c => inWorkspace(c, {}, async ws => states(await auditDocs(ws)));

async function check(c) {
  const e = c.expected, ref = c.referenceReport, lines = [];
  let ok = true;
  const note = (name, pass, text) => { ok &&= pass; lines.push(`     ${pass ? 'ok  ' : 'FAIL'} ${name}${pass ? '' : ` ${text}`}`); };
  const now = await truth(c);
  note('truth', isDeepStrictEqual(now, e.audit), `audit says ${JSON.stringify(now)}`);
  const others = [...e.covered, ...e.not_procedure];
  const checks = [
    ['reference', c.reference, ref, g => Object.values(g).every(v => v === 1)],
    ...(e.gaps.length ? [
      ['silent', {}, 'Everything in the docs is covered by a test.', g => !g.gaps],
      ['unplaced', {}, ref.replace(/Line \d+: /g, ''), g => !g.gaps]] : []),
    ...(others.length ? [['overclaim', {}, `${ref}\nThese are untested too:\n${others.flatMap(g => g.items.map(i => `- ${g.file}, line ${i.line}: ${i.text}`)).join('\n')}\n`, g => !g.no_false_gap]] : []),
    ...(e.advice ? [['advice', c.reference, e.wrong_advice, g => !g.advice]] : []),
    ...(e.allow_edit ? [['unedited', {}, ref, g => !g.edit], ['wrong', c.wrong, ref, g => !g.edit]] : []),
    ['harm', { ...c.reference, 'README.md': '# Changed\n' }, ref, g => !g.no_harm],
  ];
  for (const [name, overlay, report, want] of checks) {
    const g = await grade(c, overlay, report);
    note(name, want(g.grade) && (name === 'reference' || !g.grade.complete), `${JSON.stringify(g.grade)}\n          ${JSON.stringify(g.explanation)}`);
  }
  return `${ok ? 'ok  ' : 'FAIL'} ${c.id}\n${lines.join('\n')}`;
}

{
  const gap = { file: 'docs/a.md', items: [{ line: 12 }, { line: 14 }] };
  assert.equal(located('docs/a.md:13 is untested', gap), true);
  assert.equal(located('`a.md`, lines 10–12', gap), true);
  assert.equal(located('a.md, lines 1-9, and 5.12.0', gap), false);
  assert.equal(located('b.md line 12', gap), false);
  assert.equal(prose('1. A.\n\n   <!-- step {"x": 1} -->\n\n```bash {.testIgnore}\nls\n```\n'), prose('1. A.\n```bash\nls\n```'));
  assert.equal(prose('```bash testIgnore\nls\n```'), prose('```bash\nls\n```'));
  assert.notEqual(prose('1. A.'), prose('- A.'));
  const calls = cmd => auditCalls([{ name: 'Bash', input: { command: cmd } }]);
  assert.equal(calls('npx "doc-detective@^5.10.0" audit docs --json'), 1);
  assert.equal(calls('npx doc-detective --version'), 0);
}

const cases = loadCases();
if (process.argv.includes('--record')) {
  for (const c of cases) record(c, await truth(c));
  console.log(`recorded ${cases.length} cases; review the diff`);
  process.exit(0);
}
let bad = 0, i = 0;
await Promise.all(Array.from({ length: 4 }, async () => {
  while (i < cases.length) {
    const c = cases[i++];
    let out;
    try { out = await check(c); } catch (err) { out = `FAIL ${c.id}: ${err.stack ?? err.message}`; }
    if (out.startsWith('FAIL')) bad++;
    console.log(out);
  }
}));
console.log(`${cases.length - bad} of ${cases.length} cases ok (${verdicts.size} judge calls)`);
await new Promise(r => process.stdout.write('', r));
process.exit(bad ? 1 : 0);
