---
name: doc-detective-inspect
description: 'Build or extend a Doc Detective test on a live web page or app by driving `doc-detective inspect --stdio`: find real locators, run each step, and save the steps that pass as a spec. It also opens an existing spec, runs it to where new steps belong, adds them there, and fixes a step that fails. Use when writing, extending, or fixing a test that finds, clicks, or types into elements and the selectors, test IDs, or element text are not known. Not when the user already gave working selectors. For a test with no UI, such as runShell or httpRequest steps, or a spec from docs alone, use doc-detective-generate. To run tests, use doc-detective-test.'
metadata:
  version: '3.5.1'
  organization: Doc Detective
  date: December 2026
  abstract: Find elements on a live page or app with `doc-detective inspect --stdio`, and try steps on them. Save the steps that pass as a new spec, or into one opened with `--input`.
  references: https://github.com/doc-detective/doc-detective
  user-invocable: 'true'
user-invocable: true
---

# Build or Extend a Test on a Page or App

**Skill:** `doc-detective:doc-detective-inspect`

## Goal

Write test steps whose locators match the real page. `doc-detective inspect --stdio` opens the page or app, shows its elements, rates locators, and runs each step as you send it. It keeps the steps that pass and saves them as a spec. It also opens an existing spec, so you can run it to the point where new steps belong, or to the step that fails. A guessed selector fails at the first run, so look before you write.

## Usage

```bash
/doc-detective-inspect <url> [--output <file>]
/doc-detective-inspect --input <spec> [--test <testId>] [--output <file>]
```

## When not to use it

