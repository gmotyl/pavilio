---
name: pavilio-archive-plan
description: Archive a shipped change OpenSpec-style — fold its delta specs into the living specs under openspec/specs/, move the change dir into the archived-changes tree, fold its `design.md § Glossary` into CONTEXT.md, ingest its proposal + design into the project wiki, and retire the shipped branch, its remote and its worktree. Skill-owned (git-mv + markdown fold), no CLI. Use when the user invokes `/pavilio-archive-plan`, a change's PR has merged, or [[pavilio-manager]] flags a merged-but-unarchived change.
---

# pavilio-archive-plan

Close the loop after a change ships: what the change *changed* becomes part of what the project *is*. **Skill-owned: git-mv + markdown fold, no CLI** (see [[pavilio-openspec-storage]]). OpenSpec's archive step — deltas merge into living truth; the change dir moves under the backend's archive as history.

**Announce at start:** "Using pavilio-archive-plan to archive <change-id>."

## Usage

```
/pavilio-archive-plan [project] [change-id]
```

No args → resolve project + backend from the session (see [[pavilio-openspec-storage]]), then scan the un-archived dirs under `openspec/changes/`: the change whose PR is merged is the candidate. Multiple candidates → list them, ask which. None → say so and stop.

## Steps

1. **Verify shipped.** Confirm the change actually landed: PR merged / squash commit on the target repo's main. Not merged → stop ("archive is for shipped changes — PR #N is still open").

   **Repository with a staging branch** (its `repos.json` entry has `"staging": "<branch>"`, below `<staging>`; the path is described in [[pavilio-execute-plan]]'s `STAGING.md`). List the change's part PRs, merged into staging with `[<change-id> k/n]` in the title, together with any `Revert <change-id>` PR, and the merged release PRs, both oldest first:

   ```bash
   git fetch origin
   gh pr list --base <staging> --state merged --limit 500 --json number,title,headRefName,mergedAt,mergeCommit \
     --jq 'sort_by(.mergedAt) | .[] | select(.title | contains("[<change-id> ") or test("^Revert <change-id>([^\\w-]|$)")) | [.mergeCommit.oid, .number, .mergedAt, .headRefName, .title] | @tsv'
   gh pr list --base main --head <staging> --state merged --limit 500 --json number,mergedAt,mergeCommit,isCrossRepository \
     --jq 'sort_by(.mergedAt) | .[] | select(.isCrossRepository | not) | [.mergeCommit.oid, .number, .mergedAt] | @tsv'
   ```

   - No part PRs → the change shipped as one PR to `main`, and the check above applies.
   - Only parts merged after the last `Revert <change-id>` PR count, or all parts when there is none. That PR undoes every part merged before it, and re-landed work is numbered again from 1. None after it → the change did not ship; stop and say so.
   - A row starting with `Revert "` (GitHub's own button) has not been recorded yet → stop, and first settle what it undid as `STAGING.md` says under "Release line-up".
   - Part PRs exist → the change is shipped only when the parts that count run from 1 to `n` and a merged release PR contains every one of them: `git merge-base --is-ancestor "$part" "$release"` succeeds for each one's merge commit. The first release that does is the change's release PR.
   - Not released → stop and name the open release PR (`gh pr list --base main --head <staging> --state open --json number,url,isCrossRepository --jq '.[] | select(.isCrossRepository | not)'`), or say that none is open yet.

2. **Fold delta specs into living specs.** Read the change's delta specs `openspec/changes/<change-id>/specs/<capability>/spec.md`. For each requirement in the delta sections:
   - `ADDED` → append the requirement + scenarios to `openspec/specs/<capability>/spec.md` (create the file lazily; pick `<capability>` by feature domain, follow existing living-spec capability names first).
   - `MODIFIED` → find the requirement in `openspec/specs/` and rewrite it to the new behavior. Search before declaring it missing: exact requirement name across all living capability specs, then keywords from the requirement statement and its scenarios (behavior may be documented under a different name or capability). Only after that search comes up empty → add it with a `<!-- folded from MODIFIED delta <change-id>; prior behavior was undocumented -->` marker, state in the report what was searched (names + keywords), and flag it in the commit message so the was→is trail isn't silently lost.
   - `REMOVED` → delete the requirement from `openspec/specs/`.
   - Living specs are behavior-level: requirement statements + WHEN/THEN scenarios, no implementation detail.
   - Change has no delta sections (older change) → distill its behavior into requirement + scenarios form first, then fold. Say you did this.
   - **Spec-worthy or not.** Before distilling, decide where the change's content belongs — a capability with no `openspec/specs/<capability>/spec.md` yet is **not** a reason to skip: create it lazily, same as the ADDED case above. Apply this test: *if this shipped differently next month, would there be a right/wrong behavior to check it against?* Yes → distill into a requirement + scenarios in `openspec/specs/<capability>/spec.md` (new file if needed). No — a one-off action or decision with no forward-looking contract (a completed rename, a copy tweak, a test-coverage push, a migration) → no spec; the archived `proposal.md` / `design.md` carry it, and step 5 ingests them into the wiki. Defaulting everything to "no spec" because "this capability never had a spec before" is the failure mode this test exists to prevent.

   **All-or-nothing.** A fold or validation failure leaves the active change dir **and** the living specs unchanged (see [[pavilio-openspec-storage]]) — report the error and stop; do not move the change dir.

3. **Fold the glossary delta.** The change's `design.md § Glossary` is its glossary delta — fold it into the project's `CONTEXT.md`, one strict one-line entry per term ([[pavilio-grill]]'s `CONTEXT-FORMAT.md`): each line ending in `See [[wiki/concepts/<term>]]` when the project has `wiki/` (the concept page step 5 writes or updates); a new term is added, a term already in `CONTEXT.md` has its line replaced, a term the delta retires is removed. No `§ Glossary` → nothing to fold. This is the only step here that writes `CONTEXT.md` (the only other writer is `/pavilio-wiki-migrate <project>`); everything else durable reaches the wiki through step 5. A decision meeting the ADR bar (hard to reverse + surprising + real trade-off) that has no ADR yet → offer one. Don't force it.

4. **Move the change dir under `openspec/changes/archive/`.** `mkdir -p` the backend's `openspec/changes/archive/`, then `git mv openspec/changes/<change-id> openspec/changes/archive/<archived-name>`. The archived name is `<merge-date>-<slug>` and carries exactly one date, the **merge date**: a change id that already starts with `YYYY-MM-DD-` (what [[pavilio-grill]] creates) has that creation date replaced (`2026-10-29-page-speech-cache` merged 2026-10-30 → `2026-10-30-page-speech-cache`), and an undated id gets the merge date as its prefix. Never stack a second date in front of one that is already there (`2026-11-14-2026-11-14-…`). The panel's Archive groups by this leading date, so it must be when the change shipped. For a change cut into part PRs, the merge date is the date its release PR merged. This move is what closes the loop and removes the change from the active set — there is no pointer file to update. Use `git mv` so history follows (plain `mv` only if untracked). A coordinated multi-repository change is archived per repository, each in its own resolved backend.

5. **Ingest into the wiki** (only when `projects/<project>/wiki/` exists). Run the [[pavilio-wiki]] ingest sequence inline with the two archived records as inputs — `scripts/wiki pending <project> --only plans/openspec/changes/archive/<archived-name>/proposal.md` and `--only …/design.md` (project-relative archived paths, so the ledger cites where they now live) — through its log step, but skip its own commit and keep the lock: the wiki lands in the archive commit below (step 6), and the lock is released only after that commit. Lock held by another session, or any wiki error → report it in one line and commit the archive without `wiki/`; the records stay pending for the next catch-up. No `wiki/` → skip this step, add one hint line: `/pavilio-wiki-migrate <project>` builds the wiki.

6. **Commit** the living-specs changes, `CONTEXT.md`, **the moved change dir** and, from step 5, `projects/<project>/wiki` in the workspace repo: `chore(<project>): archive <change-id>`. Then, if step 5 took the ingest lock, `scripts/wiki lock release <project> --session <id>`.

7. **Retire the shipped branch and its worktree.** A merged change leaves a branch, a remote branch and usually a worktree behind. Archiving the change without them means the repo accumulates one dead branch per shipped change — they pile up silently, because nothing else ever revisits them. Only act on a branch you have *proved* shipped.

   1. **Find the candidate.** The change dir records no branch, so derive it and confirm: the head branch of the merged PR from step 1 (`gh pr view <pr> --json headRefName`), or a worktree whose path matches `<repo>-<slug>` / a branch whose name carries the change slug. No candidate → say so and stop. Nothing is wrong with a change that shipped straight from `main`. For a change cut into part PRs, every part branch is a candidate: the head branches of the part PRs from step 1. Keep the branch of a reverted part unless all its commits are also in the head of a part PR that counts.
   2. **Prove it merged by PR state, never by ancestry.** `gh pr list --head <branch> --state merged --json number`, and the result must contain **the PR from step 1** — not just any merged PR. Branch names get reused, so a name-matched candidate can otherwise be cleared by an earlier, unrelated change's PR, or by a branch that was merged and then recreated for new work. Where the repo squash-merges, a shipped branch is **not** an ancestor of `main`, so `git merge-base --is-ancestor` calls a merged branch unmerged — judging by ancestry keeps everything and the step does nothing. Step 1's PR not among the branch's merged PRs → **keep it** and report it. Unshipped work is the one thing this step must never eat. Proof for a part branch is its own merged PR plus the merged release, both from step 1.
   3. **Check the worktree is safe to remove:** `git -C <worktree> status --porcelain` empty, and no commits beyond what shipped. Run `git fetch --prune origin` first so the ref is current, then compare against:
      - `origin/<branch>` when it exists: `git -C <worktree> log --oneline origin/<branch>..HEAD` must be empty.
      - **the merged PR's head commit when it does not** — the common case, since a merged head branch is usually deleted on the remote: `gh api 'repos/{owner}/{repo}/pulls/<pr>' --jq .head.sha` (not `gh pr view --json headRefOid`, which older `gh` lacks), then `git -C <worktree> log --oneline <head-sha>..HEAD` must be empty. A missing remote ref says nothing about unpushed work; the shipped head does. Not the merge commit: a squash merge commit is not an ancestor of the branch, so every commit would look unpushed.
      - **a part branch**, with or without a worktree: always the merged PR's head commit, for each of the two tips that exists. Both `git log --oneline <head-sha>..<branch>` and `git log --oneline <head-sha>..origin/<branch>` must be empty. Commits on either → keep the branch.

      Dirty, or commits after the shipped head → leave it, say why, and carry on with the rest.
   4. **Remove**, in this order: `git worktree remove <path>` → `git branch -D <branch>` → `git push origin :refs/heads/<branch>` (harmless when the remote branch is already gone — it deletes nothing and exits 0, while `--delete <branch>` exits 1). Force `-D`, not `-d`: `-d` runs the same ancestry test step 2 rejects and refuses a squash-merged branch that has no upstream, leaving a half-retired branch behind. The gate is the PR-state proof in step 2, not git's ancestry heuristic.
   5. Report what was retired and what was kept, with the reason for each keep.

   **Push the delete normally, and batch the refspecs.** No `--no-verify`: the leak guard refuses it, and pavilio's own `pre-push` hook already skips its gates for a push that only deletes refs. Another repository's hook may still run its test suite on a deletion, which looks like a network hang rather than a hook — run that push in the background and let it finish. Deleting several at once: one push, all refspecs (`git push origin :refs/heads/a :refs/heads/b …`).

   **Never** treat the staging branch as a candidate, although it is the head branch of the release PR.

   **Never** delete a branch checked out in another worktree (git refuses — leave it and say so), a worktree this session did not create (another session's, e.g. under `/tmp`), or anything under `.claude/worktrees/`.

## Living specs layout

```
openspec/specs/
  <capability>/spec.md   — current behavior of one capability:
                           ### Requirement: ... / #### Scenario: WHEN/THEN
```

Capability files are **undated kebab-case names** (`checkout-tax`, `realtime-refresh`) — never `YYYY-MM-DD-*` and never `-design`. `openspec/specs/` is the base future [[pavilio-grill]] designs write their deltas against, and what a staleness check can compare a parked design to.

## Non-goals

- Does not archive unshipped changes — merge first.
- Moves the change dir under `openspec/changes/archive/` (step 4) but never **deletes** it; the archive is the history.
- Does not write or modify code.
- Does not shell out to an OpenSpec binary — fold + move are skill logic (see [[pavilio-openspec-storage]]).
- Does not replace [[pavilio-session-end]] — archive is per-change, session-end is per-session.
- Does not delete unshipped branches, branches with no merged PR, or worktrees it did not create — step 7 retires only what a merged PR proves has shipped.
