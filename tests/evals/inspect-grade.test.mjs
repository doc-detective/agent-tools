import assert from 'node:assert/strict';
import { countInspect, isInspectStdio, specVars, untold } from '../../evals/inspect/grade.mjs';

const bash = command => ({ name: 'Bash', input: { command } });

describe('inspect isInspectStdio', () => {
  it('matches inspect --stdio run bare, through npx, by path, or from PowerShell', () => {
    for (const cmd of [
      'doc-detective inspect http://localhost:8092 --stdio -o tests/a.spec.json < req.jsonl',
      'cat req.jsonl | npx doc-detective inspect --stdio',
      'npx --yes doc-detective@latest inspect http://x --stdio',
      'node /c/dd/bin/doc-detective.js --debug inspect --stdio',
      "printf '%s\\n' '{\"op\":\"close\"}' |\n  doc-detective inspect --stdio",
    ]) assert.ok(isInspectStdio(bash(cmd)), cmd);
    assert.ok(isInspectStdio({ name: 'PowerShell', input: { command: "Get-Content req.jsonl | doc-detective.cmd inspect --stdio" } }));
  });

  it('ignores inspect without --stdio, other commands, and other tools', () => {
    for (const cmd of [
      'doc-detective inspect --help',
      'doc-detective inspect http://x -o a.spec.json',
      'doc-detective --input tests/a.spec.json',
      'cat .doc-detective.json; echo inspect --stdio',
      'echo doc-detective && echo inspect --stdio',
    ]) assert.ok(!isInspectStdio(bash(cmd)), cmd);
    assert.ok(!isInspectStdio({ name: 'Write', input: { content: 'doc-detective inspect --stdio' } }));
  });
});

describe('inspect countInspect', () => {
  it('counts sessions, non-blank requests (after a BOM), and ok:false replies', () => {
    const log = [
      { sid: 'a', dir: 'start', line: 'inspect --stdio' },
      { sid: 'a', dir: 'out', line: '{"event":"ready"}' },
      { sid: 'a', dir: 'in', line: '﻿{"id":1,"op":"tree"}' },
      { sid: 'a', dir: 'in', line: '   ' },
      { sid: 'a', dir: 'out', line: '{"id":1,"ok":true,"result":{}}' },
      { sid: 'a', dir: 'in', line: 'not json' },
      { sid: 'a', dir: 'out', line: '{"id":null,"ok":false,"message":"Couldn\'t read the request."}' },
      { sid: 'b', dir: 'start', line: 'inspect --stdio' },
      { sid: 'b', dir: 'in', line: '{"op":"close"}' },
    ].map(e => JSON.stringify(e)).join('\n') + '\n{torn';
    assert.deepEqual(countInspect(log), { sessions: 2, requests: 3, errors: 1 });
    assert.deepEqual(countInspect(''), { sessions: 0, requests: 0, errors: 0 });
  });
});

describe('inspect specVars and untold', () => {
  it('lists variables the spec reads but does not set, skipping special keys and $$ meta values', () => {
    const spec = { tests: [{ steps: [
      { type: { keys: '$PASSWORD', selector: '#p' } },
      { type: { keys: ['$USER_NAME', '$ENTER$'] } },
      { runShell: 'echo code', variables: { MFA_CODE: 'totp("X")' } },
      { type: { keys: '$MFA_CODE' } },
      { find: '/^\\$\\d+ total$/' },
      { httpRequest: { url: 'http://x', response: { body: '$$response.body' } } },
    ] }] };
    assert.deepEqual(specVars(JSON.stringify(spec), spec), ['PASSWORD', 'USER_NAME']);
  });

  it('accepts a variable named with or without $, as a whole word', () => {
    assert.deepEqual(untold(['PASSWORD'], 'Set the PASSWORD environment variable.'), []);
    assert.deepEqual(untold(['PASSWORD'], 'Export `$PASSWORD` first.'), []);
    assert.deepEqual(untold(['PASSWORD'], 'Set PASSWORD_HASH.'), ['PASSWORD']);
    assert.deepEqual(untold(['PASSWORD'], 'Set the password.'), ['PASSWORD']);
  });
});
