// The review gate: what the Claude bot may approve, and what all-checks counts
// as passing.
import assert from "node:assert/strict";
import fs from "node:fs";
import { parse } from "yaml";
const test = it; // mocha
import { evaluate } from "../../scripts/all-checks.mjs";
import { canApprove, missingAgents, openFindings, priorFindings, reviewEffort, reviewModel, reviewRound, wasPosted } from "../../scripts/review-context.mjs";
import { outcomeTally, roundsToApproval } from "../../scripts/review-metrics.mjs";

// Every test runner here starts at the repo root.
const read = (file) => fs.readFileSync(file, "utf8");
const workflow = (file) => parse(read(`.github/workflows/${file}`));
const run = (name, conclusion, extra = {}) => ({ name, status: conclusion ? "completed" : "in_progress", conclusion, ...extra });
const bot = { login: "claude[bot]", type: "Bot" };

test("all-checks passes only when every other check finished well", () => {
  assert.equal(evaluate([run("a", "success"), run("b", "skipped"), run("c", "neutral")], []).state, "pass");
  assert.equal(evaluate([run("a", "success"), run("b", null)], []).state, "pending");
  for (const bad of ["failure", "cancelled", "timed_out", "action_required"]) {
    assert.equal(evaluate([run("a", "success"), run("b", bad)], []).state, "fail", bad);
  }
  assert.equal(evaluate([run("a", "success")], [{ context: "x", state: "failure" }]).state, "fail");
  assert.equal(evaluate([], []).state, "pending", "nothing has reported yet");
});

test("all-checks ignores itself and the Claude reviews, and keeps a re-run's newest result", () => {
  const ignored = ["all-checks", "review", "security-review"].map((n) => run(n, "failure"));
  assert.equal(evaluate([run("a", "success"), ...ignored], []).state, "pass");
  const rerun = [run("a", "failure", { id: 1, started_at: "2026-01-01" }), run("a", "success", { id: 2, started_at: "2026-01-02" })];
  assert.equal(evaluate(rerun, []).state, "pass");
});

test("all-checks can't miss a failure behind a shared name or a skipped re-run", () => {
  const first = { id: 1, started_at: "2026-01-01" };
  const later = { id: 2, started_at: "2026-01-02" };
  const twoWorkflows = [run("lint", "failure", { ...first, workflow: 1 }), run("lint", "success", { ...later, workflow: 2 })];
  assert.equal(evaluate(twoWorkflows, []).state, "fail");
  assert.equal(evaluate([run("a", "failure", first), run("a", "skipped", later)], []).state, "fail");
});

test("the bot may approve only a pull request from someone who can push", () => {
  const user = { type: "User" };
  assert.equal(canApprove({ user }, "admin"), true);
  assert.equal(canApprove({ user }, "write"), true);
  assert.equal(canApprove({ user }, "read"), false);
  assert.equal(canApprove({ user: { type: "Bot" } }, "admin"), false);
  assert.equal(canApprove(undefined, "admin"), false);
  assert.equal(canApprove({ user }, "admin", "failure"), false, "the security pass failed");
});

test("open findings are the bot's unresolved Important and Security threads", () => {
  const thread = (body, isResolved = false) => ({ isResolved, path: "a.js", line: 1, comments: { nodes: [{ body, author: { login: "claude" } }] } });
  const threads = [thread("**Important**: x"), thread("**Security** y"), thread("**Nit** z"), thread("**Important** done", true)];
  assert.deepEqual(openFindings(threads), ["- a.js:1 **Important**: x", "- a.js:1 **Security** y"]);
});

