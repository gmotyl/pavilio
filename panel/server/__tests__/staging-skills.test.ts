import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * The staging release path is opt-in per repository and spread over three skills. These tests pin
 * the rules that must not get lost: the opt-in, the size limit, the merge methods, the user's go
 * and keeping the staging branch.
 */

const ROOT = resolve(__dirname, "../../..");
const read = (rel: string) => readFileSync(resolve(ROOT, rel), "utf8");

/** Collapse line wrapping so prose wrapped in markdown still matches. */
const flat = (text: string) => text.replace(/\s+/g, " ");

/** The text from `start` up to the next `end`; fails when either is missing. */
const between = (text: string, start: string, end: string) => {
  const from = text.indexOf(start);
  expect(from, `missing: ${start}`).toBeGreaterThanOrEqual(0);
  const to = text.indexOf(end, from + start.length);
  expect(to, `missing after ${start}: ${end}`).toBeGreaterThan(from);
  return text.slice(from, to);
};

describe("pavilio-writing-plans", () => {
  const section = () => between(read("skills/pavilio-writing-plans/SKILL.md"), "## PR size", "\n## Plan document header");

  it("writing-plans caps part PRs only for repositories with a staging entry", () => {
    const text = flat(section());
    expect(text).toMatch(/only[^.]*`repos\.json` entry has `"staging": "<branch>"`/i);
    expect(text).toMatch(/without (it|the entry)[^.]*no estimate and no PR headings/i);
    expect(text).toMatch(/added lines[^.]*tests included/i);
    expect(text).toMatch(/at most 1,000[^.]*no PR headings[^.]*one PR to `main`/i);
    expect(text).toMatch(/up to 1,500[^.]*reason in its heading/i);
    expect(text).toMatch(/over 1,500 is never allowed/i);
    expect(text).toMatch(/leaves staging with passing tests/i);
    expect(text).toMatch(/code stays with its tests/i);
    // The storage reference names the field and where its meaning is defined.
    expect(flat(read("skills/pavilio-openspec-storage/SKILL.md"))).toMatch(
      /`repos\.json` entry may also carry `"staging": "<branch>"`[^.]*\[\[pavilio-execute-plan\]\]/,
    );
  });

  it("writing-plans defines the PR k/n heading", () => {
    const raw = section();
    expect(raw).toContain("## PR k/n: <name> (~N lines)\n");
    expect(raw).toContain("## PR k/n: <name> (~N lines; over 1,000 because <reason>)\n");
    const text = flat(raw);
    expect(text).toMatch(/over 1,000[^.]*group the tasks under/i);
    expect(text).toMatch(/task numbers run on across/i);
    expect(text).toMatch(/contract and server, then client, then wiring/i);
  });
});
