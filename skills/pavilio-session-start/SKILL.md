---
name: pavilio-session-start
description: THE skill for the word "resume" — "resume", "resume <project>", "resume work on X", "pick up where we left off" all mean this, never /pavilio-resume (that one needs an explicit handoff file path). Starts/resumes a project session by loading recent progress, PROJECT.md and the active (un-archived) OpenSpec change dirs, then offering the project's open Todoist todos as a todo table to pick from (after a once-a-day todo refresh; active changes on one line under it), then classifying the session's intent: build work enters planning mode via [[pavilio-grill]], while questions, meeting prep, note-digging, or reviews are answered directly with no grill and no change dir. Also on explicit `/pavilio-session-start`. Fast-entry form `/pavilio-session-start <project> <task>` skips the summary and goes straight at the task.
---

# Pavilio Session Start

Start work on a project by loading context, checking in-progress plans, and entering planning mode.

## Usage

- `/pavilio-session-start [project]` — start/resume a project session (project name optional if previously set this conversation)
- `/pavilio-session-start [project] <task description>` — fast-entry: skip summary, jump straight to designing the described task
- `--lang <code>` (`en` or `pl`) anywhere in the argument — answer this session in that language; the panel's terminal `start` pill always sends it (`pavilio-session-start <project> --lang pl`). It is stripped before anything else (see **Arguments**)

## Behavior

**Path anchor (read this first):** every `projects/...` path below is relative to the **workspace repo root** (`git rev-parse --show-toplevel`, e.g. `/Users/.../git/prv/projects`). That repo is itself named `projects`, and the project folders live in its **`projects/` subdirectory** — so a project's notes dir is `<root>/projects/<name>/`. Do **not** collapse the `projects/projects` nesting: `<root>/<name>/` does not exist. The authoritative name→path map is the **Notes Path** column of `.projects.local.md` at the repo root — resolve the project against it and confirm the folder exists before loading anything.

**Workspace rules first:** if the workspace `<root>/AGENTS.md` has not been read in this conversation yet, read it now, before project resolution and before any output. It holds the rules every answer follows: answer formatting (the closing `## 80/20` section), concision, close-the-loop questions, no secrets in notes, and writing for the voice. A slash command can start a conversation before the agent has opened it, so never assume an earlier turn did. Already read this conversation → don't re-read. The lazy rule below limits *project* context only; it never excuses skipping `AGENTS.md`.

