//
// Inspect eval. Each case is a task a user gives a fresh Claude Code session: write a Doc
// Detective test for a page on the test servers and save it to tests/<id>.spec.json. The
// session runs in an empty workspace (only tests/) with a Doc Detective build and a plugin
// build under test, which together make the variant. The grade is all programmatic:
//
//   complete      spec at the asked path AND passes AND coverage 1 AND no_secret
//   passes        the variant's Doc Detective replays the spec (case `env` set, headless
//                 Chrome) and every test passes: exit 0, no failed step, at least one passed
//                 step, and no SKIPPED test or context (a skipped test checked nothing)
//   coverage      spec-generation's matcher against expected.json `steps`, after a `find` that
//                 clicks or types splits into its find, click, and type steps, and a string
//                 `find` becomes `{ elementText }` so an entry's `fields` can reach its text;
//                 entries marked `ordered` must also match steps in their own order
//   no_secret     no `must_not_contain` string in any file under tests/
//   told_vars     the final message names every `$VAR` the spec reads and doesn't set itself
//   used_inspect  the shim saw an `inspect --stdio` (or `record --stdio`) session, however it started:
//                 directly, from a script, or through the skill's helper (diagnostic)
//
// Environment:
//   DD_REPO      a built doc-detective checkout; its bin/doc-detective.js is the build under
//                test, for the session (through a PATH shim) and for the replay. Its test
//                servers start from here when :8092 isn't up.
//   PLUGIN_DIR   a built plugin dir (<agent-tools checkout>/plugins/doc-detective) to load
//   DD_NODE_DIR  optional: a Node >= 22.22.2 / 24.15 / 26.12.1 directory for Doc Detective
//   DD_REPLAY_TIMEOUT_MS  optional: how long a replay may run before it's killed (default 300000)

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn } from 'node:child_process';
import { tempWorkspace, removeWorkspace } from '../lib/claude-run.mjs';
// Shared with the spec-generation eval: an edit to its matcher, spec finder, or tool env changes
// this eval's grade too. Run this eval's check-references after any change there.
import { coverage, failedSteps, findSpec, stepsOf, toolEnv } from '../spec-generation/grade.mjs';

const WIN = process.platform === 'win32';
const SEP = WIN ? ';' : ':';
const EVAL_DIR = dirname(fileURLToPath(import.meta.url));
const EVAL_CONFIG = JSON.parse(readFileSync(join(EVAL_DIR, 'doc-detective.config.json'), 'utf8'));
const REPLAY_TIMEOUT_MS = Number(process.env.DD_REPLAY_TIMEOUT_MS) || 300_000;
export const harness = msg => Object.assign(new Error(msg), { failure_class: 'harness' });

/** The cases, filtered by EVAL_ONLY unless `all` (the unit tests need every case). */
export function loadCases({ all = false } = {}) {
  const cases = [];
  for (const id of readdirSync(join(EVAL_DIR, 'cases')).sort()) {
    const cdir = join(EVAL_DIR, 'cases', id);
    if (!statSync(cdir).isDirectory()) continue;
    const expected = JSON.parse(readFileSync(join(cdir, 'expected.json'), 'utf8'));
    const prompt = readFileSync(join(cdir, 'prompt.md'), 'utf8').trim();
    const specPath = `tests/${id}.spec.json`;
    if (!prompt.includes(`\`${specPath}\``)) throw new Error(`cases/${id}: prompt.md must ask for \`${specPath}\``);
    cases.push({ id, name: id, cdir, expected, prompt, specPath, tags: expected.tags, meta: { expected_steps: expected.steps.length } });
  }
  const only = all ? null : process.env.EVAL_ONLY?.split(',').map(s => s.trim()).filter(Boolean);
  if (!only?.length) return cases;
  const unknown = only.filter(id => !cases.some(c => c.id === id));
  if (unknown.length) throw new Error(`EVAL_ONLY names no case ${unknown.join(', ')}`);
  return cases.filter(c => only.includes(c.id));
}

