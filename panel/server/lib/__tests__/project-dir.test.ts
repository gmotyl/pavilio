import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { liveProjectNames } from "../project-dir";

describe("liveProjectNames", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "project-dir-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const project = (rel: string) => {
    mkdirSync(join(dir, rel), { recursive: true });
    writeFileSync(join(dir, rel, "PROJECT.md"), "# p\n");
  };

  it("lists dirs with PROJECT.md only, skipping archived/ and plain files", () => {
    project("alpha");
    project("beta");
    mkdirSync(join(dir, "no-project-md"));
    // archived/ holds nested projects but has no PROJECT.md of its own.
    project("archived/gamma");
    writeFileSync(join(dir, "notes.md"), "not a project\n");
    writeFileSync(join(dir, "PROJECT.md"), "a stray file at the root\n");

    expect(liveProjectNames(dir).sort()).toEqual(["alpha", "beta"]);
  });
});