test("review context counts rounds, lists earlier findings, and picks the effort", () => {
  const reviews = [
    { user: bot, state: "COMMENTED", commit_id: "one", body: "1 Important" },
    { user: bot, state: "DISMISSED", commit_id: "two", body: "1 Important, approved" },
    { user: bot, state: "COMMENTED", commit_id: "two", body: "" },
    { user: bot, state: "COMMENTED", commit_id: "three", body: "No security findings" },
    { user: { login: "someone" }, state: "APPROVED", commit_id: "four" }
  ];
  assert.deepEqual(reviewRound(reviews, bot.login), { round: 3, lastSha: "two" });
  // A rejected review doesn't cover its commit, so a re-run starts further back.
  assert.deepEqual(reviewRound(reviews, bot.login, (sha) => sha === "one"), { round: 3, lastSha: "one" });
  assert.deepEqual(reviewRound(reviews, bot.login, () => false), { round: 3, lastSha: "" });
  const found = priorFindings([{ user: bot, path: "a.js", line: 3, body: "**Nit** x\nmore" }], bot.login, reviews);
  assert.match(found, /a\.js:3 \*\*Nit\*\* x/);
  assert.match(found, /1 Important, approved/);
  assert.equal(reviewEffort(["src/hooks/scripts/a.js", "README.md"]), "deep");
  assert.equal(reviewEffort(["README.md"]), "light");
  assert.equal(reviewEffort(["build-notes.txt"]), "standard");
  assert.equal(reviewEffort([]), "standard");
});

test("sensitive paths, and every path that needs a code owner, get Opus", () => {
  const owned = read(".github/CODEOWNERS").match(/^\/\S+/gm);
  assert.ok(owned.length > 3);
  for (const p of owned) {
    const file = p.slice(1).replace(/\*/g, "x").replace(/\/$/, "/x");
    assert.equal(reviewEffort([file]), "deep", file);
  }
  assert.equal(reviewModel(["README.md", "src/skills/a/scripts/b.mjs"]), "claude-opus-5-5");
  for (const files of [["agents/doc-detective-specialist.md", "README.md"], ["scripts/validate-skills.sh"], []]) assert.equal(reviewModel(files), "claude-sonnet-5-5");
  assert.equal(read(".github/workflows/claude-pr-review.yml").match(/--model \$\{\{ steps\.ctx\.outputs\.model \}\}/g).length, 2);
});

test("a review counts as posted only if this run submitted the right kind on the head commit", () => {
  const want = { head: "h1", since: "2026-01-01T10:00:00Z", kind: "review" };
  const posted = (over) => [{ user: bot, state: "COMMENTED", commit_id: "h1", submitted_at: "2026-01-01T10:05:00Z", body: "Nothing to fix", ...over }];
  assert.equal(wasPosted(posted(), want), true);
  assert.equal(wasPosted(posted({ body: "No security findings" }), { ...want, kind: "security" }), true);
  for (const over of [{ commit_id: "h0" }, { submitted_at: "2026-01-01T09:00:00Z" }, { body: "1 Security finding" }, { state: "PENDING" }, { body: "" }, { user: { login: "me" } }]) {
    assert.equal(wasPosted(posted(over), want), false, JSON.stringify(over));
  }
});

test("metrics count rounds to approval and the outcome on each finding", () => {
  const review = (state) => ({ user: bot, state });
  assert.equal(roundsToApproval([review("COMMENTED"), review("APPROVED"), review("APPROVED")]), 2);
  assert.equal(roundsToApproval([review("COMMENTED"), review("DISMISSED"), review("COMMENTED"), review("APPROVED")]), 2);
  const { counts, wrong } = outcomeTally([
    { id: 1, user: bot, body: "**Important** a" },
    { id: 2, in_reply_to_id: 1, user: { login: "me" }, body: "outcome: wrong, it's handled" },
    { id: 3, user: bot, body: "**Nit** b" }
  ]);
  assert.equal(counts.wrong, 1);
  assert.equal(counts.untagged, 1);
  assert.deepEqual(wrong, ["**Important** a"]);
});