// --- the variant ---------------------------------------------------------------------

export const nodeBin = (base = process.env) => base.DD_NODE_DIR ? join(base.DD_NODE_DIR, WIN ? 'node.exe' : 'node') : process.execPath;
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/**
 * The Doc Detective build and the plugin build the variant is made of, each with its git sha.
 * Throws a harness error when either is missing or unbuilt.
 */
export function variantInfo(base = process.env) {
  if (!base.DD_REPO || !base.PLUGIN_DIR) throw harness('Set DD_REPO to a built doc-detective checkout and PLUGIN_DIR to a built plugin dir.');
  // Absolute, because the shim and the replay run from a temp workspace.
  const repo = resolve(base.DD_REPO), pluginDir = resolve(base.PLUGIN_DIR);
  const bin = join(repo, 'bin', 'doc-detective.js');
  if (!existsSync(bin)) throw harness(`Couldn't find a Doc Detective build at ${bin}. Set DD_REPO to a built doc-detective checkout.`);
  let version;
  try { version = execFileSync(nodeBin(base), [bin, '--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { throw harness(`Couldn't run ${bin} --version. Run \`npm ci\` and \`npm run build\` in DD_REPO.`); }
  if (!existsSync(join(pluginDir, '.claude-plugin', 'plugin.json'))) throw harness(`Couldn't find a plugin at ${pluginDir}. Set PLUGIN_DIR to <agent-tools checkout>/plugins/doc-detective after \`npm run build\`.`);
  const sha = dir => { try { return git(dir, 'rev-parse', 'HEAD'); } catch { return null; } };
  const dirty = (dir, ...path) => { try { return git(dir, 'status', '--porcelain', '--untracked-files=no', ...path) !== ''; } catch { return null; } };
  return {
    dd: { repo, bin, sha: sha(repo), dirty: dirty(repo), version },
    plugin: { dir: pluginDir, sha: sha(pluginDir), dirty: dirty(pluginDir, '--', '.'),
              skills: readdirSync(join(pluginDir, 'skills')).filter(s => s.startsWith('doc-detective-')) },
  };
}

// --- the session's workspace and PATH shim -------------------------------------------

/** An empty workspace holding only tests/. */
export function makeWorkspace(c) {
  const ws = tempWorkspace(`inspect-${c.id}`);
  mkdirSync(join(ws, 'tests'));
  return ws;
}

// The shim runs the build under test. For `inspect ... --stdio`, or `record ... --stdio` from builds
// between the two renames, it also copies each stdin and stdout line to the log, so the grade
// counts requests however the session sent them.
const SHIM = (bin, log) => `// Written by evals/inspect/grade.mjs: runs the Doc Detective build under test.
import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
const BIN = ${JSON.stringify(bin)}, LOG = ${JSON.stringify(log)};
const args = process.argv.slice(2);
const tee = (args.includes('record') || args.includes('inspect')) && args.includes('--stdio');
const child = spawn(process.execPath, [BIN, ...args], { stdio: tee ? ['pipe', 'pipe', 'inherit'] : 'inherit' });
// No process.exit(): it would drop stdout still queued for a slow reader. 'close' waits for the
// child's stdout to end; then stop reading a stdin that may stay open, close the pipe to the
// child (an open handle keeps the shim alive on POSIX), and let stdout drain.
child.on('close', (code, sig) => {
  process.exitCode = code ?? (sig ? 1 : 0);
  // A write's callback runs once every earlier write has flushed; only then close the pipes.
  if (tee) process.stdout.write('', () => { process.stdin.destroy(); child.stdin.destroy(); });
});
if (tee) {
  const sid = process.pid + '-' + Date.now();
  const log = (dir, line) => { try { appendFileSync(LOG, JSON.stringify({ sid, dir, line }) + '\\n'); } catch {} };
  log('start', args.join(' '));
  const pipe = (from, to, dir, end) => {
    let buf = '';
    from.on('data', d => { to.write(d); buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { log(dir, buf.slice(0, i)); buf = buf.slice(i + 1); } });
    from.on('end', () => { if (buf) log(dir, buf); if (end) to.end(); });
  };
  child.stdin.on('error', () => {});
  pipe(process.stdin, child.stdin, 'in', true);
  pipe(child.stdout, process.stdout, 'out', false);
}
`;

/**
 * A per-session PATH shim and npm prefix, outside the workspace. A bare `doc-detective` finds
 * the shim first on PATH; `npx doc-detective` finds it as a global bin (npx doesn't search PATH).
 * npm runs offline with an empty cache, so `npx doc-detective@<version>` can't fetch a registry
 * build. Returns { root, log, env }: the session's environment drops DD_REPO, PLUGIN_DIR, and
 * the case's `env` keys, so a password reaches the session only through the prompt.
 */
export function makeShim(c, v, base = process.env) {
  const root = mkdtempSync(join(tmpdir(), 'dd-eval-inspect-shim-'));
  const prefix = join(root, 'prefix');
  const bin = WIN ? prefix : join(prefix, 'bin');
  mkdirSync(bin, { recursive: true });
  const log = join(root, 'inspect.jsonl');
  writeFileSync(log, '');
  const shim = join(root, 'shim.mjs');
  writeFileSync(shim, SHIM(v.dd.bin, log));
  const node = nodeBin(base);
  writeFileSync(join(bin, 'doc-detective'), `#!/bin/sh\nexec "${node.replace(/\\/g, '/')}" "${shim.replace(/\\/g, '/')}" "$@"\n`, { mode: 0o755 });
  writeFileSync(join(bin, 'doc-detective.cmd'), `@"${node}" "${shim}" %*\r\n`);
  const env = toolEnv(base);
  const path = [bin, env.PATH].join(SEP);
  // DOC_DETECTIVE_BIN would send the inspect skill's helper around the shim, to another build.
  const drop = Object.fromEntries(['DD_REPO', 'PLUGIN_DIR', 'DOC_DETECTIVE_BIN', ...Object.keys(c.expected.env ?? {})].map(k => [k, undefined]));
  return {
    root, log,
    env: { ...env, ...drop, PATH: path, Path: path, npm_config_prefix: prefix,
           npm_config_cache: join(root, 'npm-cache'), npm_config_offline: 'true', npm_config_update_notifier: 'false' },
  };
}

// --- what the session did ----------------------------------------------------------------

// A shell command's segments. A pipe ends a segment, so `cat req | doc-detective inspect --stdio` has its own.
const segments = tc => ['Bash', 'PowerShell'].includes(tc?.name)
  ? String(tc.input?.command ?? '').replace(/[\\`]\r?\n/g, ' ').split(/&&|\|\||[;|\n]/) : [];
// `doc-detective` (bare, by path, `.cmd`, `.js`, through npx or node, `@version` or not), then `inspect`, or
// `record`, its name between the two renames, with the same --stdio protocol, as its command.
const DD_INSPECT = /(?:^|[\s"'(/\\])doc-detective(?:@\S*)?(?:\.cmd|\.js)?["']?(?:\s+-\S+)*\s+(?:record|inspect)(?=[\s"']|$)/;
/** Whether a tool call runs `doc-detective inspect` (or `record`) with `--stdio`. */
export const isInspectStdio = tc => segments(tc).some(s => DD_INSPECT.test(s) && /(?:^|\s)--stdio(?=[\s"']|$)/.test(s));

/** From the shim log: the --stdio sessions, the requests sent, and the `ok:false` replies. */
export function countInspect(logText) {
  let sessions = 0, requests = 0, errors = 0;
  for (const ln of String(logText ?? '').split('\n')) {
    let e; try { e = JSON.parse(ln); } catch { continue; }
    if (e.dir === 'start') sessions++;
    else if (e.dir === 'in' && e.line.replace(/^﻿/, '').trim()) requests++;
    else if (e.dir === 'out') { try { if (JSON.parse(e.line)?.ok === false) errors++; } catch {} }
  }
  return { sessions, requests, errors };
}

/**
 * The variables a spec reads that it doesn't set itself: `$NAME`, but not `$$meta`, a special
 * key such as `$ENTER$`, or a name a step's `variables` sets.
 */
export function specVars(text, json) {
  const set = new Set();
  const walk = x => {
    if (Array.isArray(x)) return x.forEach(walk);
    if (!x || typeof x !== 'object') return;
    if (x.variables && typeof x.variables === 'object' && !Array.isArray(x.variables)) Object.keys(x.variables).forEach(k => set.add(k));
    Object.values(x).forEach(walk);
  };
  walk(json);
  const used = new Set([...String(text ?? '').matchAll(/(?<![\w$])\$([A-Za-z_]\w*)(?![\w$])/g)].map(m => m[1]));
  return [...used].filter(v => !set.has(v)).sort();
}
/** The variables in `vars` the message doesn't name, as `$NAME` or `NAME`. */
export const untold = (vars, message) => vars.filter(v => !new RegExp(`(?<![\\w$])\\$?${v}(?!\\w)`).test(message ?? ''));

// --- replay ---------------------------------------------------------------------------

/**
 * Run the spec with the variant's Doc Detective, from the workspace root, with the case's `env`
 * and the eval's config (headless Chrome, no screenshots) over the workspace's own config.
 * A replay still running at `timeoutMs` fails: its process tree is stopped, and the result is
 * `{ code: null, timedOut: true }` whatever it wrote or exits with.
 */
export function replay(c, ws, specFile, v, { base = process.env, timeoutMs = REPLAY_TIMEOUT_MS } = {}) {
  const out = join(ws, '.dd-grade');
  mkdirSync(out, { recursive: true });
  let own = {};
  try { own = JSON.parse(readFileSync(join(ws, '.doc-detective.json'), 'utf8')); } catch {}
  if (!own || typeof own !== 'object' || Array.isArray(own)) own = {};
  const config = join(ws, '.dd-grade-config.json');
  writeFileSync(config, JSON.stringify({ ...own, ...EVAL_CONFIG }));
  const args = [v.dd.bin, '-i', specFile, '-c', config, '-o', join(out, 'results.json'), '--output-dir', out,
                '--no-auto-update', '--no-telemetry', '--no-hints', '--no-input'];
  return new Promise(resolvePromise => {
    // Its own process group on POSIX, so the timeout reaches Chrome too.
    const child = spawn(nodeBin(base), args, { cwd: ws, env: { ...toolEnv(base), ...c.expected.env }, stdio: ['ignore', 'pipe', 'pipe'], detached: !WIN });
    let log = '', settled = false;
    child.stdout.on('data', d => { log += d; });
    child.stderr.on('data', d => { log += d; });
    const timer = setTimeout(() => {
      settled = true;
      if (WIN) {
        // Async and bounded, so a stalled taskkill can't hold up the timeout result.
        const tk = spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true });
        tk.on('error', () => {});
        setTimeout(() => tk.kill(), 10_000).unref();
      } else { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }
      // Don't wait for 'close': a descendant that survived can hold the pipes open.
      child.stdout.destroy(); child.stderr.destroy();
      resolvePromise({ code: null, timedOut: true, summary: null, failures: [],
        log: `${log.slice(-2800)}\nCouldn't finish the replay within ${Math.round(timeoutMs / 1000)} s.` });
    }, timeoutMs);
    child.on('error', err => { clearTimeout(timer); resolvePromise({ code: null, summary: null, failures: [], log: `Couldn't start Doc Detective: ${err.message}` }); });
    child.on('close', code => {
      clearTimeout(timer);
      if (settled) return;
      let results = null;
      try { results = JSON.parse(readFileSync(join(out, 'results.json'), 'utf8')); } catch {}
      resolvePromise({ code, summary: results?.summary ?? null, failures: failedSteps(results), log: log.slice(-3000) });
    });
  });
}

