# Staging: part PRs and releases

The path for a repository whose `repos.json` entry has `"staging": "<branch>"`. Below, `<staging>` is that branch name, and "Step 3" is Step 3 of [SKILL.md](SKILL.md).

- **`tasks.md` has no `## PR k/n` headings →** the change ships as one PR to `main` with the manual check: follow Step 3 and leave this file.
- **It has them →** each heading is one **part PR** into `<staging>`, merged by you. The user tests and approves only the **release PR** from `<staging>` to `main`, which ships every change on staging together.

GitHub holds all the state, so parallel sessions read the same thing. Run `git fetch origin` and read it again before every merge, and before you open or change a release PR.

## The staging branch

`<staging>` is `main` → stop and tell the user that the entry is wrong.

Before a change's first part, unless a release PR is open, bring staging up to `main`. The same push creates a missing branch:

```bash
git fetch origin
git push origin origin/main:refs/heads/<staging>
```

- Git refuses because staging holds unreleased work → if `main` is not in it yet, merge it in as in release step 2, but run the full suite, build and lint on the result before you push. A conflict or a failing run → the conflict entry under "When something goes wrong".
- Then repeat the staleness check of SKILL.md Step 1 against `origin/<staging>`.

**Never delete, reset or force-push `<staging>`.** It is the head of the release PR, so two things would delete it on the release merge:

- **The merge flag.** Never pass `--delete-branch` to `gh pr merge` here, for any PR. [[pavilio-archive-plan]] retires part branches; fix branches go as described under "Fix PRs".
- **The repository setting.** `gh api 'repos/{owner}/{repo}' --jq .delete_branch_on_merge` must print `false`. Anything else → ask the user to turn off "Automatically delete head branches", or for a go to run `gh repo edit --delete-branch-on-merge=false`. Do not merge a release until it is off.

## Part PRs

Take the parts in order. Steps 1 and 2 of SKILL.md work as written, on the part's tasks only.

1. **Branch from staging** in a worktree. `--no-track` keeps a plain `git push` away from staging:

   ```bash
   git fetch origin
   git worktree add --no-track -b <part-branch> <path> origin/<staging>
   ```

   With native OpenSpec storage the change dir lives in this repository: if it is not on staging yet, the first part PR carries it. Later `tasks.md` edits then go in the part PRs too.
2. **Build the part's tasks.** After each finished task, read the insertions in `git diff --shortstat origin/<staging>...HEAD`. Past the part's limit → cut the part (below).
3. **Test locally.** Run the full suite through `pavilio-test-queue`, the build and lint, even when the PR has checks: a repository's CI may run no tests.
4. **Open the PR** with the change id and part number at the end of the title:

   ```bash
   git push -u origin <part-branch>
   gh pr create --base <staging> --head <part-branch> \
     --title "<type>(<scope>): <part name> [<change-id> k/n]" --body-file <file>
   ```

5. **Drive it to clean** as in Step 3 item 4, then merge **without asking** once all of these hold for the PR's head commit:
   - the local run in item 3 passed on it;
   - every PR check is green (a repository may have none);
   - no review comment is open.

   Wait for a bot review that is still running. A review the bot failed to deliver does not block a part, and neither does the bot's own check when it is red only for that reason.

   A new change's first part may have to wait: see the line-up below.

   ```bash
   git fetch origin &&
     git merge-base --is-ancestor origin/<staging> <head-sha> &&
     gh pr merge <pr> --squash --match-head-commit <head-sha>
   ```

   The ancestry check fails → staging moved: merge `origin/<staging>` into the part branch, test again as in item 3, push, and start this item again.

6. **Read the line-up** (below). Change not complete → start the next part at 1, from the updated staging.

**Cutting a part that outgrew its limit.** The limit is 1,000 added lines, or up to 1,500 when the heading gives a reason.

