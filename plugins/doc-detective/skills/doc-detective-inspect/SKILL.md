---
name: doc-detective-inspect
description: 'Find real locators for a Doc Detective test by driving `doc-detective inspect --stdio` against the live web page or app, and save the steps that pass as a spec. Use when writing or fixing a test that finds, clicks, or types into elements and the selectors, test IDs, or element text are not known. Not for tests with no UI, such as runShell or httpRequest steps, or when the user already gave working selectors. To write a spec from docs alone, use doc-detective-generate. To run tests, use doc-detective-test.'
metadata:
  version: '3.5.1'
  organization: Doc Detective
  date: December 2026
  abstract: Find elements on a live page or app with doc-detective inspect, try steps on them, and save the steps that pass as a spec.
  references: https://github.com/doc-detective/doc-detective
  user-invocable: 'true'
user-invocable: true
---

# Inspect a Page or App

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

Run `npx doc-detective inspect --help` first. Its "Agent protocol" section is the full reference for every op and field. If the command is unknown, the installed Doc Detective has no `inspect`. Say so, and write locators from the page source.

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

`inspect` is a long-lived process, but each shell command you run ends. Keep it alive in the background, and talk to it through files. The requests can hold a real password, so keep them in a private temp folder, and delete it when you're done. The saved spec goes where the user wants it, outside that folder.

**Bash, zsh, or Git Bash on Windows.** Make the folder, and note the path it prints. `mktemp -d` makes it readable only by you.

```bash
d=$(mktemp -d); echo "$d"
```

Each command runs in a new shell, so start each one with `d=<that path>`. Start `inspect`, and wait up to 60 seconds for it to be ready:

```bash
: > "$d/requests.jsonl"; : > "$d/replies.jsonl"
(tail -f "$d/requests.jsonl" | npx doc-detective inspect <url> --stdio -o test.spec.json > "$d/replies.jsonl" 2> "$d/inspect.log" & echo $! > "$d/pid")
for i in $(seq 60); do grep -q '"event":"ready"' "$d/replies.jsonl" && break; kill -0 "$(cat "$d/pid")" 2>/dev/null || break; sleep 1; done
grep -q '"event":"ready"' "$d/replies.jsonl" || { cat "$d/inspect.log"; kill "$(cat "$d/pid")" 2>/dev/null; echo >> "$d/requests.jsonl"; rm -rf "$d"; }
```

The wait stops early if `inspect` exits. If it isn't ready, the last line prints `inspect.log`, which says why, then stops the process and deletes the folder.

Then append one request per command, and wait up to 30 seconds for its reply:

```bash
echo '{"id":1,"op":"query","elementText":"Sign in"}' >> "$d/requests.jsonl"
for i in $(seq 30); do grep '"id":1,' "$d/replies.jsonl" && break; kill -0 "$(cat "$d/pid")" 2>/dev/null || { echo "inspect exited"; cat "$d/inspect.log"; break; }; sleep 1; done
```

No output means no reply yet. Wait again, or read `inspect.log`. If `inspect` exits, the wait stops and prints the log.

To finish, send `close` and wait for its reply. Then append one empty line, and delete the folder:

```bash
echo >> "$d/requests.jsonl"; rm -rf "$d"
```

`tail -f` doesn't notice that `inspect` exited. It exits only when it next writes to the closed pipe, and the empty line makes it write. Delete the folder on failure too.

**PowerShell.** It has no `tail -f` pipe that outlives the command. Write all the requests to a file in a temp folder, end them with `close`, and send them in one run. Read the replies, then fix the requests and run again. Delete the saved spec first, since `-o` won't overwrite it.

```powershell
$d = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid()); New-Item -ItemType Directory $d | Out-Null
Set-Content "$d\requests.jsonl" -Encoding utf8 -Value @'
{"id":1,"op":"query","elementText":"Sign in"}
{"id":2,"op":"close"}
'@
try {
  Get-Content "$d\requests.jsonl" | npx doc-detective inspect <url> --stdio -o test.spec.json | Set-Content "$d\replies.jsonl" -Encoding utf8
  Get-Content "$d\replies.jsonl"
} finally { Remove-Item -Recurse -Force $d }
```

`finally` deletes the folder even when the run fails. Write the replies with `Set-Content -Encoding utf8`, not `>`, which writes UTF-16 in Windows PowerShell.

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
