Hosted runs record. The Online project config wins over your repository's config for `autoRecord`, and the runner uses the `true` in your `.doc-detective.json` only when the Online project config doesn't set `autoRecord`. So if the Online project config sets `"autoRecord": false`, automatic recording stays off. Remove that key from the Online project config, or set it to `true`. When neither config sets it, hosted runs default to `false`, so they don't store video of your pages unless a config, spec, or test asks.

The spec and test levels still win over the config level. Set `autoRecord: true` in the spec, or on a single test, to get the automatic recording in hosted runs:

```json
{
  "autoRecord": true,
  "tests": [
    {
      "steps": [
        { "goTo": "https://example.com" },
        { "find": "Example Domain" }
      ]
    }
  ]
}
```

A `record` step you write is unaffected too. It records in hosted runs the same as locally.
