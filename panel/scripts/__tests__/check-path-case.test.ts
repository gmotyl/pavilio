import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { findCaseCollisions } from "../check-path-case.mjs";

describe("findCaseCollisions", () => {
  it("flags modules whose extensionless specifier differs only by case", () => {
    expect(
      findCaseCollisions(["src/p/todoColumns.ts", "src/p/TodoColumns.tsx", "src/p/TodoTab.tsx"]),
    ).toEqual([{ kind: "module", names: ["src/p/TodoColumns.tsx", "src/p/todoColumns.ts"] }]);
  });

  it("flags a file spelled in two casings", () => {
    expect(findCaseCollisions(["README.md", "readme.md"])).toEqual([
      { kind: "path", names: ["README.md", "readme.md"] },
    ]);
  });

  it("flags a directory spelled in two casings once, not per file beneath it", () => {
    expect(findCaseCollisions(["src/Foo/a.ts", "src/foo/a.ts"])).toEqual([
      { kind: "path", names: ["src/Foo", "src/foo"] },
    ]);
  });

  it("allows names that differ by more than case", () => {
    expect(
      findCaseCollisions([
        "src/p/dueColumns.ts",
        "src/p/TodoColumns.tsx",
        "src/p/TodoColumns.test.tsx",
        "src/p/index.ts",
        "src/p/index.css",
        "src/p/logo.svg",
        "src/p/Logo.png",
      ]),
    ).toEqual([]);
  });

  it("finds no collision in this repository", () => {
    const paths = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
      .split("\0")
      .filter(Boolean);
    expect(findCaseCollisions(paths)).toEqual([]);
  });
});
