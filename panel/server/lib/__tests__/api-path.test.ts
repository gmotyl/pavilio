import { describe, expect, it } from "vitest";
import { isApiPath } from "../api-path.js";

describe("isApiPath", () => {
  it("counts bare /api and every path below it", () => {
    expect(isApiPath("/api")).toBe(true);
    expect(isApiPath("/api/")).toBe(true);
    expect(isApiPath("/api/skills")).toBe(true);
    expect(isApiPath("/api/projects/a/b")).toBe(true);
  });

  it("does not count SPA routes that merely start with the letters api", () => {
    expect(isApiPath("/apiary")).toBe(false);
    expect(isApiPath("/api.json")).toBe(false);
    expect(isApiPath("/API")).toBe(false);
    expect(isApiPath("/")).toBe(false);
    expect(isApiPath("/projects/api")).toBe(false);
  });
});
