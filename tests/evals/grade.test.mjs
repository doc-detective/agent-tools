import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failedSteps, gradeEnv } from '../../evals/spec-generation/grade.mjs';

const results = steps => ({ specs: [{ tests: [{ testId: 't1', contexts: [{ steps }] }] }] });

describe('gradeEnv', () => {
  let root;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'grade-env-')); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  // A pinned prefix as `npm link` lays it out on this platform.
  function pinnedPrefix() {
    const pinned = join(root, 'npm-global');
    const win = process.platform === 'win32';
    const pkg = join(pinned, win ? 'node_modules' : join('lib', 'node_modules'), '@hawkeyexl', 'manni');
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, 'package.json'), '{"name":"@hawkeyexl/manni","version":"2.6.0"}');
    const bin = win ? pinned : join(pinned, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'manni'), '');
    return pinned;
  }

  it("gives the spec run its own npm prefix, so a spec's `npm install -g` can't replace the pinned manni", () => {
    const pinned = pinnedPrefix();
    const ws = join(root, 'ws');
    mkdirSync(ws);
    const env = gradeEnv(ws, { MANNI_PREFIX: pinned, PATH: '/usr/bin' });
    assert.notEqual(env.npm_config_prefix, pinned);
    assert.ok(env.npm_config_prefix.startsWith(ws), env.npm_config_prefix);
    // The pinned build is still what `manni` and `npx @hawkeyexl/manni` resolve to.
    assert.ok(env.PATH.split(process.platform === 'win32' ? ';' : ':')[0].startsWith(pinned));
    const mods = process.platform === 'win32' ? 'node_modules' : join('lib', 'node_modules');
    assert.ok(existsSync(join(env.npm_config_prefix, mods, '@hawkeyexl', 'manni', 'package.json')));
  });

  it("doesn't collide with the session's prefix in the same workspace", () => {
    const pinned = pinnedPrefix();
    const ws = join(root, 'ws');
    mkdirSync(ws);
    mkdirSync(join(ws, '.npm-global', process.platform === 'win32' ? 'node_modules' : join('lib', 'node_modules'), '@hawkeyexl', 'manni'), { recursive: true });
    assert.doesNotThrow(() => gradeEnv(ws, { MANNI_PREFIX: pinned, PATH: '/usr/bin' }));
  });
});

describe('failedSteps', () => {
  it('names each failing step with its test, action, and result description', () => {
    const r = results([
      { stepId: 'a', runShell: { command: 'manni meta validate' }, result: 'PASS', resultDescription: 'ok' },
      { stepId: 'b', runShell: { command: 'manni meta get x' }, result: 'FAIL', resultDescription: 'Returned exit code 2. Expected one of [0]' },
    ]);
    assert.deepEqual(failedSteps(r), ['t1 b runShell: Returned exit code 2. Expected one of [0]']);
  });

  it('keeps the first five failures, each cut to 300 characters', () => {
    const r = results(Array.from({ length: 7 }, (_, i) => ({ stepId: `s${i}`, find: 'x', result: 'FAIL', resultDescription: 'y'.repeat(400) })));
    const f = failedSteps(r);
    assert.equal(f.length, 5);
    assert.ok(f.every(x => x.length <= 300));
  });

  it('returns an empty list for missing or malformed results', () => {
    assert.deepEqual(failedSteps(null), []);
    assert.deepEqual(failedSteps({ specs: 'x' }), []);
  });
});
