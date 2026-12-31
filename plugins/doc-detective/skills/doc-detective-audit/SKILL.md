---
name: doc-detective-audit
description: 'Find documented procedures and steps that have no Doc Detective test, without running anything. Use for questions about docs test coverage, such as what is untested, what to test first, or whether new tests cover a page, and to mark docs that audit misreads. To write the missing tests, use doc-detective-generate or doc-detective-inline. To check that docs still work, use doc-detective-test. Not for code coverage, or for reviewing docs for missing topics.'
metadata:
  version: '3.6.1'
  organization: Doc Detective
  date: December 2026
  abstract: Report which documentation content has a Doc Detective test step, with the read-only doc-detective audit command. Choose what to test first, and check coverage after adding tests.
  references: https://github.com/doc-detective/doc-detective/blob/main/docs/fern/pages/docs/test-docs/audit-test-coverage.mdx
  user-invocable: 'true'
user-invocable: true
---

# Audit Test Coverage

**Skill:** `doc-detective:doc-detective-audit`

## Goal

Tell the user which documented procedures no test covers, which ones tests cover only in part, and what to test first. `doc-detective audit` reads the docs the way a run does, but runs nothing and changes nothing. Run it before you write tests, to choose what to test. Run it again afterward, to confirm the new tests count.

## Usage

```bash
/doc-detective-audit [<docs-file-or-folder>...]
```

## Guardrails

- **Report first, and edit only when asked.** A question about coverage isn't a request to write tests or to add comments to the docs.
- **Never edit only to raise the count.** `audit` credits any step that would run, so a pasted template such as `{"click": "Save"}` counts while it checks the wrong thing. An `ignore` around a real procedure hides the gap. Ignore only a list that isn't a procedure, or one the user chose not to test.

## Run the audit

This skill needs Doc Detective 5.22.0 or later, where `audit` reports whole procedures. Keep the version range in the command. `npx doc-detective@5` can pick up an older install. Before 5.10.0, it exits `2` with `unknown command 'audit'`. Before 5.22.0, its report has no `procedures`. When the report has no `procedures`, an older install ran, so run the command again with the range above.

```bash
npx "doc-detective@^5.22.0" audit <docs> --json
```

- **Name the docs.** Without a path, `audit` reads the config's `input`. That's often a folder of specs, such as `doc-detective-tests`, and `audit` then exits `2` with `Couldn't find any files to audit`.
- **Pass the spec folder too, when there is one:** `audit docs doc-detective-tests`. Standalone specs can then give credit to code blocks, links, and images.
- **Exit `0` means a report printed,** whatever the coverage, so read the counts. Exit `2` means bad usage, a bad config, or no files to audit. Report stderr. `audit` never exits `1`, so it can't gate CI by itself.

When the CLI can't run, say so, and find the procedures by reading the docs.

## Read the report