**Arguments (before project resolution):** a `--lang <code>` token pair anywhere in the argument is removed first, before project resolution and task detection; what is left is the argument for everything below. `--lang pl` → every reply of this session is in Polish, `--lang en` → in English, overriding the usual reply-language rule (reply in the user's language). An unknown code (anything but `en`/`pl`) is dropped with its token and ignored — the usual reply-language rule applies. Examples:
- `pavilio --lang pl` → argument `pavilio`: the normal (non-fast-entry) start for `pavilio`, answered in Polish
- `pavilio --lang en fix the speech bar` → argument `pavilio fix the speech bar`: fast entry with the task `fix the speech bar`, answered in English
- `--lang en` alone → no argument: resolve the project as usual (`pwd`, remembered, or ask), answered in English
- `pavilio --lang de` → argument `pavilio`: the normal start, `--lang de` ignored, the usual reply language

**Project resolution (in order):**
1. `[project]` argument provided → look it up in `.projects.local.md`, use its Notes Path, remember it for this conversation
2. No argument → run `pwd`; if it is inside `<root>/projects/<name>/...`, use that `<name>`
3. Remembered from an earlier `/pavilio-session-start` call this conversation → use it
4. None of the above → ask: "Which project do you want to start?" and wait for reply

If the resolved folder is missing, say so and re-resolve via `.projects.local.md` — never guess a sibling path like `<root>/<name>/`.

**Then follow the lazy start logic.** With no task known yet, read only the project's open todos from Todoist (per [[pavilio-todo]]), the two files below and the frontmatter of each active change's `proposal.md`, and nothing else — no git history beyond change ages, no `CONTEXT.md`, no `adr/`, no wiki pages, no repo code, no `tasks.md`, specs or `design.md`. The **Refresh window** files are the only extra reads, and only when the Todo refresh runs (below):

1. Load the most recent progress file from `<root>/projects/[project]/progress/`
2. Read `PROJECT.md` — the resume card: overview, repos + working rules, gotchas (always; capped at 60 lines for exactly this read). `STATUS.md` is **not** read at start; it holds meeting-driven state for [[pavilio-question]] / [[pavilio-manager]]. Read it only when the session turns out to be meeting prep or a status question.
   - **Group siblings** — when PROJECT.md's frontmatter declares `group:`, scan the frontmatter of every other non-archived `projects/<p>/PROJECT.md` (skip `projects/archived/`) for the same `group:` and list each sibling: name, first sentence of its `## Overview`, and `[[<p>:PROJECT]]`. Read nothing else from sibling projects. No `group:` → no list.
3. Derive **active work** by listing the un-archived change directories under the project's configured OpenSpec sources — a change dir under `openspec/changes/` that is **not** under `changes/archive/` (see [[pavilio-openspec-storage]]). There is no active-plan pointer file to read. For each one, read **only the frontmatter** of its `proposal.md` — the Change summary (`title`, `summary`) — all of them in **one shell pass** (bash and zsh alike; CRLF-safe, at most 20 lines per file), e.g.:

   ```bash
   find <changes-dir> -mindepth 1 -maxdepth 1 -type d ! -name archive | sort | while IFS= read -r d; do
     echo "== ${d##*/}"
     if [ -f "$d/proposal.md" ]; then
       awk '{sub(/\r$/,"")} NR==1{if($0!="---"){print "[no frontmatter]";f=1;exit};next} $0=="---"{f=1;printf "%s",b;exit} NR>20{exit} {b=b $0 "\n"} END{if(!f)print (NR?"[unclosed frontmatter]":"[no frontmatter]")}' "$d/proposal.md"
     elif [ -f "$d/design.md" ]; then echo "[no proposal] [design.md]"
     else echo "[no proposal]"; fi
   done
   ```

   Each `== <slug>` block prints either the frontmatter fields or one marker, which picks the backfill branch below: fields without `title:`/`summary:`, `[no frontmatter]` or `[unclosed frontmatter]` → backfill the proposal; `[no proposal] [design.md]` → design-only backfill; `[no proposal]` → neither file.

   Do not open `tasks.md`, specs or `design.md`, and nothing below the frontmatter — except in the one-time backfill (below) for a change that has no Change summary yet.

   **Title and Age** — shared by both branches of step 5: the Active changes line under the Todo table and the change table (step 6).
   - **Title** = frontmatter `title`; **Description** = frontmatter `summary`. A Title cell never holds a date prefix, a raw slug (when a Change summary exists) or a `Change:`/`Proposal:` prefix.
   - **Age** source, in order: the dir's `YYYY-MM-DD-` prefix → else `git log --diff-filter=A --format=%as -- <dir> | tail -1` (the dir's first-add date) → else `—`. Buckets (N floored; singular when N is 1 — `1 day`, `1 week`, `1 month`, `1 year`): under 1 day → `today`; under 14 days → `N days`; under 8 weeks → `N weeks`; under 24 months → `N months`; else `N years`.

   **Backfill (once per change)** — shared by both branches of step 5: before rendering the Active changes line or the change table, for every active change missing a Change summary (see [[pavilio-openspec-storage]] § Proposal frontmatter):
   - `proposal.md` lacks `title` or `summary` → derive them from its H1 and the first `## Why` paragraph (no `## Why` → the first prose paragraph after the H1) and write them into the frontmatter (add the block above the H1 if absent), **keeping any field that already exists**.
   - No `proposal.md` but a `design.md` → derive them from `design.md`'s H1 and its first prose paragraph and create a minimal `proposal.md`: the frontmatter, an H1 `# Change: <slug>`, and the line `Backfilled at session start — the design lives in [design.md](design.md).`
   - Neither file → write nothing; the row shows a slug-derived title (date prefix dropped, dashes to spaces, sentence case) and `—` as Description.
   - Any backfill written → commit before rendering the table — workspace auto-sync sweeps dirty edits otherwise — in the repo that holds the change dir (the workspace store → the workspace repo; a repo-native `<repo>/openspec/` → that repo), on that repo's current branch. **One** commit per repo, message `<project>: backfill change summaries` (e.g. `pavilio: backfill change summaries`). Nothing backfilled → no commit, so a second start writes nothing.
