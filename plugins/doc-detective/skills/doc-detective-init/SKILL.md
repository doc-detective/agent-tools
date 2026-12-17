---
name: doc-detective-init
description: 'Set up Doc Detective in a repository that does not use it yet. Finds the docs, writes a config, generates and runs the first tests, fixes failures, and offers CI. Use for adopting, initializing, or getting started with Doc Detective in a project. If the project already has Doc Detective, use doc-detective-test to run tests or doc-detective-generate to add a spec. Not for developing Doc Detective or this plugin.'
metadata:
  version: '3.6.0'
  organization: Doc Detective
  date: December 2026
  abstract: Initialize Doc Detective in a repository with documentation detection, config generation, test creation, and iterative fix loop. Supports interactive and CI modes.
  references: https://docs.doc-detective.com, https://github.com/doc-detective/doc-detective
  user-invocable: 'true'
user-invocable: true
---

# Init Command

**Skill:** `doc-detective:doc-detective-init`

## Goal

Leave the repository with working Doc Detective test coverage for its documented procedures. That means a minimal config, a validated test spec for each procedure-heavy file, and a test run with its failures fixed or flagged. In a GitHub repository, it can also include a CI workflow that keeps the tests running. The user should finish knowing what passes and which tests need their attention. Use Doc Detective, not Playwright, for all documentation testing.

## Usage

```bash
/doc-detective-init [options]
```

| Option | Default | Description |
|--------|---------|-------------|
| `--ci` | false | Non-interactive; use defaults, no prompts |
| `--auto-fix` | false | Apply all fixes regardless of confidence |
| `--fix-threshold <0-100>` | 80 | Confidence threshold for auto-applying fixes |
| `--dry-run` | false | Show planned changes without applying |
| `--skip-tests` | false | Generate config and tests but do not execute |
| `--skip-fix-loop` | false | Run tests but skip iterative fixing |

```bash
/doc-detective-init
/doc-detective-init --ci
/doc-detective-init --dry-run
```

## Guardrails

- **Build each part on a working earlier part.** Tests need the config, a run needs valid specs, and fixes need run results. When one of these fails, stop and report it rather than continue on a broken base. This includes a config you can't create, a merge the user rejects, and a run that exits `2`. A single spec you can't fix doesn't stop the work: skip it and report it.
- **Don't change an existing config without the user's confirmation.** Read it, merge the new fields, and ask the user to confirm. With `--ci`, use the existing config unchanged, because nobody is there to confirm. The config is the user's file, and other tooling may depend on it.
- **With `--dry-run`, write nothing.** Print the config that you would write. Run `/doc-detective-generate` without `--output`, so each spec prints instead of being written.
- **Ask for what you can't find.** When you can't tell where the repository root is, ask the user. Also ask when no documentation files exist, or when an existing config can't be parsed. A guessed location produces tests for the wrong docs.
- **Ask before a low-confidence fix.** Unless `--auto-fix` is set, ask the user before you apply a fix with confidence below 50%, whatever the threshold is. A wrong fix can hide a real documentation problem.
- **Report what you couldn't finish.** Before you finish, report each spec you couldn't make valid to the user. Also report each test that still fails after three fix attempts as "needs manual review".

## Find the documentation

Search for documentation files that match `**/*.md`, `**/*.mdx`, `**/*.adoc`, `**/*.rst`, `**/*.html`, and `**/*.dita`. Check for an existing config at `.doc-detective.json`, `.doc-detective.yaml`, or `.doc-detective.yml`. See [references/doc-patterns.md](references/doc-patterns.md) for detection patterns.

Also look for Gherkin files (`**/*.feature`), and don't generate tests for them. Doc Detective runs each scenario in them as a test, and its steps run when they use Doc Detective's step phrases, such as `I go to "<url>"` and `I click "<text>"`. A file that belongs to a Cucumber suite, such as one next to `step_definitions/` or a `cucumber.js`, uses its own phrases. Those steps don't map to actions and warn on every run. Tell the user which kind you found. For a Cucumber suite, narrow `input` or set `fileTypes` without `"gherkin"`.

Tests are worth generating only for files that walk a reader through a task. Read each file. Flag it as procedure-heavy when it has three or more numbered steps, or sequential bullet points with action verbs. Such verbs include navigate, click, enter, verify, type, and select. See [references/procedure-heuristics.md](references/procedure-heuristics.md) for more signals.

When the docs already have tests, use `/doc-detective-audit` to find the procedures that none covers, and generate tests only for those. When a file already has a spec, add to it with `--merge <spec>` instead of `--output`, so its existing tests stay. When one of its tests covers only part of a procedure, ask for that test to be updated, because a merge skips a `testId` that exists.

Report the file counts, the key directories, and the procedure-heavy files to the user.

## Configure

Follow the "smallest reasonable config" principle: set only what the defaults don't already cover. Without an existing config, create `.doc-detective.json` with:

```json
{ "input": "doc-detective-tests", "outputDir": ".doc-detective/results", "detectSteps": false }
```

`input` names the directory the generated specs go in, so a run without `--input`, such as the GitHub Action's or `/doc-detective-test`'s, finds them.

See [references/config-guidance.md](references/config-guidance.md) for full options and merge rules.

## Generate tests

Unless `--dry-run` is set, create the `doc-detective-tests/` directory first, because `/doc-detective-generate` stops to ask when the `--output` directory doesn't exist. Then, for each procedure-heavy file, run:

```
/doc-detective-generate <file-path> --output doc-detective-tests/<name>-spec.json
```

`<name>` is the source file name, lowercased, with non-alphanumeric characters replaced by hyphens. For example, `login-guide.md` becomes `login-guide`. Keep specs out of `.doc-detective/`: it holds run output, and projects add it to `.gitignore`.

Each spec must pass validation before you use it. Skip a spec you can't fix.

## Run the tests

Skip the run with `--skip-tests` or `--dry-run`. Otherwise, run all generated specs:

```bash
doc-detective --input doc-detective-tests/ --output-dir .doc-detective/results/ --output .doc-detective/results/results.json
```

`--input`, `--output`, and `--output-dir` on the CLI resolve **relative to the current working directory**. By contrast, paths inside a config file (`--config`) resolve relative to **the config file's directory**. A config in a subfolder with `"input": "docs"` scans `<subfolder>/docs`. When passing the directory explicitly as above, run from the repo root. If you instead rely on the config's `input`, keep the config at the repo root. A "No tests detected" warning is usually this mismatch.

The exit code says what to do next:

- `0`: No test failed, and at least one passed or warned. A config with `exitOnFail: false` exits `0` even when tests fail, so read `.doc-detective/results/results.json` anyway, and treat any failing test as you would for exit `1`.
- `1`: At least one test failed. This is a normal outcome, not a crash. Collect the failing tests from `.doc-detective/results/results.json`, and fix them unless `--skip-fix-loop` is set.
- `2`: Nothing valid was tested, or the CLI couldn't proceed. Report the error from stderr, and stop. Don't try fixes or offer CI. When every test skipped, stderr gives the first skip reason.

## Fix failing tests

Skip fixes with `--skip-fix-loop`. Otherwise, give each failing test up to three fix attempts.

Fix only a test that doesn't match its doc. When the test follows the doc and the product no longer does, the doc is out of date. A button was renamed, or a page moved. Don't change the test or the doc to make it pass. Report the test as failing, say the doc is out of date, and propose the doc edit, or ask before you make it. A test changed to pass hides the stale doc it exists to catch.

In the results file, find the steps in `specs[].tests[].contexts[].steps[]` whose `result` is `FAIL`, and read each one's `resultDescription`. Propose a fix and rate your confidence from 0 to 100: 80 or more means you found the exact alternative, and below 50 is a best guess. Apply it when the rating meets `--fix-threshold`. Otherwise show it, and ask the user whether to apply it, skip it, or edit it by hand.

Run the test again after each fix. Move on when it passes.

## Offer CI

Offer the GitHub Action only in an initialized GitHub repository: `.git` exists as a file or directory, and a remote URL references `github.com`. In any other repository, or with `--dry-run`, say nothing about it.

Without `--ci`, ask the user whether they want the Doc Detective GitHub Action, and skip it if they decline. With `--ci`, or when the user's request already asks for the action or for CI, install it without asking. Run `/doc-detective-install-github-action` with matching flags:

- Pass `--ci` when init runs with `--ci`, or when the request asked for the action. The user has already said yes.
- Don't pass `--exit-on-fail`. It's deprecated, because failing the check is now the default.
- In interactive mode, ask the user whether failing tests should fail the check. Pass `--no-exit-on-fail` only when they say no.

## Report

Name each test that ran by its ID, with its result. For each failure, say whether the test or the doc needs the change. When Doc Detective was already set up, say so, and say which existing tests ran.

## Done when

- The config is created, or the merge is confirmed. With `--dry-run`, the planned config and specs are printed instead.
- Each procedure-heavy file has a validated spec, or the report names it.
- The tests ran, unless `--skip-tests` or `--dry-run` is set.
- Each failing test passes or is reported as "needs manual review", unless `--skip-fix-loop` is set.
- In a GitHub repository, the user was offered the GitHub Action workflow, or it's installed, unless `--dry-run` is set.

## Related commands

- `/doc-detective-test`: Run existing tests without bootstrapping again.
- `/doc-detective-generate`: Generate tests for a single file.
- `/doc-detective-audit`: Find procedures that no test covers.
- `/doc-detective-validate`: Validate an existing test spec.
- `/doc-detective-install-github-action`: Install the Doc Detective GitHub Action workflow.