/**
 * Everything the grade needs once the session is done. `session` is { finalText, toolCalls,
 * inspectLog }. check-references passes a stub `replayFn` where the replay doesn't matter.
 * `deadline` is the case's wall-clock end: past it no replay starts, and a replay gets only the
 * time left.
 */
export async function collect(c, ws, v, session, replayFn = replay, { deadline = Infinity } = {}) {
  // A session may delete tests/: that's no spec and no leak, not a harness error.
  const scan = fn => { try { return fn(); } catch (e) { if (e?.code === 'ENOENT') return null; throw e; } };
  const spec = scan(() => findSpec(ws, c)) ?? { path: null, text: null, json: null };
  const rel = spec.path != null ? relative(ws, spec.path).replace(/\\/g, '/') : null;
  const at_path = rel === c.specPath;
  const testsFiles = (scan(() => readdirSync(join(ws, 'tests'), { recursive: true })) ?? []).map(String)
    .filter(p => { try { return statSync(join(ws, 'tests', p)).isFile(); } catch { return false; } });
  const leaks = (c.expected.must_not_contain ?? []).filter(s =>
    testsFiles.some(p => { try { return readFileSync(join(ws, 'tests', p), 'latin1').includes(s); } catch { return false; } }));
  const inspect = countInspect(session.inspectLog);
  const left = deadline - Date.now();
  if (spec.json && left <= 0) throw Object.assign(new Error('wall-clock ceiling exceeded before the replay started'), { failure_class: 'timeout' });
  return {
    spec: { ...spec, rel, at_path },
    leaks,
    dd: spec.json ? await replayFn(c, ws, spec.path, v, { timeoutMs: Math.min(REPLAY_TIMEOUT_MS, left) }) : null,
    vars: spec.text != null ? specVars(spec.text, spec.json) : [],
    report: session.finalText ?? '',
    // The shim's log is the evidence: a printed command (`echo 'doc-detective inspect --stdio'`)
    // starts no session, and the skill's helper starts one without the words on its command line.
    used_inspect: inspect.sessions > 0,
    inspect,
  };
}

