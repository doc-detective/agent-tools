#!/usr/bin/env node
// Context for the automated PR review (doc-detective ADR 01291): which round this is, the
// commit the bot last reviewed, the findings it already posted, and how much
// effort the diff warrants. Runs before claude-code-action in
// .github/workflows/claude-pr-review.yml.
//
// CLI: node scripts/review-context.mjs <owner/repo> <pr> <findings-file>
// Writes round, last_sha, effort, model, findings_file, approve_allowed to
// $GITHUB_OUTPUT.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const BOT = "claude[bot]";

// A review counts as a round once submitted. PENDING is the action's own
// in-flight draft; DISMISSED was withdrawn.
const submittedBy = (reviews, bot) =>
  reviews.filter((r) => r.user?.login === bot && r.state !== "PENDING" && r.state !== "DISMISSED");

function reviewRound(reviews, bot) {
  const mine = submittedBy(reviews, bot);
  return { round: mine.length + 1, lastSha: mine.at(-1)?.commit_id ?? "" };
}

const PROSE = /\.(md|mdx)$/i;
const DEEP = [
  /^src\/hooks\//,
  /^src\/lsp\//,
  /^src\/skills\/[^/]+\/scripts\//,
  /^\.github\/workflows\//,
  /^build\.js$/,
];

// Empty means the file list couldn't be read: review at the default effort
// rather than skip.
function reviewEffort(files) {
  if (files.some((f) => DEEP.some((re) => re.test(f)))) return "deep";
  if (files.length > 0 && files.every((f) => PROSE.test(f))) return "light";
  return "standard";
}

// Inline findings, plus the last summary: before doc-detective ADR 01290 the bot listed
// findings only in its review body.
function priorFindings(comments, bot, reviews = []) {
  const inline = comments
    .filter((c) => c.user?.login === bot && !c.in_reply_to_id)
    .map((c) => {
      const where = c.line ? `${c.path}:${c.line}` : c.path;
      return `- ${where} ${String(c.body).split("\n")[0].trim()}`;
    });
  const summary = submittedBy(reviews, bot).at(-1)?.body?.trim();
  if (summary) inline.push(`Last review summary:\n${summary}`);
  return inline.join("\n");
}

// doc-detective ADR 01292: the bot may approve only a maintainer's PR. A bot author
// (Promptless, an app-opened agent PR) or an outside contributor needs a person.
const MAINTAINER = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const canApprove = (pr) => pr?.user?.type !== "Bot" && MAINTAINER.has(pr?.author_association);

// A stronger model for deep diffs only, as in doc-detective, where the
// reviewer test set scores the difference.
const MODEL = { light: "claude-sonnet-4-6", standard: "claude-sonnet-4-6", deep: "claude-opus-5-5" };

function ghPaged(path) {
  const out = execFileSync("gh", ["api", "--paginate", "--slurp", path], { encoding: "utf8", maxBuffer: 1 << 28 });
  return JSON.parse(out).flat();
}

function main() {
  const [repo, pr, findingsFile] = process.argv.slice(2);
  if (!repo || !pr || !findingsFile) {
    console.error("usage: review-context.mjs <owner/repo> <pr> <findings-file>");
    process.exit(2);
  }
  const base = `repos/${repo}/pulls/${pr}`;
  const reviews = ghPaged(`${base}/reviews`);
  const { round, lastSha } = reviewRound(reviews, BOT);
  let files = [];
  try {
    files = ghPaged(`${base}/files`).map((f) => f.filename);
  } catch (err) {
    console.error(`Couldn't list PR files, so reviewing at standard effort: ${err.message}`);
  }
  const effort = reviewEffort(files);
  // Fail closed: if the PR can't be read, the bot doesn't approve.
  let approveAllowed = false;
  try {
    approveAllowed = canApprove(ghPaged(base)[0]);
  } catch (err) {
    console.error(`Couldn't read the PR, so the bot won't approve: ${err.message}`);
  }
  fs.writeFileSync(findingsFile, priorFindings(ghPaged(`${base}/comments`), BOT, reviews) || "(none)\n");
  const out = { round, last_sha: lastSha, effort, model: MODEL[effort], findings_file: findingsFile, approve_allowed: approveAllowed };
  const lines = Object.entries(out).map(([k, v]) => `${k}=${v}`).join("\n") + "\n";
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, lines);
  process.stdout.write(lines);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}

export { reviewRound, reviewEffort, priorFindings, canApprove };
