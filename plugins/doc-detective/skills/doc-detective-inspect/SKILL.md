---
name: doc-detective-inspect
description: 'Build a Doc Detective test from a live web page or app by driving `doc-detective inspect --stdio`: find real locators, run each step, and save the steps that pass as a spec. Use when writing or fixing a test that finds, clicks, or types into elements and the selectors, test IDs, or element text are not known. Not for tests with no UI, such as runShell or httpRequest steps, or when the user already gave working selectors. To write a spec from docs alone, use doc-detective-generate. To run tests, use doc-detective-test.'
metadata:
  version: '3.5.1'
  organization: Doc Detective
  date: December 2026
  abstract: Find elements on a live page or app with `doc-detective inspect --stdio`, try steps on them, and save the steps that pass as a spec.
  references: https://github.com/doc-detective/doc-detective
  user-invocable: 'true'
user-invocable: true
---

# Record a Test from a Page or App

**Skill:** `doc-detective:doc-detective-inspect`

## Goal

Write test steps whose locators match the real page. `doc-detective inspect --stdio` opens the page or app, shows its elements, rates locators, and runs each step as you send it. It keeps the steps that pass and saves them as a spec. A guessed selector fails at the first run, so look before you write.

## Usage

```bash
/doc-detective-inspect <url> [--output <file>]
```

## When not to use it

- The test has no UI, such as `runShell` or `httpRequest` steps.
- The user gave selectors or element text that already work.

## The protocol

Run `npx doc-detective inspect --help` first. Its "Agent protocol" section is the full reference for every op and field. If the help has no "Agent protocol" section, the installed Doc Detective can't run `inspect --stdio`. Say so, and write locators from the page source.

- Start it with the page and the file to save: `npx doc-detective inspect <url> --stdio -o <file>`. The file must not exist yet. With no URL, open a surface with `{"op":"start","surface":{...}}`.
- The first line out is `{"event":"ready"}`. Each request then gets one reply line, in order. `id` is optional and comes back as sent.
- `{"ok":false,"message":"..."}` means the request failed. The session stays open.
- A `ref` such as `e12` comes from `tree` or `query`. It goes stale after the next `do` or `start`, so query again.

## The loop

1. **Look.** Send `tree` for the page's structure, or `query` with `elementText`, `elementTestId`, or `selector` to find one element.
2. **Pick a locator.** Send `suggest` with the element's `ref`. Use `locator`, the best-rated one. Its `groups` list the steps you can run on the element. Prefer the ones marked `recommended`.
3. **Run the step.** Send `do` with the step. A passing step is kept. To try a step without keeping it, add `"add": false`.
4. **Check where you are.** After a click or `goTo` that changes the page, read `url` and `title` in the `do` reply before the next step.
5. **Save and close.** `save` writes the spec and returns `output`, `steps`, and `variables`. `steps` returns the spec without writing it. `close` ends the session and deletes any `screenshot` files.

Type the real password when the page needs one. The spec keeps a variable such as `$PASSWORD` instead of the value, and `variables` lists it. Tell the user to set that environment variable before running the test.

## Worked example

Lines starting with `>` are requests. The others are replies, shortened.

