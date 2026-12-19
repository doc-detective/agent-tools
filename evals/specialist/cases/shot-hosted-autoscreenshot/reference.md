In a hosted run on Doc Detective Online, the Online project config wins over your repository's config for `autoScreenshot`. The runner uses the `true` in your `.doc-detective.json` only when the Online project config doesn't set `autoScreenshot`. So if the Online project config sets `"autoScreenshot": false`, automatic screenshots stay off. Remove that key from the Online project config, or set it to `true`. When neither config sets it, hosted runs default to `false`. Your authored `screenshot` and `record` steps still run.

`autoScreenshot` isn't a step field. On a step it's an unknown key, so the spec fails validation. Remove it from the `goTo` steps.

Set it on the spec or the test instead. Doc Detective resolves `autoScreenshot` test first, then spec, then config, so a spec or test that sets it to `true` still gets automatic screenshots in a hosted run:

```json
{
  "autoScreenshot": true,
  "tests": [
    {
      "steps": [
        { "goTo": "https://example.com/login" },
        { "click": "Sign in" }
      ]
    }
  ]
}
```

A test that sets `"autoScreenshot": false` turns them off again for that test.