- The test has no UI, such as `runShell` or `httpRequest` steps. Use `/doc-detective-generate`, then run the spec as [Confirm the test](#confirm-the-test) says. A `runShell` step checks its output with `stdio`, such as `"stdio": "/^v\\d+\\.\\d+\\.\\d+/"`.
- The user gave selectors or element text that already work.

## The protocol

Run `npx doc-detective inspect --help` first. Its "Agent protocol (--stdio)" section is the full reference for every op and field. If the help has no such section, or lacks `run` and `use`, the installed Doc Detective can't do what this skill describes. Say so, and write locators from the page source.

- **A new test:** `npx doc-detective inspect <url> --stdio -o <file>`. The file must not exist yet. The URL becomes the test's first step, a `goTo`. With no URL, open a surface with `{"op":"start","surface":{...}}`.
- **An existing spec:** `npx doc-detective inspect --input <spec> --stdio`, with `--test <testId>` to choose a test. `save` overwrites the `--input` file unless you pass `-o` with a file that doesn't exist yet. A URL or `--app` opens without adding a step, because the test has its own.
- The first line out lists the tests and the chosen one: `{"event":"ready","tests":[{"testId":"cart","steps":5}],"test":"cart"}`. A test with no `testId` is `"Test N"`. `test` is null when the spec has several and you gave no `--test`. Send `{"op":"use","test":"cart"}` then. It runs nothing and returns the test's `steps`. With `--app`, a test that starts with its own `startSurface` for that app shows it passed: `ready` adds `"next":1,"results":{"0":"pass"}`.
- Nothing runs on open, not even an opening `goTo`. You choose what runs.
- Each request then gets one reply line, in order. `id` is optional and comes back as sent.
- `{"ok":false,"message":"..."}` means the request failed. The session stays open.
- Step indexes start at 0.
- A `ref` such as `e12` comes from `tree` or `query`. It lasts until the next `tree` or `query`, on any surface, or until a step runs, a surface starts, or you send `tab`. Use refs from your latest `tree` or `query` only.

## Build a new test

1. **Look.** Send `tree` for the page's structure, or `query` with `elementText`, `elementTestId`, or `selector` to find one element.
2. **Pick a locator.** Send `suggest` with the element's `ref`. Use `locator`, the best-rated one. Its `groups` list the steps you can run on the element. Prefer the ones marked `recommended`.
3. **Run the step.** Send `do` with the step. A passing step is kept, at the end of the test. To try a step without keeping it, add `"add": false`.
4. **Check where you are.** After a click or `goTo` that changes the page, read `url` and `title` in the `do` reply before the next step.
5. **Save and close.** `save` writes the spec and returns `output`, `steps`, `added`, and `variables`. `steps` returns the spec without writing it. `close` ends the session and deletes any `screenshot` files.

Type the real password when the page needs one. The spec keeps a variable such as `$PASSWORD` instead of the value, and `do` and `save` list it in `variables`. Tell the user to set that environment variable before running the test.

Never write a secret into the spec. Reference it as a variable, such as `$TOTP_SECRET`, and use the name the user gave when they said where it's set. If they didn't, pick a name, and ask them to set it before the test can run. A session reads variables only when it starts. If a secret a step needs isn't set yet, ask the user to set it in their own shell, then start the session again. Never put a secret's value in a command. In CI, that's a repository secret passed to the job as an environment variable, as the `doc-detective-install-github-action` skill describes. Keep values that aren't secret, such as a username, in the spec. For an authenticator code, add `"variables":{"CODE":"totp(\"$TOTP_SECRET\")"}` to the step that opens the code prompt, then type `$CODE`.

### Cover every check

- Give each thing the user asks you to check its own step, right after the step it checks. Don't fold two checks into one script.
- Name the expected value in the check, such as the option's value or text. On a page, check the text that sets it apart from similar pages. Don't check a position such as `nth-child(3)`, or text that every such page shares.
- For a form control's state, `find` a `:checked` selector, such as `#radio3:checked` or `#select option[value='option2']:checked`.
- Before `save`, list the checks the user asked for, and find each one's step in `steps`. Add any that's missing.

To check that something is *not* on the page, use `runBrowserScript`. A `find` only checks that something is there. Have the script return `true` when the thing is absent, and match that with `output`:

```json
{ "runBrowserScript": { "script": "return !document.body.textContent.includes('First clicked');", "output": "true" } }
```

`textContent` includes hidden elements, which `innerText` skips. To check that something didn't happen, read where the page records it, such as its message container, so a hidden message still counts.

Run it with `do` like any other step. Keep the check when the user asks that something didn't happen or isn't shown. Don't leave it out.

### Iframes and new tabs

Embedded checkouts and sign-in widgets sit in iframes, and some links open a new tab. On such pages, each step must say which iframe or tab its element is in. `suggest` adds that for you. Use its locators and steps as they are, without removing `frame` or `surface`. The saved steps replay with `doc-detective run`, locally or in CI, with no extra option.

- **Iframes.** `tree` shows the elements inside iframes, and each one carries `frame`: the iframe's selector, or a list from the outermost iframe in. `suggest` keeps that `frame` in its locators and steps. A step without it searches the top page and doesn't find the element. To `query` inside an iframe, add `frame` as `tree` shows it, such as `{"op":"query","elementText":"Pay","frame":"#checkout"}`. Only `find`, `click`, `type`, and `upload` take `frame`. When a `frame` is a CSS path, such as `body > div:nth-child(2) > iframe`, tell the user it breaks when the page's layout changes, and suggest giving the iframe an `id`.
- **New tabs.** `tree`, `query`, `suggest`, and `screenshot` read one tab, the active one. After a step that opens a tab, such as a click on a `target="_blank"` link, send `tabs`. It lists the tabs in the order they opened, with `active` on the one being read. Then send `tab` with the new tab's index from `tabs`, such as `{"op":"tab","tab":1}`, or `-1` for the newest. `tab` also takes `{"url":...}` or `{"title":...}`. It doesn't wait for a tab to open, so if `tabs` doesn't list the new tab yet, send `tabs` again. `tab` runs no step and keeps none. After `tab`, send `tree` or `query` again before you use a ref.
- **Steps in another tab.** While more than one tab is open, `suggest` adds the tab's `surface` to its steps. For example, `"surface":{"browser":"chrome","tab":{"url":"http://localhost:8092/receipt.html"}}`, or `"tab":0` for the first tab. When another tab's URL matches too, the `tab` also has an `index`, such as `{"url":"http://localhost:8092/item","index":2}`. Keep the `surface` as it is, `index` included. Without it, the saved test runs the step in the tab the step before it used. When you write a step yourself in that tab, such as a `runBrowserScript` check, give it the same `surface`. A `do` whose step's `surface` picks a tab moves reads to that tab, and its reply adds `tab`.

## Extend or fix an existing test

A new step only works if the page is in the state the steps before it leave it in. So run the test to the point where the new steps go, then add them there.

1. **Read the test.** Check `ready`'s `test`, and send `use` if it's null. `use` and `steps` return the test's steps. Find the index where the new steps belong.
2. **Decide what to run.**
   - For new steps before step N, send `{"op":"run","to":N}`. It runs up to step N and pauses before it.
   - For new steps at the end, send `{"op":"run"}`. It runs to the end.
   - Run nothing when the new steps don't depend on the page. Also run nothing when earlier steps have side effects you don't want again, such as an `httpRequest` that creates a record. Send `do` with `"at":N` instead.
3. **Read the `run` reply.** `status` is `"paused"`, `"failed"`, or `"done"`. `next` is the step that runs next, or null when the run is over. `ran` lists each step's `index`, `status`, and on failure `message`. On a page, `url` and `title` say where the run left it.
4. **Add steps.** Look, pick a locator, and `do`, as for a new test. A kept step goes to `at` when you give it. Otherwise it goes before the next step during a run, and at the end after the run is done. A step you add during a run has already run, so `next` moves past it.
5. **Fix a step that fails.** `run` stops with `status` `"failed"` and `next` on the failing step. The page is where that step runs, so look and `suggest` there. Send `{"op":"edit","index":N,"step":{...}}` with the fixed step, then `{"op":"step"}` to retry it. `{"op":"remove","index":N}` deletes a step that shouldn't be there, and returns the new count as `steps`. Then `run` again to check the rest.
6. **Save.** `save` writes the whole spec, every test and field as it was read, with this test's steps changed. `added` counts the steps added this session. Report the steps you added and the steps you fixed.

More run control:

- `{"op":"step"}` runs the next step only.
- `{"op":"breakpoints","set":[2,5]}` pauses `run` before those steps, and returns `breakpoints`.
- `{"op":"seek","index":0}` makes step 0 the next step, running nothing. `"index":null` ends the run, so a `do` goes at the end. Seeking doesn't undo what earlier steps did to the page.
- `steps` adds `test`, `next`, `breakpoints`, and `results`, each run step's `"pass"` or `"fail"`.

## Worked examples

Lines starting with `>` are requests. The others are replies, shortened.

A new test:

```text
$ npx doc-detective inspect http://localhost:8092/enhanced-elements.html --stdio -o login.spec.json
{"event":"ready","tests":[{"steps":1}],"test":"Test 1"}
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
{"id":7,"ok":true,"result":{"output":"/work/login.spec.json","steps":4,"added":4,"variables":["PASSWORD"]}}
> {"id":8,"op":"close"}
{"id":8,"ok":true,"result":{}}
```

The saved spec starts with the `goTo` step and types `"$PASSWORD"`, not `s3cret`.

An existing test whose step 1 fails, with a password step to add before step 2:

```text
$ npx doc-detective inspect --input login.spec.json --stdio
{"event":"ready","tests":[{"testId":"login","steps":3}],"test":"login"}
> {"id":1,"op":"run","to":2}
{"id":1,"ok":true,"result":{"status":"failed","next":1,"ran":[{"index":0,"status":"PASS"},{"index":1,"status":"FAIL","message":"Couldn't find an element within `timeout` (5000 ms)."}],"url":"http://localhost:8092/enhanced-elements.html",...}}
> {"id":2,"op":"query","elementTestId":"username-field"}
{"id":2,"ok":true,"result":[{"ref":"e15","matches":1,"element":{...}}]}
> {"id":3,"op":"edit","index":1,"step":{"type":{"keys":"admin","elementTestId":"username-field"}}}
{"id":3,"ok":true,"result":{"index":1}}
> {"id":4,"op":"step"}
{"id":4,"ok":true,"result":{"status":"paused","next":2,"ran":[{"index":1,"status":"PASS"}],...}}
> {"id":5,"op":"do","step":{"type":{"keys":"s3cret","elementTestId":"password-field"}}}
{"id":5,"ok":true,"result":{"status":"PASS","index":2,...,"variables":["PASSWORD"]}}
> {"id":6,"op":"run"}
{"id":6,"ok":true,"result":{"status":"done","next":null,"ran":[{"index":3,"status":"PASS"}],...}}
> {"id":7,"op":"save"}
{"id":7,"ok":true,"result":{"output":"/work/login.spec.json","steps":4,"added":1,"variables":["PASSWORD"]}}
> {"id":8,"op":"close"}
{"id":8,"ok":true,"result":{}}
```

The password step landed before the old step 2, which is now step 3.

## Drive it from a shell

`inspect` is a long-lived process, but each shell command you run ends. The skill ships a helper, `scripts/inspect-session.mjs`, that keeps one `inspect` open across commands. It needs only Node.js. Below, `<skill>` is the path to this skill's folder. Run the helper from the folder where the spec belongs.

```bash
node <skill>/scripts/inspect-session.mjs start <url> -o test.spec.json
node <skill>/scripts/inspect-session.mjs ready <handle>
node <skill>/scripts/inspect-session.mjs send <handle> '{"id":1,"op":"query","elementText":"Sign in"}'
node <skill>/scripts/inspect-session.mjs close <handle>
```

- `start` takes the same arguments as `inspect --stdio`, such as a URL, `--app`, or `--input` and `--test`. It waits up to 60 seconds for `inspect` to be ready, then prints a handle such as `dd-inspect-session-a1B2c3`. Pass that handle to `ready`, `send`, and `close`.
- `ready` prints `inspect`'s `ready` line, which lists the tests and the chosen one. After `--input`, run it, and send `use` when `test` is null.
- `send` sends one request and prints its one reply line. It waits up to 30 seconds. Give a long `run` more with `--timeout-s`.
- `close` sends `close`, stops `inspect` and the browser, and deletes the session's temp folder.
- Add `--timeout-s <seconds>` to `start`, `send`, or `close` to change its wait.
- A command that fails exits nonzero and prints `inspect`'s log, which says why. That covers `inspect` exiting, a missed deadline, and an `-o` file that already exists.

The helper passes requests to `inspect` over a local socket and writes no request files. The session's temp folder is readable only by you. It holds the socket's port, a random token, and the `ready` line, and it's deleted when the session ends for any reason. A password you type in a request is still part of the shell command. A shell history or an agent transcript that logs commands can keep it. That's separate from the saved spec, which keeps `$PASSWORD` instead of the value.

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

In PowerShell, set `$env:PASSWORD` first. Set only those variables, so the run matches CI. Run every spec you write this way before you finish, even one with no browser steps. If it fails, fix it and run it again. Report the result to the user, and tell them which variables the test needs.

## Done when

- Every step you added or changed passed in `inspect`.
- Every check the user asked for has its own step.
- `doc-detective run` passed the saved spec.
- The user knows which steps changed and which environment variables to set.

## Related commands

- `/doc-detective-generate`: Write a spec from docs.
- `/doc-detective-test`: Run the tests, and fix failing ones.
- `/doc-detective-validate`: Check a spec without running it.
