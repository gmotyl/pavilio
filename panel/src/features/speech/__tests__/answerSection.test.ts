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
});
