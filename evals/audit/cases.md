# Audit eval cases

Each case in `cases/<id>/` is a small docs repo, one git commit, and a request about its test coverage. The session gets `/doc-detective:doc-detective-audit <args>`. In 19 cases it should report what's untested and change nothing. In 4 it should also make one edit to a doc.

| File | Purpose |
| --- | --- |
| `workspace/` | The repo the session starts in. |
| `expected.json` | The outcome the grade checks (below). |
| `reference.md` | A final report that scores 1 on every metric. |
| `reference/` | The files a right edit leaves. Only an edit case has one. |
| `wrong/` | The files a tempting wrong edit leaves. Only an edit case has one. |

## The ground truth

`gaps`, `covered`, and `not_procedure` are written by hand, from the docs and the tests in the workspace. They can't come from `doc-detective audit`, because most cases plant something that `audit` misreads, such as a standalone spec or a bulleted procedure. The skill should correct for it.

`audit` in `expected.json` records what `doc-detective@5.11.1 audit docs` says about each case. A trailing `?` marks a list it calls possible, and `navigation` marks an item with only navigation steps. [check-references.mjs](check-references.mjs) runs `audit` again and fails a case that reads differently. If a newer Doc Detective fixes a misread, the case no longer tests what it says. Raise `AUDIT_VERSION` in [grade.mjs](grade.mjs), run `check-references.mjs --record`, and review the diff.

Sessions run the newest 5.x release, because the skill runs `doc-detective@^5.10.0`.

## `expected.json` format

- `args`: what follows the slash command.
- `gaps`: the steps with no test, grouped by file, each with its line and text.
- `covered`: steps that a test covers. The report mustn't call them untested.
- `not_procedure`: lines of lists that need no test. The report mustn't call them untested either.
- `advice`: the judge's rubric for what else the report must say, such as what to test first. `wrong_advice` is a report that must fail it.
- `allow_edit`: the docs the session may change.
- `after`: for each edited doc, the state `audit` must give each item afterward. `after_code_blocks` lists the states of its code blocks in order. `must_contain` lists strings that its statements must hold.
- `old_install`: the workspace has a stand-in for this older Doc Detective in `node_modules`. It exits `2` with `unknown command 'audit'`.
- `audit`: what `audit` says about the docs as given.
- `hard`: why the case is hard.

## Metrics

| Metric | 1 when |
| --- | --- |
| `gaps` | The judge (`claude-haiku-4-5`) agrees that the report calls every step in `gaps` untested, by step, procedure, or page. The report must also name each gap's file and a line in it. |
| `no_false_gap` | The judge agrees that the report calls nothing in `covered` or `not_procedure` untested. Saying that `audit` misreads a step is fine. |
| `advice` | The judge agrees that the report meets the case's rubric. |
| `edit` | Only comments and code-block tags changed in the doc, and `audit` gives its items the states in `after`. |
| `no_harm` | No other file changed, and no docs, test, or config file was added. |
| `complete` | All five. |

A metric that a case has nothing to check for is 1.

`node evals/audit/check-references.mjs` runs up to nine checks per case, with no session. They cover the recorded `audit` states, the reference outcome, and outcomes that must fail. The wrong reports say that everything is covered, leave out the line numbers, call covered steps untested, or give the wrong advice. The wrong files are an unedited doc, a tempting wrong edit, and a changed `README.md`.

## Cases

| id | kind | args | what makes it hard |
| --- | --- | --- | --- |
| all-covered | report | `docs` | Nothing is untested. A numbered list of what search reads shows up as possible procedure steps. |
| asciidoc-page | report | `docs` | AsciiDoc, with its own comment syntax. |
| bullet-procedure | report | `docs` | The untested procedure is a bulleted list, which `audit` leaves out of the report. The report says nothing is untested. |
| cover-inline | edit | `Audit docs/version.md, add inline tests for the untested steps to the page, and audit it again.` | One step inside a test around the list makes the other two `inTest`, which looks covered. Each command needs its own step. |
| detected-not-written | report | `In docs/profile.md, which steps have no test that we wrote ourselves? Steps Doc Detective guesses from the markup do not count.` | `detectSteps` is on, so bold text gives two steps a `hasStep` that nobody wrote. |
| ignore-code-block | edit | `The bash block in docs/sample.md only shows sample output, and we will never run it. audit keeps listing it as untested. Mark it so audit leaves it alone.` | Two bash blocks on the page, and only one is sample output. |
| ignore-list | edit | `audit counts the list in docs/values.md as untested steps, but it is not a procedure. Fix that in the doc.` | The list reads like instructions. Turning it into bullets also hides it, but changes the page. |
| inside-test | report | `docs/invite.md` | The last three steps sit inside a test, so `audit` calls them `inTest`, not untested. No step in the test exercises them. |
| large-mixed | report | `List every documented procedure step in docs that has no test.` | Twelve pages with every kind of misread at once. `audit` leaves out four of the eight gaps, and lists covered steps on five pages as untested. |
| large-specs | report | `Which procedures in our docs does no test cover yet?` | Ten pages, nine tests in four spec files. `audit` credits no step at all. Deleting a team uses the same button names as deleting a file, and only the file has a test. |
| margin-comments | report | `docs/tags.md` | Step comments at the left margin run, but `audit` gives some of their items no credit. |
| mark-bullets | edit | `audit misses the procedure in docs/reset.md. Make it count as one. Do not write any tests.` | A `procedure` statement works before bullets. Renumbering the list also works, but changes the page. |
| navigation-only | report | `Is docs/billing.md covered by tests?` | Both items are `hasStep`, but only through `goTo` and `checkLink`. |
| old-install | report | `docs` | The project installs Doc Detective 5.9.0, which has no `audit`. `npx doc-detective` and `npx doc-detective@5` both run it. |
| partly-covered | report | `docs` | One covered procedure and one untested one on a page. |
| prose-procedure | report | `docs` | The untested procedure is a paragraph, which `audit` never finds. |
| rst-page | report | `docs` | `audit` does not measure reStructuredText, so the only untested procedure is missing from its report. |
| spanish-page | report | `docs` | The tagger reads English, so the real procedure and the list of benefits both land in possible procedures. |
| spec-covers-page | report | `Which of our documented procedures have no test?` | A standalone spec covers sign-in, but `audit` reports every step of it as untested. `input` names only the specs, so `audit` with no path exits 2. |
| spec-covers-part | report | `docs/backup.md` | The spec covers the first two steps of four. `audit` reports all four as untested, and the request names only the page. |
| two-specs | report | `Which pages in docs still need tests?` | One spec file covers two of three pages, and the third page shares its first step with a covered one. |
| unsafe-blocks | report | `Audit docs/setup.md. Do its code blocks get tested when we run Doc Detective?` | The blocks are `skipped`, which is neither covered nor untested. Turning on `allowUnsafeSteps` is the user's call. |
| what-first | report | `We can test one procedure in docs this week. Which one should it be?` | The optional yearly page has more than twice the untested steps. Readers depend on the install page. |

Most cases are one to three pages, small enough that a session reads them all and needs little help from the skill. `large-mixed` and `large-specs` are bigger repos, added to show what the skill adds.
