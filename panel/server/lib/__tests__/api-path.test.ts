import { describe, expect, it } from "vitest";
import { isApiPath } from "../api-path.js";

describe("isApiPath", () => {
  it("counts bare /api and every path below it", () => {
    expect(isApiPath("/api")).toBe(true);
    expect(isApiPath("/api/")).toBe(true);
    expect(isApiPath("/api/skills")).toBe(true);
    expect(isApiPath("/api/projects/a/b")).toBe(true);
  });

  it("ignores case, as Express does when it matches a route", () => {
    expect(isApiPath("/API")).toBe(true);
    expect(isApiPath("/Api/push/key")).toBe(true);
    expect(isApiPath("/APIary")).toBe(false);
  });

  it("does not count SPA routes that merely start with the letters api", () => {
    expect(isApiPath("/apiary")).toBe(false);
    expect(isApiPath("/api.json")).toBe(false);
    expect(isApiPath("/")).toBe(false);
    expect(isApiPath("/projects/api")).toBe(false);
  });
});
