# Doc Detective Agent Tools

You have access to Doc Detective documentation testing tools. Use these to test documentation procedures, validate that documented workflows match actual application behavior, and inject tests into documentation files.

## Core Concept: Docs as Tests

Documentation contains testable assertions — promises to users about what happens when they follow instructions. Each assertion has an **action** (what the user does), **context** (system state), and **expected outcome** (what should happen). Doc Detective automates validation of these assertions.

## Available Commands

- `/doc-detective-init`: Bootstrap Doc Detective in a repository (detect docs, generate config, create tests, run and fix)
- `/doc-detective-generate <file>`: Convert documentation procedures into test specifications without executing
- `/doc-detective-test <file>`: Generate tests from docs, validate, execute, and report results
- `/doc-detective-inline <spec> <source>`: Inject test specs into documentation as inline comments
- `/doc-detective-validate <spec>`: Validate test specification structure
- `/doc-detective-audit [docs]`: Find documented procedures that no test covers, without running anything
- `/doc-detective-inspect [url] [--input <spec>]`: Find real locators on a live page or app, and save the steps that pass as a spec. Also extends or fixes an existing spec
- `/doc-detective-install-github-action [options]`: Install a Doc Detective GitHub Actions workflow for CI

## Available Scripts

These scripts are available in the extension directory for validating, fixing, and injecting tests:

- **Validate test spec:** `node skills/doc-detective-test/scripts/doc-detective-validate-test.js <spec-file>`
- **Validate from stdin:** `echo '<json>' | node skills/doc-detective-test/scripts/doc-detective-validate-test.js --stdin`
- **Fix failing tests:** `node skills/doc-detective-test/scripts/fix-tests.js <results-file> --spec <spec-file> [--threshold 80] [--auto-fix] [--dry-run]`
- **Inject inline tests (preview):** `node skills/doc-detective-inline/scripts/inline-test-injection.js <spec-file> <source-file>`
- **Inject inline tests (apply):** `node skills/doc-detective-inline/scripts/inline-test-injection.js <spec-file> <source-file> --apply`

## Doc Detective Action Reference

Each action name IS the JSON key. Never use an `"action"` property.

| Action | Format | Purpose |
|--------|--------|---------|
| `goTo` | `{ "goTo": "https://..." }` | Navigate to URL |
| `click` | `{ "click": "Button Text" }` | Click element (prefer text over selectors) |
| `find` | `{ "find": "Expected Text" }` | Verify element exists |
| `type` | `{ "type": { "keys": "text", "selector": "#id" } }` | Type into field |
| `httpRequest` | `{ "httpRequest": { "url": "...", "method": "GET" } }` | HTTP request |
| `runShell` | `{ "runShell": { "command": "..." } }` | Execute shell command |
| `screenshot` | `{ "screenshot": "name.png" }` | Capture screenshot |
| `wait` | `{ "wait": 1000 }` | Pause or wait for element |
| `checkLink` | `{ "checkLink": "https://..." }` | Verify URL returns OK |
| `loadVariables` | `{ "loadVariables": ".env" }` | Load environment variables |

## Test Specification Format

```json
{
  "tests": [
    {
      "testId": "procedure-name",
      "description": "What this test validates",
      "steps": [
        { "goTo": "https://example.com" },
        { "find": "Welcome" },
        { "click": "Sign In" }
      ]
    }
  ]
}
```

## Key Rules

1. **Action name IS the key** — Use `{ "goTo": "url" }`, never `{ "action": "goTo", "url": "..." }`
2. **Prefer text over selectors** — Use `{ "click": "Submit" }` not `{ "click": "#submit-btn" }`
3. **Always validate specs** — Run the validate-test script before returning any test specification
4. **Execution fallback chain.** Try `doc-detective`, then `docker run docdetective/docdetective`, then `npx doc-detective@5`. These specs need Doc Detective 5 or later. Skip the global `doc-detective` when `doc-detective --version` reports a version below 5. Skip Docker when the image's `version` label (`docker image inspect --format '{{index .Config.Labels "version"}}' docdetective/docdetective`) is missing or below 5. If no runner qualifies, tell the user and suggest installation instead of running an older version

## Hooks

This extension includes hooks that run automatically:
- **Test spec validation** — Validates `.json` test specs after editing
- **Anti-pattern blocker** — Blocks `{"action": "goTo"}` format (must use `{"goTo": "url"}`)
- **Doc test reminder** — Suggests running tests after editing documentation files
- **Installation check** — Reports at session start whether Doc Detective 5 or later is available. When it names an older global install it skipped, don't run that install
- **Test spec formatting** — Normalizes test spec JSON formatting
- **Inline test warning** — Warns when editing docs with inline test comments

## Detailed References

For complete documentation, read these files. Their paths are relative to the extension directory, the folder that holds this file, not the user's project:
- Run-time behavior, for why a run behaved as it did (exit codes, statuses, skips, config precedence, browsers, recordings, and v5 changes): `skills/doc-detective-test/references/behavior.md`
- Fixing failing tests, for the fix tool's options, failure patterns, and confidence scoring: `skills/doc-detective-test/references/fix-failing-tests.md`
- Actions reference: `skills/doc-detective-generate/references/actions.md`
- Configuration guidance: `skills/doc-detective-init/references/config-guidance.md`
- Procedure heuristics: `skills/doc-detective-init/references/procedure-heuristics.md`
- Doc patterns: `skills/doc-detective-init/references/doc-patterns.md`
- Markup patterns: `skills/doc-detective-inline/references/markup-patterns.md`
- GitHub Action inputs, run files, and CI behavior: `skills/doc-detective-install-github-action/references/action-reference.md`
- Doc Detective docs: https://docs.doc-detective.com
