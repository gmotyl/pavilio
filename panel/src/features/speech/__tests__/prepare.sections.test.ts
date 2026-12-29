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
  it("marks the first unit under the 80/20 heading, which is not spoken", () => {
    const answer = md("# Fix", "", "It works. It ships.", "", "## 80/20", "", "- **Result:** done", "- **Next:** merge");

    expect(prepare(answer).sectionStart).toBe(3);
    expect(parts(answer)).toEqual({
      body: ["Fix", "It works.", "It ships."],
      section: ["Result: done.", "Next: merge."],
    });
    // One count of blocks runs through both parts; the heading takes no index.
    expect(prepare(answer).units.map((unit) => unit.block)).toEqual([0, 1, 1, 2, 3]);
  });

  it("starts the section at the last of several 80/20 headings", () => {
    expect(parts(md("## 80/20", "- first", "## 80/20", "- last"))).toEqual({
      body: ["first."],
      section: ["last."],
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
    expect(units[0].text).toBe("Body.");
    expect(units.map((unit) => unit.text)).not.toContain("80/20");
  });

  it.each(["## 80/20", "\n## **80/20** ##\n", md("## 80/20", "", "## 80/20"), md("## 80/20", "```", "code", "```")])(
    "has nothing to say when there are no words but the heading: %j",
    (answer) => {
      expect(prepare(answer)).toMatchObject({ units: [], sectionStart: null });
    },
  );

  it.each(["# 80/20", "###### 80/20", "## **80/20**", "## 80/20 ##", "  ## __80/20__ ##  "])(
    "does not speak the heading written as %j",
    (heading) => {
      expect(parts(md("Body.", heading, "- done"))).toEqual({ body: ["Body."], section: ["done."] });
      expect(parts(md("Body.", heading, "- done").replaceAll("\n", "\r\n"))).toEqual({
        body: ["Body."],
        section: ["done."],
      });
    },
  );

  it("speaks 80/20 in a sentence and in a longer heading", () => {
    const { body, section } = parts(md("## The 80/20 rule", "The 80/20 split holds.", "", "80/20", "", "## 80/20", "80/20 it is."));

    expect(body).toEqual(["The 80/20 rule", "The 80/20 split holds.", "80/20"]);
    expect(section).toEqual(["80/20 it is."]);
  });

  it("leaves a heading inside a code fence to the fence", () => {
    const fence = md("```md", "## 80/20", "- quoted", "```");

    expect(parts(md("Body.", "", fence, "", "After."))).toEqual({
      body: ["Body.", "code block.", "After."],
      section: null,
    });
  });

  it("a skipped heading still ends the paragraph and the list above it", () => {
    expect(parts(md("One", "## 80/20", "two", "- item", "## 80/20", "three", "## 80/20", "last"))).toEqual({
      body: ["One", "two", "item.", "three"],
      section: ["last"],
    });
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
      "done.",
    ]);
  });

  it("never packs body and section text into one unit", () => {
    // No blank line on either side of the heading, and no end mark before it.
    expect(parts(md("The body stops here", "## 80/20", "the section goes on"))).toEqual({
      body: ["The body stops here"],
      section: ["the section goes on"],
    });
  });

  it("does not lose the section to a code fence opened on a list line", () => {
    const { body, section } = parts(md("Run it:", "- ```sh", "  npm test", "  ```", "", "## 80/20", "- done"));

    expect(body[0]).toBe("Run it:");
    expect(section).toEqual(["done."]);
  });

  it("keeps the TLDR hoist with a section present", () => {
    expect(parts(md("# Fix", "", "**TLDR:** It ships.", "", "The details.", "", "## 80/20", "- done"))).toEqual({
      body: ["Fix", "TLDR: It ships.", "The details."],
      section: ["done."],
    });
  });

  it("gives a page no section, and speaks none of its 80/20 headings", () => {
    const page = md("# Page", "", "## 80/20", "Text.", "", "## 80/20", "- done");

    expect(preparePageText(page, "en").sectionStart).toBeNull();
    expect(preparePageText(page, "en").units).toEqual(prepare(page).units);
    expect(prepare(page).units.map(({ text, block }) => [text, block])).toEqual([["Page", 0], ["Text.", 1], ["done.", 2]]);
  });
});
