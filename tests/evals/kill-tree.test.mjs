import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnTree, killTree } from '../../evals/lib/claude-run.mjs';

const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

describe('killTree', () => {
  let dir, grandchild;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'kill-tree-')); grandchild = null; });
  afterEach(() => {
    if (grandchild && alive(grandchild)) process.kill(grandchild, 'SIGKILL');
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  // The graders run `npx.cmd` through a shell on Windows. The grandchild inherits the
  // output pipes, so while it lives, `close` doesn't fire.
  it('stops what the child started, so `close` fires', async function () {
    this.timeout(20_000);
    writeFileSync(join(dir, 'grandchild.js'), 'console.log(process.pid); setTimeout(() => {}, 60_000);');
    writeFileSync(join(dir, 'child.js'),
      "require('node:child_process').spawn(process.execPath, ['grandchild.js'], { stdio: 'inherit' }); setTimeout(() => {}, 60_000);");
    const child = spawnTree('node', ['child.js'], { cwd: dir, shell: process.platform === 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    const closed = new Promise(r => child.on('close', () => r('closed')));
    grandchild = await new Promise(r => child.stdout.once('data', d => r(Number(String(d).trim()))));
    assert.ok(alive(grandchild));

    killTree(child);

    assert.equal(await Promise.race([closed, new Promise(r => setTimeout(() => r('still open'), 8000))]), 'closed');
    for (let i = 0; i < 50 && alive(grandchild); i++) await new Promise(r => setTimeout(r, 100));
    assert.equal(alive(grandchild), false, 'the grandchild survived');
  });

  // Off Windows the child leads its own process group, so Ctrl+C in the terminal doesn't reach it.
  const cancels = (what, childJs) => it(`stops ${what} when the runner is cancelled`, async function () {
    if (process.platform === 'win32') this.skip();
    this.timeout(20_000);
    writeFileSync(join(dir, 'grandchild.js'), 'console.log(process.pid); setTimeout(() => {}, 60_000);');
    writeFileSync(join(dir, 'child.js'), childJs);
    const lib = new URL('../../evals/lib/claude-run.mjs', import.meta.url).href;
    writeFileSync(join(dir, 'runner.mjs'), `import { spawnTree } from ${JSON.stringify(lib)};
      const c = spawnTree(process.execPath, ['child.js'], { stdio: ['ignore', 'pipe', 'inherit'] });
      let pid = ''; c.stdout.on('data', d => { pid += d; });
      setTimeout(() => process.stdout.write(pid), 1500); // by now a child that exits has exited
      setTimeout(() => {}, 60_000);`);
    for (const sig of ['SIGINT', 'SIGTERM']) {
      const runner = spawn(process.execPath, ['runner.mjs'], { cwd: dir, stdio: ['ignore', 'pipe', 'inherit'] });
      const exited = new Promise(r => runner.on('exit', (code, signal) => r(signal)));
      grandchild = await new Promise(r => runner.stdout.once('data', d => r(Number(String(d).trim()))));
      runner.kill(sig);
      assert.equal(await exited, sig, 'the runner still ends by the signal');
      for (let i = 0; i < 50 && alive(grandchild); i++) await new Promise(r => setTimeout(r, 100));
      assert.equal(alive(grandchild), false, `${what} survived ${sig}`);
    }
  });
  cancels('a running child', 'console.log(process.pid); setTimeout(() => {}, 60_000);');
  cancels('what an exited child left running',
    "require('node:child_process').spawn(process.execPath, ['grandchild.js'], { stdio: 'inherit' }); setTimeout(() => process.exit(), 500);");
  // Output sent elsewhere frees the pipes, so `close` fires while the grandchild still runs.
  cancels('what an exited child left running with its output elsewhere',
    "console.log(require('node:child_process').spawn(process.execPath, ['grandchild.js'], { stdio: 'ignore' }).pid); setTimeout(() => process.exit(), 500);");
});
