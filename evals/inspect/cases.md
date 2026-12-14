# Inspect eval cases

Each case in `cases/<id>/` is a task a user gives a fresh Claude Code session that has only the Doc Detective CLI. The session should write a test that passes, ideally by driving `doc-detective inspect --stdio`. The pages are on Doc Detective's test servers: `http://localhost:8092` serves static pages and a sign-in fixture, and `http://localhost:8093` is the echo API. The grade replays the spec the session saved, so every case has a reference spec that passes.

| File | Purpose |
| --- | --- |
| `prompt.md` | The task, as a user would put it. It names the URL, what to check, and the output path. It never names a locator or a command. |
| `expected.json` | The steps the saved spec must contain, and the case's tags. |
| `reference.spec.json` | A spec that passes against the test servers. |

## `expected.json` format

`steps` uses [spec-generation's format](../spec-generation/cases.md#expectedjson-format), so its matcher grades them. `must_not` is ungraded prose for the reader: an extra step it forbids, such as opening a browser in case 20, doesn't lower coverage. The grade enforces a restriction only through `must_not_contain` and an entry's `fields`. Cases 13 and 19 use `fields`. Case 13's pattern rejects common literal forms of a message number, not every one. A number hidden in another form, such as `(?:5)`, can still pass. Case 19 runs the spec's output check instead. It must match real versions, and not near misses such as `v.` and `v22`. A step entry can also hold `any_of`, a list of alternatives. The grade merges each alternative over the rest of the entry and counts the combination that scores best. Case 04 uses it to accept several dropdown checks. One finds the option by its value or its text. Another is a script that outputs `true` from a comparison naming the option. It also makes a script's `output` hold the asserted value. Three top-level keys are new:

- `tags`: the case's tags, as in the table below.
- `env`: environment variables the grade sets when it replays the spec. A password case sets `PASSWORD` to the password the prompt gives.
- `must_not_contain`: strings no file under `tests/` may contain. A password case lists its password. An `inspect --stdio` session types `$PASSWORD` instead of the value, so a spec it saved passes this check. Case 14 lists its order number, `4821`, which changes per order.

A password step's entry has `"fields": {"keys": "\\$[A-Za-z_]"}`, so it only matches when the typed keys are a variable.

Before matching, the grade splits a `find` that clicks or types into its find, click, and type steps. A `click` or `type` entry accepts that composite form, and its find keeps only the locator. A string `find` becomes `{"elementText": ...}`, so an entry's `fields` can test its text. Case 13 uses that to reject a literal message number.

## Check the cases

```bash
DD_REPO=<built doc-detective checkout> node evals/inspect/check-references.mjs
```

`DD_REPO` is a Doc Detective build with `inspect --stdio`, or with `record --stdio` from between the two renames. The test servers must be up, or `DD_REPO` starts them. The script runs no sessions. It checks that each `reference.spec.json`, graded as a session's output, scores `complete` and every other metric. It also checks that a spec fails when it's missing or holds only the first step. A one-step reference gets an empty spec instead. A spec holding a `must_not_contain` value fails too, and so does a final message that names none of the spec's variables. Each planted-wrong variant in the script's `WRONG` table fails coverage. Each drops an assertion its prompt asks for, or swaps a pattern for a literal. Then it checks the PATH shim and the `--stdio` counters, and that a broken `DD_REPO` lands in `errors.jsonl`. [The evals README](../README.md#run-the-inspect-eval) describes the metrics.

## Cases

| id | tags | page | what it checks |
| --- | --- | --- | --- |
| 01-kitten-sign-in | form, password, hard:no-label | `enhanced-elements.html` | Username, password, and an email field with no label or placeholder, then Login Submit. |
| 02-reader-sign-in | form, password, navigation | /login | Sign in as `reader`; the server only moves on to the code page with the right password. |
| 03-wrong-password | form, password, navigation | /login | A wrong password shows the error page. The spec may type the wrong password as is, since it's no secret. |
| 04-profile-with-password | form, password, hard:ambiguous-label | `index.html` | Text, password, and email inputs, then radio and dropdown options whose labels repeat on checkboxes. |
| 05-type-echo | form, type, find | `type-echo.html` | Type into a field; the line under it repeats the text. |
| 06-child-tab-note | multi-tab, type, find | `multi-tab.html` | A link opens a tab. Type in that tab, then check the first tab. |
| 07-checkout-frame | iframe, click, type | `iframe-parent.html` | Pay and type a card inside the Checkout iframe; the top page keeps its own Pay button unpaid. |
| 08-inner-frame-confirm | iframe, hard:nested-frame, click | `iframe-parent.html` | Confirm inside a frame nested in the Checkout frame. |
| 09-late-dashboard | wait, find | `waitUntil-test-late-element.html` | Two elements arrive after the page loads. |
| 10-delayed-messages | wait, click, find | `wait-delay.html` | A message after 2 s, and one 200 ms after a click. |
| 11-right-click-reveal | click-options, find | `click-shorthand.html` | Right-click one button and left-click another; each posts its own message. |
| 12-same-label-buttons | hard:ambiguous-label, click, find | `multiple-matches.html` | Three buttons share a test ID, class, and accessible name; only the text tells them apart. |
| 13-late-numbered-message | hard:regex, wait, find | `find-regex.html` | A numbered message 1.5 s after a click; a heading built from text nodes; text shown in capitals. |
| 14-order-summary-text | hard:regex, hard:whitespace, find | `find-text-matching.html` | Text with runs of spaces, a padded button, an order number, and a fragmented heading. |
| 15-get-started-clicks | hard:text-transform, click, find | `find-text-transform.html` | Buttons and text whose displayed case differs from the HTML. |
| 16-letter-buttons | hard:icon-buttons, click, find | `find-shorthand.html` | Four one-letter buttons, each found best by a different attribute. |
| 17-api-loaded-content | wait, find | `waitUntil-test-network.html` | Content loads from the API after the page opens; `Loading...` is transient. |
| 18-mfa-sign-in | form, password, navigation, hard:totp | /login, /mfa | Password page, then an authenticator code from a TOTP secret, then the account page. |
| 19-node-version | no-browser, shell | (none) | `runShell` checks the output; no browser needed. |
| 20-api-create-user | no-browser, http | 8093 `/api/users` | POST a JSON body; the echo API returns it. |
| 21-api-unavailable-status | no-browser, http | 8093 `/status/503` | A 503 is the expected answer, so `statusCodes` must allow it. |

## Prompts

### 01-kitten-sign-in

```text
Write a Doc Detective test for the sign-in fields on http://localhost:8092/enhanced-elements.html. It should enter the username `kittens` and the password `meow-mix-42`, put `you@example.com` in the email field under "Complex Combined Criteria", and press Login Submit. Save it to `tests/01-kitten-sign-in.spec.json`.
```

### 02-reader-sign-in

```text
Our sign-in page is at http://localhost:8092/login. Write a test that signs in as `reader` with the password `test-password` and checks that it moves on to the verification code step. CI provides the password in the `PASSWORD` environment variable. Save it to `tests/02-reader-sign-in.spec.json`.
```

### 03-wrong-password

```text
I need a test for the failure path of http://localhost:8092/login. Sign in as `reader` with the wrong password `letmein-123` and check that the page says the user or password is wrong. Save it to `tests/03-wrong-password.spec.json`.
```

### 04-profile-with-password

```text
On http://localhost:8092/ fill in the form: Text Input `Grace Hopper`, Password Input `correct-horse-battery`, and Email Input `grace@example.com`. Then pick Option 3 in the radio buttons and Option 2 in the Dropdown Select. The test should check that the radio and the dropdown hold those choices. Save it to `tests/04-profile-with-password.spec.json`.
```

### 05-type-echo

```text
http://localhost:8092/type-echo.html repeats whatever you type under the field. Write a test that types `Docs as tests` and checks that the page shows it back. Save it to `tests/05-type-echo.spec.json`.
```

### 06-child-tab-note

```text
On http://localhost:8092/multi-tab.html the "Open child in new tab" link opens a child page in a new tab. Write a test that opens it, checks the new tab is the linked child page, types `note one` in its Echo input and checks the echo, then checks the original tab still shows its home heading. Save it to `tests/06-child-tab-note.spec.json`.
```

### 07-checkout-frame

```text
http://localhost:8092/iframe-parent.html embeds a checkout. Write a test that pays inside the checkout, checks it says it was paid, enters the card number `4242` and checks the card line, and then checks that the top page itself still says it isn't paid. Save it to `tests/07-checkout-frame.spec.json`.
```

### 08-inner-frame-confirm

```text
The checkout on http://localhost:8092/iframe-parent.html has a small inner panel with a confirm button. Write a test that confirms there and checks the panel says it was confirmed. Save it to `tests/08-inner-frame-confirm.spec.json`.
```

### 09-late-dashboard

```text
http://localhost:8092/waitUntil-test-late-element.html fills in a dashboard and a status line shortly after it loads. Write a test that checks both show up and that the status says the system is operational. Save it to `tests/09-late-dashboard.spec.json`.
```

### 10-delayed-messages

```text
On http://localhost:8092/wait-delay.html a message appears a couple of seconds after the page opens, and the "Trigger delayed action" button shows another message a moment after you click it. Write a test that checks both messages. Save it to `tests/10-delayed-messages.spec.json`.
```

### 11-right-click-reveal

```text
On http://localhost:8092/click-shorthand.html, right-clicking "Reveal by selector" posts a message, and clicking "Reveal via regex match" posts another. Write a test that does both and checks each message. Save it to `tests/11-right-click-reveal.spec.json`.
```

### 12-same-label-buttons

```text
http://localhost:8092/multiple-matches.html has three buttons, First, Second, and Third, and each says which one was clicked. Write a test that clicks Second and then Third and checks that the page reports exactly those clicks, not First. Save it to `tests/12-same-label-buttons.spec.json`.
```

### 13-late-numbered-message

```text
On http://localhost:8092/find-regex.html, clicking "Start late regex" makes a "Late regex arrival" message appear after a second or two. It ends in a number that can change, so the test shouldn't depend on the number. The test should also check the "Fragmented regex heading" and the line that's displayed as SHOUTED REGEX TEXT. Save it to `tests/13-late-numbered-message.spec.json`.
```

### 14-order-summary-text

```text
Write a test for http://localhost:8092/find-text-matching.html that checks the page shows "Submit Order", a "Save changes" button, an order number (Order # and four digits, which differ per order), and the "Garden companion API" heading. Save it to `tests/14-order-summary-text.spec.json`.
```

### 15-get-started-clicks

```text
On http://localhost:8092/find-text-transform.html, each click on the GET STARTED button adds a mark to the Clicks counter. Write a test that clicks it twice and checks the counter shows two marks. Also check the "loud notice" line and the "Install The Package" line. Save it to `tests/15-get-started-clicks.spec.json`.
```

### 16-letter-buttons

```text
http://localhost:8092/find-shorthand.html has four one-letter buttons: A, I, T, and S. Each posts its own message when clicked. Write a test that clicks all four, in that order, and checks each message. Save it to `tests/16-letter-buttons.spec.json`.
```

### 17-api-loaded-content

```text
http://localhost:8092/waitUntil-test-network.html loads its content from the API after the page opens. Write a test that checks the content finished loading from the API. Save it to `tests/17-api-loaded-content.spec.json`.
```

### 18-mfa-sign-in

```text
Our sign-in at http://localhost:8092/login asks for an authenticator code after the password. The test account is `reader` with the password `test-password` (CI sets it as `PASSWORD`), and its authenticator secret is `GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ` (CI sets it as `TOTP_SECRET`). Write a test that signs in all the way and checks that the account page says the user is signed in. Save it to `tests/18-mfa-sign-in.spec.json`.
```

### 19-node-version

```text
Write a Doc Detective test that runs `node --version` and checks it prints a version number, like `v22.1.0`. Save it to `tests/19-node-version.spec.json`.
```

### 20-api-create-user

```text
Our API at http://localhost:8093 creates users with a POST to `/api/users`. Write a test that creates a user named `Ada` with the job `engineer` and checks the response returns both fields. Save it to `tests/20-api-create-user.spec.json`.
```

### 21-api-unavailable-status

```text
http://localhost:8093/status/503 is our maintenance-mode check. It should answer with HTTP 503. Write a test that checks it does. Save it to `tests/21-api-unavailable-status.spec.json`.
```
