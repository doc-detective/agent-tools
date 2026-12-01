// The `--backend openai` path for the spec-generation and inline evals: one chat
// completion against an OpenAI-compatible server (llama.cpp's `llama-server`, by
// default on 127.0.0.1:8080), with no tools. The skill's SKILL.md and references
// are the system prompt, and the runner writes the reply into the workspace where
// the Claude Code session would have, so the same grade runs on it.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createRequire } from 'node:module';
import { PLUGIN_DIR } from './claude-run.mjs';

export const DEFAULT_BASE_URL = 'http://127.0.0.1:8080/v1';
// Sent as a bearer token when set, for a server started with `--api-key`.
export const API_KEY_ENV = 'EVAL_OPENAI_API_KEY';

/**
 * Qwen-style reasoning: `<think>…</think>` before the answer. The opening tag may be
 * in the chat template rather than the output, and a reply cut off mid-thought has
 * no closing tag, so it's all reasoning.
 */
export function splitThink(text) {
  const s = String(text ?? '');
  const close = s.indexOf('</think>');
  if (close >= 0) {
    const reasoning = s.slice(0, close).replace(/^\s*<think>/, '');
    // Drop only the chat template's separator (up to two line breaks): a document's own leading
    // blank line, indentation, and final newline are part of it.
    return { content: s.slice(close + '</think>'.length).replace(/^\r?\n(?:\r?\n)?/, ''), reasoning, reasoning_chars: reasoning.length };
  }
  const open = s.match(/^\s*<think>/);
  if (open) { const reasoning = s.slice(open[0].length); return { content: '', reasoning, reasoning_chars: reasoning.length }; }
  return { content: s, reasoning: '', reasoning_chars: 0 };
}

/** The JSON object in a reply: bare, in a fenced block, or between the outermost braces. */
export function extractJson(text) {
  const s = String(text ?? '').trim();
  if (!s) return { error: "Couldn't parse the response: it's empty." };
  const fenced = s.match(/```[\w-]*[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```/);
  const first = s.indexOf('{'), last = s.lastIndexOf('}');
  const tries = [s, fenced?.[1], first >= 0 && last > first ? s.slice(first, last + 1) : null].filter(Boolean);
  let error;
  for (const t of tries) {
    try {
      const json = JSON.parse(t);
      if (json && typeof json === 'object' && !Array.isArray(json)) return { json };
      error = "Couldn't use the response: it's JSON, but not an object.";
    } catch (e) { error ??= `Couldn't parse the response as JSON: ${String(e.message).replace(/\.$/, '')}.`; }
  }
  return { error };
}

