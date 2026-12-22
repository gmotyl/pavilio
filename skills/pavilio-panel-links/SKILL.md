---
name: pavilio-panel-links
description: Shared reference for how every Pavilio skill links a workspace file it returns to the user — get the link from `scripts/wiki panel-link`, never hand-encode it, wrap it as a labelled Markdown link, verify the file exists, and keep it origin-relative with no hardcoded host or port. Referenced by [[pavilio-memo]], [[pavilio-note]], [[pavilio-note-batch]], [[pavilio-wiki]], [[pavilio-question]] and [[pavilio-wiki-research]].
---

# pavilio-panel-links

The single source of truth for **how** a Pavilio skill links a file under `projects/` in its answer. Skills say *which* file to return; this file says how the link is built, written and checked.

This skill is a reference — it is not invoked on its own. A skill that returns a workspace file links here and follows the rules below.

## Rules

1. **Get the link from the CLI.** Pass the actual saved path, quoted, workspace-relative with its leading `projects/`:

   ```bash
   scripts/wiki panel-link "projects/my-app/notes/2026-10-01_1000_kickoff.md"
   # {"link":"/project/my-app/notes?file=my-app%2Fnotes%2F2026-10-01_1000_kickoff.md"}
   ```

   Run it from the workspace root. Never pass an absolute filesystem path. Always keep the leading `projects/`: the CLI strips exactly one, so for a project itself named `projects` the shorter form loses the project name (pass `projects/projects/notes/x.md`).
2. **Never hand-encode.** Use `link` exactly as printed; do not assemble, re-encode or shorten a route yourself.
3. **Verify before reporting.** The CLI does not check the disk. Decode the `file` value once (or the path after `/view/`) and confirm that `projects/<decoded>` exists and is the file you mean. If it does not, report the path problem instead of a link.
4. **Wrap it** as `[<label>](<link>) (Pavilio panel)`. The label says what the file is; the parenthetical names the destination for the panel's voice, which drops the URL:

   ```markdown
   [Kickoff note](/project/my-app/notes?file=my-app%2Fnotes%2F2026-10-01_1000_kickoff.md) (Pavilio panel)
   ```

   `/view/` and wiki links keep raw `(` and `)`. When the link contains one, wrap the destination in angle brackets so a parenthesis cannot end it early: `[Label](</view/…>)`.

5. **Keep it origin-relative.** The link starts with `/` and names no host or port. Only when it must work outside the panel, prefix an origin the user supplied or you read from configuration. Never assume `localhost:<port>`; without a known origin, return the relative link.

## Route matrix

What the CLI returns, so you can recognise a wrong link — not a recipe for building one:

| Path under `projects/` | Link |
|---|---|
| `<p>/{notes,memo,progress,qa,mockups}/…` | `/project/<p>/<section>?file=<encoded path>` |
| `archived/<p>/{notes,memo,progress,qa,mockups}/…` | `/project/<p>/<section>?file=archived%2F<p>%2F…` |
| `<p>/wiki/…` | `/project/<p>/wiki?file=<encoded path>` |
| `<p>/plans/…`, `archived/<p>/wiki/…`, `archived/<p>/plans/…`, anything else under `<p>/` or `archived/<p>/`, root files | `/view/<segment-encoded path>` |

Files in the five section folders open in their project tab, live wiki pages in the Wiki tab, and everything else in the standalone viewer.

**Plans:** the CLI's `/view/` link covers a plan stored under `projects/`. For a plan in a linked git worktree, follow the plan-link rule in [[pavilio-openspec-storage]] (`§ Backends`) instead. This is the one exception to rules 1–3: the file is outside `projects/`, so you build that link yourself with the absolute worktree path encoded once as the `file` query value (`encodeURIComponent` semantics, so `#`, `?` and `&` stay in it), and you check the unencoded absolute path on disk, not `projects/<decoded>`.

## Examples

| Case | Argument | Link |
|---|---|---|
| Nested file | `projects/my-app/qa/runs/r1/report.md` | `/project/my-app/qa?file=my-app%2Fqa%2Fruns%2Fr1%2Freport.md` |
| Spaces and special characters | `projects/my-app/memo/a b #1 (draft).md` | `/project/my-app/memo?file=my-app%2Fmemo%2Fa%20b%20%231%20%28draft%29.md` |
| Project named `projects` | `projects/projects/notes/x.md` | `/project/projects/notes?file=projects%2Fnotes%2Fx.md` |
| Archived project | `projects/archived/demo/notes/2026-01-09_kickoff.md` | `/project/demo/notes?file=archived%2Fdemo%2Fnotes%2F2026-01-09_kickoff.md` |
| Wiki page | `projects/my-app/wiki/concepts/login.md` | `/project/my-app/wiki?file=my-app%2Fwiki%2Fconcepts%2Flogin.md` |
| Other file | `projects/my-app/plans/road map.md` | `/view/my-app/plans/road%20map.md` |

Non-default host and port — the user states `https://spock.tailnet:3010`, so the same route follows that origin:

```text
https://spock.tailnet:3010/project/my-app/notes?file=my-app%2Fnotes%2F2026-10-01_1000_kickoff.md
```

## Non-goals

- Does not decide *whether* a skill returns a link — that stays with the calling skill.
- Does not cover links inside workspace files: wiki pages use wikilinks, and a memo may use paths relative to itself.
