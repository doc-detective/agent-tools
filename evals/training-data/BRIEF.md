# Write Doc Detective tests

Write documentation pages and the Doc Detective tests for them. There are two kinds of test:

- **generate**: a Doc Detective test spec, one JSON object, that tests the page's procedures.
- **inline**: the same page returned with its tests embedded as comments, either from a spec we give you or written by you.

That's the whole job. Don't add anything beyond the fields below: no tooling, no prompts, no commentary. You can't run anything, and you don't need to: we run every test ourselves. Write each one as if it will run exactly as written, because it will.

## Attached materials

Treat these as the only source of truth. Never use a page, element text, endpoint, command, flag or output that isn't in them.

1. `skills/doc-detective-generate/` and `skills/doc-detective-inline/`: SKILL.md plus references. These define the spec format and the comment syntax. Follow them exactly.
2. `spec_v3.schema.json`: the test spec schema.
3. `test-site/`: the HTML of every page on the test site, served at `http://localhost:8092/<file>`. `test-site/server.js` is the server's source; its routes define the API at `http://localhost:8093`.
4. `manni/`: the manni CLI's docs (`manni/docs/`) and every command's `--help` output (`manni/help.txt`).
5. `doc-detective-docs/`: Doc Detective's own docs.
6. `examples/`: worked cases, each with the page (`doc.*`), the steps it needs (`expected.json`), and a correct test (`reference.*`). A manni case's `workspace/` is the repository its spec runs in. Copy their shape, not their topics.
7. `existing-tests.txt`: pages we already have tests for, one per line, with their titles. Don't write pages on these topics or reuse their wording.

## What to produce

Write in batches of 20 records. Use JSON Lines: one record per line, and no prose outside the records.

```json
{"id":"gen-web-0001","task":"generate","slice":"web","format":"md",
 "doc_path":"docs/profile-settings.md",
 "doc":"<the full documentation page>",
 "spec":null,
 "workspace":{},
 "expected":{"steps":[{"stepType":"goTo","match":"profile.html","note":"Step 1: open the profile page."}],"must_not":["A step for the troubleshooting note; it is guidance, not a procedure."]},
 "reasoning":"<at most 150 words>",
 "answer":"<the test>"}
```

- `task`: `generate` or `inline`.
- `slice`: `web`, `http`, `cli` (manni), or `dd-docs`.
- `format`: `md`, `mdx`, `adoc`, `rst`, `html`, or `dita`.
- `doc_path`: where the page lives, ending in the format's extension.
- `doc`: the page. See "Writing the pages" below.
- `spec`: for an inline record built from a spec, the spec to embed. Otherwise `null`.
- `workspace`: for `cli` and `dd-docs` generate records, the files the spec's commands need, as `{"<path>": "<content>"}`. For example, the Markdown files a `manni meta validate` step checks. The spec runs from the root of this repository, which already holds `doc` at `doc_path`. Use `{}` when nothing else is needed.
- `expected`: the steps the page requires, written from the page alone. Give one entry for each step a correct test must contain, with `stepType`, the `match` text, and a `note` naming the step in the page. `must_not` lists things that must not become steps. `examples/*/expected.json` shows the shape.
- `reasoning`: your short plan for the test: which procedures it covers, what it checks, and what it leaves out. Under 150 words, ending with the decision.
- `answer`: the test.
  - For `generate`, only the spec JSON object.
  - For `inline`, the complete page with every original line unchanged and only comment lines added. No code fence around it, and no other text.

## Mix

Write about 2,000 generate records and 300 inline records, in this proportion:

| Slice | Share | Notes |
| --- | --- | --- |
| cli (manni) | 55% | Use `runShell` with `exitCodes` and `stdio` matched only to output shown in the attached help and docs. |
| web | 20% | Only pages, labels and text in `test-site/`. |
| http | 20% | Only endpoints and responses defined in `test-site/server.js`. |
| dd-docs | 5% | Procedures from Doc Detective's own docs. |

Write inline records for `cli`, `web` and `http` pages only. Spread them across all six formats, with at least 10% each for `mdx`, `adoc`, `rst`, `html` and `dita`. Build half of them from a spec you write into `spec`, and half with no spec, so the tests go straight into the page.

## Writing the pages

Write realistic pages of 100 to 600 words that a technical writer could have written. Vary the structure: numbered steps, prose procedures, prerequisites, code blocks, tables, notes and admonitions.

Put in the traps real docs have, and record each one in `must_not`:
- conditional or troubleshooting guidance ("If the preview stays empty…");
- background explanation;
- steps that can't be tested, such as "ask your admin";
- optional steps;
- ambiguous wording that the test must resolve from the materials;
- a step whose outcome is only implied.

## Rules for the test

- Each action is the key of its step, for example `{"goTo": "http://localhost:8092/profile.html"}`. Never use a separate `action` field.
- Give every step a kebab-case `stepId`. Use one test per procedure, with a `testId`.
- Test what the page tells the reader to do, and check the outcome the page states. Leave out everything in `must_not`.
- Copy element text and expected output character for character from the materials.
- For manni, use only commands, flags, config keys and schema ids that appear in `manni/`. The built-in schema ids, such as `google:okf:0.1`, are listed in `manni/docs/meta/reference/built-in-schemas.mdx`.
- Every spec must validate against `spec_v3`.
- For inline, use the comment syntax for the page's format from the inline skill. Put each step after the text it checks, and keep `test` and `test end` in pairs. Change nothing else in the page.

If the materials don't support a correct test for a page, skip that page and write another. Never guess.