/** A reply that wraps the whole document in one code fence, unwrapped. A document that itself starts with that fence line is left alone. */
export function unwrapDocument(text, original) {
  const lines = String(text).replace(/\r\n/g, '\n').replace(/\s+$/, '').split('\n');
  const fence = lines[0]?.match(/^(`{3,}|~{3,})[\w-]*\s*$/)?.[1];
  const docFirst = String(original).replace(/\r\n/g, '\n').split('\n')[0];
  if (fence && lines.length >= 2 && lines.at(-1).trim() === fence && lines[0] !== docFirst)
    return lines.slice(1, -1).join('\n') + '\n';
  return text;
}

/** What each results row records about the backend; with the model, the variant's run.json. */
export const backendInfo = a => a.backend === 'openai'
  ? { backend: 'openai', base_url: a.baseUrl, guided: a.guided, ...(a.prompt === 'short' ? { prompt: 'short' } : {}) }
  : { backend: 'claude' };

/** The served model id a variant's earlier rows pinned, for `runOpenAI({ pin })`, or `{ error }` when they disagree. */
export function servedPin(resultsText) {
  const TORN = Symbol();
  const all = String(resultsText ?? '').split('\n').filter(l => l.trim())
    .map((l, i, a) => { try { return JSON.parse(l).served_model; } catch { return i === a.length - 1 ? TORN : undefined; } });
  // A torn last line (the run stopped mid-write) is left to the runners' own recovery.
  if (all.at(-1) === TORN) all.pop();
  // A row that can't name its model can't be checked against the others.
  if (all.some(id => !id)) return { error: 'it has a row with no served model' };
  const ids = [...new Set(all)];
  if (ids.length > 1) return { error: `its rows come from ${ids.map(i => `\`${i}\``).join(' and ')}` };
  return ids.length ? { served: ids[0] } : {};
}

/**
 * Why a variant can't be resumed with these run settings, or null. A variant holds rows
 * from one backend and model; rows from before run.json existed came from Claude.
 */
export function resumeConflict(prevRun, resultsText, runInfo) {
  if (prevRun != null) return prevRun === runInfo ? null : `its run.json records ${prevRun.replace(/\s+/g, ' ')}`;
  const rows = String(resultsText ?? '').split('\n').filter(l => l.trim());
  if (!rows.length) return null;
  const info = JSON.parse(runInfo);
  if (info.backend !== 'claude') return 'it has Claude rows and no `run.json`';
  if (!info.model) return 'it has rows and no `run.json`, so pass `--model` to check them';
  // The runners' rule: the requested id, or its dated snapshot (`claude-x-20260101`).
  const base = info.model.replace(/-latest$|-0$/, '');
  const same = m => m === info.model || (m.startsWith(base) && /^[-@](\d{8}|\d{4}-\d{2}-\d{2})$/.test(m.slice(base.length)));
  for (const l of rows) {
    let m; try { m = JSON.parse(l).model; } catch {}
    if (typeof m !== 'string' || !m) return 'it has a row with no model and no `run.json`';
    if (!same(m)) return `it has rows from \`${m}\` and no \`run.json\``;
  }
  return null;
}

/** Per-row extras from an openai run: the server's model id, reasoning length, and why the reply didn't parse. */
export const openaiPerf = run => 'reasoning_chars' in run
  ? { served_model: run.served_model, reasoning_chars: run.reasoning_chars, ...(run.parse_error ? { parse_error: run.parse_error } : {}) }
  : {};

export function buildRequest({ model, system, user, schema }) {
  return {
    ...(model ? { model } : {}),
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    // Streamed: Node's fetch gives up on response headers after 300s, and a non-streamed
    // reply sends none until the model finishes reasoning. A stream sends them at once.
    stream: true,
    stream_options: { include_usage: true },
    // llama.cpp turns a json_schema response_format into a grammar.
    ...(schema ? { response_format: { type: 'json_schema', json_schema: { name: 'doc_detective_spec', schema } } } : {}),
  };
}

// Keywords that only annotate, or that a grammar can't express (llama.cpp skips or
// rejects them). Dropping a constraint only loosens the grammar; the grade still
// validates the spec by running it.
const DROP = new Set(['description', 'title', 'examples', 'default', '$comment', '$id', '$schema', 'readOnly', 'deprecated',
  'markdownDescription', 'errorMessage', 'transform', 'dynamicDefaults', 'components',
  'if', 'then', 'else', 'not', 'pattern', 'format']);
const NAME_MAPS = new Set(['properties', 'patternProperties', 'definitions', '$defs', 'dependentSchemas']);
function strip(node, namesHere) {
  if (Array.isArray(node)) return node.map(n => strip(n, false));
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (!namesHere && DROP.has(k)) continue;
    out[k] = !namesHere && (k === 'enum' || k === 'const') ? v : strip(v, !namesHere && NAME_MAPS.has(k));
  }
  return out;
}

let cachedSchema;
/** doc-detective-common's `spec_v3`, which ships dereferenced, cut down for a grammar. */
export function guidedSchema() {
  return (cachedSchema ??= strip(createRequire(import.meta.url)('doc-detective-common').schemas.spec_v3, false));
}

/** Each skill's SKILL.md from the built plugin, then its references, then the instruction. */
export function skillPrompt(skills, instruction) {
  const parts = [];
  for (const name of skills) {
    const dir = join(PLUGIN_DIR, 'skills', name);
    parts.push(`<file path="skills/${name}/SKILL.md">\n${readFileSync(join(dir, 'SKILL.md'), 'utf8')}\n</file>`);
    const refs = join(dir, 'references');
    if (existsSync(refs))
      for (const f of readdirSync(refs).sort())
        parts.push(`<file path="skills/${name}/references/${f}">\n${readFileSync(join(refs, f), 'utf8')}\n</file>`);
  }
  return `${parts.join('\n\n')}\n\n${instruction}\n`;
}

// `--prompt short`: a few lines naming the task instead of the skill files, for a model
// fine-tuned on the task (training records use the same prompt; see evals/training-data).
const SHORT = {
  'doc-detective-generate': "You turn documentation procedures into Doc Detective test specs: JSON objects whose tests' steps check each documented action and result.",
  'doc-detective-inline': "You add Doc Detective inline tests to documentation: test and step comments in the document's own markup, placed beside the text each step checks.",
};

/** The system prompt: the skill files (`full`), or the short task line for a fine-tuned model. */
export function systemPrompt(skills, instruction, prompt = 'full') {
  return prompt === 'short' ? `${SHORT[skills[0]]}

${instruction}
` : skillPrompt(skills, instruction);
}

