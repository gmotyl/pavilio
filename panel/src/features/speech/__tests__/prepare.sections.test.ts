import { describe, expect, it } from "vitest";
import { preparePageText } from "../pageText";
import { prepare } from "../prepare";

const md = (...lines: string[]): string => lines.join("\n");

/** An answer's unit texts, cut where its 80/20 section starts. */
function parts(markdown: string): { body: string[]; section: string[] | null } {
  const { units, sectionStart } = prepare(markdown);
  const texts = units.map((unit) => unit.text);
  if (sectionStart === null) return { body: texts, section: null };
  return { body: texts.slice(0, sectionStart), section: texts.slice(sectionStart) };
}

describe("prepare: the 80/20 section", () => {
  it("marks the first unit of the 80/20 section", () => {
    const answer = md("# Fix", "", "It works. It ships.", "", "## 80/20", "", "- **Result:** done", "- **Next:** merge");

    expect(prepare(answer).sectionStart).toBe(3);
    expect(parts(answer)).toEqual({
      body: ["Fix", "It works.", "It ships."],
      section: ["80/20", "Result: done.", "Next: merge."],
    });
    // One count of blocks runs through both parts.
    expect(prepare(answer).units.map((unit) => unit.block)).toEqual([0, 1, 1, 2, 3, 4]);
  });

  it("starts the section at the last of several 80/20 headings", () => {
    expect(parts(md("## 80/20", "- first", "## 80/20", "- last"))).toEqual({
      body: ["80/20", "first."],
      section: ["80/20", "last."],
    });
  });

  it("has no section start without an 80/20 heading", () => {
    for (const answer of ["", "Plain 80/20 text.", md("Body.", "", "```md", "## 80/20", "- quoted", "```")]) {
      expect(prepare(answer).sectionStart).toBeNull();
    }
  });

  it.each([
    ["nothing", []],
    ["blank lines", ["", "  "]],
    ["a rule", ["", "---"]],
    ["only a code block", ["```", "code", "```"]],
  ])("treats an empty 80/20 section as no section: %s", (_name, under) => {
    const { units, sectionStart } = prepare(md("Body.", "", "## 80/20", ...under));

    expect(sectionStart).toBeNull();
    expect(units.slice(0, 2).map((unit) => unit.text)).toEqual(["Body.", "80/20"]);
  });

  it("starts the section at unit 0 when the answer is only a section", () => {
    expect(prepare(md("## 80/20", "", "- done")).sectionStart).toBe(0);
    expect(prepare(md("", "## 80/20", "- done")).sectionStart).toBe(0);
    // A rule or a code block alone is no Answer body to play.
    expect(prepare(md("---", "", "## 80/20", "- done")).sectionStart).toBe(0);
    expect(prepare(md("```", "code", "```", "## 80/20", "- done")).sectionStart).toBe(0);
  });

  it("still speaks a removed block that stands alone before the section", () => {
    expect(prepare(md("```", "code", "```", "## 80/20", "- done")).units.map((unit) => unit.text)).toEqual([
      "code block.",
      "80/20",
      "done.",
    ]);
  });

  it("never packs body and section text into one unit", () => {
    // No blank line on either side of the heading, and no end mark before it.
    expect(parts(md("The body stops here", "## 80/20", "the section goes on"))).toEqual({
      body: ["The body stops here"],
      section: ["80/20", "the section goes on"],
    });
  });

  it("does not lose the section to a code fence opened on a list line", () => {
    const { body, section } = parts(md("Run it:", "- ```sh", "  npm test", "  ```", "", "## 80/20", "- done"));

    expect(body[0]).toBe("Run it:");
    expect(section).toEqual(["80/20", "done."]);
  });

  it("keeps the TLDR hoist with a section present", () => {
    expect(parts(md("# Fix", "", "**TLDR:** It ships.", "", "The details.", "", "## 80/20", "- done"))).toEqual({
      body: ["Fix", "TLDR: It ships.", "The details."],
      section: ["80/20", "done."],
    });
  });

  it("gives a page no section", () => {
    const page = md("# Page", "", "Text.", "", "## 80/20", "- done");

    expect(preparePageText(page, "en").sectionStart).toBeNull();
    expect(preparePageText(page, "en").units).toEqual(prepare(page).units);
  });
});
