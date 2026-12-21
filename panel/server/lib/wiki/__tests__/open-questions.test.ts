import { describe, it, expect } from "vitest";

import { sectionItems, withoutLines } from "../open-questions";

const H = "## Contradictions";

describe("sectionItems", () => {
  it("blank-separated continuation paragraph belongs to its item", () => {
    const lines = [H, "- contradiction", "", "  Supporting evidence", "- next item", ""];
    const items = sectionItems(lines, H);
    expect(items.map((i) => i.line)).toEqual(["- contradiction", "- next item"]);
    expect(items[0].indexes).toEqual([1, 2, 3]);
    expect(items[0].details).toEqual(["", "Supporting evidence"]);
    expect(withoutLines(lines, items[0].indexes)).toBe([H, "- next item", ""].join("\n"));
  });

  it("blank-separated nested list belongs to its item", () => {
    const lines = [H, "- a", "  - one", "", "  - two", "    more", "", "- b", "## Next", "- c"];
    const items = sectionItems(lines, H);
    expect(items.map((i) => i.line)).toEqual(["- a", "- b"]);
    expect(items[0].indexes).toEqual([1, 2, 3, 4, 5]);
    expect(items[0].details).toEqual(["- one", "", "- two", "  more"]);
    expect(withoutLines(lines, items[0].indexes)).toBe([H, "", "- b", "## Next", "- c"].join("\n"));
  });

  it("a blank line followed by a top-level bullet is not consumed", () => {
    const lines = [H, "- a", "  detail", "", "- b", "", "", "## Next"];
    const items = sectionItems(lines, H);
    expect(items[0].indexes).toEqual([1, 2]);
    expect(items[0].details).toEqual(["detail"]);
    expect(items[1].indexes).toEqual([4]);
    expect(items[1].details).toEqual([]);
  });

  it("headings and bullets inside a code fence are ignored", () => {
    const lines = ["# Open", "```md", H, "- example", "```", "", H, "- real", "  ```", "  - quoted detail", "  ```", "```", "## Next", "- fenced", "```", "- b"];
    const items = sectionItems(lines, H);
    expect(items.map((i) => i.line)).toEqual(["- real", "- b"]);
    expect(items[0].indexes).toEqual([7, 8, 9, 10]);
  });

  it("trailing blank lines before the section end are not consumed", () => {
    const lines = [H, "- a", "", "", "## Next", "  - not ours"];
    expect(sectionItems(lines, H)[0].indexes).toEqual([1]);
  });
});
