import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, dirname } from "path";

import {
  addBacklink,
  clearCandidates,
  groupWikiName,
  harvestStatus,
  knowledgeTargets,
  listCandidates,
} from "../harvest";
import { applyRecordsBlocks, RECORDS_END, RECORDS_START } from "../records";

let root = "";

function write(rel: string, text: string) {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text);
}

const read = (rel: string) => readFileSync(join(root, rel), "utf8");

/** The knowledge targets backlinks may point at: `knowledge` (global) plus group wikis. */
function knowledgeWikis(groups: Record<string, string> = { northwind: "northwind-wiki" }) {
  write("projects/knowledge/PROJECT.md", "---\nkind: knowledge\n---\n");
  for (const [group, name] of Object.entries(groups)) {
    write(`projects/${name}/PROJECT.md`, `---\nkind: knowledge\ngroup: ${group}\n---\n`);
  }
}

/** A project with a PROJECT.md and an open-questions.md holding the given candidate lines. */
function project(name: string, candidates: string[], base = "projects") {
  write(`${base}/${name}/PROJECT.md`, "# p\n");
  write(
    `${base}/${name}/wiki/open-questions.md`,
    ["# Open questions", "", "## Gaps", "- 2026-10-20 — gap one", "", "## Knowledge candidates", ...candidates, ""].join(
      "\n",
    ),
  );
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "wiki-harvest-"));
  mkdirSync(join(root, "projects"), { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("harvest", () => {
  it("candidates spans projects and skips knowledge and archived", () => {
    project("alpha", ["- 2026-10-20 — vitest pools share state (from [[wiki/sources/progress-a]])"]);
    project("lab", ["- 2026-10-21 — uv caches wheels (from [[wiki/sources/article-uv]])"]);
    write("projects/lab/PROJECT.md", "---\nkind: research\n---\n# lab\n");
    project("knowledge", ["- 2026-10-21 — knowledge's own line"]);
    project("old", ["- 2026-10-21 — archived line"], "projects/archived");
    project("gone", ["- 2026-10-21 — registry-archived line"]);
    write(".projects.local.md", "| Project | Type |\n| --- | --- |\n| alpha | private |\n\n## Archived Projects\n\n| gone | private |\n");
    write("projects/nowiki/PROJECT.md", "# no wiki\n");

    const { items } = listCandidates(root);
    expect(items.map((i) => i.project).sort()).toEqual(["alpha", "lab"]);
    const alpha = items.find((i) => i.project === "alpha")!;
    expect(alpha).toMatchObject({
      text: "vitest pools share state",
      date: "2026-10-20",
      source: "wiki/sources/progress-a",
    });
    expect(alpha.id).toMatch(/^alpha#[0-9a-f]+$/);
  });

  it("candidates keeps lines without a source", () => {
    project("alpha", ["- 2026-10-20 — a bare finding"]);
    const { items } = listCandidates(root);
    expect(items).toHaveLength(1);
    expect(items[0]).toEqual({
      id: items[0].id,
      project: "alpha",
      text: "a bare finding",
      details: [],
      date: "2026-10-20",
      source: null,
      scope: "generic",
      group: null,
    });
  });

  it("clear-candidates removes only the given lines", () => {
    project("alpha", [
      "- 2026-10-20 — one (from [[wiki/sources/a]])",
      "- 2026-10-20 — two (from [[wiki/sources/b]])",
      "- 2026-10-20 — three",
    ]);
    project("beta", ["- 2026-10-21 — four"]);
    const before = read("projects/alpha/wiki/open-questions.md");
    const betaBefore = read("projects/beta/wiki/open-questions.md");
    const { items } = listCandidates(root);
    const drop = items.filter((i) => i.text === "two" || i.text === "three").map((i) => i.id);

    expect(clearCandidates(root, drop)).toEqual({ removed: 2 });
    expect(read("projects/alpha/wiki/open-questions.md")).toBe(
      before.replace("- 2026-10-20 — two (from [[wiki/sources/b]])\n", "").replace("- 2026-10-20 — three\n", ""),
    );
    expect(read("projects/beta/wiki/open-questions.md")).toBe(betaBefore);
    expect(listCandidates(root).items.map((i) => i.text).sort()).toEqual(["four", "one"]);
  });

  it("candidates are top-level bullets and clear-candidates drops their sub-lines", () => {
    project("alpha", [
      "- 2026-10-20 — parent one",
      "  - a nested detail of one",
      "    continuation of the detail",
      "- 2026-10-20 — parent two",
      "  * nested under two",
    ]);
    const before = read("projects/alpha/wiki/open-questions.md");
    const { items } = listCandidates(root);
    expect(items.map((i) => i.text)).toEqual(["parent one", "parent two"]);

    const one = items.find((i) => i.text === "parent one")!;
    expect(clearCandidates(root, [one.id])).toEqual({ removed: 1 });
    expect(read("projects/alpha/wiki/open-questions.md")).toBe(
      before.replace(
        "- 2026-10-20 — parent one\n  - a nested detail of one\n    continuation of the detail\n",
        "",
      ),
    );
  });

  it("candidates carry their indented details, dedented, with the id of the top line alone", () => {
    project("alpha", [
      "- 2026-10-20 — parent one",
      "  - a nested detail of one",
      "    continuation of the detail",
      "- 2026-10-20 — parent two",
    ]);
    const { items } = listCandidates(root);
    const one = items.find((i) => i.text === "parent one")!;
    expect(one.details).toEqual(["- a nested detail of one", "  continuation of the detail"]);
    expect(items.find((i) => i.text === "parent two")!.details).toEqual([]);

    // Editing a detail keeps the id: it hashes the top-level line only.
    write(
      "projects/alpha/wiki/open-questions.md",
      read("projects/alpha/wiki/open-questions.md").replace("a nested detail of one", "an edited detail"),
    );
    expect(listCandidates(root).items.find((i) => i.text === "parent one")!.id).toBe(one.id);
  });

  it("identical candidate lines get distinct ids and clear one at a time", () => {
    project("alpha", ["- 2026-10-20 — same", "- 2026-10-20 — other", "- 2026-10-20 — same"]);
    const { items } = listCandidates(root);
    const same = items.filter((i) => i.text === "same");
    expect(same).toHaveLength(2);
    expect(same[0].id).not.toBe(same[1].id);

    expect(clearCandidates(root, [same[1].id])).toEqual({ removed: 1 });
    expect(listCandidates(root).items.map((i) => i.text)).toEqual(["same", "other"]);
    expect(listCandidates(root).items[0].id).toBe(same[0].id);
  });

  it("backlink is not suppressed by the same link inside inline code", () => {
    write("projects/alpha/PROJECT.md", "# p\n");
    knowledgeWikis();
    write("projects/alpha/wiki/sources/a.md", "body\n\n## Knowledge\n- e.g. `[[knowledge:wiki/concepts/x]]`\n");
    expect(addBacklink(root, "alpha", "wiki/sources/a.md", "wiki/concepts/x")).toEqual({ added: true });
    expect(read("projects/alpha/wiki/sources/a.md")).toBe(
      "body\n\n## Knowledge\n- e.g. `[[knowledge:wiki/concepts/x]]`\n- [[knowledge:wiki/concepts/x]]\n",
    );
  });

  it("backlink is idempotent", () => {
    write("projects/alpha/PROJECT.md", "# p\n");
    knowledgeWikis();
    write("projects/alpha/wiki/sources/a.md", "---\ntype: source\n---\nbody\n\n## Knowledge\n- [[knowledge:wiki/concepts/x]]\n");
    expect(addBacklink(root, "alpha", "wiki/sources/a.md", "wiki/concepts/vitest")).toEqual({ added: true });
    const once = read("projects/alpha/wiki/sources/a.md");
    expect(once).toBe(
      "---\ntype: source\n---\nbody\n\n## Knowledge\n- [[knowledge:wiki/concepts/x]]\n- [[knowledge:wiki/concepts/vitest]]\n",
    );
    expect(addBacklink(root, "alpha", "wiki/sources/a", "wiki/concepts/vitest")).toEqual({ added: false });
    expect(read("projects/alpha/wiki/sources/a.md")).toBe(once);
  });

  it("backlink creates the Knowledge section", () => {
    write("projects/alpha/PROJECT.md", "# p\n");
    knowledgeWikis();
    write("projects/alpha/wiki/sources/a.md", "---\ntype: source\n---\nbody\n\n## Knowledge candidates\nnot this one");
    expect(addBacklink(root, "alpha", "wiki/sources/a.md", "wiki/entities/uv")).toEqual({ added: true });
    expect(read("projects/alpha/wiki/sources/a.md")).toBe(
      "---\ntype: source\n---\nbody\n\n## Knowledge candidates\nnot this one\n\n## Knowledge\n- [[knowledge:wiki/entities/uv]]\n",
    );
  });

  it("addBacklink writes a group-wiki target", () => {
    write("projects/alpha/PROJECT.md", "# p\n");
    knowledgeWikis();
    write("projects/alpha/wiki/sources/a.md", "body\n\n## Knowledge\n- [[knowledge:wiki/concepts/vat]]\n");
    expect(addBacklink(root, "alpha", "wiki/sources/a.md", "northwind-wiki:wiki/concepts/vat")).toEqual({ added: true });
    const once = read("projects/alpha/wiki/sources/a.md");
    expect(once).toBe(
      "body\n\n## Knowledge\n- [[knowledge:wiki/concepts/vat]]\n- [[northwind-wiki:wiki/concepts/vat]]\n",
    );
    expect(addBacklink(root, "alpha", "wiki/sources/a", "[[northwind-wiki:wiki/concepts/vat.md]]")).toEqual({
      added: false,
    });
    expect(read("projects/alpha/wiki/sources/a.md")).toBe(once);
    for (const bad of ["../x:wiki/concepts/vat", "a/b:wiki/concepts/vat", ":wiki/concepts/vat", "northwind-wiki:"]) {
      expect(() => addBacklink(root, "alpha", "wiki/sources/a.md", bad)).toThrow();
    }
    expect(read("projects/alpha/wiki/sources/a.md")).toBe(once);
  });

  it("addBacklink rejects malformed targets", () => {
    write("projects/alpha/PROJECT.md", "# p\n");
    knowledgeWikis({ northwind: "northwind-wiki", bank: "Northwind_Bank.v2-wiki", dots: "foo..bar" });
    const text = "body\n\n## Knowledge\n- [[knowledge:wiki/concepts/vat]]\n";
    write("projects/alpha/wiki/sources/a.md", text);
    const bad = [
      ".:wiki/concepts/vat",
      "..:wiki/concepts/vat",
      "northwind wiki:wiki/concepts/vat",
      "northwind\\wiki:wiki/concepts/vat",
      "northwind$wiki:wiki/concepts/vat",
      "northwind[wiki:wiki/concepts/vat",
      "northwind-wiki:concepts/vat",
      "concepts/vat",
      "northwind-wiki:wiki/",
      "wiki/",
      "northwind-wiki:wiki/a]]b",
      "northwind-wiki:wiki/a|b",
    ];
    for (const target of bad) {
      expect(() => addBacklink(root, "alpha", "wiki/sources/a.md", target), target).toThrow(/invalid backlink target/);
    }
    expect(read("projects/alpha/wiki/sources/a.md")).toBe(text);
    expect(addBacklink(root, "alpha", "wiki/sources/a.md", "Northwind_Bank.v2-wiki:wiki/concepts/vat")).toEqual({
      added: true,
    });
    // `..` inside one segment is a valid slug (`isValidProjectSlug`, the renderer): not traversal.
    expect(addBacklink(root, "alpha", "wiki/sources/a.md", "foo..bar:wiki/concepts/vat")).toEqual({ added: true });
    expect(read("projects/alpha/wiki/sources/a.md")).toContain("- [[foo..bar:wiki/concepts/vat]]\n");
  });

  it("addBacklink only links to knowledge targets", () => {
    write("projects/alpha/PROJECT.md", "# p\n");
    write("projects/beta/PROJECT.md", "# p\n");
    write("projects/gone-wiki/PROJECT.md", "---\nkind: knowledge\ngroup: gone\n---\n");
    write(".projects.local.md", "| Project | Type |\n| --- | --- |\n\n## Archived Projects\n\n| gone-wiki | private |\n");
    const text = "body\n\n## Knowledge\n- [[knowledge:wiki/concepts/vat]]\n";
    write("projects/alpha/wiki/sources/a.md", text);
    // No knowledge project at all: even a bare (`knowledge`) target is refused.
    expect(() => addBacklink(root, "alpha", "wiki/sources/a.md", "wiki/concepts/x")).toThrow(/not a knowledge target/);
    knowledgeWikis();
    for (const target of [
      "beta:wiki/concepts/x", // an ordinary project
      "alpha:wiki/concepts/x", // the source project itself
      "ghost:wiki/concepts/x", // no such project
      "gone-wiki:wiki/concepts/x", // registry-archived knowledge wiki
    ]) {
      expect(() => addBacklink(root, "alpha", "wiki/sources/a.md", target), target).toThrow(/not a knowledge target/);
    }
    expect(read("projects/alpha/wiki/sources/a.md")).toBe(text);
    expect(addBacklink(root, "alpha", "wiki/sources/a.md", "northwind-wiki:wiki/concepts/x")).toEqual({ added: true });
    expect(addBacklink(root, "alpha", "wiki/sources/a.md", "wiki/concepts/x")).toEqual({ added: true });
  });

  it("addBacklink refuses a bare target when the global wiki is not knowledge", () => {
    write("projects/alpha/PROJECT.md", "# p\n");
    write("projects/kb/PROJECT.md", "---\nkind: knowledge\n---\n");
    write("projects/alpha/wiki/sources/a.md", "body\n");
    expect(() => addBacklink(root, "alpha", "wiki/sources/a.md", "wiki/concepts/x")).toThrow(/not a knowledge target/);
    expect(addBacklink(root, "alpha", "wiki/sources/a.md", "kb:wiki/concepts/x")).toEqual({ added: true });
  });

  it("addBacklink keeps an existing link to a non-target as a no-op", () => {
    write("projects/alpha/PROJECT.md", "# p\n");
    knowledgeWikis();
    write("projects/old-wiki/PROJECT.md", "---\nkind: knowledge\ngroup: old\n---\n");
    write(".projects.local.md", "| Project | Type |\n| --- | --- |\n\n## Archived Projects\n\n| old-wiki | private |\n");
    const text = "body\n\n## Knowledge\n- [[old-wiki:wiki/concepts/x]]\n";
    write("projects/alpha/wiki/sources/a.md", text);
    expect(addBacklink(root, "alpha", "wiki/sources/a.md", "old-wiki:wiki/concepts/x")).toEqual({ added: false });
    expect(read("projects/alpha/wiki/sources/a.md")).toBe(text);
    // A new link to it is still refused.
    expect(() => addBacklink(root, "alpha", "wiki/sources/a.md", "old-wiki:wiki/concepts/y")).toThrow(
      /not a knowledge target/,
    );
  });

  it("addBacklink keeps an existing link as a no-op in an ambiguous workspace", () => {
    write("projects/alpha/PROJECT.md", "# p\n");
    knowledgeWikis();
    write("projects/northwind-kb/PROJECT.md", "---\nkind: knowledge\ngroup: northwind\n---\n");
    const text = "body\n\n## Knowledge\n- [[northwind-wiki:wiki/concepts/x]]\n";
    write("projects/alpha/wiki/sources/a.md", text);
    expect(addBacklink(root, "alpha", "wiki/sources/a.md", "northwind-wiki:wiki/concepts/x")).toEqual({ added: false });
    expect(read("projects/alpha/wiki/sources/a.md")).toBe(text);
  });

  it("addBacklink keep mode re-appends to an archived target after the section was dropped", () => {
    write("projects/alpha/PROJECT.md", "# p\n");
    knowledgeWikis();
    write("projects/old-wiki/PROJECT.md", "---\nkind: knowledge\ngroup: old\n---\n");
    write(".projects.local.md", "| Project | Type |\n| --- | --- |\n\n## Archived Projects\n\n| old-wiki | private |\n");
    write("projects/alpha/wiki/sources/a.md", "body\n");
    expect(() => addBacklink(root, "alpha", "wiki/sources/a.md", "old-wiki:wiki/concepts/x")).toThrow(
      /not a knowledge target/,
    );
    expect(addBacklink(root, "alpha", "wiki/sources/a.md", "old-wiki:wiki/concepts/x", { keep: true })).toEqual({
      added: true,
    });
    expect(addBacklink(root, "alpha", "wiki/sources/a.md", "wiki/concepts/y", { keep: true })).toEqual({ added: true });
    expect(read("projects/alpha/wiki/sources/a.md")).toBe(
      "body\n\n## Knowledge\n- [[old-wiki:wiki/concepts/x]]\n- [[knowledge:wiki/concepts/y]]\n",
    );
    // Dedupes like the plain form.
    expect(addBacklink(root, "alpha", "wiki/sources/a", "[[old-wiki:wiki/concepts/x.md]]", { keep: true })).toEqual({
      added: false,
    });
  });

  it("backlink on a page with a records block lands above it and survives index", () => {
    write("projects/alpha/PROJECT.md", "# p\n");
    knowledgeWikis();
    const wikiDir = join(root, "projects/alpha/wiki");
    write(
      "projects/alpha/wiki/sources/a.md",
      '---\ntype: source\ntitle: "A"\nrecord: "notes/2026-11-03_a.md"\n---\n# A\n\nBody.\n\n## Knowledge\n- [[knowledge:wiki/concepts/old]]\n',
    );
    write("projects/alpha/wiki/concepts/z.md", '---\ntype: concept\ntitle: "Z"\nsources: ["wiki/sources/a.md"]\n---\n# Z\n');
    applyRecordsBlocks(wikiDir);
    expect(read("projects/alpha/wiki/sources/a.md")).toContain(RECORDS_START);

    expect(addBacklink(root, "alpha", "wiki/sources/a.md", "wiki/concepts/new")).toEqual({ added: true });
    expect(addBacklink(root, "alpha", "wiki/sources/a.md", "old-wiki:wiki/concepts/kept", { keep: true })).toEqual({
      added: true,
    });
    applyRecordsBlocks(wikiDir);

    const text = read("projects/alpha/wiki/sources/a.md");
    const knowledge = text.slice(text.indexOf("## Knowledge\n"), text.indexOf(RECORDS_START));
    expect(knowledge).toBe(
      "## Knowledge\n- [[knowledge:wiki/concepts/old]]\n- [[knowledge:wiki/concepts/new]]\n- [[old-wiki:wiki/concepts/kept]]\n\n",
    );
    expect(text.endsWith(`${RECORDS_START}\n## Cited by\n- [[wiki/concepts/z|Z]]\n${RECORDS_END}\n`)).toBe(true);
  });

  it("backlink creates the Knowledge section above an existing records block", () => {
    write("projects/alpha/PROJECT.md", "# p\n");
    knowledgeWikis();
    const wikiDir = join(root, "projects/alpha/wiki");
    write("projects/alpha/wiki/sources/a.md", '---\ntype: source\ntitle: "A"\nrecord: "notes/2026-11-03_a.md"\n---\n# A\n\nBody.\n');
    write("projects/alpha/wiki/concepts/z.md", '---\ntype: concept\ntitle: "Z"\nsources: ["wiki/sources/a.md"]\n---\n# Z\n');
    applyRecordsBlocks(wikiDir);

    expect(addBacklink(root, "alpha", "wiki/sources/a.md", "wiki/concepts/new")).toEqual({ added: true });
    const block = `${RECORDS_START}\n## Cited by\n- [[wiki/concepts/z|Z]]\n${RECORDS_END}\n`;
    const expected = `---\ntype: source\ntitle: "A"\nrecord: "notes/2026-11-03_a.md"\n---\n# A\n\nBody.\n\n## Knowledge\n- [[knowledge:wiki/concepts/new]]\n\n${block}`;
    expect(read("projects/alpha/wiki/sources/a.md")).toBe(expected);
    expect(applyRecordsBlocks(wikiDir).changed).toEqual([]);
    expect(read("projects/alpha/wiki/sources/a.md")).toBe(expected);
  });

  it("backlink ignores records markers quoted in a code fence", () => {
    write("projects/alpha/PROJECT.md", "# p\n");
    knowledgeWikis();
    const original = `---\ntype: source\ntitle: "A"\n---\n# A\n\n\`\`\`md\n${RECORDS_START}\n## Cited by\n${RECORDS_END}\n\`\`\`\n`;
    write("projects/alpha/wiki/sources/a.md", original);

    expect(addBacklink(root, "alpha", "wiki/sources/a.md", "wiki/concepts/new")).toEqual({ added: true });
    expect(read("projects/alpha/wiki/sources/a.md")).toBe(`${original}\n## Knowledge\n- [[knowledge:wiki/concepts/new]]\n`);
  });

  it("addBacklink keep mode re-appends in an ambiguous workspace", () => {
    write("projects/alpha/PROJECT.md", "# p\n");
    knowledgeWikis();
    write("projects/northwind-kb/PROJECT.md", "---\nkind: knowledge\ngroup: northwind\n---\n");
    write("projects/alpha/wiki/sources/a.md", "body\n");
    expect(addBacklink(root, "alpha", "wiki/sources/a.md", "northwind-wiki:wiki/concepts/x", { keep: true })).toEqual({
      added: true,
    });
    expect(addBacklink(root, "alpha", "wiki/sources/a.md", "wiki/concepts/y", { keep: true })).toEqual({ added: true });
    expect(read("projects/alpha/wiki/sources/a.md")).toBe(
      "body\n\n## Knowledge\n- [[northwind-wiki:wiki/concepts/x]]\n- [[knowledge:wiki/concepts/y]]\n",
    );
  });

  it("addBacklink keep mode still rejects malformed targets and source paths", () => {
    write("projects/alpha/PROJECT.md", "# p\n");
    write("projects/alpha/wiki/sources/a.md", "body\n");
    write("projects/alpha/notes.md", "x\n");
    for (const bad of ["../x:wiki/concepts/vat", "..:wiki/a", "a/b:wiki/a", "wiki/../x", "northwind-wiki:concepts/vat", "x:wiki/a]]b"]) {
      expect(() => addBacklink(root, "alpha", "wiki/sources/a.md", bad, { keep: true }), bad).toThrow(
        /invalid backlink target/,
      );
    }
    expect(() => addBacklink(root, "alpha", "../alpha/notes.md", "wiki/concepts/x", { keep: true })).toThrow(
      /inside projects\/alpha\/wiki/,
    );
    expect(read("projects/alpha/wiki/sources/a.md")).toBe("body\n");
  });

  it("addBacklink fails on ambiguous knowledge targets", () => {
    write("projects/alpha/PROJECT.md", "# p\n");
    knowledgeWikis();
    write("projects/northwind-kb/PROJECT.md", "---\nkind: knowledge\ngroup: northwind\n---\n");
    write("projects/alpha/wiki/sources/a.md", "body\n");
    expect(() => addBacklink(root, "alpha", "wiki/sources/a.md", "northwind-wiki:wiki/concepts/x")).toThrow(
      /ambiguous knowledge target: northwind-kb, northwind-wiki/,
    );
    expect(read("projects/alpha/wiki/sources/a.md")).toBe("body\n");
  });

  it("addBacklink keeps knowledge default for bare targets", () => {
    write("projects/alpha/PROJECT.md", "# p\n");
    knowledgeWikis();
    write("projects/alpha/wiki/sources/a.md", "body\n\n## Knowledge\n- [[northwind-wiki:wiki/concepts/x]]\n");
    expect(addBacklink(root, "alpha", "wiki/sources/a.md", "wiki/concepts/x")).toEqual({ added: true });
    expect(addBacklink(root, "alpha", "wiki/sources/a.md", "knowledge:wiki/concepts/x")).toEqual({ added: false });
    expect(read("projects/alpha/wiki/sources/a.md")).toBe(
      "body\n\n## Knowledge\n- [[northwind-wiki:wiki/concepts/x]]\n- [[knowledge:wiki/concepts/x]]\n",
    );
  });

  it("harvestStatus counts group candidates separately", () => {
    project("alpha", ["- 2026-10-20 — one", "- 2026-10-20 — two", "", "## Group candidates", "- g one", "- g two"]);
    project("beta", ["- 2026-10-21 — three"]);
    expect(harvestStatus(root, new Date(2026, 9, 22))).toEqual({
      lastRun: null,
      daysAgo: null,
      waiting: 5,
      waitingGroup: 2,
    });
  });

  it("harvest-status reports never", () => {
    project("alpha", ["- 2026-10-20 — one"]);
    const today = new Date(2026, 9, 22);
    expect(harvestStatus(root, today)).toEqual({ lastRun: null, daysAgo: null, waiting: 1, waitingGroup: 0 });
    write("projects/knowledge/PROJECT.md", "---\nkind: knowledge\n---\n");
    write("projects/knowledge/wiki/log.md", "# Log\n\n## 2026-10-20 14:05 ingest (explicit)\n- sources: x\n");
    expect(harvestStatus(root, today)).toEqual({ lastRun: null, daysAgo: null, waiting: 1, waitingGroup: 0 });
  });

  it("harvest-status counts days and waiting items", () => {
    project("alpha", ["- 2026-10-20 — one", "- 2026-10-20 — two"]);
    project("beta", ["- 2026-10-21 — three (from [[wiki/sources/b]])"]);
    write("projects/knowledge/PROJECT.md", "---\nkind: knowledge\n---\n");
    write(
      "projects/knowledge/wiki/log.md",
      "# Log\n\n## [2026-10-01] harvest\n- picked: a\n\n## [2026-10-12] harvest\n- picked: b\n\n## 2026-10-15 09:00 ingest (explicit)\n",
    );
    expect(harvestStatus(root, new Date(2026, 9, 22))).toEqual({ lastRun: "2026-10-12", daysAgo: 10, waiting: 3, waitingGroup: 0 });
  });

  it("harvest-status clamps a future harvest to zero days", () => {
    write("projects/knowledge/PROJECT.md", "---\nkind: knowledge\n---\n");
    write("projects/knowledge/wiki/log.md", "# Log\n\n## [2026-10-25] harvest\n- picked: a\n");
    expect(harvestStatus(root, new Date(2026, 9, 22))).toEqual({ lastRun: "2026-10-25", daysAgo: 0, waiting: 0, waitingGroup: 0 });
  });

  it("harvest status reads a titled harvest heading", () => {
    write("projects/knowledge/PROJECT.md", "---\nkind: knowledge\n---\n");
    write(
      "projects/knowledge/wiki/log.md",
      "# Log\n\n## [2026-12-01] harvest\n- picked: a\n\n## 2026-12-20 10:00 harvest (manual) | SSE backpressure\n- picked: b\n",
    );
    expect(harvestStatus(root, new Date(2026, 11, 22))).toEqual({ lastRun: "2026-12-20", daysAgo: 2, waiting: 0, waitingGroup: 0 });
  });

  it("titled ingest heading is not a harvest", () => {
    write("projects/knowledge/PROJECT.md", "---\nkind: knowledge\n---\n");
    write(
      "projects/knowledge/wiki/log.md",
      "# Log\n\n## [2026-12-01] harvest\n- picked: a\n\n" +
        "## 2026-12-20 10:00 ingest (explicit) | harvest backlog\n- sources: x\n\n" +
        "## 2026-12-21 08:00 ingest (checkpoint) | harvest notes +2\n- sources: y\n",
    );
    expect(harvestStatus(root, new Date(2026, 11, 22))).toEqual({ lastRun: "2026-12-01", daysAgo: 21, waiting: 0, waitingGroup: 0 });
  });

  it("knowledgeTargets maps ungrouped and grouped knowledge projects", () => {
    write("projects/knowledge/PROJECT.md", "---\nkind: knowledge\n---\n");
    expect(knowledgeTargets(root)).toEqual({ global: "knowledge", groups: {} });
    write("projects/northwind-wiki/PROJECT.md", "---\nkind: knowledge\ngroup: northwind\n---\n");
    write("projects/northwind-app/PROJECT.md", "---\ngroup: northwind\n---\n");
    expect(knowledgeTargets(root)).toEqual({ global: "knowledge", groups: { northwind: "northwind-wiki" } });
  });

  it("knowledgeTargets rejects two targets for one group", () => {
    write("projects/northwind-wiki/PROJECT.md", "---\nkind: knowledge\ngroup: northwind\n---\n");
    write("projects/northwind-kb/PROJECT.md", "---\nkind: knowledge\ngroup: northwind\n---\n");
    expect(() => knowledgeTargets(root)).toThrow("ambiguous knowledge target: northwind-kb, northwind-wiki");
    rmSync(join(root, "projects/northwind-kb"), { recursive: true });
    write("projects/knowledge/PROJECT.md", "---\nkind: knowledge\n---\n");
    write("projects/other-kb/PROJECT.md", "---\nkind: knowledge\n---\n");
    expect(() => knowledgeTargets(root)).toThrow("ambiguous knowledge target: knowledge, other-kb");
  });

  it("knowledgeTargets skips archived projects", () => {
    write("projects/knowledge/PROJECT.md", "---\nkind: knowledge\n---\n");
    write("projects/northwind-wiki/PROJECT.md", "---\nkind: knowledge\ngroup: northwind\n---\n");
    write("projects/archived/old-wiki/PROJECT.md", "---\nkind: knowledge\ngroup: northwind\n---\n");
    write("projects/gone-wiki/PROJECT.md", "---\nkind: knowledge\ngroup: northwind\n---\n");
    write(".projects.local.md", "| Project | Type |\n| --- | --- |\n\n## Archived Projects\n\n| gone-wiki | private |\n");
    expect(knowledgeTargets(root)).toEqual({ global: "knowledge", groups: { northwind: "northwind-wiki" } });
  });

  it("knowledgeTargets ignores an active dir without a card whose name has an archived knowledge card", () => {
    write("projects/knowledge/PROJECT.md", "---\nkind: knowledge\n---\n");
    write("projects/archived/northwind-wiki/PROJECT.md", "---\nkind: knowledge\ngroup: northwind\n---\n");
    write(
      "projects/northwind-wiki/wiki/open-questions.md",
      "# Open questions\n\n## Knowledge candidates\n- 2026-10-20 — line\n\n## Group candidates\n- 2026-10-20 — group line\n",
    );
    write(".projects.local.md", "| Project | Type |\n| --- | --- |\n| northwind-wiki | private |\n");
    expect(knowledgeTargets(root)).toEqual({ global: "knowledge", groups: {} });
    const items = listCandidates(root).items;
    expect(items.map((i) => [i.project, i.scope, i.group])).toEqual([
      ["northwind-wiki", "generic", null],
      ["northwind-wiki", "group", null],
    ]);
  });

  it("knowledgeTargets keeps a __proto__ group as an own key", () => {
    write("projects/proto-wiki/PROJECT.md", "---\nkind: knowledge\ngroup: __proto__\n---\n");
    const targets = knowledgeTargets(root);
    expect(Object.keys(targets.groups)).toEqual(["__proto__"]);
    expect(JSON.parse(JSON.stringify(targets))).toEqual(JSON.parse('{"global":null,"groups":{"__proto__":"proto-wiki"}}'));
  });

  it("clearing a generic candidate never shifts an identical group candidate onto its id", () => {
    const line = "- 2026-10-20 — same finding";
    project("northwind-app", [line]);
    write("projects/northwind-app/PROJECT.md", "---\ngroup: northwind\n---\n");
    write(
      "projects/northwind-app/wiki/open-questions.md",
      read("projects/northwind-app/wiki/open-questions.md") + ["## Group candidates", line, ""].join("\n"),
    );
    const generic = listCandidates(root).items.find((i) => i.scope === "generic")!.id;
    expect(clearCandidates(root, [generic])).toEqual({ removed: 1 });
    expect(clearCandidates(root, [generic])).toEqual({ removed: 0 });
    expect(listCandidates(root).items.map((i) => i.scope)).toEqual(["group"]);
  });

  it("addBacklink agrees with the renderer on what links the target", () => {
    write("projects/alpha/PROJECT.md", "# p\n");
    knowledgeWikis();
    const text = "body\n\n## Knowledge\n- [[knowledge:wiki/concepts/x.MD]]\n- [[ northwind-wiki:wiki\\concepts\\y|Y]]\n";
    write("projects/alpha/wiki/sources/a.md", text);
    expect(addBacklink(root, "alpha", "wiki/sources/a.md", "wiki/concepts/x")).toEqual({ added: false });
    expect(addBacklink(root, "alpha", "wiki/sources/a.md", "northwind-wiki:wiki/concepts/y")).toEqual({ added: false });
    expect(read("projects/alpha/wiki/sources/a.md")).toBe(text);
    for (const bad of ["wiki/../x", "northwind-wiki:wiki/a//b", "northwind-wiki:wiki/./b", "_x:wiki/concepts/y", "-x:wiki/concepts/y"]) {
      expect(() => addBacklink(root, "alpha", "wiki/sources/a.md", bad), bad).toThrow(/backlink target/);
    }
    expect(addBacklink(root, "alpha", "wiki/sources/a.md", "northwind-wiki:wiki/concepts/z.MD")).toEqual({ added: true });
    expect(read("projects/alpha/wiki/sources/a.md")).toContain("- [[northwind-wiki:wiki/concepts/z]]\n");
  });

  it("groupWikiName falls back when the group slugs to nothing", () => {
    expect(groupWikiName("日本")).toBe("group-wiki");
    expect(groupWikiName("!!")).toBe("group-wiki");
  });

  it("groupWikiName slugs the group name", () => {
    expect(groupWikiName("Motyl OSS")).toBe("motyl-oss-wiki");
    expect(groupWikiName("northwind")).toBe("northwind-wiki");
  });

  it("listCandidates skips grouped knowledge projects", () => {
    project("alpha", ["- 2026-10-20 — alpha line"]);
    project("northwind-wiki", ["- 2026-10-20 — group wiki line"]);
    write("projects/northwind-wiki/PROJECT.md", "---\nkind: knowledge\ngroup: northwind\n---\n");
    project("kb", ["- 2026-10-20 — ungrouped knowledge line"]);
    write("projects/kb/PROJECT.md", "---\nkind: knowledge\n---\n");
    expect(listCandidates(root).items.map((i) => i.project)).toEqual(["alpha"]);
  });

  it("listCandidates reads group candidates with scope and group", () => {
    project("northwind-app", ["- 2026-10-20 — generic line (from [[wiki/sources/a]])", "- 2026-10-20 — same"]);
    write("projects/northwind-app/PROJECT.md", "---\ngroup: northwind\n---\n");
    write(
      "projects/northwind-app/wiki/open-questions.md",
      read("projects/northwind-app/wiki/open-questions.md") +
        ["## Group candidates", "- 2026-10-21 — northwind uses one SSO (from [[wiki/sources/b]])", "  - detail", "- 2026-10-20 — same", ""].join("\n"),
    );
    const { items } = listCandidates(root);
    expect(items.map((i) => [i.text, i.scope, i.group])).toEqual([
      ["generic line", "generic", null],
      ["same", "generic", null],
      ["northwind uses one SSO", "group", "northwind"],
      ["same", "group", "northwind"],
    ]);
    const sso = items.find((i) => i.text === "northwind uses one SSO")!;
    expect(sso).toMatchObject({ project: "northwind-app", date: "2026-10-21", source: "wiki/sources/b", details: ["- detail"] });
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
  });

  it("group item of an ungrouped project has group null", () => {
    project("alpha", []);
    write(
      "projects/alpha/wiki/open-questions.md",
      read("projects/alpha/wiki/open-questions.md") + "## Group candidates\n- 2026-10-21 — was grouped once\n",
    );
    expect(listCandidates(root).items).toMatchObject([{ text: "was grouped once", scope: "group", group: null }]);
  });

  it("clearCandidates removes from both sections", () => {
    project("northwind-app", ["- 2026-10-20 — keep generic", "- 2026-10-20 — drop generic", "  - its detail"]);
    write("projects/northwind-app/PROJECT.md", "---\ngroup: northwind\n---\n");
    write(
      "projects/northwind-app/wiki/open-questions.md",
      read("projects/northwind-app/wiki/open-questions.md") +
        ["## Group candidates", "- 2026-10-21 — drop group", "  - group detail", "- 2026-10-21 — keep group", ""].join("\n"),
    );
    const items = listCandidates(root).items;
    const drop = items.filter((i) => i.text.startsWith("drop")).map((i) => i.id);
    expect(clearCandidates(root, drop)).toEqual({ removed: 2 });
    const text = read("projects/northwind-app/wiki/open-questions.md");
    expect(text).not.toMatch(/drop|detail/);
    expect(listCandidates(root).items.map((i) => [i.text, i.scope])).toEqual([
      ["keep generic", "generic"],
      ["keep group", "group"],
    ]);
  });

  it("knowledge candidate ids are stable when a group section is added", () => {
    const line = "- 2026-10-20 — vitest pools share state (from [[wiki/sources/a]])";
    project("northwind-app", [line]);
    write("projects/northwind-app/PROJECT.md", "---\ngroup: northwind\n---\n");
    const idOf = () =>
      listCandidates(root).items.find((i) => i.scope === "generic" && i.text === "vitest pools share state")!.id;
    const before = idOf();
    const group = ["## Group candidates", "- 2026-10-21 — northwind uses one SSO", ""];
    const knowledge = ["## Knowledge candidates", line, ""];
    const head = ["# Open questions", "", "## Gaps", "- 2026-10-20 — gap one", ""];

    // Group section after Knowledge.
    write("projects/northwind-app/wiki/open-questions.md", [...head, ...knowledge, ...group].join("\n"));
    expect(listCandidates(root).items.map((i) => i.scope).sort()).toEqual(["generic", "group"]);
    expect(idOf()).toBe(before);

    // Group section before Knowledge.
    write("projects/northwind-app/wiki/open-questions.md", [...head, ...group, ...knowledge].join("\n"));
    expect(listCandidates(root).items.map((i) => i.scope).sort()).toEqual(["generic", "group"]);
    expect(idOf()).toBe(before);
  });
});
