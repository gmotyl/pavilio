# Staging: part PRs and releases

The path for a repository whose `repos.json` entry has `"staging": "<branch>"`. Below, `<staging>` is that branch name, and "Step 3" is Step 3 of [SKILL.md](SKILL.md).

- **`tasks.md` has no `## PR k/n` headings →** the change ships as one PR to `main` with the manual check: follow Step 3 and leave this file.
- **It has them →** each heading is one **part PR** into `<staging>`, merged by you. The user tests and approves only the **release PR** from `<staging>` to `main`, which ships every change on staging together.

GitHub holds all the state, so parallel sessions read the same thing. Run `git fetch origin` and read it again before every merge, and before you open or change a release PR.

## The staging branch

Check that it exists: `git ls-remote --exit-code origin refs/heads/<staging>`. Exit code 2 means it is missing. Create it from `main`:

```bash
git fetch origin
git push origin origin/main:refs/heads/<staging>
```

**Never delete, reset or force-push `<staging>`.** It is the head of the release PR, so two things would delete it on the release merge:

- **The merge flag.** Never pass `--delete-branch` to `gh pr merge` here, for a release or for a part. [[pavilio-archive-plan]] retires part branches.
- **The repository setting.** `gh api 'repos/{owner}/{repo}' --jq .delete_branch_on_merge` must print `false`. Anything else → ask the user to turn off "Automatically delete head branches", or for a go to run `gh repo edit --delete-branch-on-merge=false`. Do not merge a release until it is off.

## Part PRs

Take the parts in order. Steps 1 and 2 of SKILL.md work as written, on the part's tasks only.

1. **Branch from staging** in a worktree. `--no-track` keeps a plain `git push` away from staging:

   ```bash
   git fetch origin
   git worktree add --no-track -b <part-branch> <path> origin/<staging>
   ```

2. **Build the part's tasks.** After each finished task, read the insertions in `git diff --shortstat origin/<staging>...HEAD`. Past the part's limit → cut the part (below).
3. **Test locally.** Run the full suite through `pavilio-test-queue`, the build and lint, even when the PR has checks: a repository's CI may run no tests.
4. **Open the PR** with the change id and part number at the end of the title:

   ```bash
   git push -u origin <part-branch>
   gh pr create --base <staging> --head <part-branch> \
     --title "<type>(<scope>): <part name> [<change-id> k/n]" --body-file <file>
   ```

5. **Drive it to clean** as in Step 3 item 4, then merge **without asking** once all of these hold for the PR's head commit:
   - the full suite and lint pass locally;
   - every PR check is green (a repository may have none);
   - no review comment is open.

   Wait for a bot review that is still running. A review the bot failed to deliver does not block a part, and neither does the bot's own check when it is red only for that reason.

   A new change's first part may have to wait: see the line-up below.

   ```bash
   gh pr merge <n> --squash --match-head-commit <head-sha>
   ```

6. **Read the line-up** (below). Change not complete → start the next part at 1, from the updated staging.

**Cutting a part that outgrew its limit.** The limit is 1,000 added lines, or up to 1,500 when the heading gives a reason.

- At most 1,500 → the part ends with the task just finished, and its heading gets the reason.
- Over 1,500 → the part ends one task earlier. Keep the last task's commits on another branch and cherry-pick them onto the next part.
- One task alone is over 1,500 → stop and ask the user.

The remaining tasks move, unchanged, to a next part. This raises `n`: update the headings in `tasks.md` and commit them. The title carries the new `n` before it merges, or the change would read as complete too early. Rename an open PR, or one that merged with the old `n`:

```bash
gh api -X PATCH 'repos/{owner}/{repo}/pulls/<n>' -f title='<new title>'
```

Earlier parts keep their titles.

**Fix PRs.** A fix to something already on staging is a PR into `<staging>` too, under the same merge conditions. Its title has no `[<change-id> k/n]` suffix, so it never counts as a part.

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

- **Started** — a change with at least one part in that list, by the change id in the title.
- **Complete** — a started change whose latest merged part has `k` equal to `n`.
- **Reverted** — a change whose latest part is followed by a `Revert <change-id>` PR. It is no longer in the line-up.

The line-up is **closed** while a release PR is open, draft or not:

```bash
gh pr list --base main --head <staging> --state open \
  --json number,url,isDraft,isCrossRepository --jq '.[] | select(.isCrossRepository | not)'
```

- **Closed line-up:** started changes and fixes still merge into staging. A new change opens its first part PR, which stays open until the release has merged. Tell the user which release it waits for and stop there. Afterwards merge the updated `<staging>` into its branch and go on at part step 3.
- **Your change completed and no release PR is open** → open one. The body lists every change in the line-up with its parts, and which changes are unfinished. Leave out `--draft` when every started change is complete:

  ```bash
  gh pr create --draft --base main --head <staging> --title "Release: <change names>" --body-file <file>
  ```

- **Your change completed and a release PR is open** → update its body (`gh api -X PATCH`, as above, with `-F body=@<file>`).
- **Every started change is complete** → you run the release. Otherwise tell the user what the release waits for, and stop.

## Release

1. **Mark it ready** if it is a draft: `gh pr ready <n>`.
2. **Merge `main` into staging**, in a worktree:

   ```bash
   git fetch origin
   git worktree add --detach <path> origin/<staging>
   cd <path>
   git merge --no-edit origin/main
   git push origin HEAD:refs/heads/<staging>
   ```

   Push rejected → something merged meanwhile; fetch and start this step again. Remove the worktree afterwards.
3. **Wait for the checks and the bot** on the new head, then fix the critical comments (next section). Every fix goes in as a fix PR and moves the head, so wait again.
4. **Ask for one manual check** of the whole line-up, as in Step 3 item 5: what to test as a list per change, and the offer to switch the primary clone to `<staging>`. Say that a pass ships it to `main`. On go, prepare the test environment as in Step 3 item 6, and note the commit you prepared.
5. **The user reports a problem** → fix PR into staging, then back to 3. It does not converge → ask the user whether to revert a change.
6. **Merge only when all three hold:**
   - the user said the check passed (a go to prepare the test environment is not a pass);
   - every check is green;
   - the bot has reviewed the head commit.

   ```bash
   gh pr merge <n> --merge --match-head-commit <tested-sha>
   ```

   Always a merge commit, never squash: a squash would leave every part reading as unreleased. Head moved since the test → tell the user what came in and ask for the check again.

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
- **`main` conflicts with staging** → `git merge --abort`, then resolve it on a branch from `origin/<staging>` and open a fix PR with the tests run again. Merge this one PR with `gh pr merge <n> --merge`: a squash would drop the link to `main`, and the conflict would come back.
- **Staging cannot fast-forward after the release** → something merged meanwhile. Merge `main` into staging as in release step 2.
- **A started change is abandoned** → name it in the body of the draft release PR and let the user decide between waiting and a revert. A revert is a fix PR into staging titled `Revert <change-id>`; read the line-up again after it merges.
