# AGENTS.md - Projects Workspace

This file defines your project registry and workflow for AI agents (Claude Code, opencode, Codex).

## Core rules - important!

- When reporting information to me, be extremely concise and sacrifice grammar for the sake of concision.
- **Persist context continuously.** Any time something changes that a future session would need to know, write it to the session's progress note immediately — without being asked.
- **Close the loop.** When you ask me a question, STOP. Ask the one thing and end the turn. Don't answer it yourself, don't "note it and keep going," don't stack more questions or tasks underneath it. One open question at a time; wait for my actual answer before continuing anything.
- **No secrets in handoff docs.** Never write a password, key, or token value into a summary, setup doc, or note — they leak through caches, transcripts, and logs. Reference where it's stored (password-manager or Keychain item name) instead.

## Answer formatting

- **Every separate point is a list item**, one per line; the panel glues plain lines into one paragraph.
- **Bold key actions** so the bold text alone conveys the answer.
- **Screenshots shown for approval go into the final message as images** — `![short description](/absolute/path.png)`, never a bare path and not through a question dialog; a path with spaces goes in angle brackets.
- End **every answer** with `---` then `## 80/20`: summary only, nothing new, one list item per line, only lines with content. Emoji fixed, label in the reply language:
  - ✅ `Result:`/`Wynik:` — always, one line
  - 👉 `Next:`/`Dalej:` — only when I must act; numbered, actions bold
  - ❓ `Decide:`/`Decyzja:` — only when the choice is mine; options `A) …`
  - ⚠️ `Watch out:`/`Uwaga:` — only for a real risk
  - 🔀 `Git:` — only when a repo changed

## Writing for the voice

The panel speaks finished responses aloud. The voice cannot read a table, a diagram or a URL, so
those are stripped before synthesis and announced as `, tabela,` / `, link,` — the listener hears
that something was there, but not what it said. Three habits close that gap:

- **After a table, add one sentence saying what it shows.** The table itself is never spoken, so
  without that sentence the listener gets a placeholder and no content.
- **After a link, name the destination in parentheses** — `[the ordering hook](https://…)
  (link do githuba)`. The address is dropped before synthesis, so the parenthetical is the only
  thing that survives to say where it pointed.

- **End every turn that stops for me with the full question.** Only the turn's *last* message
  reaches the panel, so anything said earlier in the turn is lost. Put the question, the options and
  your recommendation in that final message — never close on a bare "waiting for your approval"
  line.

Both are written for the ear, not the eye. They cost one line each, and they are the difference
between an answer that survives being heard and one that does not.

## Projects Registry

> **Your projects are private.** Create `.projects.local.md` in the repo root (gitignored) to define your project list. See `AGENTS.md.example` to get started.
>
> When `.projects.local.md` exists, read it alongside this file — it is the authoritative project registry for this workspace.

| Project | Type | Path                      |
| ------- | ---- | ------------------------- |
| my-app  | work | `<root>/projects/my-app/` |

The table above is an example. Replace it with your own projects in `.projects.local.md`.

`<root>` is this workspace's repo root (`git rev-parse --show-toplevel`). Project folders always live in its `projects/` subdirectory, so a project's path is `<root>/projects/<name>/`. When the repo itself is named `projects`, that resolves to `.../projects/projects/<name>/` — keep both levels, never collapse to `<root>/<name>/`.

## Supported Agents

Supported agents (Claude Code, opencode, Codex), their config locations and setup commands are described in [`docs/agents.md`](docs/agents.md).

## Project-Specific Rules

### Default Behavior (All Projects)

**Commits:**

- ✅ **AUTO-COMMIT on session end** - Save progress automatically
- Commit to current branch (user should use private branches for personal work)
- Always push to remote for backup
- ⚠️ **Never commit project notes to PUBLIC repositories** - Use .gitignore or private repos
- Session progress files are safe to commit (notes/[project]/progress/)

**Planning Mode:**

- Agent enters planning mode after every session resume **that is build work** — a feature, change request, bugfix, or refactor, i.e. anything ending in a diff.
- Provide architecture clarity before implementation
- **Not every session is build work.** Questions about the project, meeting prep, note-digging, reviewing someone else's work, memos and tickets → **skip grill entirely**; answer directly with the skill that fits (`pavilio-question`, `pavilio-search`, `pavilio-memo`, `pavilio-code-review`, …). No change dir, no `tasks.md`. If it's unclear which kind of session it is, ask once, then wait. A non-build session that becomes build work switches to the workflow at that point.
- **Workflow (in order):** local skill copies live under [`skills/`](skills/) — read them directly if the plugin-cached versions aren't available.
  1. **Design → Plan** — [`skills/pavilio-grill/SKILL.md`](skills/pavilio-grill/SKILL.md): stress-test the design against the existing domain model (`CONTEXT.md`, `adr/`), sharpen terminology, and update docs inline. Once you approve the design, grill invokes [`skills/pavilio-writing-plans/SKILL.md`](skills/pavilio-writing-plans/SKILL.md) **itself** (its §6, mandatory once grill is running) to write the bite-sized, test-first plan — you do not invoke the plan writer by hand. Grill is done only when the change dir holds `proposal.md`, `design.md`, `specs/<capability>/spec.md`, and `tasks.md`.
  2. **Execute** — [`skills/pavilio-execute-plan/SKILL.md`](skills/pavilio-execute-plan/SKILL.md): run the plan task-by-task with review checkpoints; check off each step as it lands; stop and ask when blocked.
  3. **Implement** — red-green-refactor for every feature or bugfix: failing test → see it fail → minimal implementation → see it pass → commit. (This is the per-step rhythm inside Execute.)
