import { describe, expect, it } from "vitest";
import { MAX_PREVIEW_CHARS, MAX_SUMMARY_CHARS, notificationText } from "../notificationText";

const session = { id: "sess-42", name: "claude-3", project: "pavilio" };

/** The preview line of a body, or undefined when the body is a single line. */
function preview(body: string): string | undefined {
  return body.split("\n")[1];
}

describe("notificationText", () => {
  it("titles the notification with the project name", () => {
    const copy = notificationText({ session });

    expect(copy.title).toBe("pavilio");
  });

  it("uses the terminal title for the body's first line", () => {
    const copy = notificationText({
      session: { ...session, title: "Fix the reader bar" },
      latestUtterance: "Done.",
    });

    expect(copy.body.split("\n")[0]).toBe("Fix the reader bar");
  });

  it("falls back to the session name when no title has been published", () => {
    const copy = notificationText({ session, latestUtterance: "Done." });

    expect(copy.body.split("\n")[0]).toBe("claude-3");
  });

  it("appends a plain-text preview of the latest utterance", () => {
    const copy = notificationText({
      session,
      latestUtterance: "The tests pass.\n\n  The   branch is   ready\nfor review.",
    });

    expect(copy.body).toBe("claude-3\nThe tests pass. The branch is ready for review.");
  });

  it("truncates a long preview on a word boundary with an ellipsis", () => {
    // 30 five-letter words: 179 characters, well past the bound.
    const words = Array.from({ length: 30 }, (_, i) => `w${String(i).padStart(3, "0")}x`);
    const copy = notificationText({ session, latestUtterance: words.join(" ") });

    const line = preview(copy.body);
    expect(line).toBeDefined();
    // The bound includes the ellipsis itself.
    expect(line!.length).toBeLessThanOrEqual(120);
    expect(line!.endsWith("…")).toBe(true);

    // Every word before the ellipsis is whole — nothing was cut mid-word.
    const kept = line!.slice(0, -1).trimEnd().split(" ");
    expect(kept.every((word) => words.includes(word))).toBe(true);
    // And the cut is as late as the bound allows: one more word would not fit.
    expect(kept.length).toBe(20);
  });

  it("leaves a short preview whole", () => {
    // Exactly at the bound: 120 characters must not be truncated.
    const exact = `${"a".repeat(59)} ${"b".repeat(60)}`;
    expect(exact).toHaveLength(120);

    const copy = notificationText({ session, latestUtterance: exact });

    expect(preview(copy.body)).toBe(exact);
    expect(copy.body).not.toContain("…");
  });

  it("strips markdown tables, links and code fences out of the preview", () => {
    const latestUtterance = [
      "## Summary",
      "",
      "**TLDR:** the fix is in, see [the PR](https://github.com/gmotyl/pavilio/pull/7).",
      "",
      "```ts",
      "const order = useTerminalOrdering();",
      "```",
      "",
      "| cell | state |",
      "| --- | ----- |",
      "| one  | armed |",
      "",
      "Nothing else changed.",
    ].join("\n");

    const copy = notificationText({ session, latestUtterance });
    const line = preview(copy.body)!;

    expect(line).toContain("the fix is in");
    expect(line).toContain("the PR");
    expect(line).not.toContain("useTerminalOrdering");
    expect(line).not.toContain("armed");
    expect(line).not.toContain("https://");
    for (const syntax of ["```", "|", "](", "[", "**", "#", "---"]) {
      expect(line).not.toContain(syntax);
    }
  });

  it("names what was skipped with a plain word instead of a sentinel", () => {
    const latestUtterance = [
      "Here is the result.",
      "",
      "| cell | state |",
      "| --- | ----- |",
      "| one  | armed |",
      "",
      "```ts",
      "const order = useTerminalOrdering();",
      "```",
      "",
      "All __done__ and _shipped_.",
    ].join("\n");

    const line = preview(notificationText({ session, latestUtterance }).body)!;

    expect(line).not.toContain("⟦");
    expect(line).not.toContain("⟧");
    expect(line).toContain("(table)");
    expect(line).toContain("(code)");
    expect(line).toContain("All done and shipped.");
  });

  it("keeps a literal asterisk in the preview", () => {
    const copy = notificationText({
      session,
      latestUtterance: "So 2 * 3 = 6, a * b is the product, and 4*5 = 20.",
    });

    expect(preview(copy.body)).toBe("So 2 * 3 = 6, a * b is the product, and 4*5 = 20.");
  });

  it("does not read emphasis across products or drop a spaced operator", () => {
    const copy = notificationText({
      session,
      latestUtterance: "2*3 and 4*5, a*b*c, 5 * -3 and (a) * (b).",
    });

    expect(preview(copy.body)).toBe("2*3 and 4*5, a*b*c, 5 * -3 and (a) * (b).");
  });

  it("keeps an asterisk that no operand rule would recognise", () => {
    const copy = notificationText({
      session,
      latestUtterance: "Compute (a + b) * c, then 5*-3.",
    });

    expect(preview(copy.body)).toBe("Compute (a + b) * c, then 5*-3.");
  });

  it("still unwraps bold and emphasis, and drops list bullets", () => {
    const copy = notificationText({
      session,
      latestUtterance: "**bold** and *em* stay readable.\n\n* first item\n  * nested item",
    });

    expect(preview(copy.body)).toBe("bold and em stay readable. first item. nested item.");
  });

  it("keeps the heading on one line when the title spans several", () => {
    const copy = notificationText({
      session: { ...session, title: "  Fix the\n  reader   bar \n" },
      latestUtterance: "Done.",
    });

    expect(copy.body).toBe("Fix the reader bar\nDone.");
  });

  it("falls back to the session name when the title is blank", () => {
    const copy = notificationText({ session: { ...session, title: "  \n " } });

    expect(copy.body).toBe("claude-3");
  });

  it("omits the preview entirely when the session has never spoken", () => {
    const copy = notificationText({ session: { ...session, title: "Fix the reader bar" } });

    expect(copy.body).toBe("Fix the reader bar");
  });

  it("tags the notification with the session id", () => {
    const copy = notificationText({ session });

    expect(copy.tag).toBe("sess-42");
    expect(copy.data).toEqual({ sessionId: "sess-42", project: "pavilio" });
  });

  describe("80/20 section", () => {
    const start = "The start of the answer.";

    /** The lines under the terminal's name. */
    function shown(...answer: string[]): string[] {
      const { body } = notificationText({ session, latestUtterance: answer.join("\n") });
      const [name, ...lines] = body.split("\n");
      expect(name).toBe("claude-3");
      return lines;
    }

    it("shows the 80/20 section instead of the answer's start, one line per point", () => {
      const answer = [
        start,
        "",
        "---",
        "## 80/20",
        "",
        "- ✅ **Result:** the fix is in, see [the log](https://example.com/log).",
        "- 👉 **Next:**",
        "  1. **Merge** the PR",
        "",
        "  2. Restart `alpha`!",
        "- ⚠️ 2 * 3, **as it was.**",
        "Plain line",
        "---",
      ];
      const lines = [
        "✅ Result: the fix is in, see the log.",
        "👉 Next:",
        "Merge the PR.",
        "Restart alpha!",
        "⚠️ 2 * 3, as it was.",
        "Plain line",
      ];

      expect(shown(...answer)).toEqual(lines);
      expect(shown(answer.join("\r\n"))).toEqual(lines);
    });

    it("keeps the letters of nested options", () => {
      expect(
        shown(start, "## 80/20", "- ❓ **Decide:** which one?", "  - A) keep it", "  - **B)** drop it", "    - C) ask again?"),
      ).toEqual(["❓ Decide: which one?", "A) keep it.", "B) drop it.", "C) ask again?"]);
    });

    it("uses the last 80/20 heading", () => {
      expect(shown("## 80/20", "- first", "## Details", "More.", "### 80/20", "- last")).toEqual(["last."]);
      expect(shown("## 80/20", "- first", "### 80/20", "- last")).toEqual(["last."]);
    });

    it("ends the section at the next heading of its level", () => {
      expect(shown("## 80/20", "- a", "### **Inner** ###", "- b", "## Next", "- c")).toEqual(["a.", "Inner", "b."]);
      expect(shown("### 80/20", "- a", "# Next", "- b")).toEqual(["a."]);
      expect(shown("## 80/20", "- a", "##", "- b")).toEqual(["a."]);
    });

    it.each(["# 80/20", "###### 80/20", "## **80/20**", "## 80/20 ##", "  ## __80/20__ ##  "])(
      "reads %j as the heading",
      (heading) => {
        expect(shown(start, heading, "- a")).toEqual(["a."]);
      },
    );

    it("ignores 80/20 in plain text and in a code fence", () => {
      for (const text of ["80/20", "- 80/20", "**80/20**", "#80/20", "## The 80/20 rule", "    ## 80/20"]) {
        expect(shown(start, "", text, "", "after")[0]).toMatch(/^The start of the answer\./);
      }
      for (const [open, close] of [["```md", "```"], ["~~~", "~~~"], ["````md\n```", "```\n````"], ["~~~\n```", "~~~"], ["```", ""]]) {
        const quoted = [open, "## 80/20", "- quoted", close];
        expect(shown(start, ...quoted)[0]).toMatch(/^The start of the answer\./);
        // The real section is found before a quoted one, and after it.
        expect(shown(start, "## 80/20", "- real", "## Example", ...quoted)).toEqual(["real."]);
        if (close) expect(shown(start, ...quoted, "## 80/20", "- real")).toEqual(["real."]);
      }
    });

    it("ignores 80/20 in a comment, and shows none of the comment", () => {
      const hidden = ["<!--", "## 80/20", "- hidden", "-->"];
      expect(shown("Start.", ...hidden, "After.")).toEqual(["Start. After."]);
      expect(shown("## 80/20", "- real", ...hidden, "- more")).toEqual(["real.", "more."]);
    });

    it("does not take a line that opens with an inline code span for a fence", () => {
      expect(shown("```pnpm test``` passes.", "## 80/20", "- a")).toEqual(["a."]);
    });

    it.each([
      ["- ```sh", "  ```"],
      ["1. ```sh", "   ```"],
      ["10. ```sh", "    ```"],
      ["- ```sh", "    ```"],
      ["  - ~~~", "    ~~~"],
    ])("finds the section after a code fence opened on the list line %j", (open, close) => {
      expect(shown("Run it:", open, "  npm test", close, "", "## 80/20", "- a")).toEqual(["a."]);
      const indent = close.slice(0, -3);
      expect(shown(start, open, `${indent}## 80/20`, `${indent}- quoted`, close)[0]).toMatch(/^The start of the answer\./);
    });

    it("does not close a list item's code fence at a quoted list line", () => {
      expect(shown("Start.", "", "- ```md", "  - ```", "  ## 80/20", "  quoted", "  ```")[0]).toMatch(/^Start\./);
      expect(shown("- ```md", "  - ```", "  x", "  ```", "", "## 80/20", "- a")).toEqual(["a."]);
    });

    it("does not close a list item's code fence at a fence line indented as its content", () => {
      expect(shown("Start.", "", "- ```md", "      ```", "  ## 80/20", "  quoted", "  ```")[0]).toMatch(/^Start\./);
      expect(shown("- ```md", "      ```", "  x", "  ```", "", "## 80/20", "- a")).toEqual(["a."]);
      // Up to three spaces past the item's text still close it.
      expect(shown("- ```md", "  x", "     ```", "", "## 80/20", "- a")).toEqual(["a."]);
    });

    it("finds the section after a code fence further down a list item", () => {
      expect(shown("- Run it:", "    ```sh", "    npm test", "  ```", "", "## 80/20", "- a")).toEqual(["a."]);
      expect(shown("- Run it:", "", "  ```sh", "  npm test", "    ```", "", "## 80/20", "- a")).toEqual(["a."]);
      // The item has ended, so this fence is an ordinary one.
      expect(shown("10. Run it:", "", "Then:", "```sh", "npm test", "```", "## 80/20", "- a")).toEqual(["a."]);
    });

    it("ignores 80/20 in an HTML block", () => {
      const block = ["<div>", "## 80/20", "- hidden text", "</div>"];
      expect(shown("Start.", "", ...block, "", "End.")).toEqual(["Start. (HTML) End."]);
      expect(shown("Start.", "", ...block, "", "## 80/20", "- a")).toEqual(["a."]);
      // The speech filter removes the whole block, the blank lines in it included.
      const details = ["<details>", "<summary>x</summary>", "", "## 80/20", "- a", "", "</details>"];
      expect(shown("Start.", "", ...details)).toEqual(["Start. (HTML)"]);
    });

    it("does not end the section at a heading in an HTML block", () => {
      expect(shown("## 80/20", "- a", "<div>", "## Inner", "- hidden", "</div>", "- b", "## Next", "- c")).toEqual([
        "a.",
        "(HTML)",
        "b.",
      ]);
    });

    it("skips only the line of an HTML tag that is never closed", () => {
      expect(shown("Start.", "", "<div>", "## 80/20", "- a")).toEqual(["a."]);
    });

    it("reads an HTML line in a code fence as code", () => {
      expect(shown("```html", "<div>", "```", "", "## 80/20", "- a", "", "</div>", "- b")).toEqual(["a.", "(HTML)", "b."]);
    });

    it("keeps a line that is only an emoji", () => {
      expect(shown("## 80/20", "- a", "", "🎉", "", "- b")).toEqual(["a.", "🎉", "b."]);
    });

    it("names code and tables inside the section, and does not end it at a heading in the code", () => {
      expect(
        shown(
          "## 80/20",
          "- a",
          "```sh",
          "## Setup",
          "run | this",
          "```",
          "- b",
          "  ~~~",
          "  # Other",
          "  ~~~",
          "",
          "| cell | state |",
          "| ---- | ----- |",
          "| one  | armed |",
          "- c",
        ),
      ).toEqual(["a.", "(code)", "b.", "(code)", "(table)", "c."]);
    });

    it("falls back to the start of the answer when the section is empty", () => {
      for (const section of [[], ["", "  "], ["---"], ["```", "code", "```"], ["## Next"]]) {
        const lines = shown(start, "", "word ".repeat(60), "## 80/20", ...section);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatch(/^The start of the answer\. word .*…$/);
        expect(lines[0].length).toBeLessThanOrEqual(MAX_PREVIEW_CHARS);
      }
    });

    it("cuts a long section at 400 characters on a word boundary", () => {
      expect(MAX_SUMMARY_CHARS).toBe(400);
      const exact = ["a".repeat(199), "b".repeat(200)];
      expect(shown("## 80/20", ...exact)).toEqual(exact);

      // One character over: the second line is one word, so the cut is at the line break.
      expect(shown("## 80/20", exact[0], `${exact[1]}b`)).toEqual([`${exact[0]}…`]);

      // 50 lines of "word word", 10 characters each with the line break.
      const points = Array.from({ length: 50 }, () => "word word");
      const text = shown("## 80/20", ...points).join("\n");
      expect(text).toBe(`${points.slice(0, 39).join("\n")}\nword word…`);
      expect(text.length).toBeLessThanOrEqual(MAX_SUMMARY_CHARS);
    });
  });
});