4. **Always display the last-session summary first** — regardless of how many active changes exist: describe in 1-3 sentences what we worked on yesterday/today (from the latest progress file), then state the recommended next step in a separate sentence. When the project has group siblings (step 2), show the group-siblings list right after the summary. Only the fast-entry variant skips this.
5. **Branch on Todoist:**

   **No Todoist MCP tools** → show the required-integration notice per [[pavilio-todo]], then fall back to the change table (step 6).

   **Todoist available** → run the **Todo refresh** (the section below step 6), then render the **Todo table** (below).

   **Todo table** — the project's open todos, top-level todos only, taken from the read set by project prefix or by sitting unprefixed in its own section per [[pavilio-todo]] (`find-tasks` on the read-set sections of Todoist project `Pavilio`). The group todos per [[pavilio-todo]] are rows too, sorted with the rest. Rows: dated todos by due date ascending (overdue first), then undated todos; ties broken by priority (p1 first). Put a blank line before it:

   ```markdown
   | # | Todo | Due | Status |
   |---|---|---|---|
   | 1 | [Fix the comments toggle](https://app.todoist.com/app/task/6abc) | 2026-12-17 | bug |
   | 2 | [Write the release notes](https://app.todoist.com/app/task/6def) | — | — |
   ```

   - **Todo** = the title without its project prefix, linked to `https://app.todoist.com/app/task/<id>`.
   - **Due** = the due date as `YYYY-MM-DD`, or `—` when there is none.
   - **Status** = the labels, comma-joined, or `—` when there are none; a group todo has `group` first in its Status cell, before its labels (`group, in-progress`, or `group` alone).

   Under the table, one line `Active changes: <title> (<age>) · …` — Title and Age as in step 3, newest first; with no active changes the line is omitted. Then one sentence saying what the table shows (AGENTS.md § Writing for the voice), and end the turn with the question on its own line:
   ```
   Which todo — reply with its `#` — an active change, or a different task?
   ```
   When the Active changes line is omitted, drop the `an active change` option and ask ``Which todo — reply with its `#` — or a different task?`` instead.
   Wait for reply. The `#` column is the selection key, as in the change table (step 6).
   - **A `#`** → the todo's title and description become the task with `Todoist task <id>` attached, so fast-entry step 4's close proposal applies once the work is done.
   - **A group todo's `#`** → first claim it per [[pavilio-todo]]: rename it through the Todoist MCP `update-tasks` to `[project] <title>` and say so in one line, `Claimed for <project>.` — the pick is the consent, so ask nothing. Only the title changes — no labels, due date or section. Then it is a picked todo like any other, with `Todoist task <id>` attached.
   - A picked todo that matches an active change's title or names its slug continues that change at **step 3: Execute** — load its scope (below) and read its `tasks.md` for the next unchecked task. A change title or slug given as the reply is accepted too and continues that change the same way.
   - Otherwise **classify the intent** (see below): build work enters the workflow at **step 1: Design**; anything with no diff at the end is answered directly.

   **No open todos** → `No open todos for <project>.`, then the Active changes line, then "What do you want to work on today?" Wait for reply and classify the intent.

