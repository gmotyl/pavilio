---
name: pavilio-note-batch
description: Batch-process unprocessed meetings from every connected notetaker MCP (Quill, Wispr Flow) — guess the owning project from transcript keywords, let the user pick which to process (with project override), fan out subagents running the pavilio-note skill in batch -yolo mode, then one combined Todoist selection, a single commit, and one wiki ingest per project with a wiki. Use when the user invokes `/pavilio-note-batch`, or asks to "process all unprocessed meetings".
---

# Batch Meeting Processing

Process up to 5 unprocessed meetings in one run, gathered from every connected notetaker MCP — Quill and Wispr Flow (see **Notetaker Sources** in `skills/pavilio-note/SKILL.md`). A user may have both, one, or none connected; that is fine. Each selected meeting is handled by a subagent following `skills/pavilio-note/SKILL.md` in Batch Mode; this skill orchestrates discovery, project guessing, selection, fan-out, and aggregation.

## Steps

### 1. Read the registry

Read `projects/.processed_transcripts.json` (missing → treat as `{ "processed": [] }`). Build the exclusion set of `(source, source_id)` pairs.

### 2. Scout (single subagent — keeps transcripts out of the main context)

Spawn ONE general-purpose subagent on the **mid tier** (see **Model tiers**) with these instructions (include the exclusion set inline):

1. For **each available notetaker** (detect by tool keyword `quill` / `wispr`; a connector exposing only `authenticate` counts as unavailable — note it in `unavailable_sources`), list the last 10 meetings. Tag each with its `source` (`quill` | `wispr`). Drop any whose `(source, id)` is in the exclusion set. Merge all sources, newest first. If the same meeting appears in both (start within ±5 min, similar title), keep one row with `source: "wispr"` and the Quill id in `also_ids: [{source, id}]` — Wispr's ready summary means no transcript analysis.
2. **Disk verification (the registry can be stale — notes are also created outside batch mode and sessions sometimes skip the registry write).** For each remaining meeting, convert its start time to Europe/Warsaw and search all projects' note dirs for an existing note with a matching date+time filename prefix:
   ```bash
   # meeting at 2026-07-01T13:53 → try both filename conventions (notes live ONLY in projects/<name>/notes/)
   ls projects/*/notes/2026-07-01_1353* projects/*/notes/2026-07-01_13-53* 2>/dev/null
   ```
   Also allow ±2 min in the HHMM part (recording start vs meeting start can drift). A match → the meeting is **already processed**: do NOT fetch its transcript; instead record `{"source", "meeting_id", "also_ids", "title", "meeting_date", "already_processed": true, "project": "<from matched path>", "note_ref": "<matched .md path>"}` for the registry backfill.
3. Keep the first 5 meetings that survived BOTH filters (registry + disk). For each: fetch the transcript from its own source's MCP, write the verbatim transcript to `projects/.tmp_transcripts/<meeting_id>.txt` (create the dir if missing) using the Write tool.
4. Build a keyword map: for every `projects/*/_index.json`, collect the project's `search_keywords` keys and `team` member names; also include each project folder name itself. (Skip non-project dirs without `_index.json`.)
5. Score each transcript: case-insensitive count of keyword occurrences per project (e.g. `grep -ci`). Highest score wins. Confidence: `high` if best score ≥ 2× runner-up and ≥ 5 hits; `low` if best score < 3 hits; `?` if zero hits for all projects; otherwise `med`.
6. Return ONLY a JSON object — no transcript content, no prose:
   ```json
   {
     "unprocessed": [{"source": "quill|wispr", "meeting_id": "...", "also_ids": [], "title": "...", "meeting_date": "<ISO, Europe/Warsaw>", "guessed_project": "<name or ?>", "confidence": "high|med|low|?"}],
     "backfill": [{"source": "quill|wispr", "meeting_id": "...", "also_ids": [], "title": "...", "meeting_date": "<ISO, Europe/Warsaw>", "project": "...", "note_ref": "projects/<project>/.../<file>.md"}],
     "checked_sources": ["quill", "wispr"],
     "unavailable_sources": [{"source": "wispr", "reason": "not authenticated"}]
   }
   ```

