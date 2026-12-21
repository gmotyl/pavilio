import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from "fs";
import { tmpdir } from "os";
import { join, dirname } from "path";

import { applyRecordsBlocks, RECORDS_END, RECORDS_START } from "../records";
import { extractWikiLinks } from "../wikilinks";

let tmpRoot = "";
let wikiDir = "";

function write(rel: string, text: string) {
  const abs = join(wikiDir, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text);
}

const read = (rel: string) => readFileSync(join(wikiDir, rel), "utf8");

function page(fm: Record<string, string>, body = "") {
  const lines = Object.entries(fm).map(([k, v]) => `${k}: ${v}`);
  return `---\n${lines.join("\n")}\n---\n${body}`;
}

/** The generated block of a page, or null when it has none. */
function block(rel: string): string | null {
  const text = read(rel);
  const start = text.indexOf(RECORDS_START);
  if (start === -1) return null;
  return text.slice(start, text.indexOf(RECORDS_END) + RECORDS_END.length);
}

const listLines = (text: string | null) => (text ?? "").split("\n").filter((l) => l.startsWith("- "));

/** Writes a file relative to the project dir (the wiki's parent), e.g. a record. */
function writeProject(rel: string, text: string) {
  const abs = join(dirname(wikiDir), rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text);
}

function noteSource(slug: string, record: string, title: string, extra: Record<string, string> = {}) {
  writeProject(record, `# ${title}\n`);
  write(`sources/${slug}.md`, page({ type: "source", title: JSON.stringify(title), record: JSON.stringify(record), ...extra }, `# ${title}\n\nFrom [[${record.replace(/\.md$/, "")}]]\n`));
}

beforeEach(() => {
  tmpRoot = mkdtempSync(join(tmpdir(), "wiki-records-"));
  wikiDir = join(tmpRoot, "proj", "wiki");
  mkdirSync(wikiDir, { recursive: true });
});

afterEach(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
});