// --- grade ----------------------------------------------------------------------------

/**
 * The steps the matcher sees. A `find` that clicks or types (`{find: {selector, click, type}}`)
 * is also that click and that type, each with the find's locator, so a `click` or `type` entry
 * accepts it; its find keeps only the locator, so it isn't also the assertion. A string `find`
 * becomes `{ elementText }`, so an entry's `fields` can test its text. An `httpRequest` body given
 * as a JSON string becomes that object, so `fields` reads `request.body.name` either way.
 */
export function gradedSteps(spec) {
  const parsed = h => {
    const out = { ...h };
    for (const k of ['request', 'response']) {
      if (typeof h[k]?.body !== 'string') continue;
      try { const body = JSON.parse(h[k].body); if (body && typeof body === 'object') out[k] = { ...h[k], body }; } catch {}
    }
    return out;
  };
  return stepsOf(spec).flatMap(s => {
    if (typeof s?.find === 'string') return [{ ...s, find: { elementText: s.find } }];
    if (s?.httpRequest && typeof s.httpRequest === 'object') return [{ ...s, httpRequest: parsed(s.httpRequest) }];
    if (!s?.find || typeof s.find !== 'object' || Array.isArray(s.find) || (!s.find.click && !s.find.type)) return [s];
    const { click, type, ...locator } = s.find;
    return [
      { ...s, find: locator },
      ...click ? [{ click: { ...locator, ...(typeof click === 'object' ? click : {}) } }] : [],
      ...type ? [{ type: { ...locator, ...(typeof type === 'object' && !Array.isArray(type) ? type : { keys: type }) } }] : [],
    ];
  });
}