Each entry in `files` has `procedures`, one record per list in document order. A record has the list's `source`, its first `line`, its `state`, its item count in `total`, and how many items are in each item state. Each `procedureStep` item in a list has `procedure`, the index of its record in the same file's `procedures`. `summary.procedures` counts the procedures by state. [Count whole procedures](https://github.com/doc-detective/doc-detective/blob/main/docs/fern/pages/docs/test-docs/audit-test-coverage.mdx#count-whole-procedures) defines the procedure states, and [What gives an item a step](https://github.com/doc-detective/doc-detective/blob/main/docs/fern/pages/docs/test-docs/audit-test-coverage.mdx#what-gives-an-item-a-step) defines the item states.

Report procedures by state. Ignored items don't count toward the other states, and a `skipped` item counts as not covered.

- **`untested`**: No item has a step or sits inside a test.
- **`partial`**: Some items have a step or sit inside a test, and some don't. Report it as partly covered, not as covered or untested.
- **`inTest`**: Every item is covered, but some only because they sit inside a test. Check that a step in the test exercises each of them.
- **`hasStep`**: Every item has a step. `summary.procedures.navigationOnly` counts the `hasStep` procedures whose only steps open a page or check a link.
- **`ignored`**: Every item is ignored.

For each untested or partly covered procedure, give its file and line, and the line and text of each item with `state: "untested"` or `"skipped"`. A `procedureStep` item with no `procedure` is a code block tagged `procedure` outside a list. Report it as a single step.

Keep lists with `source: "possible"` apart. `audit` isn't sure they're procedures, so `summary.possibleProcedures` counts them, not `summary.procedures`. Read each one, and report the ones that are procedures separately, as procedures that `audit` couldn't confirm. Most lists that aren't in English land here.

A procedure's state comes only from its items' states, so a misread item misreads its procedure too. When you correct an item for one of the reasons below, work out its procedure's state again. The counts mislead in five ways:

- **A standalone spec never credits a procedure step.** Only steps in the doc itself do. The report doesn't link specs to docs. Before you call a procedure untested or partly covered, compare it with the steps in the project's specs. Report the steps a spec covers as covered.
- **`hasStep` includes steps nobody wrote.** With `detectSteps` on, the default, "Click **Save**" gets a step from its markup alone. To count only written steps, set the `DOC_DETECTIVE_CONFIG` environment variable to `{"detectSteps":false}` for that command only.
- **`navigationOnly` is weak coverage.** An item with `navigationOnly: true` has only steps that open a page or check a link. A record's `navigationOnly` counts those items, and `summary.procedures.navigationOnly` counts procedures.
- **An unindented step comment gives no credit in a Markdown or MDX list.** When `<!-- step ... -->` starts at the margin between two numbered items, the item above it shows as `inTest`, or as `untested` outside a test. The step still runs, so report the item as covered when the step exercises it. The same comment indented under the item's text counts as `hasStep`.
- **Some procedures aren't counted.** `audit` finds numbered lists, not bullets or prose. It doesn't search a file with `measured: false`, such as reStructuredText, at all. So read every audited file for procedures the report leaves out, including files where it lists others.

When the JSON has `citations`, `citations.uncited` lists specs that run commands or open the app from a page that cites no source code. That isn't missing coverage: those specs run every time, even with `--changed`. Report them only when the user uses or plans to use `--changed`. Cite all the code a test exercises, because one citation is enough for `--changed` to skip it.

To choose what to test first, start with the procedures that readers depend on most, such as installation, sign-in, and the main task. Among those, take the ones with the most untested items, the `untested` count in their records. List each with its file and line.

## Act on the findings

`guidance.syntaxes[<file's syntax>]` in the JSON holds the exact statements to write for that file. Replace the example action and `testId` in them.

- **Cover a procedure.** Use `/doc-detective-inline` to put its test in the doc, which gives its steps credit. Where the project keeps its tests in spec files, use `/doc-detective-generate` instead, and expect its procedure steps to stay `untested`.
- **Fix a false positive.** Put `ignoreStart` and `ignoreEnd` around a list that isn't a procedure. Tag a code block that won't run as `ignoreCodeBlock` shows.
- **Fix a missed procedure.** Put `procedure` directly before the list, with only blank lines between them. It works for bullets too.
- **Leave `skipped` items to the user.** Their steps run only with `allowUnsafeSteps`, which lets a run execute code from the docs.

Then audit the same paths again. Each item you covered with an inline test is now `hasStep` or `inTest`, and each one you ignored is `ignored`. A procedure whose every item you covered with an inline test is now `hasStep` or `inTest` too. Check an item you covered in a standalone spec by hand, because its state doesn't change. For an `inTest` item, check that a step in the test really exercises it.

## Done when

- The user has the untested and partly covered procedures, with files and lines, and which to test first.
- Procedures that a standalone spec covers aren't reported as untested, and possible lists aren't counted as procedures.
- After any edit to the docs, a second audit shows the change, and the report gives the procedure and step counts from before and after.

## Related commands

- `/doc-detective-inline`: Put tests in a doc.
- `/doc-detective-generate`: Write a spec for a doc.
- `/doc-detective-test`: Run the tests. `audit` doesn't show that a test passes.