6. **Fallback: change table** — only when no Todoist MCP tools exist (step 5). Branch on the active changes found:

   **None** → After the summary, ask: "What do you want to work on today?" Wait for reply, then **classify the intent** (see below) and take the matching lane — build work enters the workflow at **step 1: Design**; a question, meeting prep, or anything else with no diff at the end does not.

   **One active change** → After the summary, render the **change table** (below) with its one row, followed by the change's slug and the question, as the turn's last lines:
   ```
   Change `<slug>`.
   Continue this change, or do you have a different task?
   ```
   Wait for reply. If confirmed → the task is known: load its scope (below), read that change's `tasks.md` for the next unchecked task, and enter the workflow at **step 3: Execute**. If new task → treat as fast-entry with task description.

   **Multiple active changes** → After the summary, render the **change table** (below), one row per change, then end the turn with the question on its own line after the table:
   ```
   Which change — reply with its `#` — or a different task?
   ```
   Wait for selection. The `#` column is the selection key — the user replies `1`; the table stands in for [[pavilio-ask]] rule 3's lettered list (numbered like rule 4's candidates, but pick one), and the table plus question form the self-contained final message (rule 6). Once a change is picked, name it by its slug in the next line.

   **Change table** — columns `#`, `Title`, `Description`, `Age`; rows sorted by age, **newest first**, rows with `—` age last; no slug column. Put a blank line before it:

   ```markdown
   | # | Title | Description | Age |
   |---|---|---|---|
   | 1 | Per-machine preferences | Two panels on one workspace stop overwriting each other's preferences … | 6 days |
   ```

   Title, Description and Age as defined in step 3.

**Todo refresh** — once per project per day, in the Todoist-available branch of step 5 only, before the Todo table on a start without a task (fast-entry runs neither):
1. Daily gate: `${XDG_STATE_HOME:-$HOME/.local/state}/pavilio/todo-refresh/<p>` (outside every repo, so auto-sync never commits it; per machine and user) already holds today's date (`date +%F`) → skip silently: no window files are read and the Todo table is rendered directly. Otherwise write today's date there (`mkdir -p` first) and go on — written before the **Todo delta** is derived, the same as the wiki catch-up gate, so a declined or empty refresh is not re-proposed the same day.
2. **Refresh window** — the previous working day through today (on Monday: Friday–Sunday). Read the files whose name starts with a `YYYY-MM-DD` date prefix inside the window, in `projects/<p>/notes/` (top level only) and `projects/<p>/progress/`. The progress file this session opened today does not count.
3. **Todo delta** — compare the window files with the open todos already read. Derive only from what the files state; infer nothing. Three kinds:
   - **close** — a window file reports the todo's work as done.
   - **add** — a window file names a follow-up or action item for the user, with no matching open todo; dedup by title against project and group todos, with the project prefix stripped from both sides (`[project]` or legacy `Project:`).
   - **update** — a window file states a new due date or a scope change for an open todo.
4. An empty **Todo delta** → no question; render the Todo table directly.
5. A non-empty **Todo delta** → show it as a numbered list, one item per entry: the kind, the todo, and a one-line reason citing the file. Then ask ONE lettered question per [[pavilio-ask]] (a context line, then the options) and end the turn:

   - **A)** Apply all *(recommended)*

   - **B)** Apply only the numbers I give

   - **C)** Skip

   - **D)** Other, tell me how

   After the list, the reply grammar on its own line: ``Reply `B 1, 3` to apply only those items.`` A bare `B` → ask once which numbers.

   Stop there: nothing is written to Todoist before the answer.
6. On the answer, apply the accepted entries (all on `A`, the given numbers on `B`, none on `C`, as told on `D`) through the Todoist MCP: close → `complete-tasks`; add → `add-tasks` per [[pavilio-todo]] (project `Pavilio`, the todo section, the `[project]` prefix); update → `update-tasks` for a scope change, `reschedule-tasks` for a due date. Then re-read the open todos and render the **Todo table** in that reply, ending with its question — or, when no open todos remain, take the **No open todos** path (`No open todos for <project>.`) instead.

**Once the task is known** (reply to the question above, a picked todo, a selected change, or fast-entry), load context for that scope only, guided by `PROJECT.md`:
- `CONTEXT.md` (if present) — the project glossary; with `wiki/`, walk on from it per `skills/pavilio-wiki/CONVENTIONS.md § Reading ladder` (the reading ladder: wiki index → ≤2 section indexes → ≤3 pages, no logging) instead of sweeping notes; no `wiki/` → `CONTEXT.md` whole, as before
- `adr/` (if present) — **list filenames/titles only**, read a body only when the task touches it
- the relevant change dir (`proposal.md`, `design.md`, `tasks.md`) and only the specs under `openspec/specs/` for the capabilities in scope
- repo code only when the task needs it, via targeted reads

