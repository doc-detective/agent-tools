# Build app steps with `inspect --stdio`

Use this reference when a procedure drives a desktop app, an Android app, or a web page that you can open on this computer. Use it when the doc doesn't give you a locator you trust. An app's accessibility tree isn't visible from its doc. A `click` built from the doc's wording can match the wrong element, or none. `doc-detective inspect --stdio` opens the app or page, shows you its element tree, rates the locators for each element, and runs each step you send. It keeps only the steps that pass, and it saves them as a spec. The steps you write from it have passed once on the real app. `inspect` is for writing the spec, not for CI. CI runs the saved spec with `doc-detective run`.

Sections: [Before you start](#before-you-start), [Start a session](#start-a-session), [Requests and responses](#requests-and-responses), [Find an element and add a step](#find-an-element-and-add-a-step), [Save and finish](#save-and-finish).

## Before you start

- **Each step runs for real.** A `do` request clicks, types, and changes the app's state, the same as a test run. Before you start, tell the user which app or page you'll drive. Ask first when a step would act outside the app, such as submitting a form to a live service. A step can't be undone in the session. To start over, close the session and start a new one.
- **It needs a Doc Detective version that has `inspect`.** `npx doc-detective@5 --help` lists the commands. When `inspect` isn't listed, build the steps from [actions.md](actions.md) instead.
- **It starts Chrome, desktop apps on this computer, and Android apps on an emulator.** Desktop apps means Windows apps on Windows, and macOS apps on macOS. It doesn't start iOS apps, or a `process` surface such as a dev server. For those, write the `startSurface` step from [actions.md](actions.md). macOS also needs the Accessibility permission that actions.md describes. One session drives desktop apps or Android apps, not both.

## Start a session

```bash
npx doc-detective@5 inspect --app "C:\Windows\System32\charmap.exe" --stdio --output charmap.spec.json
npx doc-detective@5 inspect https://example.com --stdio --output example.spec.json
npx doc-detective@5 inspect --app com.android.settings --platform android --device Pixel_8 --stdio --output settings.spec.json
```

- `--app` takes what `startSurface`'s `app` takes: a path, an AUMID, a bundle ID, or an Android package. Give a URL, `--app`, or both. With both, the spec gets both surfaces. With `--stdio`, you can give neither and send `start` yourself.
- For an Android app, add `--platform android`. `--device` picks an emulator by name. When no emulator is running, Doc Detective boots one, and `close` shuts down only the emulators it booted. `--platform` and `--device` need `--app`: without it, the command exits `2`.
- `--output` defaults to `inspection.spec.json`. The command exits `2` and writes to stderr when the file already exists, so pick a path that doesn't exist yet.
- With `--stdio`, Chrome runs headless. App windows still show.

The session reads one JSON request per line on stdin, and writes one JSON response per line on stdout, in order. It stays open until it reads `close` or stdin ends. Your shell may wait for a command to exit before it shows you any output. Then use either of these approaches:

- **Interactive.** Run the command as a background process your host lets you write lines to and read lines from. Send a request, and read its response before you send the next one. Use this when a request depends on an earlier response, such as a `ref` from `query`.
- **Batch.** When you already know every request, put one per line in a file, end it with `save`, and redirect the file to stdin. A failed request doesn't stop the batch, so read every response: `npx doc-detective@5 inspect --app <app> --stdio --output <spec> < requests.jsonl`. A first batch of `tree` alone shows you the locators to use in a second batch.

## Requests and responses

The first line out is `{"event":"ready"}`. Each request after it has an `id` and an `op`. Each response repeats the `id`:

- Success: `{"id": 1, "ok": true, "result": …}`.
- Failure: `{"id": 1, "ok": false, "message": "Couldn't …"}`. The session stays open, so fix the request and send it again.
- A line that isn't JSON gets a failure with `"id": null`.

| `op` | Request fields | `result` |
|---|---|---|
| `start` | `surface`: a `startSurface` value | `{ "name" }`. The `startSurface` step joins the spec. Use it for app options `--app` can't set, such as `args`. |
| `tree` | `surface` and `depth`, both optional | The element tree. `depth` counts levels from the top, so `1` returns the top-level elements without their children. Without `depth`, it returns the whole tree. Each element has a `ref`, `role`, `name`, `text`, `id`, `testId`, `bounds`, and `children`. |
| `query` | `surface` (optional), and at least one of `elementText`, `elementId`, `elementTestId`, `elementAria`, `elementClass`, or `selector` | `[{ ref, matches, element }]`. `matches` is how many elements match. |
| `screenshot` | `surface` (optional) | `{ "path" }`: a PNG file. `close` deletes it, so read it before you close. |
| `suggest` | `ref` | `{ locator, locators, groups }`: the recommended locator, every locator with its `rating` and `matches`, and the actions you can take, with their steps. |
| `do` | `step`, and `add` (default `true`) | `{ "status", "index" }`. With `"add": false`, the step runs and isn't kept. |
| `steps` | none | The spec so far. |
| `save` | `spec` (optional) | `{ "output", "steps" }`. Writes the given spec, or the one built so far, to `--output`. |
| `close` | none | `{}`. Closes every surface it started. |

Without `surface`, a request reads the surface that the last step used. Set `surface` to a surface's name when the session has more than one.

## Find an element and add a step

1. Find the element with `query`, using the words the doc uses, such as `{"id":1,"op":"query","elementText":"Select"}`. When `matches` is `0`, call `tree` and look for the element by its role and name. When `matches` is more than `1`, a test that uses that text can match the wrong element.
2. Send `suggest` with the element's `ref`. On an app, the ratings are `elementId` Recommended, `elementAria` Good, a `~` accessibility-ID `selector` Good, `elementText` Readable, and an XPath `selector` Fragile.
3. Choose the locator. Take a `Recommended` or `Good` locator whose `matches` is `1`. When the doc names the element by its visible text and that text matches one element, `elementText` reads like the doc and is fine. Avoid XPath unless nothing else matches one element, because it breaks when the app's layout changes.
4. Send the step with `do`, such as `{"id":3,"op":"do","step":{"click":{"elementId":"103"}}}`. A failure gives the reason, and the step isn't kept.

A `ref` lasts until the next step runs. After that, a request that uses it fails with ``Couldn't find element `e4`: the screen changed. Call `tree` again.`` Send `query` or `tree` again for a fresh `ref`.

Use `"add": false` to check a step without keeping it, such as a `find` that confirms the app is in the state the doc describes before you continue.

## Save and finish

Send `save`, then `close`. Without `save`, nothing is written: `close` and the end of stdin don't save. When `save` fails, its message names the problem. Fix it and send `save` again. A later `save` in the same session rewrites the file the session saved.

`save` doesn't overwrite a file that appeared at `--output` after the session started. It fails with ``Couldn't save the inspection: `<path>` already exists. Choose another file with `--output`.`` You can't change `--output` during a session, and that file isn't yours to delete. Send `steps` and keep its result, then ask the user whether to move the file or save somewhere else:

- **They move it.** Send `save` again.
- **Somewhere else.** Start a session with `--stdio` and a new `--output`, without a URL or `--app`, and send `save` with the kept spec as `spec`.

A batch ends after its last line, so it can't retry `save`. Put `steps` before `save` in the file, so a failed `save` still leaves you the spec.

The saved spec holds the `startSurface` step, or a `goTo` for a URL, and every step that passed. When the session used more than one surface, each element step names its surface.

The saved spec isn't finished yet. Before you output it, as [SKILL.md](../SKILL.md) describes:

- Give the test a `testId` that names its procedure, and split the steps into one test per procedure.
- Gate an app test to its platform with `runOn`, such as `[{ "platforms": "windows" }]` or `[{ "platforms": "android" }]`, so it skips elsewhere by design. The saved spec doesn't set `runOn` for you.
- Validate it.
