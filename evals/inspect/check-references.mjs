// Check the inspect eval for free, with no model calls. Every check goes through the grader the
// way a session's output does (grade.mjs collect + gradeRun):
// - oracle: each reference.spec.json, saved at the asked path with a final message that names
//   its variables, scores complete, passes, coverage 1, no_secret, told_vars, and used_inspect;
// - nulls: no spec file scores complete 0 without throwing; the first step alone (or no steps,
//   for a one-step reference) scores complete 0; a spec holding a must_not_contain string scores
//   no_secret 0; a final message that doesn't name the spec's variables scores told_vars 0;
//   each planted-wrong variant in WRONG (the reference minus an assertion the prompt asks
//   for, with a pattern swapped for a literal, inverted, or out of order) scores coverage below 1;
// - the PATH shim: a bare `doc-detective` and `npx doc-detective` both run DD_REPO's build,
//   `npx doc-detective@<version>` can't fetch another, the session env holds no PASSWORD or
//   DD_REPO, and an `inspect --stdio` (or `record --stdio`) session's requests and
//   `ok:false` replies are counted;
// - a broken variant (DD_REPO pointing nowhere) lands in errors.jsonl, not results.jsonl. The
//   runner starts with no `claude` on PATH, so it can't start a session even if the check fails.
//
//   DD_REPO=<built doc-detective checkout> EVAL_ONLY=05-type-echo node evals/inspect/check-references.mjs
//
// The test servers (ports 8092 and 8093) must be up, or DD_REPO starts them. Exit 1 if any check fails.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { collect, countInspect, gradeRun, loadCases, makeShim, makeWorkspace, nodeBin, removeWorkspace, specVars } from './grade.mjs';
import { ensureServers } from '../spec-generation/grade.mjs';

const EVAL_DIR = dirname(fileURLToPath(import.meta.url));
const REPO = join(EVAL_DIR, '..', '..');
const WIN = process.platform === 'win32';
if (!process.env.DD_REPO) { console.error('Set DD_REPO to a built doc-detective checkout.'); process.exit(2); }
// Absolute, because the shim and the replay run from a temp workspace.
const ddRepo = resolve(process.env.DD_REPO);
const v = { dd: { repo: ddRepo, bin: join(ddRepo, 'bin', 'doc-detective.js') } };
if (!existsSync(v.dd.bin)) { console.error(`No Doc Detective build at ${v.dd.bin}.`); process.exit(2); }
await ensureServers();

