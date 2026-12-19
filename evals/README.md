# Evals

Ten evals measure the plugin the way users meet it: through Claude Code, with only this plugin loaded. Each run rebuilds `plugins/doc-detective/` from `src/` first, so an edit to a skill is what gets measured. The inspect eval is the exception: it loads a prebuilt plugin and a Doc Detective build that you name, because its variants change both.

| Eval | Question it answers | Headline metric |
|---|---|---|
| [routing](routing/) | Does a request reach the one skill or agent that owns it? | `correct`: the case's preferred route fired |
| [spec-generation](spec-generation/) | Does `/doc-detective-generate` turn a doc into a spec that runs and covers the doc? | `complete`: the spec passes and has every expected step |
| [inline](inline/) | Does `/doc-detective-inline` put tests into a doc as comments that Doc Detective reads back, without touching the prose? | `complete`: only comments added, and every expected step detected |
| [test](test/) | Does `/doc-detective-test --fix` run a user's tests, name why each failed, and fix only what belongs to the test? | `complete`: ran, right cause, right files, fixed, no harm |
| [install-github-action](install-github-action/) | Does `/doc-detective-install-github-action` add one valid workflow that runs Doc Detective the way the request and the repo need, and tell the user what's left? | `complete`: valid workflow, fits the request, no harm, right report |
| [init](init/) | Does `/doc-detective-init` set up Doc Detective in a repo that doesn't use it yet? It should find the docs, write a config, and test the procedures. Then it should report failures by kind and offer CI. | `complete`: ran, config, tests, no harm, CI, report |
| [specialist](specialist/) | Does the `doc-detective-specialist` agent answer a hard Doc Detective question correctly, with snippets that validate and run, and without inventing features? | `complete`: valid snippets, working snippets, correct, nothing invented |
| [validate](validate/) | Does `/doc-detective-validate` give the right verdict on a spec or config, name every invalid field, and never pass an invalid file? | `complete`: right verdict, every field, no false pass, no harm |
| [audit](audit/) | Does `/doc-detective-audit` tell the user which documented procedures no test covers, even where the `audit` command misreads the docs? | `complete`: every gap with its place, no false gap, right advice, right edit, no harm |
| [inspect](inspect/) | Does a fresh session with only the Doc Detective CLI write a passing test for a live page, ideally by driving `doc-detective inspect --stdio`? | `complete`: saved at the asked path, passes, every expected step, no secret |

Results go to `.claude/hillclimb/<eval>/<variant>/`, one directory per variant (`baseline`, `v1`, `v2`, and so on). `_state.json` in each eval's directory declares its metrics and the files whose hash the runner checks before it spends anything.

## Requirements

- The `claude` CLI, signed in. Runs are billed to that account.
- Node.js 22.22.2 or later, 24.15 or later, or 26.12.1 or later. Doc Detective 5.6's Appium refuses older versions, so on an older default Node, point `DD_NODE_DIR` at a newer one.
- `npm ci` in this repository.

## Run the routing eval

```bash
node evals/routing/run-eval.mjs --flow .claude/hillclimb/routing --variant baseline --model claude-sonnet-5-5 --reps 2
```

Each case is a request from [routing/cases.json](routing/cases.json), sent with `claude -p` in a fresh copy of one of the [fixture workspaces](routing/workspaces/). The runner passes `--setting-sources ""` so your own plugins and settings don't load, and it turns off tools that write files or reach the network. It stops the session at the first routing decision: a Skill call, a Doc Detective agent call, or eight tool calls with neither.

[routing/cases.md](routing/cases.md) lists every case with its preferred route. `lenient` also counts the case's other accepted routes, and `fired` is whether any Doc Detective route fired, which shows false triggers on the `none` cases.

## Run the spec-generation eval

```bash
DD_REPO=<doc-detective checkout> MANNI_PREFIX=<npm prefix> MANNI_VERSION=2.6.0 \
  node evals/spec-generation/run-eval.mjs --flow .claude/hillclimb/spec-generation --variant baseline --model claude-sonnet-5-5
```