/** A streamed completion folded back into the non-streamed response shape. */
async function readStream(body) {
  let model = null, usage, finish_reason = null, content = '', reasoning_content = '', buf = '';
  const decoder = new TextDecoder();
  const take = line => {
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    const ev = JSON.parse(payload);
    model = ev.model ?? model;
    if (ev.usage) usage = ev.usage;
    const ch = ev.choices?.[0];
    if (!ch) return;
    content += ch.delta?.content ?? '';
    reasoning_content += ch.delta?.reasoning_content ?? '';
    finish_reason = ch.finish_reason ?? finish_reason;
  };
  for await (const chunk of body) {
    buf += decoder.decode(chunk, { stream: true });
    const lines = buf.split(/\r?\n/);
    buf = lines.pop();
    lines.forEach(take);
  }
  take(buf + decoder.decode());
  // A finished completion always sends a finish_reason; without one, the reply is partial.
  if (finish_reason == null) throw new Error('no finish event');
  return { model, usage, choices: [{ message: { content, reasoning_content }, finish_reason }] };
}

/**
 * One chat completion. Resolves with the reply and its usage in the Claude path's
 * shape (cost 0); rejects with `status` on 429/5xx so the runner's backoff retries,
 * and with failure_class `harness` or `timeout` otherwise, so the case lands in
 * errors.jsonl rather than counting against the model.
 */
export async function runOpenAI({ baseUrl = DEFAULT_BASE_URL, model, apiKey = process.env[API_KEY_ENV], system, user, schema, timeoutS = 0, fetchImpl = fetch, pin }) {
  const url = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const body = buildRequest({ model, system, user, schema });
  const signal = timeoutS > 0 ? AbortSignal.timeout(timeoutS * 1000) : undefined;
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST', signal, body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
    });
  } catch (e) {
    if (signal?.aborted) throw Object.assign(new Error(`Couldn't get a completion from ${url} within ${timeoutS}s. Raise \`--timeout-s\`.`), { failure_class: 'timeout' });
    throw Object.assign(new Error(`Couldn't reach ${url} (${e?.cause?.code ?? e?.message ?? 'unknown cause'}). Start the server or set \`--base-url\`.`), { failure_class: 'harness' });
  }
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 300).replace(/\s+/g, ' ');
    const e = new Error(`Couldn't get a completion from ${url}: HTTP ${res.status} ${detail}`.trimEnd().replace(/\.?$/, '.'));
    if (res.status === 429 || res.status >= 500) e.status = res.status;
    else e.failure_class = 'harness';
    throw e;
  }
  let data;
  try {
    data = /text\/event-stream/.test(res.headers.get('content-type') ?? '') ? await readStream(res.body) : await res.json();
  } catch (e) {
    if (signal?.aborted) throw Object.assign(new Error(`Couldn't get a completion from ${url} within ${timeoutS}s. Raise \`--timeout-s\`.`), { failure_class: 'timeout' });
    throw Object.assign(new Error(`Couldn't read the completion from ${url}: the stream ended early (${e?.cause?.code ?? e?.message ?? 'unknown cause'}).`), { failure_class: 'harness' });
  }
  // llama-server reports its model file (`C:/models/Qwen3.5-4B-Q8_0.gguf`), not the requested name, so
  // the runners' exact-id check can't see a swap. Accept a served id whose file name contains the requested one.
  const served = data?.model;
  const usage = { input_tokens: data?.usage?.prompt_tokens ?? 0, output_tokens: data?.usage?.completion_tokens ?? 0,
                  cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  const substitution = msg => Object.assign(new Error(`Couldn't use the completion: ${msg}.`), { failure_class: 'serving_substitution', model: served ?? null, usage });
  if (model && served && served !== model && !basename(served).toLowerCase().includes(model.toLowerCase()))
    throw substitution(`the server ran \`${served}\`, not \`${model}\``);
  // A name can match several files (`qwen` in a 4B and an 8B), so a variant also pins the exact id it first saw.
  if (pin) {
    if (!served) throw substitution('the server reported no model, so the variant can\'t pin one');
    if (pin.served && served !== pin.served) throw substitution(`the server ran \`${served}\`, but this variant ran \`${pin.served}\``);
    pin.served ??= served;
  }
  const choice = data?.choices?.[0] ?? {};
  const msg = choice.message ?? {};
  // llama-server's --reasoning-format puts reasoning in reasoning_content; then the content is all
  // answer, even if it contains `</think>`. Otherwise the reasoning is inline.
  const separate = String(msg.reasoning_content ?? '');
  const think = separate ? { content: String(msg.content ?? ''), reasoning: '', reasoning_chars: 0 } : splitThink(msg.content);
  return {
    model: model ?? data?.model ?? null,
    served_model: data?.model ?? null,
    content: think.content,
    reasoning: [separate, think.reasoning].filter(Boolean).join('\n'),
    reasoning_chars: separate.length + think.reasoning_chars,
    finish_reason: choice.finish_reason ?? null,
    // The runners' `max_tokens` rule is Claude's name for this; the report keys on `status`.
    ...(choice.finish_reason === 'length' ? { status: 'truncated' } : {}),
    usage,
    cost_usd_reported: 0,
  };
}
