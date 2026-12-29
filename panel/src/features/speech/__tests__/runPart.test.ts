import { describe, expect, it } from "vitest";
import { prepare } from "../prepare";
import { partRange, type RunPart } from "../runPart";

const BOTH = prepare("One.\n\nTwo.\n\n## 80/20\n\nShort.");
const NO_SECTION = prepare("One.\n\nTwo.");
const ONLY_SECTION = prepare("## 80/20\n\nShort.");
const PARTS: readonly RunPart[] = ["body", "section", "whole"];

describe("partRange", () => {
  it("body range ends at the section start", () => {
    expect(BOTH.sectionStart).toBe(2);
    expect(partRange(BOTH, "body")).toEqual({ from: 0, to: 2 });
  });

  it("section range starts at the section start", () => {
    expect(partRange(BOTH, "section")).toEqual({ from: 2, to: BOTH.units.length });
    expect(BOTH.units[2].text).toBe("Short.");
  });

  it("whole is every unit", () => {
    expect(partRange(BOTH, "whole")).toEqual({ from: 0, to: BOTH.units.length });
  });

  it.each(PARTS)("a missing part resolves to the whole answer (%s)", (part) => {
    expect(partRange(NO_SECTION, part)).toEqual({ from: 0, to: 2 });
    expect(ONLY_SECTION.sectionStart).toBe(0);
    expect(partRange(ONLY_SECTION, part)).toEqual({ from: 0, to: ONLY_SECTION.units.length });
  });
});