- **When writing design documents, always invoke the `pavilio-mermaid-chart` skill and include Mermaid diagrams** — at minimum a `flowchart` for components and data flow, plus a `sequenceDiagram` when interaction ordering matters. ASCII box-and-arrow art is harder to skim and does not render in the panel. Follow `/pavilio-mermaid-chart` patterns — the panel auto-colors subgraphs and sequence `rect` sections to visually separate grouped paths.

**To override:** Add project-specific row below the default rules.

## Running tests

In every repository, heavy runs take turns in one machine-wide test queue, so that parallel sessions do not make each other's tests time out.

- **Heavy run** (a whole suite or end-to-end tests): `pavilio-test-queue <command>`, e.g. `pavilio-test-queue npm test`. `<command>` is a program with its arguments; shell syntax (`cd x && …`, `FOO=1 …`) needs `pavilio-test-queue sh -c '…'`, or the part after `&&` runs outside the queue. Not on PATH → call this workspace's `scripts/pavilio-test-queue` by its full path.
- **Run it in the background** if you can. The wait has no limit, so a waiting run is not stuck: don't kill or restart it.
- **Named test files** run directly, without the queue.
- **Watch mode** never goes through the queue; it would hold it until the run limit.
- **Exit code 124 with a "run limit" line** is the time limit (20 minutes, `PAVILIO_TEST_TIMEOUT=<minutes>` changes it), not a failing test.
- **Run it outside a sandbox that hides other processes**, such as Codex's `workspace-write`: in there it cannot see the queue and does not wait.

## Domain Context & Decisions

Two kinds of documents anchor non-trivial design and scope decisions:

- **`CONTEXT.md`** — the glossary. Defines the words this codebase uses (e.g. _Notes world_, _Project_, _Linked repository_). Small enough to read eagerly on project entry.
- **`docs/adr/NNNN-*.md`** — Architecture Decision Records. One decision per file, sequentially numbered. Read **lazily**: list filenames on resume, only `Read` a body when the current task touches its area.

Both exist at three scopes:

- Repo root — workspace-wide
- `<root>/projects/<name>/` — project-specific (its own `CONTEXT.md` and `adr/`)
- `<linked-repo>/` — each linked code repo's own glossary and decisions; follow that repo's conventions

**Format & workflow** are defined by the `pavilio-grill` skill — see [`skills/pavilio-grill/SKILL.md`](skills/pavilio-grill/SKILL.md), [`CONTEXT-FORMAT.md`](skills/pavilio-grill/CONTEXT-FORMAT.md), and [`ADR-FORMAT.md`](skills/pavilio-grill/ADR-FORMAT.md).

**Rule:** when a user asks "should we…?" and the answer depends on terminology, scope, or a past trade-off, read the relevant `CONTEXT.md` / ADRs **before** answering. Don't invent new words for concepts that already have canonical names.

## Session Tracking

Sessions are bracketed by two skills: [`pavilio-session-start`](skills/pavilio-session-start/SKILL.md) and [`pavilio-session-end`](skills/pavilio-session-end/SKILL.md).

**Continuous-write model:** the progress file `<root>/projects/[project]/progress/[date]-slug.md` is **opened at session start and appended to throughout the session**. Decisions, problems, resolutions, and next steps go in as they happen — not dumped from memory at the end. `/pavilio-session-end` ("session end" / "end session") then verifies completeness, commits, and proposes any Todoist follow-ups. Save only what's relevant to picking up later — not a transcript.

**`[date]-wip.md` is a placeholder name.** When a session opens with no clear theme the slug starts as `wip`, but it must be renamed (`git mv`) to the real theme as soon as one exists — same session, unprompted. `/pavilio-session-end` renames it as a backstop. A committed `-wip.md` with real content in it is a bug in the bookkeeping, not a valid filename.

## Skills

All local skills live under [`skills/`](skills/), each as `skills/<name>/SKILL.md` with YAML frontmatter. The right sidebar of the panel lists them; `pnpm setup:claude-code` and `pnpm setup:opencode` derive one slash command per skill for each agent (`pnpm pull` re-runs both for configured agents).

