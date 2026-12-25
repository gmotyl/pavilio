---
name: pavilio-writing-plans
description: Write a bite-sized, contract-style implementation plan from an approved spec, saved as the change's tasks contract under `openspec/changes/<change-id>/`. Tasks carry files, WHEN/THEN acceptance criteria, and test names — not pre-written code. Use when the user invokes `/pavilio-writing-plans` or has a spec/requirements ready to turn into an executable plan.
---

# pavilio-writing-plans

Turn an approved design into a bite-sized, test-first implementation contract. Backend already resolved for the change's scope — follow [[pavilio-openspec-storage]]. The one workspace rule: **the contract is written as the change's `tasks.md` inside that resolved OpenSpec backend.**

**Announce at start:** "Using pavilio-writing-plans to create the implementation contract."

**Resolve the backend first:** the change's `openspec/changes/<change-id>/` already exists (grill created `proposal.md` / `design.md` / delta specs there). Reuse the backend already resolved for that scope — follow [[pavilio-openspec-storage]] (a configured scope is reused without asking; project-wide changes use the project store). Resolve `<change-id>` from the design's change dir, the conversation, or the sole un-archived change; if ambiguous, ask once.

**Save the contract to:** `openspec/changes/<change-id>/tasks.md` in the resolved backend, alongside the change's `proposal.md` and `design.md`. A coordinated multi-repository change writes a `tasks.md` under each repository's own change dir, sharing the change identifier.

## Overview

The plan is a **contract, not a transcript of the implementation**. It is executed by capable implementer sub-agents ([[pavilio-execute-plan]]) that read the repo themselves — so the plan defines *what must be true when a task is done* (files, acceptance criteria, tests), and delegates *how* to the executor. Pre-written implementation code in a plan gets written twice (plan + diff), reviewed twice, and is stale by execution time. Don't write the software in markdown.

Budget: the plan should not be longer than the design doc it came from. If it is, it's carrying implementation, not intent.

## Scope check

If the spec spans multiple independent subsystems, suggest splitting into separate plans — one per subsystem, each producing working, testable software on its own.

## File structure

Before defining tasks, map which files are created/modified and each one's single responsibility. Files that change together live together; split by responsibility, not layer. Prefer smaller focused files. In existing code, follow established patterns.

## Bite-sized task granularity

One task = one testable component or behavior: write the failing tests → see them fail → minimal implementation → see them pass → commit.

## PR size (repositories with a staging branch)

Applies only when the repository's `repos.json` entry has `"staging": "<branch>"`. Without the entry, write no estimate and no PR headings.

Estimate the added lines per task, tests included, and add them up.

- **At most 1,000** → no PR headings; the change ships as one PR to `main`.
- **Over 1,000** → cut the change into part PRs: group the tasks under these headings. Task numbers run on across them.

  ```markdown
  ## PR k/n: <name> (~N lines)
  ## PR k/n: <name> (~N lines; over 1,000 because <reason>)
  ```

- **Default order:** contract and server, then client, then wiring.
- **Limit per part:** 1,000 lines. Cut a part over the limit again, splitting a task if needed. Only when a smaller cut would break the next rule may a part go up to 1,500, with the reason in its heading. Over 1,500 is never allowed.
- **Every part stands on its own:** it leaves staging with passing tests, and code stays with its tests. An unfinished feature needs no switch there.

## Plan document header

Every plan MUST start with:

```markdown
# [Feature Name] Implementation Plan

> **For agentic workers:** implement this plan with [[pavilio-execute-plan]] — task-by-task, top-down; check off each step (`- [ ]` → `- [x]`) as it lands. Do one task fully (test → implement → verify → commit) before starting the next.

**Goal:** [One sentence describing what this builds]

**Architecture:** [2-3 sentences about approach]

**Tech Stack:** [Key technologies/libraries]

**Design:** [relative link to the sibling `design.md` in this change dir]

---
```

## Task structure

````markdown
### Task N: [Component Name]

**Files:**
- Create: `exact/path/to/file.ts`
- Modify: `exact/path/to/existing.ts` (`functionOrSymbolName`)
- Test: `exact/path/to/__tests__/file.test.ts`

