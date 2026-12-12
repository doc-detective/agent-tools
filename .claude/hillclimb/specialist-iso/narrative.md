| variant | agent | test complete | test correct | train complete | train correct | refs/run | web/run | $ sessions |
|---|---|---|---|---|---|---|---|---|
| baseline | shipped at 3.5.0 (the round 2 change, merged in #137) | 0.489 | 0.667 | 0.733 | 0.778 | 1.66 | 1.27 | $21.82 |
| v1 | as at 3.4.1 (the old specialist baseline) | 0.578 | 0.678 | 0.578 | 0.611 | 0.08 | 8.75 | $26.82 |

Both run the specialist eval again after sessions were isolated (PR #150): the plugin loads from a copy outside the repo, Read, Edit, Glob, and Grep are denied on `~/.claude` and the repo, and on Windows Bash gets a scratch HOME. Same cases, split, model (`claude-sonnet-5-5`), and 3 reps as `specialist/`. All 360 sessions finished, with no errors. Here `baseline` is the agent as it ships now, and `v1` is the older one; the names only follow the runner's order.

**The shipped agent's run is clean.** No trace reads an installed plugin copy, the repo, or `~/.agents`. It reads its references by `${CLAUDE_PLUGIN_ROOT}` and never needs to look elsewhere.

**The 3.4.1 agent's run is not.** Its references are named by repo-relative path, so it hunts for them on disk. Six attempts hit the deny rules. But 21 of 180 traces still read old 1.x plugin copies, through Bash with a full path, often the 8.3 form `C:\Users\HAWKEY~1`. Bash finds it from the temp path the session runs in, and deny rules don't cover Bash. Those 21 runs score `complete` 0.381; on its 79 clean held-out runs, `complete` is 0.595.

Shipped minus 3.4.1, paired by case, 95% interval:

| | test | train |
|---|---|---|
| `complete` | -0.089 ±0.147 | +0.156 ±0.156 |
| `correct` | -0.011 ±0.115 | +0.167 ±0.153 |

On held-out cases the two agents are indistinguishable. Their answers state the facts equally often. The shipped agent's lower held-out `complete` comes from snippets: `snippets_run` 0.833 against 0.878, and `snippets_valid` 0.900 against 0.956. On train, the shipped agent is better, at the edge of the interval. Against the earlier unisolated numbers, the 3.4.1 agent's held-out `complete` is within noise (+0.022 ±0.166). The shipped agent's is 0.133 lower than the round 2 candidate's, also within noise (±0.152).

So the earlier contamination didn't change the conclusion: the round 2 change helps on train and shows no reliable held-out gain. Isolating Bash fully needs a separate OS user or container; this harness removes the paths a session finds by looking around, and the shipped agent doesn't look.
