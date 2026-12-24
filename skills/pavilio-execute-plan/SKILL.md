---
name: pavilio-execute-plan
description: Orchestrate execution of a written implementation plan by dispatching implementer and reviewer sub-agents task-by-task, keeping the main thread for orchestration only. Use when the user invokes `/pavilio-execute-plan`, or an un-archived change dir under an OpenSpec backend's `openspec/changes/<change-id>/` has a `tasks.md` ready to build. This is the Execute step after [[pavilio-grill]] (which invokes [[pavilio-writing-plans]] itself) has produced the change dir.
---

# Pavilio Execute Plan

Orchestrate the build. The main thread never writes implementation code — it loads the plan, then for each task dispatches an **implementer** sub-agent to build it and a **reviewer** sub-agent to review it, loops until the review is clean, and only then marks the task done. Stop the moment you're blocked; finish cleanly.

**Announce at start:** "Using pavilio-execute-plan to orchestrate this plan."

## The main thread is orchestration-only

- Keeps todo state, the session progress note, commit gating, and blocker escalation.
- Does **not** read/edit source or write tests itself — that's the implementer sub-agent's job.
- Does **not** judge code quality itself — that's the reviewer sub-agent's job.

This follows [[subagent-driven-development]] — independent tasks fan out to sub-agents so the main thread's context stays clean and each unit of work is done and reviewed in isolation.

## Usage

```
/pavilio-execute-plan [path/to/tasks.md]
```

If no path is given, locate the **active change** — an un-archived directory under the backend's `openspec/changes/` (see [[pavilio-openspec-storage]]) — and execute its `tasks.md`. Multiple un-archived changes, or an ambiguous scope → ask which change — one question, then stop. No `CURRENT.md` is read. If the resolved change dir has no `tasks.md`, see step 1.0 — write the contract, don't bail.

## The process

### Step 1 — Load and review the plan (main thread)
0. **No `tasks.md` in the change dir?** The change dir has `proposal.md` / `design.md` / delta specs but no tasks contract — that is an **unfinished grill**, not a dead end. Do not stop and report "nothing to execute". Instead: say "This change has no `tasks.md` — writing the implementation contract first", invoke [[pavilio-writing-plans]] against that change dir, commit the result, then continue at 1. Only escalate to the user if the design itself is too thin to write a contract from (then route to [[pavilio-grill]]).
1. Read the plan file end-to-end.
2. **Staleness check** — plans rot as other work lands. Verify against current HEAD: the files/symbols each task references still exist as described, and no commit since the plan was written touched the same areas in a way that invalidates a task's premise (`git log --oneline -- <paths>` since the plan's date). Anything stale → treat as a concern in 3.
3. Review it critically — surface any questions, gaps, or concerns. If concerns exist, raise them with the user **before** starting and wait.
4. If none, create a todo per task (checkbox `- [ ]` items in the plan map 1:1 to todos).
5. **Read the release path** from the repository's entry in `projects/<project>/repos.json`:
   - `"staging": "<branch>"` is set → read [STAGING.md](STAGING.md) before you create a branch.
   - no such entry → the direct path, as described here; do not read it, even when a branch named `staging` exists.
6. Ensure an isolated workspace — a dedicated branch or git worktree, never `main`/`master`.
7. **Record what is already dirty.** `git status --short` before dispatching anything, and note any uncommitted work the user had in flight. A file an agent reverts rather than commits leaves no trace in `git log`, so this snapshot is the only way to notice later that it went missing.

### Step 2 — Per task: implement → review → loop (dispatch sub-agents)

#### Report progress as a board

Every status message to the user during Step 2 starts with the progress board, not a bare sentence. Send it at the end of Step 1 (all ⬜, 0%), after each dispatch, after each review verdict, after each task completes, and when blocked. When the last task completes, send one final board at 100%. Step 3 messages are plain prose, with no board. Below the board, add one line naming what is running now or what just finished.

```
Executing <change-id>
[██████████░░░░░░░░░░░░░░]  3/7 tasks · 43%

✅ T1 <task title>
✅ T2 <task title>
✅ T3 <task title>
🔄 T4 <task title>: reviewer running (round 1)
⬜ T5 <task title>
⬜ T6 <task title>
⬜ T7 <task title>

Reviewer for T4 is probing in its worktree; I'll continue when it reports back.
```