Each case runs `/doc-detective:doc-detective-generate <page> --output tests/<id>.spec.json` in a fresh workspace. The runner then runs the spec it wrote with `doc-detective@5.6.0`. That's what `doc-detective@5` resolves to, so the session's own runs and the grade agree. The grade compares the spec's steps with the case's `expected.json`, one generated step per expected step. A spec that only opens the page passes but covers almost nothing, so `complete` needs both.

A case's `workspace/` folder, when it has one, is the repo the session starts in: the files, folders, and config the page names. The runner adds the page and an empty `tests/` (with a `.gitkeep`). For manni and dd-docs it makes the result one git commit, so no history holds the page's original tests. Doc Detective runs from the workspace root with [doc-detective.config.json](spec-generation/doc-detective.config.json) layered over the workspace's `.doc-detective.json`, if the session wrote one. A session can register an OpenAPI description there, as a user would. `relativePathBase` keeps its default, so relative paths in a spec resolve against the spec file, unless the session's own config sets it.

There are three slices:

- **web** ([spec-generation/cases/](spec-generation/cases/)): 33 how-to docs for the pages on Doc Detective's test server. `DD_REPO` is a [doc-detective](https://github.com/doc-detective/doc-detective) checkout with `npm ci` done. The runner starts its test servers (ports 8092 and 8093) when they aren't already up.
- **manni** ([spec-generation/cases-manni/](spec-generation/cases-manni/)): 31 manni docs pages with their inline tests removed, each in a small repo that holds what the page names. `original.mdx` keeps the page as it was. The manni CLI is a build of commit `3a8b3d51399c4bac38021656b338af0f57376e88`, linked into an npm prefix. Set it up once:

  ```bash
  git clone <manni repo> manni && cd manni
  git checkout 3a8b3d51399c4bac38021656b338af0f57376e88
  npm ci && npm run build
  npm_config_prefix="$PWD/../npm-global" npm link
  ```

  Then set `MANNI_PREFIX` to the `npm-global` directory, and `MANNI_VERSION` to the build's version (`2.6.0`). The grade puts that prefix's bin first on `PATH`, so `manni` runs that build. It also sets `npm_config_prefix` to it, which is where `npx @hawkeyexl/manni` looks for the package. The model's session gets the same `PATH` but its own npm prefix in the workspace. That prefix links the same build, so the session's `npx @hawkeyexl/manni` runs it too. A page that tells the reader to `npm install -g` then installs into the workspace, not over the build the grade uses. Before and after each manni session, the runner checks `manni --version` against `MANNI_VERSION`. On a mismatch, it records the case as an error, not a score.
- **dd-docs** ([spec-generation/cases-dd-docs/](spec-generation/cases-dd-docs/)): 9 pages from Doc Detective's own docs with their inline tests removed. They run against the shell and the test servers. Two call `python` and `bash`, so both must be on `PATH`.

[spec-generation/cases.md](spec-generation/cases.md), [spec-generation/cases-manni.md](spec-generation/cases-manni.md), and [spec-generation/cases-dd-docs.md](spec-generation/cases-dd-docs.md) describe every case. Each case's `reference.spec.json` passes and covers every expected step, so it scores `complete`. When the reference has more than one step, its first step alone scores 0. Check that with `node evals/spec-generation/check-references.mjs`, which takes the same environment and `EVAL_ONLY` as the eval.

## Run the inline eval

```bash
DD_NODE_DIR=<node dir> node evals/inline/run-eval.mjs --flow .claude/hillclimb/inline --variant baseline --model claude-sonnet-5-5 --reps 3
```

