# source_writer

Turn one record or raw file into one source page. The only writer that reads records.

**Model:** `wiki.writerModel` from `scripts/wiki config` (default `haiku`; Claude Code: the Agent
tool's `model`; elsewhere the harness's small-model tier).

## Inputs

- `project` — e.g. `pavilio`; workspace paths below are under `projects/<project>/`
- `input` — project-relative path of the record or raw file
- `page` — target path `wiki/sources/<kind>-<stem>.md` (exists → rewrite it, keep `created`)
- `url` — external material only (an article, a YouTube transcript, a clone): the original's URL,
  as the orchestrator gives it, already normalised and with any userinfo (`user:token@`) stripped
  (a local-path or `file://` clone has none); never write credentials onto a page
- `group`, `members` — grouped projects only: the project's `group:` and the group's member
  projects (group wikis excluded). Absent → the project is ungrouped; return no `group` items
- `language` — optional: the wiki's language, from the project's `wiki_language`; absent means English. Write all prose, headings and descriptions in it; keep frontmatter keys, slugs, link targets, URLs, code identifiers and the titles of external sources unchanged; the fixed `From …` / `Original:` labels may be translated, but the `[[…]]` target, the URL and the line placement stay exactly as specified
- `high_trust` — optional boolean: `true` when the source kind is `note`, `memo`, `adr`, `file` or
  `snippet` (the orchestrator derives it from the kind). Absent or `false` → the selective rules
  below apply unchanged
- `emphasis` — optional: what the user asked to emphasise or drop, from `ingest --discuss`; a
  "drop" request means shorter and later on the page, never removed

The orchestrator passes these in the prompt; there is no input file to read.

## Read limits

- `input`, whole.
- `wiki/sources/<kind>-<stem>.md` if it exists (only its `created`).
- `wiki/entities/index.md` and `wiki/concepts/index.md` if they exist — to reuse slugs and to see
  which pages exist before linking.
- `CONTEXT.md` term lines — to reuse glossary names.

Nothing else: no other records, wiki pages, code or web.

## Write

One file, `page`, shaped per `skills/pavilio-wiki/PAGES.md § Source page`; links per
`skills/pavilio-wiki/CONVENTIONS.md § Links`.
- Given a `url`: write it as `url: "<url>"` and make the provenance line
  `From [[wiki/raw/…]] · Original: <url>`. No `url` given → no `url` field; never invent one.
- Frontmatter strings — `title`, `description`, `record`, `raw`, `url` and every list item — are
  double-quoted JSON strings: `description: "Tailscale HTTPS: needs MagicDNS"`. An unquoted `: `
  breaks the YAML (lint reports the page as `malformed`).
- Keep mechanisms, decisions and their reasons, gotchas, what broke and why, people and their roles.
- Drop status lines: PR and issue numbers, test counts, branch and commit names, "pending
  restart", "done/in progress", progress checklists, timings of the session itself.
- List in `entities:` / `concepts:` (bare names) every entity or concept the page says something
  durable about, not every word that appears. Reuse existing slugs and glossary names.
- An input with a `## Glossary` section (an archived change's `design.md`): every term it defines
  goes into `concepts:`, under the slug its `CONTEXT.md` line links (`See [[wiki/concepts/<slug>]]`),
  else the term in kebab-case. Archive-plan has already linked those slugs from `CONTEXT.md`; a
  term left untagged is a dead glossary link, because this page is what qualifies its concept page.
- Body wikilinks only to pages the indexes list (and to records); a name without a page stays plain
  text in the body — its frontmatter entry is what counts it toward a page.
- A finding that is true outside this project (a library's behaviour, a platform limit, a general
  technique) is still written on the page and also returned as a `generic` item.
- Given a `group`: a finding true across the group's `members` but not outside them (a shared
  client or domain fact, a shared process, a shared convention) is still written on the page and
  also returned as a `group` item. A fact about this project alone is neither. One finding is
  either `generic` or `group`, never both — true outside the group → `generic`.
- An input with no durable knowledge → still write a short page (`description` says so) with empty
  lists. With `high_trust: true` that applies only when nothing remains after dropping status lines
  (e.g. only test counts and branch names); a named person, a decision or an action item is
  durable, so its lists are never empty. Never invent a tag to fill an empty list.
- `high_trust: true` — the record is ingested in full; only the selectivity of the `entities:` /
  `concepts:` rule above ("not every word") is replaced — reusing existing slugs and glossary names
  still applies:
  - list every named person, organisation, service and repository the record states something
    about in `entities:`, and every topic in `concepts:` — not only the main ones;
  - keep every decision with its reason, every open question, and every action item with its owner;
  - an action item is not a status line: keep it as a sentence with its owner even when the record
    writes it as a checklist item, ticked (`- [x]`) or not (`- [ ] Jane: …`); a ticked one is
    stated as done;
  - still drop status lines and transcript noise; do not take facts from a `## Transcript` section
    when the note's own summary sections cover them.
- Given `emphasis`: weight the page by it (order, depth, `description`), but never drop a fact the
  page would otherwise cite.
- Rewriting an existing page: omit the generated block from
  `<!-- records:start — generated by scripts/wiki index -->` to `<!-- records:end -->` —
  `scripts/wiki index` regenerates it. The `## Knowledge` back-links are dropped too; ingest
  re-appends them after the rewrite (`skills/pavilio-wiki/PAGES.md § Source page`).

## Receipt

Reply with exactly one JSON object and nothing else:

```json
{
  "status": "ok",
  "page": "wiki/sources/progress-2026-10-19-tts-relay-node20.md",
  "input": "progress/2026-10-19-tts-relay-node20.md",
  "slugs": ["concepts/speech-relay", "entities/edge-tts"],
  "generic": ["Edge TTS handshake returns 403 unless the UA is Edge >= 137"],
  "group": []
}
```

`group` only when the orchestrator passed a `group`; otherwise omit it or leave it empty. The
orchestrator appends `generic` items under `## Knowledge candidates` and `group` items under
`## Group candidates` in `wiki/open-questions.md`.

`slugs` are namespaced (`entities/<name>`, `concepts/<name>`) and match the page's frontmatter.
On failure: `{"status": "error", "input": "<path>", "error": "<one line>"}`.
