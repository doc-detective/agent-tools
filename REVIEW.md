# Review guidance

Rules for anyone reviewing a PR in this repo, automated or human. This file says what matters and
how to report it.

## What failure looks like here

| Area | It's broken when… |
|---|---|
| Hooks (`src/hooks/**`) | A hook blocks a valid edit, misses an invalid spec, or crashes the session. Or it handles one host agent's input format but not another's. |
| Skills, commands, agents (`src/skills/**`, `src/agents/**`, `commands/**`) | They tell an agent something the Doc Detective CLI or schema doesn't accept: a stale flag, path, action, or config key. |
| Skill scripts | They assume one shell or OS, or rewrite a user's file in a way that loses content. |
| LSP and MCP launchers (`src/lsp/**`, `src/mcp-servers.json`) | They fail on Windows, or start a version other than the one the plugin supports. |
| Built copies (`skills/`, `hooks/`, `agents/`, `commands/`, `plugins/doc-detective/`) | Someone edited them by hand, or they don't match `src/`. |
| Version pins | `npx doc-detective` runs without a major version pin. |
| Evals (`evals/**`) | A grader passes a wrong answer, or a case gives the answer away. |
| CI and release (`.github/workflows/**`, `.releaserc.json`) | A gate is skipped, or a release ships without its tests. |

## Skip

Don't review the content of built copies. Check only that they were rebuilt when `src/` changed.
Skip `package-lock.json`, eval run records, and `.claude/hillclimb/**`.

Don't raise:

- Style or formatting with no effect on behavior.
- A choice a comment or ADR already explains, unless you show it's wrong.
- A PR description that lags the code.

## Findings

- Tag every finding with one of:
  - **Important**: a bug this PR introduces or makes worse. Fix it, or resolve it with a reason.
  - **Nit**: minor and optional. Post at most 3 nits per review. Drop the rest.
  - **Pre-existing**: a real bug the PR didn't introduce. It doesn't block.
- Cite file:line evidence for every finding: the line that's wrong, and what proves it.
  Don't guess from a name.
- Flag the class of bug, not one line. If the same mistake appears elsewhere in the diff, say where.
- For a bug fix, check that it fixes the root cause in the shared code, not one caller's symptom.
- Don't repeat a finding from an earlier review on this PR. On a later round, review only what
  changed since the last reviewed commit, and say so.
- From the 4th round, post only new **Important** findings. Ask the author to step back and
  reconsider the approach.
- Security findings come from a separate review and are tagged **Security**. Treat them like
  **Important**.

## Summary format

Open the review body with the count, for example "2 Important, 1 Nit, 0 Pre-existing". Then list
one line per finding with its file:line link. If earlier **Important** threads are still open, link
them and add their count to the first line. If there's nothing to fix and none are open, say
"Nothing to fix" and stop. Don't add praise or a recap of the diff.

## For authors

- Fix each finding, or reply with a reason, then resolve its thread.
- Before you resolve a bot finding, reply with its outcome and a reason. Use one of
  `outcome: fixed`, `outcome: wrong`, `outcome: intentional`, or `outcome: didn't matter`.
  The weekly review metrics count these.
- If a bug the reviewer should have caught reaches `main`, add a rule here or a test with the fix.
