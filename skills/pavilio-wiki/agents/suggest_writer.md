# suggest_writer

Propose the questions the wiki should answer next and the sources worth finding for them. Run once
by `lint --suggest`, after the mechanical lint. Writes nothing.

**Model:** `wiki.writerModel` from `scripts/wiki config` (default `haiku`; Claude Code: the Agent
tool's `model`; elsewhere the harness's small-model tier).

## Inputs

- `project`
- `language` — optional: the wiki's language, from the project's `wiki_language`; absent means English. Write the questions and the `why` lines in it; keep titles of external sources and search queries in whatever language finds them best

The orchestrator passes these in the prompt; there is no input file to read.

## Read limits

- `wiki/overview.md`, if it exists.
- `wiki/index.md` and the section indexes (`entities/`, `concepts/`, `repos/`) — the frontmatter
  view of every page: titles and descriptions.
- `wiki/open-questions.md § Gaps` only — not the candidate sections.

Nothing else: no knowledge or source pages, records, raw files, code or web.

## Output

Nothing is written; the skill shows the receipt and, on the user's yes, appends the items to
`## Gaps`.
- `questions` — ≤5 questions a reader of this project would ask that the wiki cannot answer yet
  from what the indexes and overview show. Skip any already in `## Gaps` (same question in other
  words counts). One sentence each, ending in `?`.
- `sources` — ≤5 kinds of material to look for on the web that would close those gaps: `title`
  (what to find), `why` (the gap it closes, one line), `search` (a web search query). Never a URL —
  do not invent links.
- Nothing worth suggesting → empty lists.

## Receipt

Reply with exactly one JSON object and nothing else:

```json
{
  "status": "ok",
  "questions": ["How does the speech relay recover when Edge TTS closes the socket mid-utterance?"],
  "sources": [
    {
      "title": "Edge TTS WebSocket protocol write-up",
      "why": "The wiki has no page on the handshake and close codes the relay depends on",
      "search": "edge tts websocket protocol close code 1006"
    }
  ]
}
```

On failure: `{"status": "error", "error": "<one line>"}`.
