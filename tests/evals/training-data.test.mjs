import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkRecord, messages, filterArgs, SPEC_INSTRUCTION, DOC_INSTRUCTION } from '../../evals/training-data/filter.mjs';
import { skillPrompt } from '../../evals/lib/openai-run.mjs';

const gen = {
  id: 'gen-web-0001', task: 'generate', slice: 'web', format: 'md', doc_path: 'docs/profile.md',
  doc: '# Profile\n\n1. Go to `http://localhost:8092/index.html`.\n', spec: null, workspace: {},
  expected: { steps: [{ stepType: 'goTo', match: 'index.html' }], must_not: [] },
  reasoning: 'One goTo.', answer: '{"tests":[{"testId":"profile","steps":[{"goTo":"http://localhost:8092/index.html"}]}]}',
};
const inl = { ...gen, id: 'inl-md-0001', task: 'inline', answer: gen.doc + '<!-- step {"goTo":"http://localhost:8092/index.html"} -->\n' };

describe('training-data messages', () => {
  it('builds a generate example exactly as the eval runner prompts', () => {
    const [sys, user, asst] = messages(gen);
    assert.equal(sys.content, skillPrompt(['doc-detective-generate'], SPEC_INSTRUCTION));
    assert.equal(user.content, '/doc-detective:doc-detective-generate docs/profile.md --output tests/profile.spec.json\n\n'
      + 'The spec will be saved to `tests/profile.spec.json` and run from the repository root.\n\n'
      + `<file path="docs/profile.md">\n${gen.doc}\n</file>`);
    assert.equal(asst.content, `<think>\nOne goTo.\n</think>\n\n${gen.answer}`);
  });

  it('gives inline gen mode both skills and spec mode the spec file', () => {
    const [sys, user] = messages(inl);
    assert.equal(sys.content, skillPrompt(['doc-detective-inline', 'doc-detective-generate'], DOC_INSTRUCTION));
    assert.equal(user.content, `/doc-detective:doc-detective-inline docs/profile.md --apply\n\n<file path="docs/profile.md">\n${gen.doc}\n</file>`);
    const spec = { tests: [{ testId: 'p', steps: [{ goTo: 'x' }] }] };
    const [sys2, user2] = messages({ ...inl, spec });
    assert.equal(sys2.content, skillPrompt(['doc-detective-inline'], DOC_INSTRUCTION));
    assert.ok(user2.content.startsWith('/doc-detective:doc-detective-inline tests/profile.spec.json docs/profile.md --apply\n\n'
      + `<file path="tests/profile.spec.json">\n${JSON.stringify(spec, null, 2)}\n</file>`));
  });

  it('uses the same instructions as the eval runners', () => {
    const src = f => readFileSync(new URL(`../../evals/${f}/run-eval.mjs`, import.meta.url), 'utf8');
    const lit = s => s.replace(/'/g, "\\'");
    assert.ok(src('spec-generation').replace(/'\s*\+\s*'/g, '').includes(lit(SPEC_INSTRUCTION)));
    assert.ok(src('inline').replace(/'\s*\+\s*'/g, '').includes(lit(DOC_INSTRUCTION)));
  });
});

describe('checkRecord', () => {
  it('accepts a well-formed record', () => assert.equal(checkRecord(gen), null));
  it('rejects an unknown task, slice, or format', () => {
    assert.match(checkRecord({ ...gen, task: 'test' }), /`task`/);
    assert.match(checkRecord({ ...gen, slice: 'gui' }), /`slice`/);
    assert.match(checkRecord({ ...gen, format: 'docx' }), /`format`/);
  });
  it('accepts a generate answer given as an object, and prompts with it as JSON text', () => {
    const obj = { ...gen, answer: JSON.parse(gen.answer) };
    assert.equal(checkRecord(obj), null);
    assert.equal(messages(obj)[2].content, `<think>\nOne goTo.\n</think>\n\n${JSON.stringify(obj.answer, null, 2)}`);
  });
  it('rejects a generate answer that is not a JSON object', () => {
    assert.match(checkRecord({ ...gen, answer: 'Here is the spec: {}' }), /JSON object/);
  });
  it('rejects workspace paths that leave the workspace', () => {
    assert.match(checkRecord({ ...gen, workspace: { '../evil.sh': 'x' } }), /workspace/);
    assert.match(checkRecord({ ...gen, workspace: { 'C:/evil.sh': 'x' } }), /workspace/);
  });
  it('rejects a doc_path that leaves the workspace', () => {
    assert.match(checkRecord({ ...gen, doc_path: '../victim.md' }), /`doc_path`/);
    assert.match(checkRecord({ ...gen, doc_path: 'C:/victim.md' }), /`doc_path`/);
  });
  it('rejects a page that copies an eval page', () => {
    const evalPage = 'Run `manni meta schemas` to list every built-in schema id the registry knows.\n';
    assert.match(checkRecord({ ...gen, doc: `# X\n\n${evalPage}` }, [evalPage]), /eval page/);
    assert.equal(checkRecord(gen, [evalPage]), null);
  });
  it('rejects reasoning over 150 words', () => {
    assert.match(checkRecord({ ...gen, reasoning: 'word '.repeat(151) }), /150 words/);
  });
  it('rejects a doc_path whose extension does not match the format', () => {
    assert.match(checkRecord({ ...gen, format: 'rst' }), /`doc_path`/);
  });
});

describe('filterArgs', () => {
  it('defaults the outputs beside the input', () => {
    const a = filterArgs(['r.jsonl']);
    assert.equal(a.concurrency, 2);
    assert.ok(a.out.endsWith('r.kept.jsonl') && a.rejects.endsWith('r.rejects.jsonl'));
  });
  it('requires a positive integer concurrency', () => {
    for (const v of ['0', '-1', 'abc', '1.5']) assert.match(filterArgs(['r.jsonl', '--concurrency', v]).error, /`--concurrency`/);
  });
  it('refuses outputs that overwrite the input or each other', () => {
    assert.match(filterArgs(['r.jsonl', '--out', 'r.jsonl']).error, /`--out`/);
    assert.match(filterArgs(['r.jsonl', '--rejects', './r.jsonl']).error, /`--rejects`/);
    assert.match(filterArgs(['r.jsonl', '--out', 'x.jsonl', '--rejects', 'x.jsonl']).error, /same file/);
  });
  it('requires the input', () => assert.match(filterArgs([]).error, /records file/));
});
