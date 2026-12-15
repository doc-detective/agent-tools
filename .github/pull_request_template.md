## What and why

<!-- The problem, and how this change solves it. Link the issue if there is one. -->

## Testing

<!-- The commands you ran and their result. Paste output, don't just claim "tests pass". -->

## Risk

<!-- Low: docs, tests, evals. Medium: skills, commands, agents, build.js.
     High: hooks, the LSP and MCP launchers, CI workflows, release config.
     Pick one, and say what could break. -->

## How to revert

<!-- Usually "revert this PR". Say so if it isn't, such as a release that already shipped. -->

## Checklist

- [ ] PR title follows Conventional Commits, because it becomes the commit on `main`
- [ ] Changed `src/`: ran `npm run build` and committed the output
- [ ] Changed a skill, command, or agent: an eval covers it (or N/A, with the reason)
- [ ] Every review thread is fixed or resolved, and each bot finding has an `outcome:` reply