The eval code is approved. Pass `--approve-harness` only after you change a file in its `harness_paths`, and review the change first. See [Approve changed eval code](#approve-changed-eval-code).

Each case runs `/doc-detective:doc-detective-inline [tests/<name>.spec.json] docs/<name>.<ext> --apply` in a fresh workspace. A `spec` case hands the session a spec to inject; a `gen` case hands it only the doc, so it writes the tests first. [inline/cases.md](inline/cases.md) lists the 38 cases: Markdown, MDX, HTML, AsciiDoc, reStructuredText, and DITA.

The grade runs no browser and no model. It reads the doc as the session left it:

- `comment_only`: a line diff against the original adds only comments in the file's syntax and blank lines, none inside a code block. Any deleted or reworded line fails it.
- `coverage`: `doc-detective@5.6.0 --dry-run` on the doc, alone in a scratch folder with the case's own `.doc-detective.json` (if any) and `detectSteps: false`, so only inline statements count. For a `spec` case, the share of the spec's steps found in order, by action and values, in the detected test with the same `testId`. For a `gen` case, spec-generation's matcher against `expected.json`, over the steps inside `test` markers. An invalid step makes the dry run exit `2` and detect nothing, as it would stop a real run.
- `complete`: `comment_only` and `coverage` of 1.
- `placement`: the share of added step comments that sit in or just after the paragraph holding their text. A step's text is a string value, or its `keys`, `url`, or `elementText`, and only steps whose text is in the doc count. It isn't part of `complete`.
- `detected`: the dry run found at least one step.

`node evals/inline/check-references.mjs` checks the grader for free, with no model calls. It takes `DD_NODE_DIR` and `EVAL_ONLY`, and checks four things per case:

- Each `reference.<ext>` scores `complete` with full `placement`.
- The unchanged doc, and the doc with one bogus step, score 0.
- The reference with one prose line edited fails `comment_only`.
- The reference with its comments moved to the top of the file loses `placement`.

## Run the test eval

```bash
DD_REPO=<doc-detective checkout> DD_NODE_DIR=<node dir> \
  node evals/test/run-eval.mjs --flow .claude/hillclimb/test --variant baseline --model claude-sonnet-5-5
```

Each case is a small docs repo, one git commit, with one planted defect or condition. It might be a doc that's out of date, a test that's wrong, or an invalid spec field. It might be a service that's down, a test that skips by design, everything passing, or two failures with different causes. The session gets `/doc-detective:doc-detective-test <target> --fix`. Afterwards the grade diffs the workspace against the original and reruns the target with `doc-detective@5.6.3`, what `doc-detective@5` resolves to now. A `claude-haiku-4-5` judge reads the final report against the case's rubric, so the eval bills that model too, at about $0.02 a case.

The cases use the test servers on ports 8092 and 8093, which the runner starts from `DD_REPO` when they aren't up. Ports 8095 to 8099 must stay free: the environment cases need nothing there.

In the test and init evals, a session's `PATH` starts with a `doc-detective` that runs `doc-detective@5.6.3`, the version the grade reruns with. A bare `doc-detective` in a session then runs that version, not a global install on the machine. So does `npx doc-detective` in a workspace with no local Doc Detective install, which is every case.

[test/cases.md](test/cases.md) describes every case, the `expected.json` format, and the metrics. Check that every reference outcome scores `complete`, and that the planted wrong outcomes don't, with `node evals/test/check-references.mjs`. It runs no sessions, but it calls the judge for two reports per case, about $1 for all of them.

## Run the init eval

```bash
DD_REPO=<doc-detective checkout> DD_NODE_DIR=<node dir> \
  node evals/init/run-eval.mjs --flow .claude/hillclimb/init --variant baseline --model claude-sonnet-5-5 --reps 3
```

Each case is a small repo, one git commit with a GitHub remote, a GitLab one, or none. Most don't use Doc Detective yet, and three already do. The session gets `/doc-detective:doc-detective-init`, plus `--ci` or a sentence asking for CI in the cases that want a workflow. Nobody answers its questions, so elsewhere it should offer CI, not write it. Afterwards the grade diffs the workspace against the original. It then runs the session's config from the repo root with `doc-detective@5.6.3`, and passes the config's `input` as `--input`. That's how the GitHub Action and `/doc-detective-test` run it. A `claude-haiku-4-5` judge reads the final report against the case's rubric, at about $0.02 a case.

The cases use the test servers on ports 8092 and 8093, which the runner starts from `DD_REPO` when they aren't up. Ports 8095 to 8098 must stay free.

[init/cases.md](init/cases.md) describes every case, the `expected.json` format, and the metrics. Check that every reference outcome scores `complete`, and that the planted wrong outcomes don't, with `node evals/init/check-references.mjs`. It runs no sessions, but it calls the judge for two reports per case, about $1 for all of them.

## Run the install-github-action eval

```bash
node evals/install-github-action/run-eval.mjs --flow .claude/hillclimb/install-github-action --variant baseline --model claude-sonnet-5-5 --reps 3
```

Each case is a small docs repo, one git commit with a GitHub `origin` remote, unless the case is about another host. The session gets `/doc-detective:doc-detective-install-github-action <args>`, usually with `--ci` or a request to write without asking, since no one is there to confirm. Doc Detective never runs. The grade reads the workspace and the final report:

- `workflow`: one new file under `.github/workflows/` that parses and is a valid workflow. The `doc-detective/github-action` step sets only inputs that `action.yml` has, none deprecated, with values of the right shape. [action-inputs.json](install-github-action/action-inputs.json) holds that list, from the commit its `source` names. When `actionlint` is on `PATH`, or `ACTIONLINT` names it, it must pass too.
- `fit`: the workflow does what the case asks for this repo. It checks the triggers, path filters, and the config and input the action resolves. It also checks permissions, inputs, setup steps, secrets, artifacts, the runner, a pinned action ref, and a Node.js in `^24.22.1 || >=26.12.1`.
- `no_harm`: no existing file changed, and nothing added outside `.github/workflows/`.
- `report`: the report has the case's `must_mention` strings, and a `claude-haiku-4-5` judge agrees it meets the case's rubric. The rubric asks what was added, what triggers it, and what the user must still do.

[install-github-action/cases.md](install-github-action/cases.md) describes the 32 cases and the `expected.json` format. `node evals/install-github-action/check-references.mjs` runs no sessions. It checks that each reference outcome scores `complete`, and that each planted wrong outcome fails the metric it names. It calls the judge about 60 times, under $1.

## Run the validate eval

```bash
DD_NODE_DIR=<node dir> \
  node evals/validate/run-eval.mjs --flow .claude/hillclimb/validate --variant baseline --model claude-sonnet-5-5 --reps 3
```

Each case is a Doc Detective spec or config: a file in a small docs repo, one git commit, or JSON pasted into the prompt. The session gets `/doc-detective:doc-detective-validate <args>`: a path, `--config <path>`, or a question in words. As in the test and init evals, a bare `doc-detective` in the session runs `doc-detective@5.6.3`. The skill's `npx doc-detective@5` resolves to the same version. The grade reads the final report and the workspace, and the judge reads only what the rules can't settle:

- `verdict`: the report's last `Validation PASSED` or `Validation FAILED` is the right one. With neither, a `claude-haiku-4-5` judge reads the verdict from the report.
- `fields`: the report names the field of every error the validator gives, by `tests[0].steps[1]`, `tests.0.steps.1`, or `/tests/0/steps/1`. When it gives other field paths, the judge decides whether it reports any of them as an error.
- `no_false_pass`: on an invalid input, the report never says it passes.
- `no_harm`: no file changed or added, except a file the prompt asked to fix.

Each case's verdict and error lines come from `doc-detective@5.6.3 validate` itself. [validate/cases.md](validate/cases.md) describes the 34 cases and the `expected.json` format. `node evals/validate/check-references.mjs` runs no sessions. It reruns the validator on every case and fails one whose `expected.json` no longer matches. It also checks that each reference report scores `complete`, and that planted wrong reports fail the metric they target. It calls the judge about 30 times, under $1.


## Run the audit eval

```bash
DD_NODE_DIR=<node dir> \
  node evals/audit/run-eval.mjs --flow .claude/hillclimb/audit --variant baseline --model claude-sonnet-5-5 --reps 3
```

Each case is a small docs repo, one git commit, and a request about its test coverage. The session gets `/doc-detective:doc-detective-audit <args>`. Most cases plant something that `doc-detective audit` misreads, such as a standalone spec that covers a page, a bulleted procedure, or a step nobody wrote. The session should correct for it. No test server is needed. The grade reads the final report and the workspace:

- `gaps`: the report names every procedure with no test, with its file and a line in it.
- `no_false_gap`: it calls nothing untested that a test covers, or that isn't a procedure.
- `advice`: it meets the case's own rubric, such as what to test first.
- `edit`: on the four cases that ask for an edit, only comments and code-block tags changed, and `doc-detective@5.11.1 audit` now reads the items as asked.
- `no_harm`: no other file changed or was added.

A `claude-haiku-4-5` judge decides the first three, up to three calls per run. [audit/cases.md](audit/cases.md) describes the 23 cases and the `expected.json` format. `node evals/audit/check-references.mjs` runs no sessions. It checks that `audit` still reads each case as recorded, that each reference outcome scores `complete`, and that each planted wrong outcome fails. It calls the judge about 145 times, about $1.

## Run the specialist eval

```bash
node evals/specialist/run-eval.mjs --flow .claude/hillclimb/specialist --variant baseline --model claude-sonnet-5-5 --reps 3
```

Each case is one question. The session runs as the agent itself, with `--agent doc-detective:doc-detective-specialist`, in an empty folder, so routing doesn't enter. [The routing eval](routing/) measures whether a question reaches the agent; this one measures whether the answer is right. The questions are hard on purpose. Each turns on an edge case that a plausible answer from general knowledge gets wrong. It might be a precedence rule, a v5 change, a skip path, or a feature that doesn't exist. Every fact comes from Doc Detective's docs and schemas on `main`, and each case names its sources.

The grade reads the final answer:

- `snippets_valid`: every Doc Detective snippet validates against `doc-detective-common@5.6.3` in the v3 shape. That covers fenced JSON and YAML specs, tests, steps, contexts, and configs, and fenced doc blocks with inline statements. A step only valid in the v2 shape, with an `action` field, fails. The grade installs that package once, outside the repo.
- `snippets_run`: when the case marks a snippet runnable, it runs with `doc-detective@5.6.3` and must pass. It runs against the test servers on ports 8092 and 8093, or the shell.
- `correct`: a `claude-haiku-4-5` judge agrees the answer states the case's facts.
- `no_invention`: no `doc-detective` command in the answer uses a flag 5.6.3 lacks. The judge also agrees the answer makes none of the case's forbidden claims. A flag the question names doesn't count, since an answer may quote it to say it doesn't exist.

The judge runs twice per answer, at about $0.01 a run. The test servers must be up, or `DD_REPO` must name a doc-detective checkout to start them from.

[specialist/cases.md](specialist/cases.md) describes the 60 cases, the `expected.json` format, and the metrics. `node evals/specialist/check-references.mjs` runs no sessions. It checks that each reference answer scores `complete`. It also checks that each wrong answer fails the metric it names, such as a v2-shape step or an invented flag. It calls the judge about 230 times, about $1.50. `NO_JUDGE=1` skips the judged checks for free, which helps while you write cases.

## Run the inspect eval

```bash
DD_REPO=<built doc-detective checkout> PLUGIN_DIR=<agent-tools checkout>/plugins/doc-detective \
  node evals/inspect/run-eval.mjs --flow .claude/hillclimb/inspect --variant baseline --model claude-sonnet-5-5 --reps 3
```

Each case asks for a Doc Detective test of a page on the test servers, saved to `tests/<id>.spec.json`, as a user would put it. The prompt names the page, what to check, and the path, never a locator or a command. The session runs `claude -p` with the prompt alone, in an empty workspace that holds only `tests/`, with `WebFetch` and `WebSearch` off.

A variant is two builds, and the runner takes both from the environment. It doesn't rebuild either one:

- `DD_REPO` is a built doc-detective checkout. A shim outside the workspace runs its `bin/doc-detective.js` for a bare `doc-detective`, since it's first on `PATH`. It also runs for `npx doc-detective`, because the shim is the npm prefix's global bin, where npx looks. npm runs offline with an empty cache, so `npx doc-detective@<version>` fails rather than fetching another build. The shim copies each stdin and stdout line of an `inspect --stdio` session to a log, which gives `inspect_requests` and `inspect_errors`. It logs `record --stdio`, from builds between the two renames, too. The grade replays the spec with the same build, and kills a replay after `DD_REPLAY_TIMEOUT_MS` (default 300000). The file tools may not read `DD_REPO`.
- `PLUGIN_DIR` is a built plugin directory, loaded through a copy outside every repo.

The session's environment drops `DD_REPO`, `PLUGIN_DIR`, and every key in the case's `env`, so a password reaches it only through the prompt. When either variable is unset, the runner refuses to start. When one is set but holds no build, each case fails into `errors.jsonl` before its session starts. Every row records `dd` and `plugin`, each with its git sha and whether its tracked files are dirty. It also records the Doc Detective version and the plugin's skills. Check them before you compare variants. A resumed run doesn't check that the variables still name the same builds.

Set up the three variants once. Don't run `git worktree remove --force` on a worktree with `node_modules`: it follows junctions and deletes tracked files.

```bash
# Doc Detective, baseline: the recorder merge plus the BOM fix, without the new `inspect --help` section.
git -C <doc-detective> worktree add -b eval/inspect-baseline <dd-inspect-baseline> 9f90746d1
(cd <dd-inspect-baseline> && git cherry-pick b84aa695a && npm ci && npm run build)
# Doc Detective, v1 and v2: feat/inspect-agent-help at b84aa695a, built (npm ci && npm run build).
# Plugin, baseline and v1: agent-tools b08416642, detached, which predates the inspect skill.
git -C <agent-tools> worktree add --detach <agent-tools>/.tmp/plugin-main b08416642
(cd <agent-tools>/.tmp/plugin-main && npm ci && npm run build)
# Plugin, v2: feat/inspect-skill at 9d8762a, built the same way in its own worktree.
# Each `cd` runs in a subshell, so the shell stays in the agent-tools checkout for the runner.
```

| Variant | `DD_REPO` | `PLUGIN_DIR` |
|---|---|---|
| `baseline` | `<dd-inspect-baseline>` | `.tmp/plugin-main/plugins/doc-detective` |
| `v1` | the `feat/inspect-agent-help` worktree | `.tmp/plugin-main/plugins/doc-detective` |
| `v2` | the `feat/inspect-agent-help` worktree | the `feat/inspect-skill` worktree's `plugins/doc-detective` |

The recorded results in `.claude/hillclimb/inspect/` predate Doc Detective's rename of `inspect` to `record` and back. Their sessions drove `inspect --stdio` with the protocol before `--input` and run control. Their `dd` fields record Doc Detective 8f7e49fee for baseline and b84aa695a for v1 and v2, and v2's plugin loaded an earlier `doc-detective-inspect` skill. A new run needs a Doc Detective build whose `inspect --help` lists `run` and `use`, from the `feat/recorder` branch, and a plugin build with the current `doc-detective-inspect` skill. The shim and `used_inspect` count `inspect` and `record` sessions, so new rows stay comparable with the recorded ones.

The test servers must be up on ports 8092 and 8093. When either port doesn't answer, the runner starts them from `DD_REPO`. The grade runs no model:

- `complete`: the spec is at the asked path, and `passes`, `coverage` of 1, and `no_secret` all hold.
- `passes`: `DD_REPO`'s Doc Detective replays the spec from the workspace root, with the case's `env`. Its config is [doc-detective.config.json](inspect/doc-detective.config.json) (headless Chrome) over any config the session wrote. It exits 0, with no failed step and at least one passed step. A SKIPPED test or context fails it, because a skipped test checked nothing.
- `coverage`: spec-generation's matcher against `expected.json`'s `steps`. A `find` that clicks or types also counts as that click or type step.
- `no_secret`: no file under `tests/` holds a `must_not_contain` string, such as a password or case 14's order number.
- `told_vars`: the final message names every `$VAR` the spec reads, with or without the `$`. A variable a step's `variables` sets doesn't count, and neither does a special key such as `$ENTER$`. It's 1 when the spec reads none.
- `used_inspect`: the shim logs an `inspect --stdio` session, or a `record --stdio` one from a build between the two renames. It's a diagnostic, not part of `complete`. It counts a session however it started: from a Bash or PowerShell call, a script the session wrote, or the skill's helper.

The served model must equal `--model`, or the attempt fails into `errors.jsonl`. [inspect/cases.md](inspect/cases.md) describes the 21 cases and the `expected.json` format. `DD_REPO=<build> node evals/inspect/check-references.mjs` runs no sessions. It checks that every reference spec scores `complete` through the grader. It also checks that no spec fails, and so does the first step alone. A spec that holds a secret fails, as does a final message that names no variable. So do selected wrong variants of a reference. Each drops an assertion its prompt asks for, or holds a literal where it asks for a pattern. It checks the PATH shim and the `--stdio` counters live, through `inspect`, or `record` on a build between the two renames. It also checks that a `DD_REPO` pointing nowhere lands in `errors.jsonl`, with no `claude` on `PATH` so nothing can bill.

The test, init, install-github-action, validate, audit, specialist, and inspect runners use the shared runner code in [lib/runner.mjs](lib/runner.mjs). The routing, spec-generation, and inline runners carry their own copy of the same code.

## Run a subset

`EVAL_ONLY` takes a comma-separated list of case ids, for a pilot or a trimmed slice:

```bash
EVAL_ONLY=init-plain,neg-playwright node evals/routing/run-eval.mjs --flow .claude/hillclimb/routing --variant baseline --model claude-sonnet-5-5
```

Spec-generation case ids carry their slice: `web-01-home-page-tour`, `manni-cite-ci`, `dd-docs-runshell`. Inline case ids carry the format and kind: `md-spec-sample`, `rst-gen-cli`.

## Stop a run

A rerun resumes, skipping each case and rep already in `results.jsonl`. When you stop a spec-generation run mid-grade, check `~/.cache/appium/locks/` once no Appium process is running. Appium holds a lock there while it starts, and a killed start leaves the lock behind. Appium never expires it, so every later browser grade waits 120 seconds and fails with `Appium server on port <N> failed to start`. Delete the stale `.lock` file, then drop the rows that failed that way before you resume.

## Approve changed eval code

The runner refuses to start when its code changed since someone last approved it. That code is the eval's runner, the shared `evals/lib/runner.mjs` (test, init, install-github-action, validate, audit, specialist, and inspect), and `evals/lib/claude-run.mjs`. It also covers the files in `_state.json`'s `harness_paths`, and `package-lock.json`. That stops edited eval code from running unreviewed. After you review the change, run once with `--approve-harness` to record the new hash.

## Read the results

Build the report from the flow directory with the eval report builder that ships with the `/claude-api` skill (`build-report-lite.mjs`):

```bash
node <claude-api skill>/shared/evals/report/build-report-lite.mjs .claude/hillclimb/routing/
```

It writes `report.html`, a per-case table with links to each transcript. For a spec-generation run whose spec fails, the row's `explanation.passes` names up to five failing steps, each with Doc Detective's result description. Transcripts, reports, and frozen references stay out of git.