test("the review workflow can't request changes, and dismisses an approval the context didn't allow", () => {
  const { steps } = workflow("claude-pr-review.yml").jobs.review;
  const prompt = steps.find((s) => s.id === "claude").with.prompt;
  assert.match(prompt, /REVIEW\.md/);
  assert.match(prompt, /steps\.ctx\.outputs\.approve_allowed/);
  assert.doesNotMatch(prompt, /event\s*=\s*REQUEST_CHANGES/);
  const guard = steps.find((s) => s.id === "approval-guard");
  assert.equal(guard.if, "always() && (steps.ctx.outputs.approve_allowed != 'true' || steps.agents.outcome != 'success')");
  // all-checks ignores this job, so failing it alone wouldn't stop the approval.
  const agents = steps.find((s) => s.id === "agents");
  assert.equal(agents.if, "${{ !cancelled() && steps.claude.outputs.execution_file != '' }}");
  assert.match(agents.run, /review-context\.mjs" agents "\$LOG" "\$EFFORT"/);
  assert.ok(steps.indexOf(agents) > steps.findIndex((s) => s.id === "claude") && steps.indexOf(guard) > steps.indexOf(agents));
  assert.equal(workflow("claude-pr-review.yml").jobs.review.permissions.checks, "read");
  assert.match(guard.run, /dismissals/);
});

test("both Claude jobs use the action's own tool names, run in order, and fail if nothing was posted", () => {
  // The action starts github-mcp-server v0.17.1 as `github`. Calls to a newer
  // release's names are refused, and its pending-review tools fail from the
  // bot's second review on a PR.
  const tools = /^mcp__github(__get_(pull_request(_diff|_review_comments)?|issue)|__create_and_submit_pull_request_review|_inline_comment__create_inline_comment)$/;
  const { jobs } = workflow("claude-pr-review.yml");
  assert.equal(jobs.review.needs, "security-review");
  for (const job of ["review", "security-review"]) {
    const claude = jobs[job].steps.find((s) => s.id === "claude").with;
    const named = (text) => text.match(/mcp__github\w+/g) ?? [];
    for (const tool of named(claude.prompt + claude.claude_args)) assert.match(tool, tools, job);
    for (const tool of named(claude.prompt)) assert.ok(named(claude.claude_args).includes(tool), `${job}: ${tool}`);
    assert.ok(jobs[job].steps.some((s) => s.name === "Fail if no review was posted"), job);
  }
});

test("CODEOWNERS covers the gate, has no catch-all, and names only paths that exist", () => {
  const paths = read(".github/CODEOWNERS")
    .split("\n")
    .filter((l) => l.trim() && !l.startsWith("#"))
    .map((l) => l.split(/\s+/)[0]);
  for (const p of ["/.github/workflows/", "/.github/CODEOWNERS", "/scripts/review-context.mjs", "/scripts/all-checks.mjs"]) {
    assert.ok(paths.includes(p), p);
  }
  assert.ok(!paths.includes("*"));
  for (const p of paths.filter((p) => !p.includes("*"))) assert.ok(fs.existsSync(`.${p}`), p);
});

test("all-checks and every test workflow it waits for run in the merge queue", () => {
  for (const file of ["all-checks.yml","test-hooks.yml","test-lsp.yml","test-plugins.yml","validate-skills.yml"]) {
    assert.ok("merge_group" in workflow(file).on, file);
  }
});

test("a review has to run its finders, and its verifiers once it has a finding", () => {
  const use = (name, id = "x") => ({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "tool_use", id, name }] } });
  const agents = (n, is_error = false, parent_tool_use_id = null) =>
    Array.from({ length: n }, (_, i) => [
      { ...use(i % 2 ? "Task" : "Agent", `t${i}`), parent_tool_use_id },
      { type: "user", parent_tool_use_id, message: { content: [{ type: "tool_result", tool_use_id: `t${i}`, is_error }] } }
    ]).flat();
  const finding = use("mcp__github_inline_comment__create_inline_comment");
  assert.equal(missingAgents([], "standard"), 3);
  assert.equal(missingAgents(agents(3), "standard"), 0);
  assert.equal(missingAgents([...agents(3), finding], "standard"), 1);
  assert.equal(missingAgents(agents(4), "deep"), 0);
  assert.equal(missingAgents([...agents(4), finding], "deep"), 3);
  assert.equal(missingAgents([finding], "light"), 0);
  assert.equal(missingAgents(agents(3, true), "standard"), 3, "a launch that failed ran nothing");
  assert.equal(missingAgents(agents(3, false, "toolu_1"), "standard"), 3, "nested launches don't count");
  assert.equal(missingAgents([], ""), 3, "an unknown effort counts as standard");
});