```text
$ npx doc-detective inspect http://localhost:8092/enhanced-elements.html --stdio -o login.spec.json
{"event":"ready"}
> {"id":1,"op":"query","selector":"input"}
{"id":1,"ok":true,"result":[...,{"ref":"e16","matches":5,"element":{"ref":"e16","role":"input","testId":"password-field",...}},...]}
> {"id":2,"op":"suggest","ref":"e16"}
{"id":2,"ok":true,"result":{"locator":{"elementTestId":"password-field"},"locators":[...],"groups":[...]}}
> {"id":3,"op":"do","step":{"type":{"keys":"admin","elementTestId":"username-field"}}}
{"id":3,"ok":true,"result":{"status":"PASS","index":1,"url":"http://localhost:8092/enhanced-elements.html","title":"Enhanced Element Finding Test Page"}}
> {"id":4,"op":"do","step":{"type":{"keys":"s3cret","elementTestId":"password-field"}}}
{"id":4,"ok":true,"result":{"status":"PASS","index":2,...,"variables":["PASSWORD"]}}
> {"id":5,"op":"do","step":{"click":{"elementTestId":"submit"}},"add":false}
{"id":5,"ok":false,"message":"Couldn't run the step. Couldn't find an element within `timeout` (5000 ms)."}
> {"id":6,"op":"do","step":{"click":{"elementTestId":"login-form-submit"}}}
{"id":6,"ok":true,"result":{"status":"PASS","index":3,...}}
> {"id":7,"op":"save"}
{"id":7,"ok":true,"result":{"output":"/work/login.spec.json","steps":4,"variables":["PASSWORD"]}}
> {"id":8,"op":"close"}
{"id":8,"ok":true,"result":{}}
```

The saved spec starts with the `goTo` step and types `"$PASSWORD"`, not `s3cret`.

## Drive it from a shell

`inspect` is a long-lived process, but each shell command you run ends. The skill ships a helper, `scripts/inspect-session.mjs`, that keeps one `inspect` open across commands. It needs only Node.js. Below, `<skill>` is the path to this skill's folder. Run the helper from the folder where the spec belongs.

```bash
node <skill>/scripts/inspect-session.mjs start <url> -o test.spec.json
node <skill>/scripts/inspect-session.mjs send <handle> '{"id":1,"op":"query","elementText":"Sign in"}'
node <skill>/scripts/inspect-session.mjs close <handle>
```

- `start` takes the same arguments as `inspect --stdio`, such as a URL or `--app`. It waits up to 60 seconds for `inspect` to be ready, then prints a handle such as `dd-inspect-session-a1B2c3`. Pass that handle to `send` and `close`.
- `send` sends one request and prints its one reply line. It waits up to 30 seconds.
- `close` sends `close`, stops `inspect` and the browser, and deletes the session's temp folder.
- Add `--timeout-s <seconds>` to any command to change its wait.
- A command that fails exits nonzero and prints `inspect`'s log, which says why. That covers `inspect` exiting, a missed deadline, and an `-o` file that already exists.

The helper passes requests to `inspect` over a local socket and writes no request files. The session's temp folder is readable only by you. It holds the socket's port and a random token, and it's deleted when the session ends for any reason. A password you type in a request is still part of the shell command. A shell history or an agent transcript that logs commands can keep it. That's separate from the saved spec, which keeps `$PASSWORD` instead of the value.

**PowerShell.** Windows PowerShell 5.1 strips the double quotes from a JSON argument. Pipe the request in, and pass `-` in its place. Set UTF-8 first so text outside ASCII reaches `inspect` intact.

```powershell
$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$h = node <skill>/scripts/inspect-session.mjs start <url> -o test.spec.json
'{"id":1,"op":"query","elementText":"Sign in"}' | node <skill>/scripts/inspect-session.mjs send $h -
node <skill>/scripts/inspect-session.mjs close $h
```

To run a local build of Doc Detective instead of `npx doc-detective`, set `DOC_DETECTIVE_BIN` to its command or its `.js` entry point. On Windows, prefer the `.js` entry point to a `.cmd` wrapper. A `.cmd` runs through `cmd.exe`, which can expand a `%` in the URL.

## Confirm the test

Run the saved spec, with each variable that `save` listed:

```bash
PASSWORD='<the password>' npx doc-detective run test.spec.json
```

In PowerShell, set `$env:PASSWORD` first. Report the result to the user, and tell them which variables the test needs.

## Done when

- Every step in the spec passed in `inspect`.
- `doc-detective run` passed the saved spec.
- The user knows which environment variables to set.

## Related commands

- `/doc-detective-generate`: Write a spec from docs.
- `/doc-detective-test`: Run the tests, and fix failing ones.
- `/doc-detective-validate`: Check a spec without running it.