- Past the limit → the part ends one task earlier. Keep the last task's commits on a temporary branch, cherry-pick them onto the next part, then delete that branch by name, also on `origin` if you pushed it.
- It may keep the last task, up to 1,500 with the reason in its heading, only when a cut there would leave the part empty, leave staging failing its tests or separate code from its tests.
- Over 1,500 and that cut is not possible → stop and ask the user.
- Review fixes do not reopen the cut.

If tasks remain after the cut, they move, unchanged, to a new next part. Only then does `n` go up: update the headings in `tasks.md` and commit them. The title of the cut part carries the new `n` before it merges, or the change would read as complete too early. Rename an open PR, or one that merged with the old `n`:

```bash
gh api -X PATCH 'repos/{owner}/{repo}/pulls/<pr>' -f title='<new title>'
```

**Fix PRs.** A fix to something already on staging is a PR into `<staging>` too, under the same merge conditions and command. Its title has no `[<change-id> k/n]` suffix, so it never counts as a part. Conflict and revert PRs (last section) are fix PRs too.

Once a fix PR has merged, remove its worktree and delete that one branch by name, from another worktree: `git worktree remove <path>`, `git branch -D <fix-branch>`, `git push origin --delete <fix-branch>`.

## Release line-up

The line-up is every change that ships in the next release. List what is merged into staging but not on `main` yet, oldest first:

```bash
git fetch origin
gh pr list --base <staging> --state merged --limit 500 \
  --json number,title,headRefName,mergedAt,mergeCommit \
  --jq 'sort_by(.mergedAt) | .[] | [.mergeCommit.oid, .number, .mergedAt, .headRefName, .title] | @tsv' |
while IFS=$'\t' read -r oid rest; do
  git merge-base --is-ancestor "$oid" origin/main || printf '%s\n' "$rest"
done
```