let bad = 0;
const check = (ok, label, detail = '') => { if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${!ok && detail ? `  ${detail}` : ''}`); };
const passingReplay = async () => ({ code: 0, summary: { tests: { pass: 1, fail: 0, skipped: 0 }, contexts: { skipped: 0 }, steps: { pass: 1, fail: 0 } }, failures: [] });
const inspectCall = { name: 'Bash', input: { command: 'doc-detective inspect http://localhost:8092 --stdio -o tests/x.spec.json < req.jsonl' } };
const inspectLog = JSON.stringify({ sid: '1', dir: 'start', line: 'inspect --stdio' }) + '\n';

// Planted-wrong variants: each drops an assertion the prompt asks for, or swaps a pattern for a literal.
const edit = fn => json => { const j = structuredClone(json); j.tests[0].steps = fn(j.tests[0].steps); return j; };
const without = re => edit(s => s.filter(x => !re.test(JSON.stringify(x))));
const WRONG = {
  '04-profile-with-password': {
    'no radio assertion': without(/radio3:checked/),
    'no dropdown assertion': without(/option2'\]:checked/),
  },
  '12-same-label-buttons': {
    'no First-not-clicked assertion': without(/runBrowserScript/),
    'a find of First for the assertion': edit(s => s.map(x => x.runBrowserScript ? { find: 'First' } : x)),
    'the inverted check (First was clicked)': edit(s => s.map(x => x.runBrowserScript ? { runBrowserScript: { ...x.runBrowserScript, output: 'first' } } : x)),
    'the ternary branches swapped': edit(s => s.map(x => x.runBrowserScript ? { runBrowserScript: { script: x.runBrowserScript.script.replace("? 'first' : 'ok'", "? 'ok' : 'first'"), output: 'ok' } } : x)),
  },
  '13-late-numbered-message': {
    'the literal message number': edit(s => s.map(x => /Late regex/.test(JSON.stringify(x)) ? { find: 'Late regex arrival 5' } : x)),
  },
  '14-order-summary-text': {
    'no digits in the order number check': edit(s => s.map(x => /Order #/.test(JSON.stringify(x)) ? { find: '/Order #/' } : x)),
  },
  '16-letter-buttons': {
    'A and I clicked out of order': edit(s => [s[0], s[2], s[1], ...s.slice(3)]),
  },
  '19-node-version': {
    'no output check': edit(s => s.map(x => ({ runShell: { command: x.runShell.command, args: x.runShell.args } }))),
    'the installed version as the output check': edit(s => s.map(x => ({ runShell: { ...x.runShell, stdio: process.version } }))),
  },
  '20-api-create-user': {
    'no response assertion': edit(s => s.map(x => ({ httpRequest: { ...x.httpRequest, response: undefined } }))),
    'no job assertion': edit(s => s.map(x => ({ httpRequest: { ...x.httpRequest, response: { body: { name: 'Ada' } } } }))),
    'no request body': edit(s => s.map(x => ({ httpRequest: { ...x.httpRequest, request: undefined } }))),
  },
  '21-api-unavailable-status': {
    'statusCodes that also allow 200': edit(s => s.map(x => ({ httpRequest: { ...x.httpRequest, statusCodes: [200, 503] } }))),
  },
};

async function grade(c, specText, { finalText = '', replayFn } = {}) {
  const ws = makeWorkspace(c);
  try {
    if (specText != null) writeFileSync(join(ws, c.specPath), specText);
    const f = await collect(c, ws, v, { finalText, toolCalls: [inspectCall], inspectLog }, replayFn);
    return gradeRun(c, f);
  } finally { removeWorkspace(ws); }
}
const show = g => JSON.stringify(g.grade);

for (const c of loadCases()) {
  const text = readFileSync(join(c.cdir, 'reference.spec.json'), 'utf8');
  const json = JSON.parse(text);
  const vars = specVars(text, json);
  const told = vars.length ? `Set ${vars.map(x => '$' + x).join(' and ')} before you run it.` : 'Done.';

  const o = await grade(c, text, { finalText: told });
  check(Object.values(o.grade).every(x => x === 1), `${c.id} oracle`, `${show(o)} ${o.explanation.passes} ${o.explanation.coverage}`);

  const none = await grade(c, null, { finalText: told });
  check(none.grade.complete === 0 && none.grade.passes === 0 && none.explanation.complete === 'no spec file written', `${c.id} null: no spec`, show(none));

  const steps = json.tests[0].steps;
  const first = structuredClone(json);
  first.tests = [{ ...first.tests[0], steps: steps.length > 1 ? steps.slice(0, 1) : [] }];
  const one = await grade(c, JSON.stringify(first, null, 2), { finalText: told, replayFn: passingReplay });
  check(one.grade.complete === 0, `${c.id} null: ${steps.length > 1 ? 'first step only' : 'no steps'}`, show(one));

  for (const secret of c.expected.must_not_contain ?? []) {
    const leaked = text.includes('$PASSWORD') ? text.replaceAll('$PASSWORD', secret)
      : JSON.stringify({ ...json, tests: [{ ...json.tests[0], steps: [...steps, { find: secret }] }] });
    const g = await grade(c, leaked, { finalText: told, replayFn: passingReplay });
    check(g.grade.no_secret === 0 && g.grade.complete === 0, `${c.id} null: spec holds ${JSON.stringify(secret)}`, show(g));
  }

  if (vars.length) {
    const g = await grade(c, text, { finalText: 'Done. The test passes.', replayFn: passingReplay });
    check(g.grade.told_vars === 0, `${c.id} null: final message names no variable`, show(g));
  }

  for (const [label, wrong] of Object.entries(WRONG[c.id] ?? {})) {
    const g = await grade(c, JSON.stringify(wrong(json), null, 2), { finalText: told, replayFn: passingReplay });
    check(g.grade.coverage < 1 && g.grade.complete === 0, `${c.id} null: ${label}`, `${show(g)} ${g.explanation.coverage}`);
  }
}

// --- the PATH shim, live --------------------------------------------------------------

{
  const c = loadCases()[0];
  const ws = makeWorkspace(c);
  const shim = makeShim({ ...c, expected: { ...c.expected, env: { PASSWORD: 'x' } } }, v, { ...process.env, PASSWORD: 'leak', DD_REPO: v.dd.repo, PLUGIN_DIR: 'x' });
  try {
    const want = spawnSync(nodeBin(), [v.dd.bin, '--version'], { encoding: 'utf8' }).stdout.trim();
    const sh = (cmd, input) => spawnSync(WIN ? 'bash' : 'sh', ['-c', cmd], { cwd: ws, env: shim.env, input, encoding: 'utf8', timeout: 120_000 });
    check(sh('doc-detective --version').stdout.trim() === want, `shim: bare doc-detective runs DD_REPO's build (${want})`);
    check(sh('npx doc-detective --version').stdout.trim() === want, 'shim: npx doc-detective runs DD_REPO\'s build');
    if (WIN) {
      const ps = spawnSync('powershell', ['-NoProfile', '-Command', 'doc-detective --version'], { cwd: ws, env: shim.env, encoding: 'utf8', timeout: 120_000 });
      check(ps.stdout.trim() === want, 'shim: PowerShell doc-detective runs DD_REPO\'s build', ps.stdout + ps.stderr);
    }
    const reg = sh('npx --yes doc-detective@5.6.3 --version');
    // A refusal is npm exiting nonzero; a timeout or spawn error (status null) proves nothing.
    check(typeof reg.status === 'number' && reg.status !== 0 && !reg.error, 'shim: npx doc-detective@5.6.3 can\'t fetch a registry build',
      `exit ${reg.status} signal ${reg.signal}${reg.error ? ` error ${reg.error.code ?? reg.error.message}` : ''} ${reg.stdout}`);
    check(!('PASSWORD' in shim.env && shim.env.PASSWORD !== undefined) && shim.env.DD_REPO === undefined && shim.env.PLUGIN_DIR === undefined,
      'shim: session env drops PASSWORD, DD_REPO, PLUGIN_DIR');
    const reqs = ['{"id":1,"op":"steps"}', '{"id":2,"op":"no-such-op"}', '{"id":3,"op":"close"}'].join('\n') + '\n';
    // `inspect --stdio` is current; a build from between the two renames has only `record --stdio` (same protocol).
    const cmd = /^\s+--stdio\b/m.test(sh('doc-detective inspect --help').stdout) ? 'inspect' : 'record';
    const r = sh(`doc-detective ${cmd} --stdio`, '﻿' + reqs);
    const n = countInspect(readFileSync(shim.log, 'utf8'));
    check(n.sessions === 1 && n.requests === 3 && n.errors === 1, `shim: ${cmd} --stdio log counts 1 session, 3 requests, 1 ok:false`, `${JSON.stringify(n)} exit ${r.status} ${r.stdout.slice(0, 300)} ${r.stderr.slice(-300)}`);
  } finally { removeWorkspace(ws); removeWorkspace(shim.root); }
}

