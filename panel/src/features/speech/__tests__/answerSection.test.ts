import { describe, expect, it } from "vitest";
import { splitAtSection } from "../answerSection";

const md = (...lines: string[]): string => lines.join("\n");

describe("splitAtSection", () => {
  it("cuts at the 80/20 heading", () => {
    const answer = md("The fix is in.", "", "## 80/20", "", "- **Result:** done");

    expect(splitAtSection(answer)).toEqual({
      body: "The fix is in.\n\n",
      section: "## 80/20\n\n- **Result:** done",
    });
  });

  it("keeps the text as written, CRLF line ends and closing hashes included", () => {
    expect(splitAtSection("Body.\r\n\r\n## **80/20** ##\r\n- a\r\n")).toEqual({
      body: "Body.\r\n\r\n",
      section: "## **80/20** ##\r\n- a\r\n",
    });
  });

  it("returns no section without an 80/20 heading", () => {
    for (const answer of ["", "Plain 80/20 text.", md("## The 80/20 rule", "Text."), md("- 80/20", "- b")]) {
      expect(splitAtSection(answer)).toEqual({ body: answer, section: null });
    }
  });

  it("cuts at the last of several 80/20 headings", () => {
    expect(splitAtSection(md("## 80/20", "- first", "### 80/20", "- last"))).toEqual({
      body: "## 80/20\n- first\n",
      section: "### 80/20\n- last",
    });
  });

  it("keeps the headings under the 80/20 heading in the section", () => {
    const section = md("## 80/20", "- a", "### Inner", "- b", "## Next", "- c");

    expect(splitAtSection(`Body.\n${section}`)).toEqual({ body: "Body.\n", section });
  });

  it("ignores an 80/20 heading inside a code fence", () => {
    const quoted = md("Body.", "```md", "## 80/20", "- quoted", "```", "After.");
    expect(splitAtSection(quoted)).toEqual({ body: quoted, section: null });

    const real = md("## 80/20", "- real", "~~~", "## 80/20", "~~~");
    expect(splitAtSection(`${quoted}\n${real}`)).toEqual({ body: `${quoted}\n`, section: real });
  });

  it("ignores an 80/20 heading inside a fence in a list item", () => {
    const quoted = md("- Example:", "", "  ```md", "  ## 80/20", "  - quoted", "  ```", "- ```md", "  ## 80/20", "  ```");
    expect(splitAtSection(quoted)).toEqual({ body: quoted, section: null });

    // Both fences are closed, so a heading after them counts.
    expect(splitAtSection(`${quoted}\n\n## 80/20\n- a`).section).toBe("## 80/20\n- a");
  });

  // As the page renders them: a comment opens on its own line and hides everything to its `-->`.
  it.each([
    ["on one line", md("Body.", "", "<!-- ## 80/20 -->", "", "After.")],
    ["over several lines", md("Body.", "", "<!--", "## 80/20", "", "Hidden.", "-->", "", "After.")],
    ["right under a paragraph", md("Body.", "<!--", "## 80/20", "-->", "After.")],
    ["in a list item", md("- Item", "", "  <!--", "  ## 80/20", "  -->", "", "After.")],
    ["on a list item's first line", md("- <!--", "  ## 80/20", "  -->", "", "After.")],
    ["that never closes", md("Body.", "", "<!-- open", "", "## 80/20", "", "After.")],
  ])("ignores an 80/20 heading inside a comment %s", (_label, text) => {
    expect(splitAtSection(text)).toEqual({ body: text, section: null });
  });

  it.each([
    ["after a comment", md("Body.", "", "<!-- note -->")],
    ["after a comment closed by --!>", md("Body.", "", "<!--", "hidden", "--!> Text.", "")],
    ["after a comment with a fence in it", md("Body.", "", "<!--", "```", "-->")],
    ["after an empty comment", md("Body.", "", "<!-->")],
    ["after a comment shown in a fence", md("```html", "<!--", "```")],
    ["after a comment opened in indented code", md("Body.", "", "    <!-- open", "")],
    ["after a comment opened in a nested fence", md("1. Step", "   - Add:", "", "     ```html", "     <!--", "     ```", "", "     Text.", "")],
    ["after a comment closed in a nested fence", md("1. Step", "   - Add:", "", "     ```html", "     <!--", "     -->", "     ```", "", "     Text.", "")],
    // Mid-line, the comment is inline, and a heading ends the paragraph it opened in.
    ["after a comment opened in a line of text", md("Body <!-- open")],
    ["after a list item whose comment never closes", md("- <!-- open", "", "Text.", "")],
  ])("cuts at an 80/20 heading %s", (_label, before) => {
    const section = md("## 80/20", "", "- Short. -->");
    expect(splitAtSection(`${before}\n${section}`)).toEqual({ body: `${before}\n`, section });
  });
});
