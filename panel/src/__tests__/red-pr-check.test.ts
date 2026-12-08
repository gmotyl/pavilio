import { it, expect } from "vitest";

// Throwaway: proves the required `unit` check blocks a merge. Never merged.
it("fails on purpose", () => {
  expect(1).toBe(2);
});
