#!/usr/bin/env node
// Inspect eval: the hooks for evals/lib/runner.mjs. See grade.mjs for the cases, the variant,
// the workspace, and the grade.
//
//   DD_REPO=<built doc-detective> PLUGIN_DIR=<built plugins/doc-detective> \
//     node evals/inspect/run-eval.mjs --flow .claude/hillclimb/inspect --variant baseline --model claude-sonnet-5-5 --reps 3

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runEval } from '../lib/runner.mjs';

// Loaded only after the harness gate approves them: importing a module runs its top-level code.
let runClaude, removeWorkspace, loadCases, variantInfo, makeWorkspace, makeShim, collect, gradeRun, ensureServers, harness;

// Assigned on first use, before any await, so workers share one check and one server start.
let variant = null, servers = null;
// A failed cleanup (EPERM while Chrome still holds the workspace) mustn't replace the run's result or error.
const tryRemove = dir => { try { removeWorkspace(dir); } catch (e) { console.error(`Couldn't remove ${dir}: ${e?.code ?? 'unknown error'}.`); } };

runEval({
  runnerFile: fileURLToPath(import.meta.url),
  async loadEvalModules() {
    ({ runClaude } = await import('../lib/claude-run.mjs'));
    ({ removeWorkspace, loadCases, variantInfo, makeWorkspace, makeShim, collect, gradeRun, harness } = await import('./grade.mjs'));
    ({ ensureServers } = await import('../spec-generation/grade.mjs'));
  },
  // Runs before the workers start: an unset variant refuses the run. A variant that's set but
  // broken (DD_REPO pointing nowhere) fails each case into errors.jsonl before any session.
  async loadCases() {
    if (!process.env.DD_REPO || !process.env.PLUGIN_DIR)
      throw new Error('Set DD_REPO to a built doc-detective checkout and PLUGIN_DIR to a built plugin dir (see evals/README.md).');
    return loadCases();
  },
  async runCase(c, ctx) {
    if (!ctx.model) throw harness('Pass --model.');
    const v = await (variant ??= Promise.resolve().then(() => variantInfo()));
    await (servers ??= ensureServers());
    if (Date.now() >= ctx.deadline) throw Object.assign(new Error('wall-clock ceiling exceeded before the session started'), { failure_class: 'timeout' });
    const ws = makeWorkspace(c);
    let shim, run;
    try {
      shim = makeShim(c, v);
      run = await runClaude({
        prompt: c.prompt, cwd: ws, model: ctx.model, env: shim.env,
        pluginDir: v.plugin.dir, denyDirs: [v.dd.repo],
        disallowedTools: ['WebFetch', 'WebSearch'],
      });
      if (run.result_subtype === 'no_result')
        throw Object.assign(new Error(`claude exited ${run.exitCode} without a final result`), { failure_class: 'incomplete' });
      if (!run.model) throw Object.assign(new Error('the session reported no model'), { failure_class: 'serving_substitution' });
      const finalText = run.finalText ?? run.transcript.filter(t => t.role === 'assistant' && t.content).at(-1)?.content ?? '';
      // The runner has already given up on a case past its deadline; don't start a replay for it.
      const facts = await collect(c, ws, v, { finalText, toolCalls: run.toolCalls, inspectLog: readFileSync(shim.log, 'utf8') },
        undefined, { deadline: ctx.deadline });
      return {
        output: finalText,
        model: run.model, usage: run.usage,
        stop_reason: run.result_subtype,
        transcript: [{ role: 'user', content: c.prompt }, ...run.transcript,
          { role: 'tool_result', content: `[grader] spec ${facts.spec.rel ?? 'none'}; replay exit ${facts.dd?.code ?? '-'} ${JSON.stringify(facts.dd?.summary ?? null)}; inspect ${JSON.stringify(facts.inspect)}` }],
        tool_calls: run.toolCalls.length,
        num_turns: run.num_turns,
        cc_cost_usd: run.cost_usd_reported,
        facts,
        variant: v,
      };
    } catch (e) {
      // A billed session keeps its model and usage on the error row, whatever failed after it.
      if (run && e && typeof e === 'object') { e.model ??= run.model; e.usage ??= run.usage; }
      throw e;
    } finally {
      tryRemove(ws);
      if (shim) tryRemove(shim.root);
    }
  },
  // No pairwise reference here.
  gradeCase: (c, run) => gradeRun(c, run.facts),
  perfFrom: run => ({
    tool_calls: run.tool_calls, turns: run.num_turns,
    inspect_requests: run.facts.inspect.requests, inspect_errors: run.facts.inspect.errors,
    inspect_sessions: run.facts.inspect.sessions, cc_cost_usd: run.cc_cost_usd,
    dd: { sha: run.variant.dd.sha, dirty: run.variant.dd.dirty, version: run.variant.dd.version, repo: run.variant.dd.repo },
    plugin: { sha: run.variant.plugin.sha, dirty: run.variant.plugin.dirty, skills: run.variant.plugin.skills, dir: run.variant.plugin.dir },
  }),
});
