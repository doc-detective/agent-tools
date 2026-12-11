# v1: control, not a candidate

The body of `src/skills/doc-detective-audit/SKILL.md` was cut to two sentences and the command. The frontmatter stayed as it was. The skill was restored after the run.

> Tell the user which documented procedures no test covers. Give each step with its file and line.
>
> `npx "doc-detective@^5.10.0" audit <docs> --json`

It shows what the rest of the skill adds, and whether the eval can tell.
