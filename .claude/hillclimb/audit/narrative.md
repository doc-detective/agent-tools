| round | change (one line) | test complete | test gaps | train complete | train no_false_gap | s/case | $/run | spend |
|---|---|---|---|---|---|---|---|---|
| 0 | baseline | 0.970 | 0.970 | 1.000 | 1.000 | 22 | $6.24 | $6.24 |
| 1 | control: the skill body cut to the command (not kept) | 0.970 | 1.000 | 0.889 | 1.000 | 22 | $5.83 | $12.07 |

The baseline runs `/doc-detective-audit` as the skill stands at 3.5.0, on 23 cases at 3 reps: 36 train runs and 33 held-out runs. Spend leaves out 12 edit runs that were rerun (below).

With train at 1.000, there's no train failure to fix, so the skill is unchanged. One held-out run, `large-specs` rep 1, fails `gaps`. It isn't diagnosed here, since the held-out runs mustn't steer a round.

**The control.** On the 21 small cases, the stripped skill scores 61 of 63, and the full skill 63 of 63. In a repo of one to three pages, the model reads every page and corrects for `audit` by itself. `large-mixed` (train) and `large-specs` (held out) were added after that result, and before any run on them.

- `large-mixed`: the full skill is complete in 3 of 3 runs, the stripped one in 0 of 3. Every stripped run missed the same three gaps, two bulleted procedures and one in prose. Those are on pages where `audit` lists another procedure. The skill says to read every audited file for procedures the report leaves out.
- `large-specs`: 2 of 3 for the full skill, 3 of 3 for the stripped one. Matching specs to pages by hand doesn't need the skill at this size.

So the skill's measured gain is in finding procedures that `audit` leaves out of a larger docs set. Three reps of one case is thin evidence for its size.

**A grader bug, fixed.** In the first run, `ignore-code-block` failed `edit` in all 3 reps. The sessions tagged the fence as ``` ```bash testIgnore ```, which `audit` honors, and the grader accepted only `{.testIgnore}`. It now ignores everything after a fence's language, and `after_code_blocks` still checks that the tag works. That case is held out, so it was read to fix the grader, and no skill change came from it. The 12 runs of the four edit cases were dropped and rerun with the fixed grader. The other 51 rows are from before the fix, which can't change them, because only edit cases use that rule.

A climb needs harder train cases first. Larger repos are the place to look.
