// LLM judge for a session's final report: `claude -p` on Haiku with no tools and no
// settings, against a rubric. The system prompt is a parameter so each eval can say
// what the report is about.

import { spawn } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const JUDGE_MODEL = 'claude-haiku-4-5';
const JUDGE_TIMEOUT_MS = 180_000;
const HERE = dirname(fileURLToPath(import.meta.url));

/** Ask the judge whether `report` meets `rubric`. Returns { pass, reason, model, usage, cost_usd }. */
export function judge(rubric, report, system) {
  const prompt = `Rubric:\n${rubric}\n\nReport:\n<report>\n${report}\n</report>`;
  const args = ['-p', prompt, '--model', JUDGE_MODEL, '--output-format', 'json', '--setting-sources', '',
                '--strict-mcp-config', '--tools', '', '--no-session-persistence', '--system-prompt', system];
  return new Promise((resolvePromise, reject) => {
    const child = spawn('claude', args, { cwd: HERE, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '', timedOut = false;
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    // A hung judge would hold its caller forever; one call takes seconds.
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, JUDGE_TIMEOUT_MS);
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('close', code => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error(`judge timed out after ${JUDGE_TIMEOUT_MS / 1000}s`));
      let r;
      try { r = JSON.parse(out); } catch { return reject(Object.assign(new Error(`judge exited ${code}: ${(err || out).slice(0, 300)}`), { status: /overloaded|rate.?limit/i.test(err + out) ? 529 : undefined })); }
      const text = String(r.result ?? '');
      const v = verdict(text);
      const usage = r.usage ? { input_tokens: r.usage.input_tokens ?? 0, output_tokens: r.usage.output_tokens ?? 0,
        cache_read_input_tokens: r.usage.cache_read_input_tokens ?? 0, cache_creation_input_tokens: r.usage.cache_creation_input_tokens ?? 0 } : undefined;
      // No verdict is the judge's failure, not the report's: reject, so the case lands in
      // errors.jsonl instead of scoring FAIL. The billed judge usage rides on the error row.
      // Only an overloaded or rate-limited API error is retryable; a billed reply with no verdict
      // isn't, whatever its text says.
      if (r.is_error || !v) return reject(Object.assign(new Error(`judge gave no verdict${r.is_error ? ' (error)' : ''}: ${text.slice(0, 300)}`),
        { failure_class: 'judge', retryable: Boolean(r.is_error && /overloaded|rate.?limit/i.test(text)), judge_model: JUDGE_MODEL, judge_usage: usage }));
      resolvePromise({ pass: v.verdict === 'PASS', reason: v.reason ?? text.slice(0, 200), model: JUDGE_MODEL, usage, cost_usd: r.total_cost_usd });
    });
  });
}

/**
 * The judge's { verdict, reason }, or null when it gave none. Its JSON sometimes doesn't
 * parse (an unescaped quote in the reason); then a text that names exactly one verdict counts,
 * with no reason. JSON that parses but has no valid top-level verdict is no verdict.
 */
export function verdict(text) {
  let v;
  try { v = JSON.parse(text.match(/\{[\s\S]*\}/)?.[0] ?? ''); } catch {}
  if (v !== undefined) return v?.verdict === 'PASS' || v?.verdict === 'FAIL' ? v : null;
  const pass = /"verdict"\s*:\s*"PASS"/.test(text), fail = /"verdict"\s*:\s*"FAIL"/.test(text);
  return pass !== fail ? { verdict: pass ? 'PASS' : 'FAIL' } : null;
}
