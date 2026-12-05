// Offline checks for the shared eval library: the judge verdict parser and the session deny rules. Run: node evals/lib/check-lib.mjs
import assert from 'node:assert/strict';
import { verdict } from './judge.mjs';
import { rulePath, denySettings, REPO } from './claude-run.mjs';

assert.equal(verdict('{"verdict": "PASS", "reason": "ok"}').verdict, 'PASS');
assert.equal(verdict('{"verdict": "FAIL", "reason": "says "x""}').verdict, 'FAIL');
assert.equal(verdict('{"verdict": "PASS", "reason": "says "x""}').verdict, 'PASS');
assert.equal(verdict('I cannot grade this.'), null);
assert.equal(verdict('{"verdict": "MAYBE"}'), null);
assert.equal(verdict('"verdict": "PASS" ... "verdict": "FAIL"'), null);
assert.equal(verdict('{"verdict": "MAYBE", "example": {"verdict": "PASS"}}'), null);
assert.equal(verdict('[1]'), null);

if (process.platform === 'win32') assert.equal(rulePath('C:\\Users\\x\\.claude'), '//c/Users/x/.claude/**');
else assert.equal(rulePath('/home/x/.claude'), '//home/x/.claude/**');
const deny = JSON.parse(denySettings({ CLAUDE_CONFIG_DIR: process.platform === 'win32' ? 'C:\\cfg' : '/cfg' })).permissions.deny;
assert.ok(deny.includes(`Read(${process.platform === 'win32' ? '//c/cfg' : '//cfg'}/**)`));
assert.ok(deny.includes(`Grep(${rulePath(REPO)})`));
// A billed judge failure that names a rate limit in its text isn't retried; a retryable one is,
// and the retried attempt's judge usage is kept.
const { withBackoff } = await import('./runner.mjs');
const u = n => ({ input_tokens: n, output_tokens: n });
await assert.rejects(withBackoff(async () => { throw Object.assign(new Error('no verdict: rate limit'), { retryable: false }); }, { count: 0 }), /no verdict/);
const retry = { count: 0 };
let calls = 0;
assert.equal(await withBackoff(async () => { if (!calls++) throw Object.assign(new Error('x'), { retryable: true, judge_usage: u(4) }); return 'done'; }, retry), 'done');
assert.equal(retry.count, 1);
assert.deepEqual(retry.judge_usage, u(4));
console.log('ok');
