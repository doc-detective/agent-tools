// Check each case for free, with no model calls:
// - reference.spec.json passes and covers every expected step,
// - its first step alone, or no steps for a one-step reference, doesn't cover them all,
// - it holds no value from must_not_contain.
//   DD_BIN=<doc-detective checkout>/bin/doc-detective.js EVAL_ONLY=01-kitten-sign-in node evals/inspect/check-references.mjs
// DD_BIN is a Doc Detective build with `inspect`. The test servers (ports 8092 and 8093) must be up.
// Exit 1 if any case fails.

import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { coverage, failedSteps, stepsOf } from '../spec-generation/grade.mjs';

const EVAL_DIR = dirname(fileURLToPath(import.meta.url));
const OUT = join(EVAL_DIR, '..', '..', '.tmp', 'inspect-references');
const only = process.env.EVAL_ONLY?.split(',');
if (!process.env.DD_BIN) { console.error('Set DD_BIN to a Doc Detective build\'s bin/doc-detective.js.'); process.exit(2); }

let bad = 0;
for (const id of readdirSync(join(EVAL_DIR, 'cases')).filter(id => !only || only.includes(id))) {
  const dir = join(EVAL_DIR, 'cases', id);
  const expected = JSON.parse(readFileSync(join(dir, 'expected.json'), 'utf8'));
  const text = readFileSync(join(dir, 'reference.spec.json'), 'utf8');
  const steps = stepsOf(JSON.parse(text));
  const out = join(OUT, id);
  mkdirSync(out, { recursive: true });
  const run = spawnSync(process.execPath, [process.env.DD_BIN, '-i', join(dir, 'reference.spec.json'),
    '-c', join(EVAL_DIR, 'doc-detective.config.json'), '-o', join(out, 'results.json'), '--output-dir', out,
    '--no-auto-update', '--no-telemetry', '--no-hints', '--no-input'],
    { cwd: out, env: { ...process.env, ...expected.env }, encoding: 'utf8', timeout: 300_000 });
  let results = null;
  try { results = JSON.parse(readFileSync(join(out, 'results.json'), 'utf8')); } catch {}
  const s = results?.summary?.steps;
  const passes = run.status === 0 && s && s.fail === 0 && s.pass > 0;
  const full = coverage(expected.steps, steps);
  // A one-step reference is its own first step, so its null spec is empty.
  const nul = coverage(expected.steps, steps.length > 1 ? steps.slice(0, 1) : []);
  const leaks = (expected.must_not_contain ?? []).filter(v => text.includes(v));
  const ok = passes && full.score === 1 && nul.score < 1 && !leaks.length;
  if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${id}  passes=${passes ? 1 : 0} steps=${JSON.stringify(s ?? null)} coverage=${full.score} null=${nul.score.toFixed(2)} leaks=${leaks.length}`);
  if (!passes) console.log(`     exit ${run.status}; ${failedSteps(results).join(' | ') || run.stderr?.slice(-500)}`);
  if (full.misses.length) console.log(`     missing: ${full.misses.join('; ')}`);
}
process.exit(bad ? 1 : 0);