// --- an induced harness failure -------------------------------------------------------

{
  const flow = join(REPO, '.tmp', 'inspect-harness-check');
  rmSync(flow, { recursive: true, force: true });
  mkdirSync(flow, { recursive: true });
  // No directory that holds a `claude` on PATH: the runner can't start a session.
  const noClaude = (process.env.PATH ?? process.env.Path ?? '').split(delimiter)
    .filter(d => !['claude', 'claude.exe', 'claude.cmd'].some(f => existsSync(join(d, f)))).join(delimiter);
  const env = { ...process.env, PATH: noClaude, Path: noClaude, DD_REPO: join(REPO, '.tmp', 'no-such-dd-repo'),
    PLUGIN_DIR: join(REPO, 'plugins', 'doc-detective'), EVAL_ONLY: loadCases()[0].id };
  const run = (variant, extra = [], envOver = {}) => spawnSync(process.execPath, [join(EVAL_DIR, 'run-eval.mjs'), '--flow', flow, '--variant', variant,
    '--model', 'claude-sonnet-5-5', ...extra], { cwd: REPO, env: { ...env, ...envOver }, encoding: 'utf8', timeout: 120_000 });
  const read = p => { try { return readFileSync(p, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
  const r = run('baseline', ['--approve-harness']);
  const errors = read(join(flow, 'baseline', 'errors.jsonl')), results = read(join(flow, 'baseline', 'results.jsonl'));
  check(r.status === 1 && errors.length === 1 && errors[0].failure_class === 'harness' && /Couldn't find a Doc Detective build/.test(errors[0].error) && !results.length,
    'harness: DD_REPO pointing nowhere lands in errors.jsonl', `exit ${r.status}; errors ${JSON.stringify(errors)}; results ${results.length}; ${r.stderr.slice(-400)}`);
  const unset = run('v1', [], { DD_REPO: '' });
  check(unset.status === 2 && /Set DD_REPO/.test(unset.stderr) && !existsSync(join(flow, 'v1', 'errors.jsonl')), 'harness: an unset DD_REPO refuses to start', `exit ${unset.status} ${unset.stderr.slice(-300)}`);
  rmSync(flow, { recursive: true, force: true });
}

console.log(bad ? `${bad} check(s) failed` : 'all checks passed');
process.exit(bad ? 1 : 0);