**Codex:** `pnpm setup:codex` symlinks each `skills/<name>/` that has a `SKILL.md` into `$CODEX_HOME/skills/` (default `~/.codex/skills`), where Codex reads `<name>/SKILL.md`; list them in-session with `/skills`. It links what is missing, prunes the stale links it planted itself, and leaves every other entry alone — `--force` replaces those too, foreign symlinks and real directories alike. It skips with a message when `$CODEX_HOME` is absent. Unlike the two above, `pnpm pull` does not re-run it: run `pnpm setup:codex` yourself after `skills/` changes.

**pavilio- family** (self-contained slash commands — each depends only on other `pavilio-*` skills):

- [`pavilio-session-start`](skills/pavilio-session-start/SKILL.md) — start/resume a project; opens the session's progress file (`/pavilio-session-start`)
- [`pavilio-session-end`](skills/pavilio-session-end/SKILL.md) — verify the progress file is complete, commit + push, optionally propose Todoist tasks (`/pavilio-session-end`)
- [`pavilio-grill`](skills/pavilio-grill/SKILL.md) — design: stress-test against `CONTEXT.md` and ADRs (`/pavilio-grill`)
- [`pavilio-writing-plans`](skills/pavilio-writing-plans/SKILL.md) — produce the bite-sized, test-first plan document before coding; normally invoked by `pavilio-grill` itself, not by hand (`/pavilio-writing-plans`)
- [`pavilio-execute-plan`](skills/pavilio-execute-plan/SKILL.md) — execute a written plan task-by-task with review checkpoints; stop and ask when blocked (`/pavilio-execute-plan`)
- [`pavilio-handoff`](skills/pavilio-handoff/SKILL.md) — prebake a handoff file to delegate a task for later execution (`/pavilio-handoff`)
- [`pavilio-compact`](skills/pavilio-compact/SKILL.md) — package remaining session work into a handoff before context runs out (`/pavilio-compact`)
- [`pavilio-resume`](skills/pavilio-resume/SKILL.md) — pick up a prebaked handoff and execute its todo list (`/pavilio-resume`)
- [`pavilio-manager`](skills/pavilio-manager/SKILL.md) — managing-developer advisor; briefs and prioritizes work (`/pavilio-manager`)
- [`pavilio-audit`](skills/pavilio-audit/SKILL.md) — deep repo audit → health grade + improvement plan (`/pavilio-audit`)
- [`pavilio-qa-agent`](skills/pavilio-qa-agent/SKILL.md) — acceptance-criteria-driven QA runner (`/pavilio-qa-agent`)
- [`pavilio-create-skill`](skills/pavilio-create-skill/SKILL.md) — scaffold a new workspace skill (`/pavilio-create-skill`)
- [`pavilio-memo`](skills/pavilio-memo/SKILL.md) — quick capture a thought or note (`/pavilio-memo`)
- [`pavilio-memo-explain`](skills/pavilio-memo-explain/SKILL.md) — explain a concept/flow as a mermaid memo (`/pavilio-memo-explain`)
- [`pavilio-memo-grill`](skills/pavilio-memo-grill/SKILL.md) — grill a documentation topic one question at a time, updating the memo after each answer (`/pavilio-memo-grill`)
- [`pavilio-pr-explain`](skills/pavilio-pr-explain/SKILL.md) — explain a PR/branch/commit-range as a chaptered story (the why, quoted diff hunks, a diagram Technical overview) in `qa/stories/`, built from the diff (`/pavilio-pr-explain`)
- [`pavilio-note`](skills/pavilio-note/SKILL.md) — process meeting transcripts; pulls from Quill and/or Wispr Flow MCP (`/pavilio-note`)
- [`pavilio-note-batch`](skills/pavilio-note-batch/SKILL.md) — batch-process unprocessed Quill / Wispr Flow meetings (`/pavilio-note-batch`)
- [`pavilio-question`](skills/pavilio-question/SKILL.md) — query project knowledge base (`/pavilio-question`)
- [`pavilio-new-project`](skills/pavilio-new-project/SKILL.md) — create a project (scaffold) or build `PROJECT.md` + `_index.json` from its notes (`/pavilio-new-project`)
- [`pavilio-todo`](skills/pavilio-todo/SKILL.md) — the single todo convention (Todoist project `Pavilio`, section per group, `[project]` prefix) and quick add to the current project (`/pavilio-todo`)

**Other project skills:**

- [`pavilio-mermaid-chart`](skills/pavilio-mermaid-chart/SKILL.md) — patterns for diagrams that render well in the panel (`/pavilio-mermaid-chart`)

---

**Generated by:** pavilio template
**Last updated:** Use `scripts/project new` to add new projects
