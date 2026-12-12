# doc-detective

Documentation testing and validation using Doc Detective. Test documentation procedures, convert docs to executable test specs, and validate that documented workflows match actual application behavior.

Learn more at [https://doc-detective.com](https://doc-detective.com).

## Commands

Invoke these slash commands directly:

- **`/doc-detective-audit`**: Report which documentation content has a Doc Detective test step, with the read-only doc-detective audit command. Choose what to test first, and check coverage after adding tests.
- **`/doc-detective-generate`**: Interpret documentation procedures into Doc Detective test specifications without executing the tests. Parses docs, maps language to actions, validates the spec, and outputs the result.
- **`/doc-detective-init`**: Initialize Doc Detective in a repository with documentation detection, config generation, test creation, and iterative fix loop. Supports interactive and CI modes.
- **`/doc-detective-inline`**: Inject Doc Detective test specifications into documentation source files as inline comments, next to the content each step tests. Supports Markdown, MDX, HTML, AsciiDoc, reStructuredText, and XML/DITA.
- **`/doc-detective-inspect`**: Find elements on a live page or app with `doc-detective inspect --stdio`, and try steps on them. Save the steps that pass as a new spec, or into one opened with `--input`.
- **`/doc-detective-install-github-action`**: Install and configure the Doc Detective GitHub Action workflow for automated documentation testing in CI. Detects project context, creates workflow file, and configures action inputs including PR creation, issue creation, and integrations.
- **`/doc-detective-test`**: Convert documentation procedures into executable Doc Detective test specifications, run them, fix failures, and verify the documentation matches actual behavior.
- **`/doc-detective-validate`**: Validate Doc Detective test specifications or configuration files to ensure they are correctly structured.

## Agents

- **doc-detective-specialist**: Use this agent to answer questions about Doc Detective, including ones you could answer from general knowledge. That covers how it works, Docs as Tests concepts, and action, config, and inline test comment syntax. It also covers what an error, result, or failure pattern means, its likely causes, and which option to choose. It compares Doc Detective with Playwright or other tools for testing docs, including requests to test documented procedures with Playwright. It answers from the plugin's Doc Detective references with working snippets. To carry out a task instead, use the skill that owns it. Set up with doc-detective-init, and write a spec or map specific doc text to steps with doc-detective-generate. Run or fix tests with doc-detective-test. Check whether a specific spec or config, pasted or on disk, is valid with doc-detective-validate. Use doc-detective-inline for inline tests and doc-detective-install-github-action for CI. Not for writing or running Playwright, Cypress, or other app tests. Not for general testing questions, authoring content about Docs as Tests, or developing Doc Detective itself.

## MCP server

Bundles the `doc-detective` MCP server, giving the agent direct access to Doc Detective's documentation-testing engine.

## License

Licensed under AGPL-3.0-only. See [LICENSE](./LICENSE).
