import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

import { listContradictions, removeContradiction } from "../contradictions";

let dir = "";
const file = () => join(dir, "wiki", "open-questions.md");
const read = () => readFileSync(file(), "utf8");

function openQuestions(lines: string[]) {
  mkdirSync(join(dir, "wiki"), { recursive: true });
  writeFileSync(file(), lines.join("\n"));
}

const A = "- 2026-12-01 — [[wiki/concepts/x]] says A, [[wiki/sources/y]] says B. (ingest)";
const B = "- 2026-12-02 — [[wiki/concepts/z]] says C, [[wiki/sources/w]] says D. (harvest)";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "wiki-contradictions-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("contradictions", () => {
  it("lists items under contradictions section", () => {
    openQuestions(["# Open questions", "", "## Gaps", "- 2026-11-01 — gap", "", "## Contradictions", A, B, "", "## Knowledge candidates", "- 2026-11-02 — cand", ""]);
    const { count, items } = listContradictions(dir);
    expect(count).toBe(2);
    expect(items.map((i) => i.date)).toEqual(["2026-12-01", "2026-12-02"]);
    expect(items[0].text).toBe("[[wiki/concepts/x]] says A, [[wiki/sources/y]] says B. (ingest)");
    expect(items[1].text).toBe("[[wiki/concepts/z]] says C, [[wiki/sources/w]] says D. (harvest)");
    expect(items[0].id).toMatch(/^[0-9a-f]{12}$/);
    expect(items[0].id).not.toBe(items[1].id);
    // Stable: the same file lists the same ids.
    expect(listContradictions(dir).items.map((i) => i.id)).toEqual(items.map((i) => i.id));
  });

  it("items carry their dedented details", () => {
    openQuestions(["## Contradictions", "- Claims disagree", "  Claim A: old", "", "  Claim B: new", B, ""]);
    const { items } = listContradictions(dir);
    expect(items[0]).toMatchObject({ date: null, text: "Claims disagree", details: ["Claim A: old", "", "Claim B: new"] });
    expect(items[1].details).toEqual([]);
  });

  it("missing section returns zero", () => {
    expect(listContradictions(dir)).toEqual({ count: 0, items: [] });
    openQuestions(["# Open questions", "", "## Gaps", "- 2026-11-01 — gap", ""]);
    expect(listContradictions(dir)).toEqual({ count: 0, items: [] });
  });

  it("remove deletes one bullet with sub-lines", () => {
    openQuestions(["## Gaps", "- g", "", "## Contradictions", A, "  - detail one", "    more", B, "", "## Knowledge candidates", "- c", ""]);
    const [first] = listContradictions(dir).items;
    expect(removeContradiction(dir, first.id)).toEqual({ removed: true });
    expect(read()).toBe(["## Gaps", "- g", "", "## Contradictions", B, "", "## Knowledge candidates", "- c", ""].join("\n"));
    expect(listContradictions(dir).count).toBe(1);
  });

  it("unknown id removes nothing", () => {
    const lines = ["## Contradictions", A, B, ""];
    openQuestions(lines);
    expect(removeContradiction(dir, "000000000000")).toEqual({ removed: false });
    expect(read()).toBe(lines.join("\n"));
    rmSync(file());
    expect(removeContradiction(dir, "000000000000")).toEqual({ removed: false });
  });

  it("gaps bullets are ignored", () => {
    openQuestions(["## Gaps", A, "- 2026-11-01 — Term collision: x vs y", "", "## Contradictions", B, ""]);
    const { count, items } = listContradictions(dir);
    expect(count).toBe(1);
    expect(items[0].date).toBe("2026-12-02");
  });
});
