# How the project wiki works

Each project can keep a wiki under `projects/<p>/wiki/` that agents write and maintain for you.
You add material and ask questions; cheap writer agents turn records into pages, and the wiki
grows with every ingest instead of being re-read from scratch each time.

The idea comes from Andrej Karpathy's "LLM Wiki":
https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f

## Three layers

- **Raw** — the records themselves: meeting notes, memos, ADRs, progress files, archived changes,
  plus snapshots of outside material in `wiki/raw/` (articles, YouTube transcripts, Confluence,
  Jira, quoted snippets, cloned repos). Written once; snapshots and clones may be refreshed.
- **Wiki pages** — `sources/` (one page per record), `entities/` (people, services,
  repositories, organisations), `concepts/` (ideas, techniques, processes), `repos/` (code),
  `overview.md`, `questions/`, `notes/`, `open-questions.md` and `log.md`.
- **Schema** — the rules the writers follow: `CONVENTIONS.md` (layout, thresholds, links,
  reading ladder), `PAGES.md` (page shapes) and `agents/*.md` (one file per writer).

## Modes

- `/pavilio-wiki [project] "<question>"` — **query** (the default). Walks the reading ladder,
  answers with links to the pages it used, and leaves a question page behind. Never ingests.
- `/pavilio-wiki [project] ingest [<input>…]` — **ingest** files, URLs, repos or quoted text.
  No input = every record not yet in the wiki.
- `/pavilio-wiki [project] ingest --discuss <input>` — one input only, not a repo: you get 3–5 takeaways
  first and say what to emphasise or drop, then the normal ingest runs.
- `/pavilio-wiki [project] lint` — a health report (broken links, orphans, stale pages, …).
  Writes nothing.
- `/pavilio-wiki [project] lint --suggest` — lint, then up to five questions the wiki cannot
  answer yet and five kinds of sources worth finding. Added to `## Gaps` only if you say yes.
- `/pavilio-wiki [project] resolve` — goes through open contradictions one at a time. You pick:
  first claim holds, second holds, both (scoped), or skip. Your answer is saved as a snippet and
  ingested, so the pages change through the normal writers.
- `/pavilio-wiki ingest knowledge` (or `/pavilio-wiki-ingest-knowledge`) — the **harvest**:
  moves findings that hold beyond one project into the shared `knowledge` wiki, and group-wide
  findings into the group's wiki.
- `/pavilio-wiki help` — this page.
- `/pavilio-wiki-migrate <project>` — backfills a wiki from a project's whole history.
- `/pavilio-wiki-research <topic>` — builds a research wiki from web sources, round by round.

## When a page gets written

A person or concept page appears only when enough sources mention it. There are two trust tiers,
read from the source page's kind:

- **High-trust** — meeting notes, memos, ADRs, your own files and quoted snippets (resolution
  snippets too). **One** mention is enough, and the writer keeps everything durable: every named
  person and topic, every decision with its reason, every action item with its owner.
- **Ordinary** — progress files, archived changes, context snapshots, articles, YouTube,
  Confluence, Jira, repos.
  It takes **two** different sources, and the writer keeps only the main points.

Questions and notes never count: they are built from the wiki, so the wiki cannot confirm itself.
A term the project glossary (`CONTEXT.md`) links to a concept page needs only one source.

## The Records section

Every person and concept page ends with a generated `## Records` list: the meetings, notes and
other records behind it (in a knowledge or group wiki, the origin projects' records), newest
first, plus `### Related answers` (questions and notes that link the page). Source pages end
with `## Cited by`. Nobody writes these by hand — `scripts/wiki index` regenerates them on every
run.

## How a question is answered (the reading ladder)

1. `CONTEXT.md`, the glossary.
2. `wiki/index.md`, the sections.
   - 2b. On a large wiki (more than `searchMinPages`, default 300) with `qmd` installed, a qmd
     search picks the pages instead. No qmd or no hit → the ladder carries on as usual.
3. Up to two section indexes.
4. Up to three pages, knowledge pages before source pages.
5. Repo pages, only for code questions.
6. Other projects' wikis the page links to; research claims are marked unverified.
7. The group wiki, then the shared `knowledge` wiki.

It stops as soon as the question is answered, and says so when the wiki does not know.

## Where the loose ends live

All in `wiki/open-questions.md`:

- `## Gaps` — questions the wiki could not answer, term collisions (one word, two meanings),
  and accepted `lint --suggest` items.
- `## Contradictions` — two sources that disagree, found during ingest or harvest. Ingest and
  harvest reports end with `Contradictions open: <n>`; run `resolve` to settle them.
- `## Knowledge candidates` / `## Group candidates` — findings waiting for the next harvest.

`log.md` records every run: ingest (with the source title), query, resolve, lint suggestions
and harvest.