**Acceptance criteria:**
- WHEN [trigger/input] THEN [observable result]
- WHEN [edge case] THEN [behavior]

**Tests (names only — red first):**
- "test name describing the behavior it verifies"

- [ ] **Step 1: Write the failing tests** — Run: `<cmd>` — Expected: FAIL
- [ ] **Step 2: Minimal implementation** — Run: `<cmd>` — Expected: PASS
- [ ] **Step 3: Commit** — `git add <paths> && git commit -m "feat: ..."`
````

**Non-testable tasks** (config, docs, mechanical refactor — no behavior to test): replace the Tests block and the red step with `**Verification: non-testable** — Run: \`<cmd>\` — Expected: <outcome>`. Testable tasks keep the red step.

Anchor Modify refs to **symbols, not line numbers** — line numbers rot the moment anything else lands.

Note: tests live in a `__tests__` subfolder next to the file under test (shared harness may stay in `src/test/`).

## Mockups

If `design.md` has a `## Mockups` section (written by [[pavilio-grill]]'s mockup mode), its **mockup check** is binding on the contract:

- **Every task that builds a listed surface** gets one WHEN/THEN acceptance criterion per Check item, one render-test name per Check item (each test asserts that item), and the mockup's link — the `###` heading link, as written — under its `Files:`/references.
- **An agreed deviation wins.** When a Check item has an agreed deviation, the acceptance criterion states the deviated result (what we build), never the mockup's.
- **`Visual verification: yes`** → append one task after the last UI task, in exactly this shape:

  ```markdown
  ### Task N: Visual verification against mockups
  References:
  - [<workspace path>](<panel route>) — viewport <w>px
    - Check: <items>
    - Agreed deviations: <items | none>
  Acceptance criteria:
  - WHEN rendered at <viewport> THEN a screenshot is compared to <reference>; every Check item
    matches or is an agreed deviation
  - WHEN a mismatch is found THEN fix it and repeat the comparison; DOM assertions alone do not
    satisfy visual verification
  - WHEN the surface cannot be reached THEN ask the user for a screenshot; never check this task off
    without a comparison
  Steps:
  - [ ] Step 1: Capture screenshots per reference and viewport; record match/mismatch per Check item
  - [ ] Step 2: Fix mismatches and repeat until every item matches or is an agreed deviation
  - [ ] Step 3: Save screenshots to `openspec/changes/<id>/verification/` and list them with
        viewport sizes in the session progress note
  ```

- **`Visual verification: no`, or no `## Mockups` section** → write no screenshot task. With `no`, the Check items are still carried as acceptance criteria and render tests.

### Storybook story per mockup

Check whether the code repo has Storybook: a `.storybook/` directory, or a `storybook` / `@storybook/*` dependency in the `package.json` of the package that owns the component. Look at it; don't assume.

**If it has Storybook and `design.md` has a `## Mockups` section**, every listed surface gets a story and a story-based visual check. This does not depend on `Visual verification: yes|no`. A story can be reached without a login or a click path, so it is cheap. The opt-in in-app task above stays as it is.

- **Story in the building task.** The task that builds the surface also creates or extends its story file, following the repo's existing story conventions (location, CSF version, naming). It writes one story per mockup state, with the args and data the mockup shows. List the story file under `Files:` and give the story names in the task.
- **Story visual check task.** Append one task after the last UI task (before the in-app Visual verification task, if there is one):

  ```markdown
  ### Task N: Storybook visual check against mockups
  References:
  - [<workspace path>](<panel route>) — story `<story id>` — viewport <w>px
    - Check: <items>
    - Agreed deviations: <items | none>
  Acceptance criteria:
  - WHEN the story is opened in Storybook at <viewport> with agent-browser THEN its screenshot is
    compared to <reference>; every Check item matches or is an agreed deviation
  - WHEN a mismatch is found THEN fix the component (not the story's args) and repeat the comparison
  - WHEN Storybook does not build or the story does not render THEN this task is blocked; never
    check it off without a comparison
  Steps:
  - [ ] Step 1: Start Storybook (the repo's own script, on a spare port) and open each story's
        `iframe.html?id=<story id>&viewMode=story` with agent-browser at the mockup's viewport
  - [ ] Step 2: Screenshot each story; record match/mismatch per Check item against its mockup
  - [ ] Step 3: Fix mismatches and repeat until every item matches or is an agreed deviation
  - [ ] Step 4: Save screenshots to `openspec/changes/<id>/verification/storybook/` and list them
        with story ids and viewports in the session progress note; stop Storybook
  ```

- **No Storybook** → no story and no story task. Never add Storybook to a repo just for this.

## ADR changes

ADRs live in `projects/<project>/adr/` (format: [[pavilio-grill]] `ADR-FORMAT.md`). `design.md` records the ADR changes the grill decided.

- **Grill decided an ADR change** → `tasks.md` gets a task for it, with WHEN/THEN criteria (file path, title, Status, what the body must say).
- **Planning finds an ADR change the grill did not cover** → a task writes it with Status `proposed`. The closing message lists it as an "unplanned ADR change".
- **New ADR supersedes ADR-NNNN** → the new ADR says "Supersedes ADR-NNNN". A **separate** task changes only the old ADR's Status to `superseded by ADR-MMMM`; its body stays untouched.
- **A plan with ADR tasks ends with a list of the ADRs the change touches** (created, superseded, status-changed) — the reviewer's input in [[pavilio-execute-plan]].

## When inline code IS warranted

Include code only where the code itself is the decision being locked in:

- Public API signatures / exported types the rest of the plan depends on
- Wire formats, schemas, exact config values
- A genuinely tricky algorithm where the approach was the point of the design

Mark these as a **Contract:** block inside the task. Everything else — test bodies, implementations, boilerplate — is the implementer's job.

## No vague criteria

These are plan failures — never write them: "handle errors appropriately"; "add validation / edge cases" without naming them as WHEN/THEN criteria; "test the above" without test names; acceptance criteria that can't be checked against a diff; references to types/functions not defined in any task's Contract or in existing code.

## Blocked terms

Applies only when the target repository has `scripts/git-hooks/blocked-terms`. Without the script, skip the check and do not mention it.

The script matches text against a private list of names that must not be published. Implementers copy names from the plan into code, so a listed name must not be in the plan. Before committing `tasks.md`, run this over `tasks.md` and each delta spec (`specs/<capability>/spec.md`):

```bash
bash <repo>/scripts/git-hooks/blocked-terms --require --text < <file>
```

- **Exit 0** → the file is clean.
- **Exit 1** → the output gives the line numbers. Replace the names there with neutral ones (such as `acme`) and run it again until it exits 0. A corrected delta spec that is already committed goes into the same commit as `tasks.md`. The plan is not finished before that.
- **Exit 2** → the check could not run, usually because the machine has no list or a broken one. Finish the plan, and say in the closing message that it was not checked for blocked terms.

`proposal.md` and `design.md` are not checked here and may keep real names, unless the change dir is inside the target repository: its commit and push checks cover them like any file. Never print or copy the list.

## Plan shelf-life

The default is that the plan is written **as soon as the design is approved** — [[pavilio-grill]] §6 invokes this skill itself, so every change dir carries a `tasks.md`. Do not skip writing the plan on shelf-life grounds; a change dir without `tasks.md` is an unfinished grill, not a deliberately parked one.

The one exception: **the user explicitly says to park the work** for a later session. Then park the **spec** (behavior-level, rots slower) and skip `tasks.md` — but say so out loud so the gap is recorded.

Plans do age. A plan is fresh only in the session that wrote it; dispatched in any later session, it is presumed stale and must pass the staleness check in [[pavilio-execute-plan]] step 1 — which is where rot is caught, rather than by refusing to write the plan up front.

## Remember

- Exact file paths, symbol anchors, WHEN/THEN criteria, test names. Exact commands + expected outcome per step. DRY, YAGNI, TDD, frequent commits.
- Plans in implementation are FIXED — new work becomes a new ticket, not a plan amendment.