If the scout fails, or **no** notetaker MCP is available → tell the user "No notetaker MCP available (checked: <list>) — run /pavilio-note and paste manually" and stop. If only some are unavailable, mention them in one line and carry on with the rest.

### 3. Self-heal the registry

If the scout's `backfill` array is non-empty: append each entry to `projects/.processed_transcripts.json` `processed` (schema: `source: <entry.source>`, `source_id: meeting_id`, plus `title`, `meeting_date`, `processed_date: today`, `project`, `note_ref`) — plus one entry per `also_ids` pair with the same `note_ref` — update `last_updated`, and tell the user which meetings were found already processed on disk and backfilled. Do this BEFORE asking anything — even if the user later cancels, the registry fix should stick (it gets committed in step 8, or in its own commit if nothing is selected).

If `unprocessed` is empty → say so (mention any backfills) and stop, committing the registry fix if one happened.

### 4. Display the list

One markdown list item per meeting, after a blank line — the pick-several shape in [[pavilio-ask]]:

```
Unprocessed meetings:
1. [2026-06-03 09:00] Daily Standup (quill) → ch (high)
2. [2026-06-02 14:00] Architecture sync (wispr) → northwind (med)
3. [2026-06-02 10:00] 1:1 (quill + wispr) → ? (?)
```

### 5. Ask which to process

Prompt: "Which numbers? `N` accepts the guess, `N:project` overrides (e.g. `1 2:northwind`). Meetings guessed `?` need an explicit `N:project`. Empty/cancel aborts."

- Bare `N` with guess `?` → skip that meeting and tell the user why.
- Empty reply or `cancel` → delete all files in `projects/.tmp_transcripts/` and stop.

### 6. Fan out processing subagents

Group selected meetings by resolved project:

- **Different projects → parallel** (spawn in one message).
- **Same project → sequential** (they both update that project's `PROJECT.md`/`_index.json` — running them in parallel would conflict).

Each subagent prompt:

> Read and follow the instructions in the `pavilio-note` skill (`skills/pavilio-note/SKILL.md`) exactly, with this input: projectname=`<project>` `-yolo` `--source <source>` `--meeting-id <meeting_id>` `--transcript-file projects/.tmp_transcripts/<meeting_id>.txt`. Your final message must be ONLY the Batch Mode JSON output defined in that skill.

For `source: wispr` meetings the subagent takes pavilio-note's **Ready-Summary Path** (summary + transcript copied 1:1, no analysis); per that path's batch rule it fetches only the summary with `get_meeting` (no `view_transcript`) and takes the transcript from `--transcript-file` — the scout's fetch stays the only one. Pass the merged Quill id as `--also-ids quill:<id>` when present.

Pick each subagent's model per **Model tiers**: `wispr` meetings → **cheap tier**, `quill` meetings → **mid tier**.

#### Model tiers

Unless a subagent is told otherwise, it inherits the parent session's model, which is often the most expensive one. None of this skill's subagents needs that, so always set the model explicitly:

| Subagent | Work | Tier | Claude Code |
|---|---|---|---|
| Scout (step 2) | list, filter, disk check, write transcripts verbatim, keyword count | mid | `model: "sonnet"` |
| Note — `wispr` (Ready-Summary Path) | copy summary + transcript 1:1, small STATUS/_index updates | cheap | `model: "haiku"` |
| Note — `quill` (full analysis) | analyse transcript into a structured Polish note, decisions, todos | mid | `model: "sonnet"` |

Other agents (opencode, codex, kilo) use their own equivalent of these tiers. The parent session keeps its own model: it only aggregates and asks. Wiki ingest (step 10) already picks its own cheap writers.

The scout writes every transcript out through the Write tool, so transcript length becomes output tokens. That is why it should never run on the top tier.

Parse each subagent's JSON result. A subagent that errors or returns `status: error` does not stop the others.

**Validate before accepting** a `status: ok` result: `registry_entry.note_ref` must match `^projects/<project>/notes/[^/]+\.md$` for the project the subagent was given, and that file plus its `notes/log/*.txt` transcript must exist on disk. A result that fails either check is downgraded to `status: error` with reason `wrong-path: <note_ref>` — its registry entry is NOT appended and it is reported in step 7.3. Never accept a note written under `projects/<project>/projects/` or any other directory.

### 7. Aggregate

1. For every `status: ok` result: append its `registry_entry` to `projects/.processed_transcripts.json` `processed` array (plus one entry per `also_ids` pair, same `note_ref`, so the duplicate recording never resurfaces); update `last_updated` to today.
2. Delete tmp files of meetings that were listed but NOT selected. (Selected+ok ones were moved into `log/` by the subagent; selected+failed ones stay for retry.)
3. Report failures explicitly: meeting title + reason + "tmp transcript kept, retry with /pavilio-note-batch or /pavilio-note".

### 8. Combined Todoist selection

Show one numbered markdown list of all `todos` from all ok results (pick-several shape in [[pavilio-ask]]), the project as a prefix so numbering stays continuous:

```markdown
TODOs:

1. **[ch] Fix checkout footer** — PR needed for footer component
2. **[northwind] Review API draft** — comment on the unified API proposal
```

Ask which numbers to add to Todoist. Add selected per [[pavilio-todo]] (Todoist project `Pavilio`, todo section, project prefix): content `"[project] Short title"`, description = longer description, due today. Then ask if the user wants any other tasks added.

### 9. Single commit

```bash
git add projects/
git commit -m "notes: batch-process <N> meetings (<project list>)"
git push
```

### 10. Wiki checkpoint

The fan-out subagents skip pavilio-note's wiki checkpoint (several notes of one project would race
that wiki's ingest lock), so the parent runs it once per project after the commit:

1. For each project with at least one `status: ok` note: no `projects/<project>/wiki/` → one hint
   line `/pavilio-wiki-migrate <project>` builds the wiki, nothing else. Otherwise collect the
   project's new note paths that `scripts/wiki pending <project> --only notes/<file>.md` still lists.
2. One ingest per project, all of that project's notes in one run — `/pavilio-wiki <project> ingest
   projects/<project>/notes/<a>.md projects/<project>/notes/<b>.md …` per [[pavilio-wiki]] § Ingest
   (it locks, writes and commits only `wiki/`). **One project at a time:** the wiki lock is per
   project, but every ingest commits through the workspace's one git index — two at once race
   `.git/index.lock`, and one's commit can sweep in the other's staged `wiki/` files.
3. `git push` once after the last ingest has reported — each ingest commits but none pushes, and
   step 9's push ran before them.
4. Report one line per project (the ingest's checkpoint report). A failed or skipped ingest leaves
   the notes pending for the next catch-up (session-start or `/pavilio-wiki <project> ingest`) —
   it never fails the batch.

### 11. Final report

End with one list item per processed (`status: ok`) note, as a panel link per
[[pavilio-panel-links]] built from its `note_ref`, e.g.
`- [Team Slack note](/project/my-app/notes?file=my-app%2Fnotes%2F2026-10-30_00-00-00_team_slack.md) (Pavilio panel)`.
Repeat the step 7.3 failures and the step 10 wiki lines below the list.

## Rules

- The registry is a cache, not the source of truth — note files on disk are. Never offer a meeting for processing when a matching note already exists; backfill the registry instead.
- Never fetch a transcript twice — the scout's tmp file is the only fetch; the note subagent moves it into `log/`.
- Never let transcript content into the main conversation — only the scout's compact JSON table and the subagents' JSON results.
- Registry and git are touched ONLY by this skill (parent), never by the fan-out subagents.
- Every connected notetaker (Quill, Wispr Flow) is checked; missing ones are skipped, never fatal. Dedup is always by `(source, source_id)`.