describe("applyRecordsBlocks", () => {
  it("knowledge page lists records newest first", () => {
    noteSource("note-a", "notes/2026-11-03_10-00-00_kickoff.md", "Kickoff");
    noteSource("note-b", "notes/2026-12-01_15-01-50_side_menu.md", "Side Menu Ownership");
    noteSource("note-c", "notes/2026-11-26_09-00-00_wallet.md", "Wallet entry point");
    write(
      "entities/jane-doe.md",
      page(
        {
          type: "entity",
          sources: JSON.stringify(["wiki/sources/note-a.md", "wiki/sources/note-b.md", "wiki/sources/note-c.md"]),
        },
        "# Jane Doe\n\nPM.\n",
      ),
    );

    const result = applyRecordsBlocks(wikiDir);

    expect(result.changed).toContain("entities/jane-doe.md");
    const text = read("entities/jane-doe.md");
    expect(text.trimEnd().endsWith(RECORDS_END)).toBe(true);
    expect(block("entities/jane-doe.md")).toContain("## Records");
    expect(listLines(block("entities/jane-doe.md"))).toEqual([
      "- 2026-12-01 — [[notes/2026-12-01_15-01-50_side_menu|Side Menu Ownership]]",
      "- 2026-11-26 — [[notes/2026-11-26_09-00-00_wallet|Wallet entry point]]",
      "- 2026-11-03 — [[notes/2026-11-03_10-00-00_kickoff|Kickoff]]",
    ]);
    expect(block("entities/jane-doe.md")).not.toContain("### Related answers");
  });

  it("outside material links its original url", () => {
    write(
      "sources/article-edge.md",
      page({
        type: "source",
        title: '"Edge TTS limits"',
        created: "2026-10-05",
        raw: '"wiki/raw/article-edge.md"',
        url: '"https://example.com/edge"',
      }),
    );
    write("sources/snippet-x.md", page({ type: "source", title: '"A snippet"', created: "2026-10-07", raw: '"wiki/raw/snippet-x.md"' }));
    write(
      "concepts/speech.md",
      page({ type: "concept", sources: JSON.stringify(["wiki/sources/article-edge.md", "wiki/sources/snippet-x.md"]) }, "# Speech\n"),
    );

    applyRecordsBlocks(wikiDir);

    expect(listLines(block("concepts/speech.md"))).toEqual([
      "- 2026-10-07 — [[wiki/raw/snippet-x|A snippet]]",
      "- 2026-10-05 — [Edge TTS limits](https://example.com/edge)",
    ]);
  });

  it("duplicate records are listed once", () => {
    noteSource("note-a", "notes/2026-11-03_kickoff.md", "Kickoff");
    noteSource("note-a2", "notes/2026-11-03_kickoff.md", "Kickoff again");
    write(
      "concepts/x.md",
      page({ type: "concept", sources: JSON.stringify(["wiki/sources/note-a.md", "wiki/sources/note-a2.md"]) }, "# X\n"),
    );

    applyRecordsBlocks(wikiDir);

    expect(listLines(block("concepts/x.md"))).toHaveLength(1);
  });

  it("related answers list linking notes and questions", () => {
    noteSource("note-a", "notes/2026-11-03_kickoff.md", "Kickoff");
    write("concepts/side-menu.md", page({ type: "concept", sources: '["wiki/sources/note-a.md"]' }, "# Side menu\n"));
    write("concepts/other.md", page({ type: "concept", sources: '["wiki/sources/note-a.md"]' }, "# Other\n"));
    write("notes/side-menu.md", page({ type: "note", title: '"Side menu notes"' }, "See [[wiki/concepts/side-menu]].\n"));
    write(
      "questions/2026-12-05-side-menu-owner.md",
      page({ type: "question" }, "# Who owns the side menu?\n\n## Cited\n- [[wiki/concepts/side-menu|Side menu]]\n"),
    );
    // A source page linking the concept is not an answer.
    write("sources/note-b.md", page({ type: "source", record: '"notes/2026-11-04_b.md"' }, "[[wiki/concepts/side-menu]]\n"));

    applyRecordsBlocks(wikiDir);

    const text = block("concepts/side-menu.md")!;
    const answers = text.slice(text.indexOf("### Related answers"));
    expect(text).toContain("### Related answers");
    expect(listLines(answers)).toEqual([
      "- [[wiki/notes/side-menu|Side menu notes]]",
      "- [[wiki/questions/2026-12-05-side-menu-owner|Who owns the side menu?]]",
    ]);
    expect(block("concepts/other.md")).not.toContain("### Related answers");
  });

  it("source page gets cited-by below knowledge backlinks", () => {
    write(
      "sources/note-x.md",
      page({ type: "source", title: '"Note X"', record: '"notes/2026-11-03_x.md"' }, "# Note X\n\nBody.\n\n## Knowledge\n- [[knowledge:wiki/entities/edge-tts]]\n"),
    );
    write("concepts/zeta.md", page({ type: "concept", title: '"Zeta"', sources: '["wiki/sources/note-x.md"]' }, "# Zeta\n"));
    write("concepts/alpha.md", page({ type: "concept", title: '"Alpha"', sources: '["wiki/sources/note-x.md"]' }, "# Alpha\n"));

    applyRecordsBlocks(wikiDir);

    const text = read("sources/note-x.md");
    expect(text.indexOf("## Knowledge")).toBeGreaterThan(-1);
    expect(text.indexOf(RECORDS_START)).toBeGreaterThan(text.indexOf("- [[knowledge:wiki/entities/edge-tts]]"));
    expect(block("sources/note-x.md")).toContain("## Cited by");
    expect(listLines(block("sources/note-x.md"))).toEqual(["- [[wiki/concepts/alpha|Alpha]]", "- [[wiki/concepts/zeta|Zeta]]"]);
    expect(text.trimEnd().endsWith(RECORDS_END)).toBe(true);
  });

  it("empty list removes the block", () => {
    noteSource("note-a", "notes/2026-11-03_kickoff.md", "Kickoff");
    write("concepts/x.md", page({ type: "concept", sources: '["wiki/sources/note-a.md"]' }, "# X\n\nBody.\n"));
    write("concepts/lonely.md", page({ type: "concept" }, "# Lonely\n"));
    applyRecordsBlocks(wikiDir);
    expect(block("concepts/x.md")).not.toBeNull();
    expect(block("sources/note-a.md")).not.toBeNull();
    expect(block("concepts/lonely.md")).toBeNull();

    // The concept drops its only source: both blocks go away.
    write("concepts/x.md", read("concepts/x.md").replace('sources: ["wiki/sources/note-a.md"]', "sources: []"));
    const result = applyRecordsBlocks(wikiDir);

    expect(result.changed.sort()).toEqual(["concepts/x.md", "sources/note-a.md"]);
    expect(block("concepts/x.md")).toBeNull();
    expect(block("sources/note-a.md")).toBeNull();
    expect(read("concepts/x.md").endsWith("Body.\n")).toBe(true);
  });

  it("rerun is idempotent", () => {
    noteSource("note-a", "notes/2026-11-03_kickoff.md", "Kickoff");
    write("concepts/side-menu.md", page({ type: "concept", sources: '["wiki/sources/note-a.md"]' }, "# Side menu\n"));
    write("notes/side-menu.md", page({ type: "note" }, "# Side menu notes\n\n[[wiki/concepts/side-menu]]\n"));
    applyRecordsBlocks(wikiDir);
    const files = ["concepts/side-menu.md", "sources/note-a.md", "notes/side-menu.md"];
    const first = files.map(read);

    expect(applyRecordsBlocks(wikiDir).changed).toEqual([]);
    expect(files.map(read)).toEqual(first);
  });

  it("source page without record or raw is skipped", () => {
    write("sources/broken.md", page({ type: "source", title: '"Broken"', created: "2026-10-01" }, "# Broken\n"));
    noteSource("note-a", "notes/2026-11-03_kickoff.md", "Kickoff");
    write(
      "concepts/x.md",
      page({ type: "concept", sources: JSON.stringify(["wiki/sources/broken.md", "wiki/sources/note-a.md", "wiki/sources/missing.md"]) }, "# X\n"),
    );

    expect(() => applyRecordsBlocks(wikiDir)).not.toThrow();
    expect(listLines(block("concepts/x.md"))).toEqual(["- 2026-11-03 — [[notes/2026-11-03_kickoff|Kickoff]]"]);
  });

  it("repo page source links the repo page, not its raw directory", () => {
    write(
      "repos/widget/overview.md",
      page({ type: "repo", title: '"Widget repo"', created: "2026-10-09", raw: '"wiki/raw/repos/widget"' }, "# Widget repo\n"),
    );
    write("concepts/widget.md", page({ type: "concept", sources: '["wiki/repos/widget/overview.md"]' }, "# Widget\n"));

    applyRecordsBlocks(wikiDir);

    expect(listLines(block("concepts/widget.md"))).toEqual(["- 2026-10-09 — [[wiki/repos/widget/overview|Widget repo]]"]);
  });

  it("generated block links are ignored on the next run", () => {
    noteSource("note-a", "notes/2026-11-03_kickoff.md", "Kickoff");
    write("concepts/x.md", page({ type: "concept", sources: '["wiki/sources/note-a.md"]' }, "# X\n"));
    // A note carrying a stale generated block (e.g. a page moved from concepts/): its block's links
    // are not the note's own and must not make it a related answer of the page they point at.
    write(
      "notes/moved.md",
      page({ type: "note", title: '"Moved"' }, `# Moved\n\n${RECORDS_START}\n## Records\n- [[wiki/concepts/x|X]]\n${RECORDS_END}\n`),
    );

    applyRecordsBlocks(wikiDir);

    expect(block("concepts/x.md")).not.toContain("### Related answers");
  });

  it("record pointing at no file falls back to raw, then url", () => {
    write(
      "sources/article-x.md",
      page({ type: "source", title: '"Article X"', created: "2026-10-05", record: '"article-x-123"', raw: '"wiki/raw/article-x.md"' }),
    );
    write(
      "sources/article-y.md",
      page({ type: "source", title: '"Article Y"', created: "2026-10-04", record: '"notes/gone.md"', url: '"https://example.com/y"' }),
    );
    write("sources/article-z.md", page({ type: "source", title: '"Article Z"', created: "2026-10-03", record: '"article-z"' }));
    write(
      "concepts/x.md",
      page({ type: "concept", sources: JSON.stringify(["wiki/sources/article-x.md", "wiki/sources/article-y.md", "wiki/sources/article-z.md"]) }, "# X\n"),
    );

    applyRecordsBlocks(wikiDir);

    expect(listLines(block("concepts/x.md"))).toEqual([
      "- 2026-10-05 — [[wiki/raw/article-x|Article X]]",
      "- 2026-10-04 — [Article Y](https://example.com/y)",
    ]);
  });

  it("markers quoted in a code fence are page text", () => {
    const quoted = `# How index works\n\n\`\`\`md\n${RECORDS_START}\n## Records\n- example\n${RECORDS_END}\n\`\`\`\n`;
    const uncited = page({ type: "source", title: '"Uncited"', raw: '"wiki/raw/u.md"' }, quoted);
    write("sources/uncited.md", uncited);
    noteSource("note-a", "notes/2026-11-03_kickoff.md", "Kickoff");
    const cited = read("sources/note-a.md") + `\n${quoted}`;
    write("sources/note-a.md", cited);
    write("concepts/x.md", page({ type: "concept", title: '"X"', sources: JSON.stringify(["wiki/sources/note-a.md"]) }, "# X\n"));

    const { changed } = applyRecordsBlocks(wikiDir);

    expect(changed).not.toContain("sources/uncited.md");
    expect(read("sources/uncited.md")).toBe(uncited);
    const withBlock = read("sources/note-a.md");
    expect(withBlock.startsWith(cited.trimEnd())).toBe(true);
    expect(withBlock.endsWith(`${RECORDS_START}\n## Cited by\n- [[wiki/concepts/x|X]]\n${RECORDS_END}\n`)).toBe(true);
    expect(applyRecordsBlocks(wikiDir).changed).toEqual([]);
  });

  it("raw and record spellings of one file share one canonical line", () => {
    write("raw/snippet-2026-10-07-x.md", "snippet\n");
    write("sources/snippet-a.md", page({ type: "source", title: '"Snippet"', created: "2026-10-07", raw: '"raw/snippet-2026-10-07-x.md"' }));
    write("sources/snippet-b.md", page({ type: "source", title: '"Snippet"', created: "2026-10-07", raw: '"wiki/raw/snippet-2026-10-07-x.md"' }));
    writeProject("notes/2026-11-03_kickoff.md", "# Kickoff\n");
    write("sources/note-a.md", page({ type: "source", title: '"Kickoff"', record: '"notes/2026-11-03_kickoff"' }));
    write("sources/note-b.md", page({ type: "source", title: '"Kickoff"', record: '"notes/2026-11-03_kickoff.md"' }));
    const sources = ["snippet-a", "snippet-b", "note-a", "note-b"].map((s) => `wiki/sources/${s}.md`);
    write("concepts/x.md", page({ type: "concept", sources: JSON.stringify(sources) }, "# X\n"));

    applyRecordsBlocks(wikiDir);

    expect(listLines(block("concepts/x.md"))).toEqual([
      "- 2026-11-03 — [[notes/2026-11-03_kickoff|Kickoff]]",
      "- 2026-10-07 — [[wiki/raw/snippet-2026-10-07-x|Snippet]]",
    ]);
  });

  it("resolution snippet cited directly gets a dated line", () => {
    const snippet = "raw/snippet-2026-12-20-resolve-utterance-abc123.md";
    write(snippet, "item, answer, date\n");
    const sources = [`wiki/${snippet}`, "wiki/raw/snippet-2026-12-21-gone.md"];
    write("concepts/utterance.md", page({ type: "concept", sources: JSON.stringify(sources) }, "# Utterance\n"));

    applyRecordsBlocks(wikiDir);

    expect(listLines(block("concepts/utterance.md"))).toEqual([
      "- 2026-12-20 — [[wiki/raw/snippet-2026-12-20-resolve-utterance-abc123|Resolution: utterance]]",
    ]);
  });

  it("titles with pipe or brackets keep the link valid", () => {
    noteSource("note-a", "notes/2026-11-03_kickoff.md", "Kickoff | phase [1]");
    write(
      "sources/article-a.md",
      page({ type: "source", title: '"Edge [beta] | notes"', created: "2026-10-05", raw: '"wiki/raw/article-a.md"', url: '"https://example.com/a"' }),
    );
    write(
      "concepts/x.md",
      page({ type: "concept", title: '"X | [draft]"', sources: '["wiki/sources/note-a.md", "wiki/sources/article-a.md"]' }, "# X\n"),
    );

    applyRecordsBlocks(wikiDir);

    const lines = listLines(block("concepts/x.md"));
    expect(lines).toEqual([
      "- 2026-11-03 — [[notes/2026-11-03_kickoff|Kickoff phase 1]]",
      "- 2026-10-05 — [Edge beta notes](https://example.com/a)",
    ]);
    expect(listLines(block("sources/note-a.md"))).toEqual(["- [[wiki/concepts/x|X draft]]"]);
    for (const line of [...lines, ...listLines(block("sources/note-a.md"))]) {
      if (!line.includes("[[")) continue;
      const links = extractWikiLinks(line);
      expect(links).toHaveLength(1);
      expect(line.endsWith(`${links[0].label}]]`)).toBe(true);
    }
  });

  it("non-markdown record or raw links as a page-relative markdown link, never a wikilink", () => {
    writeProject("notes/log/2026-11-05_transcript.txt", "transcript\n");
    write("sources/note-t.md", page({ type: "source", title: '"Transcript"', record: '"notes/log/2026-11-05_transcript.txt"' }));
    write("raw/data (v2).csv", "a,b\n");
    write("sources/data.md", page({ type: "source", title: '"Data"', created: "2026-10-01", raw: '"raw/data (v2).csv"' }));
    noteSource("note-a", "notes/2026-11-03_kickoff.md", "Kickoff");
    const sources = ["wiki/sources/note-t.md", "wiki/sources/data.md", "wiki/sources/note-a.md"];
    write("concepts/x.md", page({ type: "concept", sources: JSON.stringify(sources) }, "# X\n"));
    write("entities/team/y.md", page({ type: "entity", sources: '["wiki/sources/note-t.md"]' }, "# Y\n"));

    applyRecordsBlocks(wikiDir);

    expect(listLines(block("concepts/x.md"))).toEqual([
      "- 2026-11-05 — [Transcript](../../notes/log/2026-11-05_transcript.txt)",
      "- 2026-11-03 — [[notes/2026-11-03_kickoff|Kickoff]]",
      "- 2026-10-01 — [Data](../raw/data%20%28v2%29.csv)",
    ]);
    expect(listLines(block("entities/team/y.md"))).toEqual(["- 2026-11-05 — [Transcript](../../../notes/log/2026-11-05_transcript.txt)"]);
    expect(extractWikiLinks(block("entities/team/y.md")!)).toEqual([]);
  });

  it("a complete block no longer at the end is healed: removed and appended fresh", () => {
    noteSource("note-a", "notes/2026-11-03_kickoff.md", "Kickoff");
    write("concepts/x.md", page({ type: "concept", title: '"X"', sources: '["wiki/sources/note-a.md"]' }, "# X\n"));
    applyRecordsBlocks(wikiDir);
    const fenced = `\`\`\`md\n${RECORDS_START}\n- example\n${RECORDS_END}\n\`\`\``;
    const displaced = `${read("concepts/x.md")}\n## Later\n\nAppended after the block.\n\n${fenced}\n\nStray ${"marker"} below:\n\n${RECORDS_START}\n`;
    write("concepts/x.md", displaced);

    applyRecordsBlocks(wikiDir);

    const healed = read("concepts/x.md");
    const unfenced = healed.replace(fenced, "");
    expect(unfenced.split(RECORDS_END)).toHaveLength(2);
    expect(healed).toContain(fenced);
    expect(healed).toContain(`Stray marker below:\n\n${RECORDS_START}\n`);
    expect(healed.indexOf("## Later")).toBeLessThan(healed.lastIndexOf(RECORDS_END));
    expect(healed.endsWith(`${RECORDS_START}\n## Records\n- 2026-11-03 — [[notes/2026-11-03_kickoff|Kickoff]]\n${RECORDS_END}\n`)).toBe(true);
    expect(healed).not.toMatch(/\n\n\n/);
    expect(applyRecordsBlocks(wikiDir).changed).toEqual([]);
  });
});