- **The bar** is 24 cells wide (filled = floor(24 × done / total)), followed by `n/N tasks · %` (rounded). It counts only tasks marked complete after a **clean** review (step 4 below). A task that is implementing, under review or in a fix round stays 🔄 and does not count, so the bar never runs ahead of a verified review.
- **One row per task**, titled as in `tasks.md`: ✅ done · 🔄 in progress, with its current step (`implementer`, `reviewer round N`, `fix round N`) · ⬜ pending · ⛔ blocked, with the blocker in a few words (the bar does not move). Parallel tasks show several 🔄 rows at once.
- **More than 8 tasks** → collapse the rows into one `Tasks:` line under the bar, then show a window of the previous, current and next rows between `...` lines:

  ```
  Executing <change-id>
  [██████░░░░░░░░░░░░░░░░░░]  3/12 tasks · 25%

  Tasks: ✅ T1  ✅ T2  ✅ T3  🔄 T4  ⬜ T5  ⬜ T6 … ⬜ T12
  ...
  ✅ T3 <task title>
  🔄 T4 <task title>: reviewer running (round 1)
  ⬜ T5 <task title>
  ...
  ```

  With several 🔄 tasks, the window runs from the last ✅ before the first current task to the first ⬜ after the last one. A ⛔ task counts as current. At the start or end of the plan, leave out the missing neighbour and its `...` line.
- The board reports only state the orchestrator has already verified. It never adds a claim the evidence does not support.

#### Per task

For each task, in order:

1. **Mark it in-progress** (main thread).
2. **Dispatch an implementer sub-agent** (general-purpose). Give it: the task's steps verbatim, the plan context it needs, the repo/project conventions, and TDD discipline (write the failing test → see it fail → minimal implementation → see it pass → commit within the task). A task marked `Verification: non-testable` skips the red step: run its verification command and report `no red step: non-testable task`. Require a structured result: files changed, the diff range / commit SHA(s), the test/verification output pasted, and anything it could not complete.
3. **Dispatch a reviewer sub-agent** on that task's diff. Give it the plan task's **WHEN/THEN acceptance criteria**, the standards sources (`qa/REVIEW_RULES.md`, the `CONTEXT.md` glossary plus the reading ladder — `skills/pavilio-wiki/CONVENTIONS.md § Reading ladder`, walked for the task's scope; no `wiki/` → `CONTEXT.md` whole — and ADRs), the plan's touched-ADR list (the list `tasks.md` ends with, per [[pavilio-writing-plans]] "ADR changes"), and the implementer's diff range. A diff that changes an ADR on that list is expected — not blocking. A diff that changes or breaks any other ADR is **blocking**, and the orchestrator escalates it to the user. It verifies the diff **against the acceptance criteria and standards — not against non-`Contract:` code sketched in the plan** (code inside a task's `Contract:` block is part of the acceptance criteria and must be verified); divergence from other plan detail is fine when the criteria are met. It reports: does each AC hold? Separate **blocking** issues from nits.

   **Mockup fidelity** — when the change's `design.md` has a `## Mockups` section, also give the reviewer that section and these rules; each failure is **blocking**:
   - **Visual verification task:** the screenshots must exist in `openspec/changes/<id>/verification/` — that is the change dir under the resolved OpenSpec backend (often the projects store, so they will not show up in the code repo's diff; look there) — and the result must carry a match/mismatch verdict per Check item. No screenshots, or no per-Check-item verdict → blocking. DOM assertions alone do not satisfy it.
   - **Task that builds a surface in a Storybook repo:** the task's diff must add or extend the surface's story, one story per mockup state, as the task names them. A missing story → blocking.
   - **Storybook visual check task:** this task's diff only fixes components, so check the stories on the branch, not in this diff: each listed surface must have its stories. The screenshots must be in `openspec/changes/<id>/verification/storybook/`, taken with agent-browser from the running Storybook. The result must carry a match/mismatch verdict per Check item. A missing story, missing screenshots, or no per-Check-item verdict → blocking. A mismatch "fixed" by changing the story's args instead of the component → blocking. Brief the implementer to load the [[agent-browser]] skill for this task.
   - **Task with mockup check items:** every Check item in the task's acceptance criteria must have an assertion in the diff's tests. One check item without a test assertion → blocking.
   - **Agreed deviations stand:** a diff that moves a surface from an agreed deviation back toward the mockup is blocking — the deviation is the expected result, not a defect to "fix".
4. **Read the review (main thread) and decide:**
   - **Clean** → mark the todo complete, update the progress note, keep the task's commit, move on.
   - **Blocking issues** → dispatch a fresh implementer sub-agent with the reviewer's findings to fix, then re-review. **Bound the loop to ~2–3 rounds**; if it doesn't converge, stop and escalate to the user.
5. Never let one task's review-fail bleed into the next task.

**Parallelism:** independent tasks (different files/areas) may run their implement→review cycles concurrently — spawn in one message. Tasks touching the same file/area run sequentially to avoid conflicts.

**Batch small neighbours.** Two or three consecutive small tasks in the same area (a store, its payload, its sender) go to **one implementer and one reviewer**: still one commit per task, and the reviewer gives a separate verdict per task. Each dispatch costs a fresh read of the plan and the code, so a round per tiny task is mostly overhead. Keep a task on its own when it is large, security-relevant, or other tasks wait for it.

**Mixed verdicts in a batch:** a fix to one task changes the tree the other tasks were approved on, earlier ones included. Mark no task of the batch complete until every task in it has a clean verdict. After a fix, have the reviewer check the fix and re-check every other task in the batch whose acceptance criteria it can affect, whatever its position.

**Run both sides of a contract together early.** When separate tasks build the two ends of an interface (client and routes, producer and consumer), integrate their branches as soon as both exist and run one real end-to-end check then. Don't leave the first joint run to the final review.

#### One heavy run at a time

Parallel agents share one CPU. Several full suites at once make tests time out, and every false failure costs a rerun and an investigation.

- **Implementers and reviewers run only the tests related to their task**, plus lint. The full suite runs once, in Step 3, through the test queue. Say so in every brief.
- **Heavy runs go through `pavilio-test-queue`**, by the rule in `AGENTS.md` § Running tests. It makes them take turns with every other session on the machine.
- **A timeout is not a verdict.** Check `uptime`, rerun that file alone when the machine is quiet, and compare with the base commit only if it still fails.

#### Run the push-time checks at every commit

Leak guards, blocked-term lists and commit-message rules often run only at push, and some scan every commit in the range. A hit found at the end means rewriting history. Look at the repo's hooks and CI at Step 1 and tell each implementer which checks to run and how:

- **Before committing**, check what the commit will publish: the staged content, the staged paths and the proposed message.
- **A check that reads only commits** (a pre-push hook scanning a range) passes on staged changes without seeing them. Run it right after the commit, on that commit, and amend on a hit before anything is built on top.
- The normal checks over the whole range still run at push.

#### Any agent that mutates files to probe gets its own worktree

The obvious hazard is two implementers editing the same file. The one that actually bites is subtler: **a reviewer temporarily reverting code to see what fails.** That is exactly what you want reviewers to do — the strongest findings come from "I reverted the fix and no test failed" — but a reviewer doing it in the shared tree is indistinguishable from corruption, and a concurrently running implementer will "helpfully" restore the file mid-probe, wrecking both.

So the rule is about *behaviour*, not role: **dispatch with `isolation: "worktree"` for any agent that will mutate files it does not own** — every reviewer asked to run a mutation check, and any implementer told to verify by deleting a line and re-running. A read-only reviewer does not need one.

Tell probing agents explicitly:

- **Restore by exact path, never broadly.** `git checkout -- <the one file you touched>`, never `git checkout -- .`, `git restore .`, or `git stash`. A broad restore silently discards the user's unrelated uncommitted work — a stray dependency pin, a scratch edit — which no commit will show you swept in, because nothing did.
- **Report what you changed and confirm you restored it**, so the orchestrator can verify rather than trust.
- **Clean up the worktree** (`git worktree remove --force <path>`), and prune leftovers yourself if they don't.

#### Commits are serial even when work is parallel

Two agents committing to the same branch race `.git/index.lock`. Parallelise *work*, but let only one agent be in its commit step at a time — in practice, don't spawn a second implementer for the same branch until the first has reported. Fold a small follow-up (a test addendum, a reviewer nit) into the next agent's brief as a separate commit rather than running it alongside.

#### Verify the tree after every agent, not just its diff

`git status --short` after each task, compared against what you expected to be dirty. An agent's own report is the *first* signal that something was clobbered, not the last word — and a file reverted rather than committed leaves no trace in `git log`. If the user had uncommitted changes when execution started, note them at Step 1 so you can tell later whether they survived.

Keep the session progress file (opened by [[pavilio-session-start]]) updated as you orchestrate — decisions, sub-agent outcomes, review loops, problems.

### Step 3 — Finish (main thread)
The run's end state is **a PR that is ready for the user's manual check**: green CI, no open reviewer comments, and only then a request to test. The user's manual check is the last gate, never the first — don't ask them to test, or to set anything up, while CI is red or a reviewer thread is still open.

Items 3 to 8 describe the direct path, one PR to `main`. A change cut into part PRs follows [STAGING.md](STAGING.md) instead.

After all tasks are complete and reviewed:
1. With no other agent running, run the full test suite (through the test queue), the build and lint, and confirm they're green — paste the actual result, don't assert success without evidence.
2. Optionally dispatch [[pavilio-code-review]] for a branch-level two-axis (Standards + Spec) review across the whole diff.
3. **Push the branch and open a PR** against `main` (`gh pr create`). Don't ask whether to — the PR is the default end state; skip it only when the user said so (then leave the branch and go to step 8).
4. **Drive the PR to clean.** Loop until both hold, bounded like the per-task loop (stop and ask if it doesn't converge):
   - **CI green** — `gh pr checks <n> --watch`. A failure is a fix task for an implementer; push and re-check.
   - **No open reviewer comments** — read every review-bot (Kilo) and human comment: inline threads (`gh api repos/{owner}/{repo}/pulls/<n>/comments`) and review bodies. **Validate each against the code before acting** — review bots cite conventions that don't exist; grep before complying. Real issue → an implementer fixes it, push, reply with the fixing SHA. Not real → reply with the reason. Resolve the thread either way. The bot re-reviews on every push, so wait for its next pass on the final head before calling it clean.
5. **Ask for the manual check** — one self-contained message: PR link, CI status, reviewer comments (fixed / rejected and why), what to check by hand, and the offer: *"Say go and I'll switch `<primary clone path>` to `<branch>` and get it ready to test."* Then **wait**. Never switch on your own: the primary clone may be dirty, or in use by another session.
6. **On go, prepare the test environment yourself** — the user does not set it up. In the primary clone (the first entry of `git worktree list`, not the worktree you built in):
   - `git status --short` and check for an in-progress rebase/merge. Dirty or busy → report exactly what's there and stop; never stash, restore or commit the user's work to make room.
   - The branch is checked out in your build worktree, so `git checkout <branch>` refuses there — `git fetch origin <branch> && git switch --detach FETCH_HEAD`.
   - Do whatever the project needs to run that head (install, build, restart the dev server/app — per its `AGENTS.md`/`PROJECT.md`), then say what you ran and where to look.
7. **Act on the result.** Issues → fix in the build worktree, push, back to step 4, then re-offer step 5. Pass → merge only on the user's explicit go (`gh pr merge`), never to `main`/`master` without it; then offer to switch the primary clone back to `main`.
8. If the change merged in this session, suggest [[pavilio-archive-plan]] to fold the change's delta specs into the living specs and move the change dir under `openspec/changes/archive/` — suggest, don't run unasked. If the PR stays open, skip this: [[pavilio-manager]] flags merged-but-unarchived changes later.
9. Hand off to [[pavilio-session-end]] to verify the progress note, commit, and propose any follow-ups.

## When to stop and ask

**Stop immediately when:**
- You hit a blocker (missing dependency, failing test the implementer can't resolve, unclear instruction).
- The plan has a critical gap that prevents starting or continuing.
- The implement→review loop for a task does not converge within the bound.

Ask for clarification rather than guessing. Don't force through blockers.

## When to revisit earlier steps

Return to Step 1 (review) when the user updates the plan based on your feedback, or the fundamental approach needs rethinking.

## Rules

- **Main thread orchestrates; sub-agents implement and review. Never implement inline in the main session.**
- Review the plan critically first; follow its steps exactly; never skip verifications.
- **Open every Step 2 status message with the progress board** — the bar counts only tasks that passed a clean review.
- **Plans in implementation are FIXED** — new work becomes a new ticket/plan, not an amendment to the running plan.
- Prefer an isolated workspace (a dedicated branch or git worktree) over building on `main`/`master`.
- **Any agent that mutates files to probe gets `isolation: "worktree"`** — reviewers running mutation checks above all. Probing is the behaviour worth encouraging; doing it in the shared tree is what breaks.
- **Never let an agent restore broadly.** `git checkout -- <exact path>`, never `.` — a broad restore discards the user's unrelated uncommitted work and no commit will show you did it.
- **Serialise commits** even when work is parallel; two agents on one branch race `.git/index.lock`.
- **One heavy run at a time**, through the test queue; agents run the related tests, the full suite runs once in Step 3.
- **Batch small neighbouring tasks** into one implementer and one reviewer, with one commit and one verdict per task.
- **Check `git status` after each agent**, against the Step 1 snapshot — an agent's own report is the first signal something was clobbered, not the last word.
- **Finish at a clean PR, then the manual check** — green CI and no open reviewer comments before asking the user to test; switch the primary clone only on their go, and prepare the test environment yourself. This is the direct path; for part PRs and releases see [STAGING.md](STAGING.md).
- Stop when blocked; bound the fix loop; never guess your way past a failure.

## Non-goals

- Does not write the plan — that's [[pavilio-writing-plans]] (invoked under the hood by [[pavilio-grill]]).
- Does not design or re-scope — escalate to [[pavilio-grill]] if the plan turns out to need real design work.
- Does not commit the session progress note or propose Todoist tasks — that's [[pavilio-session-end]].
- The main thread does not write code or judge code quality itself — the implementer and reviewer sub-agents do.