- **Counts** — a part merged after the change's last `Revert <change-id>` PR, or any part when there is none. That PR undoes every part merged before it, and re-landed work is numbered again from 1.
- **Started** — a change with at least one part that counts, by the change id in the title. Without one it is not in the line-up.
- **Complete** — a started change whose parts that count run from 1 to `n`.
- **A row starting with `Revert "`** (GitHub's own button) is not a part, and does not tell how much it undid. Do not guess: ask the user, and record the answer in the PR titles (`gh api -X PATCH`, as above). The release and the archive stop until then.
  - The whole change → rename the revert PR to `Revert <change-id>`.
  - One part → remove the `[<change-id> k/n]` suffix from that part's PR title and rename the revert PR to `fix: undo <part name>`. The work re-lands as a new part PR with the same number. Only a fix PR was undone → just rename the revert PR.
  - A `Revert <change-id>` PR → rename that PR to `fix: undone revert of <change-id>` and the revert PR to `fix: restore <change-id>`; the change's parts count again.

The line-up is **closed** while a release PR is open, draft or not:

```bash
gh pr list --base main --head <staging> --state open \
  --json number,url,isDraft,isCrossRepository --jq '.[] | select(.isCrossRepository | not)'
```

- **Closed line-up:** started changes and fixes still merge into staging. A new change opens its first part PR, which stays open until the release has merged or its PR is closed. Tell the user which release it waits for and stop there. Afterwards bring staging up to `main` (first section), merge it into the part branch and go on at part step 3.
- **Your change completed and no release PR is open** → open one. The body lists every change in the line-up with its parts, and which changes are unfinished. Leave out `--draft` when every started change is complete:

  ```bash
  gh pr create --draft --base main --head <staging> --title "Release: <change names>" --body-file <file>
  ```

- **Your change completed and a release PR is open** → update its body (`gh api -X PATCH`, as above, with `-F body=@<file>`).
- **No change is left after a revert** → tell the user, offer to close the release PR if one is open, and do not ask for a test. New changes keep waiting while that PR stays open.
- **Every started change is complete**, and there is at least one → you run the release. Otherwise tell the user what the release waits for, and stop.

## Release

1. **Mark it ready** if it is a draft: `gh pr ready <pr>`.
2. **Merge `main` into staging**, in a worktree:

   ```bash
   git fetch origin
   git worktree add --detach <path> origin/<staging>
   cd <path>
   git merge --no-edit origin/main
   git push origin HEAD:refs/heads/<staging>
   ```

   Push rejected → something merged meanwhile; remove the worktree and start this step again. Step 3 uses the worktree; remove it afterwards.
3. **Check the new head.** Run the full suite through `pavilio-test-queue`, the build and lint on it locally. Wait for the PR checks and the bot, then fix what failed and the critical comments (next section). Every fix goes in as a fix PR and moves the head → back to 2.
4. **Ask for one manual check** of the whole line-up, as in Step 3 item 5: what to test as a list per change, and the offer to switch the primary clone to `<staging>`. Say that a pass ships it to `main`. On go, fetch: `origin/<staging>` is no longer the commit that passed step 3, or that commit no longer contains `origin/main` → back to 2. Otherwise prepare the test environment as in Step 3 item 6, from exactly that commit: `git switch --detach <tested-sha>`.
5. **The user reports a problem** → fix PR into staging, then back to 2. It does not converge → ask the user whether to revert a change (last section).
6. **Merge only when all four hold:**
   - the user said the check passed (a go to prepare the test environment is not a pass);
   - every check is green;
   - the bot has reviewed the head commit;
   - no confirmed critical comment is open. Read the comments again: one may have arrived during the user's test.

   ```bash
   git fetch origin &&
     git merge-base --is-ancestor origin/main <tested-sha> &&
     gh pr merge <pr> --merge --match-head-commit <tested-sha>
   ```

   Always a merge commit, never squash: a squash would leave every part reading as unreleased. The ancestry check or the merge fails because `main` or staging moved since the test → tell the user what came in, go back to 2 and ask for the check again.

   **The bot has not reviewed the release PR** → do not merge, even after a pass. Report it, offer a review prompt for another agent, and let the user decide.
7. **Fast-forward staging to `main`.** Without a force flag, git refuses anything else:

   ```bash
   git fetch origin
   git push origin origin/main:refs/heads/<staging>
   ```

8. **Offer the follow-ups** (next section). Then offer to switch the primary clone back to `main`, and go on with Step 3 items 8 and 9 for every change that shipped.

## Comments on the release PR

- **Critical → fix before the user tests.** Critical means data loss, a security hole, leaked private data, or a crash or broken feature in normal use. Confirm each one in the code first.
- **Everything else → leave it open until the release has merged.** It does not block the release. Then check each comment against the code and keep only what a user could meet in normal use, or what clearly makes later work cheaper. The rest is dropped and not listed, not even as rejected.
- **What is left** becomes a pick-several list per [[pavilio-ask]], in plain language: what goes wrong, and for whom. Picked items become todos per [[pavilio-todo]].
- **Nothing left →** say so in one sentence and offer no tasks.

## When something goes wrong

- **The permission check denies a merge** → stop, name the PR and ask. Do not look for another way to merge it.
- **`main` conflicts with staging, or the merged result fails its run.** Conflict → `git merge --abort`, then create a fix branch from `origin/<staging>`, run `git merge origin/main` on it and resolve the conflict. Failing run on a merge you have not pushed → create the fix branch from the merged commit and fix the failures there. Either way, open a fix PR with the tests run again. Merge this one PR as in part step 5, but with `gh pr merge <pr> --merge --match-head-commit <head-sha>`: a squash would drop the link to `main`, and the conflict would come back. Then go back to the step you came from.
- **Staging cannot fast-forward after the release** → something merged meanwhile. Merge `main` into staging as in release step 2, then go on at step 8.
- **A started change is abandoned** → name it in the body of the draft release PR and let the user decide between waiting and a revert. A revert is a fix PR into staging titled `Revert <change-id>` that undoes all merged parts of the change and related fixes. Type that title by hand: GitHub's own Revert title still contains the part suffix. Right before it merges, list the change's parts and related fixes again: any that landed meanwhile must be undone in it too. After it merges, read the line-up again and update the release PR.