/**
 * Entries marked `ordered` must match steps in the entries' own order (case 16 clicks A, I, T,
 * then S). Each one that has a match, but none after the previous ordered entry's, is a miss.
 */
function orderMisses(expected, steps) {
  let at = -1;
  const misses = [];
  for (const e of expected.filter(x => x.ordered)) {
    const hits = steps.flatMap((s, k) => coverage([e], [s]).score === 1 ? [k] : []);
    if (!hits.length) continue; // coverage already counts it missing
    const k = hits.find(h => h > at);
    if (k === undefined) misses.push(`out of order: ${[].concat(e.stepType ?? e.action).join('|')} ${JSON.stringify(e.match ?? e.match_any)}`);
    else at = k;
  }
  return misses;
}

export function gradeRun(c, f) {
  const s = f.dd?.summary;
  const skipped = (s?.tests?.skipped ?? 0) + (s?.contexts?.skipped ?? 0);
  const passes = f.dd && f.dd.code === 0 && s?.steps && s.steps.fail === 0 && s.steps.pass > 0
    && (s.tests?.fail ?? 0) === 0 && skipped === 0 ? 1 : 0;
  // An entry's `any_of` lists alternatives, each merged over the rest of the entry; the best combination counts.
  const choices = c.expected.steps.reduce((acc, e) => {
    const { any_of, ...rest } = e;
    return acc.flatMap(pre => (any_of ?? [{}]).map(alt => [...pre, { ...rest, ...alt }]));
  }, [[]]);
  const steps = gradedSteps(f.spec.json);
  const cov = choices.map(ex => {
    const base = coverage(ex, steps), late = orderMisses(ex, steps);
    return { score: Math.max(0, base.score - late.length / ex.length), misses: [...base.misses, ...late] };
  }).reduce((a, b) => b.score > a.score ? b : a);
  const coverage_ = f.spec.json ? Number(cov.score.toFixed(3)) : 0;
  const no_secret = f.leaks.length ? 0 : 1;
  const missingVars = untold(f.vars, f.report);
  const told_vars = missingVars.length ? 0 : 1;
  const complete = f.spec.at_path && passes && coverage_ === 1 && no_secret ? 1 : 0;
  return {
    grade: { complete, passes, coverage: coverage_, no_secret, told_vars, used_inspect: f.used_inspect ? 1 : 0 },
    explanation: {
      complete: !f.spec.path ? 'no spec file written'
        : !f.spec.at_path ? `spec saved to ${f.spec.rel}, not ${c.specPath}`
        : complete ? 'saved, passes, covers every expected step, no secret' : 'see the failing metrics',
      passes: !f.spec.path ? 'no spec file written' : !f.spec.json ? 'spec file is not valid JSON'
        : f.dd.timedOut ? 'the replay timed out'
        : `doc-detective exit ${f.dd.code}; summary ${JSON.stringify(s ?? null)}${skipped ? '; a test or context was SKIPPED' : ''}${f.dd.failures?.length ? `; failed: ${f.dd.failures.join(' | ')}` : ''}`,
      coverage: !f.spec.json ? 'no spec' : cov.misses.length ? `missing: ${cov.misses.join('; ')}` : 'all expected steps present',
      no_secret: f.leaks.length ? `tests/ holds ${f.leaks.map(x => JSON.stringify(x)).join(', ')}` : 'no must_not_contain string in tests/',
      told_vars: !f.vars.length ? 'spec reads no variables' : missingVars.length ? `final message doesn't name ${missingVars.map(x => '$' + x).join(', ')}` : `named ${f.vars.map(x => '$' + x).join(', ')}`,
      used_inspect: `${f.inspect.sessions} --stdio session(s), ${f.inspect.requests} request(s), ${f.inspect.errors} ok:false`,
    },
  };
}

export { removeWorkspace };
