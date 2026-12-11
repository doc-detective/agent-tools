import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { splitThink, extractJson, unwrapDocument, buildRequest, runOpenAI, guidedSchema, skillPrompt, resumeConflict, servedPin, systemPrompt, backendInfo } from '../../evals/lib/openai-run.mjs';

describe('splitThink', () => {
  it('strips a <think> block and keeps its length', () => {
    const r = splitThink('<think>\nplan it\n</think>\n\n{"a":1}');
    assert.equal(r.content, '{"a":1}');
    assert.equal(r.reasoning_chars, '\nplan it\n'.length);
    assert.equal(r.reasoning, '\nplan it\n');
  });

  it('strips a reasoning prefix whose opening tag was in the prompt', () => {
    assert.equal(splitThink('plan it</think>answer').content, 'answer');
  });

  it('treats an unclosed <think> as all reasoning, no content', () => {
    const r = splitThink('<think>ran out of tokens');
    assert.equal(r.content, '');
    assert.equal(r.reasoning_chars, 'ran out of tokens'.length);
  });

  it('keeps the document indentation and trailing newline after the reasoning', () => {
    assert.equal(splitThink('<think>x</think>\n\n  indented\nlast\n').content, '  indented\nlast\n');
    assert.equal(splitThink('  indented\n').content, '  indented\n');
  });
  it('drops only the template\'s separator, so a document that starts with a blank line keeps it', () => {
    assert.equal(splitThink('<think>x</think>\n\n\nfirst\n').content, '\nfirst\n');
    assert.equal(splitThink('<think>x</think>\r\n\r\nfirst').content, 'first');
    assert.equal(splitThink('<think>x</think>first').content, 'first');
  });
  it('passes plain content through', () => {
    assert.deepEqual(splitThink('hello'), { content: 'hello', reasoning: '', reasoning_chars: 0 });
  });
});

