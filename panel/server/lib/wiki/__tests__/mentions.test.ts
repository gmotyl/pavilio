import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, dirname } from "path";

import { countMentions, isHighTrust } from "../mentions";
import { walkWikiPages } from "../pages";

let projectDir = "";

function write(rel: string, text: string) {
  const abs = join(projectDir, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text);
}

/** A wiki page referencing the given slugs in its frontmatter. */
function page(type: string, refs: { entities?: string[]; concepts?: string[] }) {
  const lines = [`type: ${type}`, "description: d"];
  if (refs.entities) lines.push(`entities: [${refs.entities.join(", ")}]`);
  if (refs.concepts) lines.push(`concepts: [${refs.concepts.join(", ")}]`);
  return `---\n${lines.join("\n")}\n---\nbody\n`;
}

beforeEach(() => {
  projectDir = mkdtempSync(join(tmpdir(), "wiki-mentions-"));
});

afterEach(() => {
  rmSync(projectDir, { recursive: true, force: true });
});

describe("countMentions", () => {
  it("counts sources and repo pages only", () => {
    write("wiki/sources/2026-10-01-a.md", page("source", { concepts: ["speech"], entities: ["greg"] }));
    write("wiki/repos/pavilio/ARCHITECTURE.md", page("repo", { concepts: ["speech"] }));
    write("wiki/concepts/speech.md", page("concept", { concepts: ["speech"] }));
    write("wiki/entities/greg.md", page("entity", { entities: ["greg"] }));
    write("wiki/overview.md", page("overview", { concepts: ["speech"] }));
    write("wiki/repos/index.md", page("repo-index", { concepts: ["speech"] }));
    write("wiki/raw/x.md", page("source", { concepts: ["speech"] }));

    expect(countMentions(projectDir).slugs).toEqual({
      "concepts/speech": ["repos/pavilio/ARCHITECTURE.md", "sources/2026-10-01-a.md"],
      "entities/greg": ["sources/2026-10-01-a.md"],
    });
  });

  it("qualifies at two sources", () => {
    write("wiki/sources/a.md", page("source", { concepts: ["speech", "lonely"], entities: ["greg"] }));
    write("wiki/sources/b.md", page("source", { concepts: ["speech", "speech"] }));
    write("wiki/repos/pavilio/index.md", page("repo", { entities: ["greg"] }));

    const result = countMentions(projectDir);
    expect(result.slugs["concepts/speech"]).toEqual(["sources/a.md", "sources/b.md"]);
    expect(result.qualifying).toEqual(["concepts/speech", "entities/greg"]);
  });

  it("notes and questions never count", () => {
    write("wiki/sources/a.md", page("source", { concepts: ["speech"] }));
    write("wiki/notes/n.md", page("note", { concepts: ["speech"] }));
    write("wiki/questions/2026-10-02-q.md", page("question", { concepts: ["speech", "other"] }));

    const result = countMentions(projectDir);
    expect(result.slugs).toEqual({ "concepts/speech": ["sources/a.md"] });
    expect(result.qualifying).toEqual([]);
  });

  it("glossary terms qualify with one source", () => {
    write(
      "CONTEXT.md",
      "# Glossary\n\n- **Speech** — spoken answers. See [[wiki/concepts/speech]]\n"
        + "- **Cell** — a terminal. See [[wiki/concepts/cell|Cell]]\n",
    );
    write("wiki/sources/a.md", page("source", { concepts: ["speech", "plain"] }));

    const result = countMentions(projectDir);
    // `cell` has no source at all, so there is nothing to write its page from.
    expect(result.qualifying).toEqual(["concepts/speech"]);
  });

  it("touched narrows qualifying", () => {
    write("wiki/sources/a.md", page("source", { concepts: ["speech", "cells"], entities: ["greg"] }));
    write("wiki/sources/b.md", page("source", { concepts: ["speech", "cells"], entities: ["greg"] }));

    const result = countMentions(projectDir, { touched: ["concepts/speech", "entities/greg", "concepts/nope"] });
    expect(result.qualifying).toEqual(["concepts/speech", "entities/greg"]);
    expect(Object.keys(result.slugs)).toEqual(["concepts/cells", "concepts/speech", "entities/greg"]);
  });

  it("strips wikilink brackets from slugs", () => {
    const linked = (items: string[]) =>
      `---\ntype: source\ndescription: d\nconcepts:\n${items.map((i) => `  - ${i}`).join("\n")}\n---\nbody\n`;
    write("wiki/sources/a.md", linked(["[[wiki/concepts/speech]]", "[[wiki/entities/greg|Greg]]"]));
    write("wiki/sources/b.md", linked(["[[speech]]", "'[[concepts/cells.md]]'"]));
    write("wiki/sources/c.md", linked(["concepts/speech", "cells"]));

    expect(countMentions(projectDir).slugs).toEqual({
      "concepts/cells": ["sources/b.md", "sources/c.md"],
      "concepts/speech": ["sources/a.md", "sources/b.md", "sources/c.md"],
      "entities/greg": ["sources/a.md"],
    });
  });

  it("uses pre-walked pages instead of walking again", () => {
    write("wiki/sources/a.md", page("source", { concepts: ["speech"] }));
    write("wiki/sources/b.md", page("source", { concepts: ["speech"] }));
    const pages = walkWikiPages(join(projectDir, "wiki")).filter((p) => p.path !== "sources/b.md");
    expect(countMentions(projectDir, { pages }).slugs).toEqual({ "concepts/speech": ["sources/a.md"] });
  });

  it("one high-trust source qualifies a slug for create", () => {
    write("wiki/sources/note-2026-10-01-standup.md", page("source", { concepts: ["speech"] }));
    write("wiki/sources/progress-2026-10-02.md", page("source", { concepts: ["relay"] }));

    expect(countMentions(projectDir).qualifying).toEqual(["concepts/speech"]);
  });
});

describe("isHighTrust", () => {
  it("isHighTrust accepts note memo adr file snippet kinds and rejects others", () => {
    for (const kind of ["note", "memo", "adr", "file", "snippet"]) {
      expect(isHighTrust(`wiki/sources/${kind}-x.md`)).toBe(true);
      expect(isHighTrust(`sources/${kind}-2026-10-01-y.md`)).toBe(true);
    }
    for (const path of [
      "wiki/sources/progress-x.md",
      "wiki/sources/article-x.md",
      "wiki/sources/youtube-x.md",
      "wiki/sources/notes-x.md",
      "wiki/sources/note.md",
      "wiki/notes/note-x.md",
      "wiki/repos/pavilio/note-x.md",
    ]) {
      expect(isHighTrust(path)).toBe(false);
    }
  });

  it("isHighTrust reads the kind from a sources/<kind>/ subdirectory", () => {
    expect(isHighTrust("wiki/sources/note/2026-10-01-x.md")).toBe(true);
    expect(isHighTrust("sources/memo/y.md")).toBe(true);
    expect(isHighTrust("wiki/sources/article/z.md")).toBe(false);
  });

  it("isHighTrust rejects every index.md page", () => {
    expect(isHighTrust("sources/note/index.md")).toBe(false);
    expect(isHighTrust("wiki/sources/note/index.md")).toBe(false);
    expect(isHighTrust("sources/index.md")).toBe(false);
  });
});
