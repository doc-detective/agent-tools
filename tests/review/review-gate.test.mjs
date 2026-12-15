// The review gate: what the Claude bot may approve, and what all-checks counts
// as passing.
import assert from "node:assert/strict";
import fs from "node:fs";
import { parse } from "yaml";
const test = it; // mocha
import { evaluate } from "../../scripts/all-checks.mjs";
import { canApprove, priorFindings, reviewEffort, reviewRound } from "../../scripts/review-context.mjs";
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
  const rerun = [run("a", "failure", { started_at: "2026-01-01" }), run("a", "success", { started_at: "2026-01-02" })];
  assert.equal(evaluate(rerun, []).state, "pass");
});

test("the bot may approve only a maintainer's pull request", () => {
  for (const author_association of ["OWNER", "MEMBER", "COLLABORATOR"]) {
    assert.equal(canApprove({ user: { type: "User" }, author_association }), true, author_association);
  }
  assert.equal(canApprove({ user: { type: "User" }, author_association: "CONTRIBUTOR" }), false);
  assert.equal(canApprove({ user: { type: "Bot" }, author_association: "MEMBER" }), false);
  assert.equal(canApprove(undefined), false);
});

test("review context counts rounds, lists earlier findings, and picks the effort", () => {
  const reviews = [
    { user: bot, state: "COMMENTED", commit_id: "one", body: "1 Important" },
    { user: bot, state: "DISMISSED", commit_id: "two" },
    { user: { login: "someone" }, state: "APPROVED", commit_id: "three" }
  ];
  assert.deepEqual(reviewRound(reviews, bot.login), { round: 2, lastSha: "one" });
  const found = priorFindings([{ user: bot, path: "a.js", line: 3, body: "**Nit** x\nmore" }], bot.login, reviews);
  assert.match(found, /a\.js:3 \*\*Nit\*\* x/);
  assert.match(found, /1 Important/);
  assert.equal(reviewEffort(["src/hooks/scripts/a.js", "README.md"]), "deep");
  assert.equal(reviewEffort(["README.md"]), "light");
  assert.equal(reviewEffort(["build-notes.txt"]), "standard");
  assert.equal(reviewEffort([]), "standard");
});

test("metrics count rounds to approval and the outcome on each finding", () => {
  const review = (state) => ({ user: bot, state });
  assert.equal(roundsToApproval([review("COMMENTED"), review("APPROVED"), review("APPROVED")]), 2);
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
  assert.equal(guard.if, "always() && steps.ctx.outputs.approve_allowed != 'true'");
  assert.match(guard.run, /dismissals/);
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