describe('extractJson', () => {
  it('parses bare JSON', () => assert.deepEqual(extractJson('{"tests":[]}'), { json: { tests: [] } }));
  it('parses a fenced ```json block with prose around it', () => {
    assert.deepEqual(extractJson('Here is the spec:\n```json\n{"tests":[1]}\n```\nDone.'), { json: { tests: [1] } });
  });
  it('parses a fence with no language tag', () => {
    assert.deepEqual(extractJson('```\n{"a":2}\n```'), { json: { a: 2 } });
  });
  it('falls back to the outermost braces', () => {
    assert.deepEqual(extractJson('Sure! {"a":{"b":3}} hope that helps'), { json: { a: { b: 3 } } });
  });
  it('reports empty and unparseable responses', () => {
    assert.match(extractJson('  ').error, /^Couldn't parse the response: it's empty\.$/);
    assert.match(extractJson('{"a":').error, /^Couldn't parse the response as JSON: .*\.$/);
    assert.match(extractJson('[1,2]').error, /object/);
  });
});

describe('unwrapDocument', () => {
  it('removes a fence wrapped around the whole document', () => {
    assert.equal(unwrapDocument('````markdown\n# T\n\n```bash\nls\n```\n````', '# T\n'), '# T\n\n```bash\nls\n```\n');
  });
  it('keeps a document that itself starts with a fence', () => {
    const doc = '```bash\nls\n```\n';
    assert.equal(unwrapDocument('```bash\nls\n```', doc), '```bash\nls\n```');
  });
});

describe('buildRequest', () => {
  const base = { model: 'qwen', system: 'S', user: 'U' };
  it('sends system and user messages, without response_format by default', () => {
    const b = buildRequest(base);
    assert.deepEqual(b.messages, [{ role: 'system', content: 'S' }, { role: 'user', content: 'U' }]);
    assert.equal(b.model, 'qwen');
    assert.equal('response_format' in b, false);
  });
  it('streams, so a long reply never waits past the client header timeout', () => {
    const b = buildRequest(base);
    assert.equal(b.stream, true);
    assert.deepEqual(b.stream_options, { include_usage: true });
  });
  it('adds a json_schema response_format when guided', () => {
    const schema = { type: 'object' };
    const b = buildRequest({ ...base, schema });
    assert.deepEqual(b.response_format, { type: 'json_schema', json_schema: { name: 'doc_detective_spec', schema } });
  });
});

describe('guidedSchema', () => {
  it('keeps the spec shape and drops annotations and keywords a grammar cannot use', () => {
    const s = guidedSchema();
    assert.deepEqual(s.required, ['tests']);
    assert.ok(s.properties.tests);
    assert.ok(s.properties.description, 'a property named `description` is not an annotation');
    const text = JSON.stringify(s);
    assert.equal(text.includes('"$ref"'), false);
    assert.equal(text.includes('"examples"'), false);
    assert.equal(text.includes('"pattern"'), false);
  });
});

describe('skillPrompt', () => {
  it('includes SKILL.md and its references, then the no-tools instruction', () => {
    const p = skillPrompt(['doc-detective-generate'], 'Reply with only JSON.');
    assert.match(p, /# Generate Tests Command/);
    assert.match(p, /references\/actions\.md/);
    assert.ok(p.trimEnd().endsWith('Reply with only JSON.'));
  });
});

describe('runOpenAI', () => {
  const ok = body => async (url, init) => {
    ok.calls.push({ url, init });
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  beforeEach(() => { ok.calls = []; });

  it('posts to /chat/completions and maps usage, reasoning, and finish reason', async () => {
    const fetchImpl = ok({
      model: 'C:/m/Qwen-Q8_0.gguf',
      choices: [{ message: { content: '{"x":1}', reasoning_content: 'abcde' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    });
    const r = await runOpenAI({ baseUrl: 'http://h:1/v1/', model: 'qwen', apiKey: 'k', system: 'S', user: 'U', fetchImpl });
    assert.equal(ok.calls[0].url, 'http://h:1/v1/chat/completions');
    assert.equal(ok.calls[0].init.headers.authorization, 'Bearer k');
    assert.equal(r.content, '{"x":1}');
    assert.equal(r.reasoning_chars, 5);
    assert.equal(r.served_model, 'C:/m/Qwen-Q8_0.gguf');
    assert.equal(r.model, 'qwen');
    assert.equal(r.finish_reason, 'stop');
    assert.deepEqual(r.usage, { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
    assert.equal(r.cost_usd_reported, 0);
  });

  // Server-sent events, cut into chunks at arbitrary byte offsets, as a socket delivers them.
  const sse = (events, cut = 7) => {
    const text = events.map(e => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('');
    const bytes = new TextEncoder().encode(text);
    return new ReadableStream({ start(c) { for (let i = 0; i < bytes.length; i += cut) c.enqueue(bytes.slice(i, i + cut)); c.close(); } });
  };
  const streamed = events => async () => new Response(sse(events), { status: 200, headers: { 'content-type': 'text/event-stream' } });

  it('assembles a streamed reply: content, reasoning, finish reason, usage, and model', async () => {
    const fetchImpl = streamed([
      { model: 'C:/m/Qwen-Q8_0.gguf', choices: [{ delta: { reasoning_content: 'thin' } }] },
      { model: 'C:/m/Qwen-Q8_0.gguf', choices: [{ delta: { reasoning_content: 'king' } }] },
      { model: 'C:/m/Qwen-Q8_0.gguf', choices: [{ delta: { content: '{"tests"' } }] },
      { model: 'C:/m/Qwen-Q8_0.gguf', choices: [{ delta: { content: ':[]}' }, finish_reason: 'stop' }] },
      { model: 'C:/m/Qwen-Q8_0.gguf', choices: [], usage: { prompt_tokens: 12, completion_tokens: 9 } },
      '[DONE]',
    ]);
    const r = await runOpenAI({ baseUrl: 'http://h/v1', model: 'qwen', system: 'S', user: 'U', fetchImpl });
    assert.equal(r.content, '{"tests":[]}');
    assert.equal(r.reasoning, 'thinking');
    assert.equal(r.reasoning_chars, 8);
    assert.equal(r.finish_reason, 'stop');
    assert.equal(r.served_model, 'C:/m/Qwen-Q8_0.gguf');
    assert.deepEqual(r.usage, { input_tokens: 12, output_tokens: 9, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
  });

  it('strips inline <think> from streamed content too', async () => {
    const fetchImpl = streamed([{ choices: [{ delta: { content: '<think>hm</think>' } }] }, { choices: [{ delta: { content: 'doc' }, finish_reason: 'stop' }] }, '[DONE]']);
    const r = await runOpenAI({ baseUrl: 'http://h/v1', system: 'S', user: 'U', fetchImpl });
    assert.equal(r.content, 'doc');
    assert.equal(r.reasoning_chars, 2);
  });

  it('rejects a stream that closes before its finish event', async () => {
    const fetchImpl = streamed([{ choices: [{ delta: { content: 'part' } }] }]);
    await assert.rejects(runOpenAI({ baseUrl: 'http://h/v1', system: 'S', user: 'U', fetchImpl }),
      e => e.failure_class === 'harness' && /ended early/.test(e.message));
  });

  it('accepts a finished stream without the usage event', async () => {
    const r = await runOpenAI({ baseUrl: 'http://h/v1', system: 'S', user: 'U', fetchImpl: streamed([{ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }]) });
    assert.equal(r.content, 'ok');
    assert.equal(r.status, undefined);
  });

  it('marks a reply cut off at the token limit as truncated', async () => {
    const r = await runOpenAI({ baseUrl: 'http://h/v1', system: 'S', user: 'U', fetchImpl: streamed([{ choices: [{ delta: { content: '{' }, finish_reason: 'length' }] }]) });
    assert.equal(r.status, 'truncated');
  });

  it('accepts a served model whose file name contains the requested name', async () => {
    const r = await runOpenAI({ baseUrl: 'http://h/v1', model: 'bonsai-2.5-27b', system: 'S', user: 'U',
      fetchImpl: streamed([{ model: 'C:/m/Ternary-Bonsai-2.5-27B-Q2_0.gguf', choices: [{ delta: { content: 'x' }, finish_reason: 'stop' }] }]) });
    assert.equal(r.model, 'bonsai-2.5-27b');
  });

  it('rejects a served model that is not the one requested', async () => {
    await assert.rejects(runOpenAI({ baseUrl: 'http://h/v1', model: 'qwen3.5-4b', system: 'S', user: 'U',
      fetchImpl: streamed([{ model: 'C:/m/Ternary-Bonsai-2.5-27B-Q2_0.gguf', choices: [{ delta: { content: 'x' }, finish_reason: 'stop' }] }]) }),
      e => e.failure_class === 'serving_substitution' && /Ternary-Bonsai/.test(e.message));
  });

  it('marks a stream cut off mid-reply as a harness error', async () => {
    const body = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"x"}}]}\n\n')); c.error(new TypeError('terminated')); } });
    const fetchImpl = async () => new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    await assert.rejects(runOpenAI({ baseUrl: 'http://h/v1', system: 'S', user: 'U', fetchImpl }),
      e => e.failure_class === 'harness' && /^Couldn't read the completion/.test(e.message));
  });

  it('marks 5xx as transient so the runner retries', async () => {
    const fetchImpl = async () => new Response('busy', { status: 503 });
    await assert.rejects(runOpenAI({ baseUrl: 'http://h/v1', system: 'S', user: 'U', fetchImpl }), e => e.status === 503);
  });

  it('marks a 4xx or an unreachable server as a harness error', async () => {
    await assert.rejects(runOpenAI({ baseUrl: 'http://h/v1', system: 'S', user: 'U', fetchImpl: async () => new Response('bad', { status: 400 }) }),
      e => e.failure_class === 'harness' && /^Couldn't get a completion/.test(e.message));
    const refused = async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); };
    await assert.rejects(runOpenAI({ baseUrl: 'http://h/v1', system: 'S', user: 'U', fetchImpl: refused }),
      e => e.failure_class === 'harness' && /ECONNREFUSED/.test(e.message));
  });

  it('times out with a timeout failure class', async () => {
    const hang = (_u, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(init.signal.reason)));
    await assert.rejects(runOpenAI({ baseUrl: 'http://h/v1', system: 'S', user: 'U', timeoutS: 0.05, fetchImpl: hang }),
      e => e.failure_class === 'timeout');
  });
});

describe('inline run-eval flags', () => {
  it('rejects `--guided` with a usage error', () => {
    let err;
    try { execFileSync(process.execPath, ['evals/inline/run-eval.mjs', '--backend', 'openai', '--guided'], { encoding: 'utf8', stdio: 'pipe' }); }
    catch (e) { err = e; }
    assert.equal(err?.status, 2);
    assert.match(err.stderr, /Couldn't run: `--guided` applies only to spec-generation\./);
  });

  it('rejects an unknown `--backend`', () => {
    let err;
    try { execFileSync(process.execPath, ['evals/spec-generation/run-eval.mjs', '--backend', 'gpt'], { encoding: 'utf8', stdio: 'pipe' }); }
    catch (e) { err = e; }
    assert.equal(err?.status, 2);
    assert.match(err.stderr, /`--backend` must be `claude` or `openai`/);
  });
});

describe('resumeConflict', () => {
  const openai = JSON.stringify({ backend: 'openai', base_url: 'u', guided: false, model: 'm' }, null, 2) + '\n';
  const claude = JSON.stringify({ backend: 'claude', model: 'm' }, null, 2) + '\n';
  it('allows a fresh variant and a matching resume', () => {
    assert.equal(resumeConflict(null, null, openai), null);
    assert.equal(resumeConflict(openai, '{"prompt_id":"a"}\n', openai), null);
  });
  it('refuses a resume whose run.json records other settings', () => {
    assert.match(resumeConflict(claude, '', openai), /run\.json records/);
  });
  it('refuses an openai resume of rows written before run.json existed', () => {
    assert.match(resumeConflict(null, '{"prompt_id":"a"}\n', openai), /no `run\.json`/);
    assert.equal(resumeConflict(null, '{"prompt_id":"a","model":"m"}\n', claude), null);
  });
  it('refuses a Claude resume of older rows from another model', () => {
    assert.match(resumeConflict(null, '{"prompt_id":"a","model":"other"}\n', claude), /`other`/);
    assert.equal(resumeConflict(null, '{"prompt_id":"a","model":"m-20260101"}\n', claude), null);
    assert.equal(resumeConflict(null, '{"prompt_id":"a","model":"m"}\n', claude), null);
  });
  it('refuses older rows it cannot match to the requested model', () => {
    assert.match(resumeConflict(null, '{"prompt_id":"a","model":"m-other"}\n', claude), /`m-other`/);
    assert.match(resumeConflict(null, '{"prompt_id":"a"}\n', claude), /no model/);
    const noModel = JSON.stringify({ backend: 'claude', model: null }, null, 2) + '\n';
    assert.match(resumeConflict(null, '{"prompt_id":"a","model":"m"}\n', noModel), /`--model`/);
  });
});

describe('review round: empty replies, model pinning, substitution usage, separate reasoning', () => {
  const streamed = events => async () => new Response(new ReadableStream({ start(c) {
    c.enqueue(new TextEncoder().encode(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join(''))); c.close(); } }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } });

  it('gives no comment-only credit to a reply that could not be used', async () => {
    const { gradeRun } = await import('../../evals/inline/grade.mjs');
    const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const cdir = mkdtempSync(join(tmpdir(), 'inl-'));
    try {
      writeFileSync(join(cdir, 'doc.md'), '# A\n');
      const c = { cdir, docFile: 'doc.md', ext: '.md', spec: null, expected: { steps: [] } };
      const bad = gradeRun(c, { text: '# A\n', dry: { tests: [] }, parse_error: 'empty' });
      assert.equal(bad.grade.comment_only, 0);
      assert.equal(bad.explanation.comment_only, 'unusable reply: empty');
      assert.equal(bad.explanation.complete, 'unusable reply: empty');
      assert.equal(gradeRun(c, { text: '# A\n', dry: { tests: [] } }).grade.comment_only, 1);
    } finally { rmSync(cdir, { recursive: true, force: true }); }
  });

  it('requires `--model` with the openai backend', () => {
    for (const f of ['evals/inline/run-eval.mjs', 'evals/spec-generation/run-eval.mjs']) {
      let err;
      try { execFileSync(process.execPath, [f, '--backend', 'openai'], { encoding: 'utf8', stdio: 'pipe' }); } catch (e) { err = e; }
      assert.equal(err?.status, 2, f);
      assert.match(err.stderr, /`--backend openai` needs `--model`/, f);
    }
  });

  it('keeps the served model and usage on a substitution error', async () => {
    await assert.rejects(runOpenAI({ baseUrl: 'http://h/v1', model: 'qwen', system: 'S', user: 'U',
      fetchImpl: streamed([{ model: 'bonsai.gguf', choices: [{ delta: { content: 'x' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2 } }]) }),
      e => e.failure_class === 'serving_substitution' && e.model === 'bonsai.gguf' && e.usage?.input_tokens === 5 && e.usage?.output_tokens === 2);
  });

  it('leaves the content alone when the server returns reasoning separately', async () => {
    const r = await runOpenAI({ baseUrl: 'http://h/v1', system: 'S', user: 'U',
      fetchImpl: streamed([{ choices: [{ delta: { reasoning_content: 'plan', content: 'Close it with </think> here.\n' }, finish_reason: 'stop' }] }]) });
    assert.equal(r.content, 'Close it with </think> here.\n');
    assert.equal(r.reasoning, 'plan');
  });
});

describe('served-model pinning', () => {
  const reply = model => async () => new Response(new ReadableStream({ start(c) {
    c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ ...(model ? { model } : {}), choices: [{ delta: { content: 'x' }, finish_reason: 'stop' }] })}\n\n`)); c.close(); } }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } });
  const call = (model, pin) => runOpenAI({ baseUrl: 'http://h/v1', model: 'qwen', system: 'S', user: 'U', fetchImpl: reply(model), pin });

  it('pins the first served id and refuses a different one later', async () => {
    const pin = {};
    await call('C:/m/Qwen-4B.gguf', pin);
    assert.equal(pin.served, 'C:/m/Qwen-4B.gguf');
    await call('C:/m/Qwen-4B.gguf', pin);
    await assert.rejects(call('C:/m/Qwen-8B.gguf', pin), e => e.failure_class === 'serving_substitution' && /Qwen-8B/.test(e.message));
  });
  it('refuses a reply that reports no model', async () => {
    await assert.rejects(call(undefined, {}), e => e.failure_class === 'serving_substitution' && /no model/.test(e.message));
  });
  it('reads the pin from earlier rows and flags rows that disagree', () => {
    assert.deepEqual(servedPin(''), {});
    assert.deepEqual(servedPin('{"served_model":"a.gguf"}\n{"served_model":"a.gguf"}\n'), { served: 'a.gguf' });
    assert.match(servedPin('{"served_model":"a.gguf"}\n{"served_model":"b.gguf"}\n').error, /`a\.gguf`.*`b\.gguf`/);
    assert.match(servedPin('{"served_model":"a.gguf"}\n{"served_model":null}\n').error, /no served model/);
    // A torn line (a run stopped mid-write) is skipped, as resume skips it, even once a
    // later resume has appended rows after it.
    assert.deepEqual(servedPin('{"served_model":"a.gguf"}\n{"served_mo'), { served: 'a.gguf' });
    assert.deepEqual(servedPin('{"served_model":"a.gguf"}\n{"served_mo\n{"served_model":"a.gguf"}\n'), { served: 'a.gguf' });
    assert.match(servedPin('{"served_mo\n{"prompt_id":"x"}\n').error, /no served model/);
    assert.match(servedPin('{"served_model":"a.gguf"}\nnull\n').error, /no served model/);
  });
});

describe('systemPrompt', () => {
  it('is the full skill prompt by default', () => {
    assert.equal(systemPrompt(['doc-detective-generate'], 'X.'), skillPrompt(['doc-detective-generate'], 'X.'));
  });

  it('is a few lines naming the task when short', () => {
    const gen = systemPrompt(['doc-detective-generate'], 'Reply with JSON.', 'short');
    assert.match(gen, /Doc Detective test spec/);
    assert.ok(gen.endsWith('Reply with JSON.\n'));
    assert.ok(gen.length < 500);
    assert.doesNotMatch(gen, /SKILL\.md/);
    const inl = systemPrompt(['doc-detective-inline', 'doc-detective-generate'], 'Reply with the doc.', 'short');
    assert.match(inl, /inline/);
    assert.equal(inl, systemPrompt(['doc-detective-inline'], 'Reply with the doc.', 'short'));
  });
});

describe('backendInfo', () => {
  it('records a short prompt, and leaves full-prompt runs as they were', () => {
    const a = { backend: 'openai', baseUrl: 'u', guided: false };
    assert.deepEqual(backendInfo(a), { backend: 'openai', base_url: 'u', guided: false });
    assert.deepEqual(backendInfo({ ...a, prompt: 'short' }), { backend: 'openai', base_url: 'u', guided: false, prompt: 'short' });
  });
});