describe("applyRecordsBlocks across projects", () => {
  let root = "";
  const wiki = (project: string) => join(root, project, "wiki");
  const put = (project: string, rel: string, text: string) => {
    const abs = join(wiki(project), rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text);
  };
  const get = (project: string, rel: string) => readFileSync(join(wiki(project), rel), "utf8");
  const records = (rel: string) => {
    const text = get("knowledge", rel);
    const start = text.indexOf(RECORDS_START);
    return start === -1 ? [] : listLines(text.slice(start, text.indexOf(RECORDS_END)));
  };
  const source = (project: string, slug: string, record: string, title: string) => {
    const abs = join(root, project, record);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, `# ${title}\n`);
    put(project, `sources/${slug}.md`, page({ type: "source", title: JSON.stringify(title), record: JSON.stringify(record) }, `# ${title}\n`));
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "wiki-records-xp-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("harvested page lists the origin project's record", () => {
    source("alpha", "note-a", "notes/2026-11-03_10-00-00_kickoff.md", "Kickoff");
    put("knowledge", "concepts/x.md", page({ type: "concept", sources: '["alpha:wiki/sources/note-a.md"]' }, "# X\n"));

    expect(applyRecordsBlocks(wiki("knowledge")).changed).toEqual(["concepts/x.md"]);

    expect(records("concepts/x.md")).toEqual(["- 2026-11-03 — [[alpha:notes/2026-11-03_10-00-00_kickoff|Kickoff]]"]);
    // The origin wiki is never written.
    expect(get("alpha", "sources/note-a.md")).not.toContain(RECORDS_START);
  });

  it("same record dedupes only within one project", () => {
    source("alpha", "note-a", "notes/2026-11-03_kickoff.md", "Kickoff");
    source("alpha", "note-a2", "notes/2026-11-03_kickoff.md", "Kickoff again");
    source("beta", "note-a", "notes/2026-11-03_kickoff.md", "Kickoff");
    put(
      "knowledge",
      "concepts/x.md",
      page({ type: "concept", sources: JSON.stringify(["alpha:wiki/sources/note-a.md", "[[alpha:wiki/sources/note-a2]]", "beta:wiki/sources/note-a.md"]) }, "# X\n"),
    );

    applyRecordsBlocks(wiki("knowledge"));

    expect(records("concepts/x.md")).toEqual([
      "- 2026-11-03 — [[alpha:notes/2026-11-03_kickoff|Kickoff]]",
      "- 2026-11-03 — [[beta:notes/2026-11-03_kickoff|Kickoff]]",
    ]);
  });

  it("origin record pointing at no file falls back to its raw", () => {
    put(
      "alpha",
      "sources/article-x.md",
      page({ type: "source", title: '"Article X"', created: "2026-10-05", record: '"article-x-123"', raw: '"wiki/raw/article-x.md"' }),
    );
    // The record exists in the harvesting project, not in alpha: still missing for alpha's page.
    mkdirSync(join(root, "knowledge"), { recursive: true });
    writeFileSync(join(root, "knowledge", "article-x-123"), "decoy\n");
    put("knowledge", "concepts/x.md", page({ type: "concept", sources: '["alpha:wiki/sources/article-x.md"]' }, "# X\n"));

    applyRecordsBlocks(wiki("knowledge"));

    expect(records("concepts/x.md")).toEqual(["- 2026-10-05 — [[alpha:wiki/raw/article-x|Article X]]"]);
  });

  it("missing project or page is skipped; rerun is byte-stable", () => {
    source("alpha", "note-a", "notes/2026-11-03_kickoff.md", "Kickoff");
    put(
      "knowledge",
      "concepts/x.md",
      page({ type: "concept", sources: JSON.stringify(["alpha:wiki/sources/note-a.md", "alpha:wiki/sources/gone.md", "ghost:wiki/sources/a.md"]) }, "# X\n"),
    );

    applyRecordsBlocks(wiki("knowledge"));
    const first = get("knowledge", "concepts/x.md");

    expect(records("concepts/x.md")).toEqual(["- 2026-11-03 — [[alpha:notes/2026-11-03_kickoff|Kickoff]]"]);
    expect(applyRecordsBlocks(wiki("knowledge")).changed).toEqual([]);
    expect(get("knowledge", "concepts/x.md")).toBe(first);
  });
});
