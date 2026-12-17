import { describe, expect, it } from "vitest";
import { changeRunTitle } from "../changeRunTitle";

describe("changeRunTitle", () => {
  it("a title wins over the change id", () => {
    expect(changeRunTitle("2026-12-17-tanstack-query-tabs", "Cached reads for project tabs")).toBe(
      "Cached reads for project tabs",
    );
  });

  it("no title falls back to the undated slug in sentence case", () => {
    expect(changeRunTitle("2026-12-17-tanstack-query-tabs", null)).toBe("Tanstack query tabs");
  });

  it("a blank title falls back to the slug", () => {
    expect(changeRunTitle("2026-12-17-tanstack-query-tabs", "   ")).toBe("Tanstack query tabs");
  });

  it("an undated change id is used whole", () => {
    expect(changeRunTitle("web-push-when-closed", null)).toBe("Web push when closed");
  });
});
