import assert from 'node:assert/strict';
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
});