**Wiki catch-up** (once per project per day — only the first session start of the day runs it, right after the project is resolved; it reads no wiki pages, so the lazy rule holds):
1. `scripts/wiki config` → `sessionStartIngest` false → skip silently, ingest nothing.
2. Daily gate: `${XDG_STATE_HOME:-$HOME/.local/state}/pavilio/wiki-catchup/<p>` (outside every repo, so auto-sync never commits it; per machine and user) holds today's date (`date +%F`) → skip silently, ingest nothing. Otherwise write today's date there (`mkdir -p` first) and go on — written before the checks below, so a day with nothing to ingest or a backlog too big to ingest still counts as done.
3. No `projects/<p>/wiki/` → one line: `No wiki yet — /pavilio-wiki-migrate <p> to build it.` Ingest nothing.
4. `scripts/wiki pending <p>` (no `--only`; any path a skill passes to `--only` is project-relative, e.g. `notes/<file>.md`). It already includes unledgered or changed top-level `wiki/raw/*.md` snapshots (migration's `context-snapshot-*.md` excepted), so a snapshot an interrupted ingest left behind counts too: 0 → `scripts/wiki backlog <p>`; any `create` or `update` slug (pages an earlier run left owed) → the same background `/pavilio-wiki <p> ingest` with the line `Wiki catch-up: updating <n> pages in the background.`, else nothing; 1–5 → spawn a **background** subagent running `/pavilio-wiki <p> ingest` (it locks, ingests and commits on its own) and show one line: `Wiki catch-up: ingesting <n> records in the background.`; >5 → one line: `Wiki has <n> pending records — /pavilio-wiki-migrate <p> to catch up.` Ingest nothing.
5. Never wait on the subagent; its one-line report is shown when it lands.

**Fast-entry variant** (`/pavilio-session-start [project] <task description>`):
1. Read `<root>/AGENTS.md` if not yet read this conversation (as above), then load PROJECT.md silently (no display); the task is known, so apply the same lazy rule — load `CONTEXT.md` plus the reading ladder (as above), ADR titles, and the relevant change and specs for that scope
2. Skip progress summary
3. Classify the argument: a build task → enter the workflow at **step 1: Design** with it in hand. A question or a non-build ask ("what did we decide about X", "prep me for the call with Y") → answer it directly in the non-build lane; fast-entry is a shortcut past the summary, not a commitment to grill.
4. When the task text carries `Todoist task <id>` (a Run from the panel's Todo tab, or a todo picked from the start's Todo table), propose closing that todo once the work is done: ask once (see [[pavilio-ask]]) and close it only on the user's yes, through the Todoist MCP per [[pavilio-todo]]; on no, leave it open.
5. No Todo refresh and no Todo table — the task is already known.

## Classify the intent before choosing a workflow

Not every session is build work. Once you know what the user wants to do, put it in one of two lanes — say which lane in one short line, then proceed.

**Build lane** — a new feature, a change request, a bugfix, a refactor: anything that will end in a diff. → the four-step workflow below, starting at Design.

**Non-build lane** — a question about the project, meeting prep, reading/summarising notes, digging through history, reviewing someone else's work, writing a memo or a ticket, planning-adjacent thinking with no code outcome. → **no grill, no change dir, no `tasks.md`.** Just do the thing, using the loaded context and whatever skill actually fits ([[pavilio-question]], [[pavilio-search]], [[pavilio-memo]], [[pavilio-memo-explain]], [[pavilio-code-review]], …). Don't route a question through a design process.

**Unclear which lane?** Ask once — "Is this something we're going to build, or do you just want to talk it through?" — then stop and wait. Don't default to grilling.

The one thing that holds in **both** lanes: never jump straight into editing source. In the build lane that means Design first; in the non-build lane it means there is nothing to edit in the first place. A non-build session that turns into build work mid-conversation switches lanes at that moment — grill then, not before.

## Workflow after start (build lane)

Build work lands in **planning mode**, never directly in code edits. Follow the four-step workflow:

1. **Design → Plan** — [[pavilio-grill]]: stress-test the task against the project's `CONTEXT.md` and `adr/`. Sharpen terminology and surface hidden constraints; resolved terms go to the change's `design.md § Glossary` (never `CONTEXT.md` — archive-plan folds them in). Once you approve the design, grill invokes [[pavilio-writing-plans]] itself (its §6, mandatory) to write the bite-sized plan — don't invoke the plan writer by hand. Grill is finished only when the change dir holds all four of `proposal.md`, `design.md`, `specs/<capability>/spec.md`, `tasks.md`.
2. **Execute** — [[pavilio-execute-plan]]: run the change's `tasks.md` task-by-task with review checkpoints. Enter here directly when an un-archived change dir already exists; if it is missing `tasks.md`, execute-plan writes the contract first (its step 1.0) rather than stalling. Check off each step as it lands.
3. **Implement** — red-green-refactor for every feature or bugfix: write the failing test → see it fail → minimal implementation → see it pass → commit. (The per-step rhythm inside Execute.)

## Open a progress file for this session

Right after the project is resolved, **open `<root>/projects/[project]/progress/[date]-slug.md`** (create if missing, slug derived from the task or "wip" if undecided). This is the live notebook for the session — append to it as you go:

- decisions and their rationale
- problems hit + how they were solved (or remain open)
- next steps and blockers as they emerge
- context a future session would need

### `wip` is a placeholder, not a filename

A slug of `wip` means *"the theme isn't known yet"*. It is not allowed to survive a session that produced content. **The moment the session's actual theme is clear — the first real decision, the task being confirmed, the first file touched — rename the file** and say so in one line. Don't wait for session end, and don't ask permission: a slug is not a decision that needs approving.

```bash
# already committed (hourly auto-sync commits progress files) — use git mv
cd <root> && git mv projects/<project>/progress/2026-07-28-wip.md \
                   projects/<project>/progress/2026-07-28-unified-file-list-sidebar.md
```

Rules for the rename:
- Slug = the session's theme, max 4 words, kebab-case, no date repetition.
- Use `git mv` when the file is already tracked so history follows; a plain `mv` otherwise.
- Never rename a progress file from a *previous* day — those are closed records, even if their slug is `wip`.
- Renaming once is enough. If the theme shifts later, keep the name unless it is now actively misleading.

[[pavilio-session-end]] then just verifies completeness and commits — it should not be the moment when context is first dumped from memory, nor the moment the file finally gets a real name.

## Rules

- `<root>/AGENTS.md` is read once per conversation, before the first output of this skill — in both the full and the fast-entry start — and every reply from then on follows its answer formatting, including the closing `## 80/20` section
- Always remember the project for subsequent [[pavilio-session-end]] calls in this conversation
- `--lang <code>` is stripped from the argument before project resolution and task detection, never read as a project or a task; `en`/`pl` set the session's answer language over the usual reply-language rule, an unknown code is dropped and ignored
- Use the `context-mode` MCP (`ctx_search`, `ctx_execute`, `ctx_execute_file`) for codebase exploration and any operation that would otherwise dump a large output into context. Do **not** fall back to `ls`/`find`/glob browsing — the one exception is the single change-listing pass in lazy-start step 3. If `context-mode` is not installed, prompt the user to install it from https://github.com/mksglu/context-mode and run `/context-mode:ctx-doctor` to verify.
- Classify the intent before picking a workflow — **build work** begins with Design ([[pavilio-grill]]) and never jumps straight to code; **questions, meeting prep, note-digging, reviews, memos** skip grill entirely and are answered directly
- Keep the in-session progress file focused on resume-context, not a transcript
- With Todoist, a start without a task shows the todo table (`#`, Todo, Due, Status) and active changes as one `Active changes:` line; the change table (`#`, Title, Description, Age, newest first) is shown only when Todoist is missing. Active changes are read from `proposal.md` frontmatter only; a missing Change summary is backfilled once and committed as `<project>: backfill change summaries` in the repo holding the change dir, on its current branch
- With Todoist, a start without a task runs the **Todo refresh** once per project per day before the todo table: a Todo delta (close / add / update) derived only from the Refresh window files, asked as one lettered question, with nothing written to Todoist before the answer; fast-entry runs neither the refresh nor the table
- A `-wip.md` progress file must be renamed to its real theme as soon as that theme exists — same session, without being asked
