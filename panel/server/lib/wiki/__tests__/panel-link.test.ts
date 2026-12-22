import { describe, it, expect } from "vitest";

import { mockupLink, mockupProject } from "../../../../src/features/projects/mockupLink";
import { PROJECT_SECTIONS, SPECIAL_SECTIONS } from "../../../../src/features/projects/sections";
import { FILE_SECTIONS, panelLink, projectFileLink } from "../panel-link";

describe("panelLink", () => {
  it("panelLink builds the wiki tab route for wiki pages", () => {
    expect(panelLink("pavilio/wiki/sources/progress-2026-10-16-adopt-anytts-execute.md")).toBe(
      "/project/pavilio/wiki?file=pavilio%2Fwiki%2Fsources%2Fprogress-2026-10-16-adopt-anytts-execute.md",
    );
    expect(panelLink("pavilio/wiki/index.md")).toBe("/project/pavilio/wiki?file=pavilio%2Fwiki%2Findex.md");
  });

  it("panelLink builds the view route for other files", () => {
    expect(panelLink("pavilio/progress/2026-10-19-x.md")).toBe("/view/pavilio/progress/2026-10-19-x.md");
    // `wiki` that is not the second segment is not the project's wiki.
    expect(panelLink("pavilio/notes/wiki/a.md")).toBe("/view/pavilio/notes/wiki/a.md");
  });

  it("panelLink keeps a leading projects/ segment", () => {
    // Only the CLI strips `projects/`; here it may be a real directory under projectsDir.
    expect(panelLink("projects/pavilio/memo/a.md")).toBe("/view/projects/pavilio/memo/a.md");
  });

  it("panelLink encodes reserved characters like linkHref", () => {
    expect(panelLink("my proj/notes/a #1?.md")).toBe("/view/my%20proj/notes/a%20%231%3F.md");
    expect(panelLink("my proj/wiki/a #1?.md")).toBe(
      "/project/my%20proj/wiki?file=my%20proj%2Fwiki%2Fa%20%231%3F.md",
    );
    for (const link of [panelLink("p/wiki/x.md"), panelLink("p/x.md"), panelLink("//evil.com/x.md")]) {
      expect(link.startsWith("/")).toBe(true);
      expect(link.startsWith("//")).toBe(false);
      expect(link).not.toMatch(/^[a-z]+:/i);
    }
  });
});

describe("projectFileLink", () => {
  it("wiki links keep raw parentheses from both panelLink and projectFileLink", () => {
    const link = "/project/my-app/wiki?file=my-app%2Fwiki%2Fa%20(draft).md";
    expect(panelLink("my-app/wiki/a (draft).md")).toBe(link);
    expect(projectFileLink("my-app/wiki/a (draft).md")).toBe(link);
  });

  it("projectFileLink routes file-section paths to their project tab", () => {
    expect(projectFileLink("my-app/notes/x.md")).toBe(
      "/project/my-app/notes?file=my-app%2Fnotes%2Fx.md",
    );
    expect(projectFileLink("pavilio/qa/runs/r1/report.md")).toBe(
      "/project/pavilio/qa?file=pavilio%2Fqa%2Fruns%2Fr1%2Freport.md",
    );
    for (const section of ["notes", "memo", "progress", "qa", "mockups"]) {
      expect(projectFileLink(`p/${section}/x.md`)).toBe(`/project/p/${section}?file=p%2F${section}%2Fx.md`);
    }
  });

  it("projectFileLink keeps the archived prefix in file and links the project tab", () => {
    expect(projectFileLink("archived/demo/progress/x.md")).toBe(
      "/project/demo/progress?file=archived%2Fdemo%2Fprogress%2Fx.md",
    );
  });

  it("projectFileLink encodes reserved characters and parentheses", () => {
    expect(projectFileLink("my proj/memo/a b #1 (draft)?.md")).toBe(
      "/project/my%20proj/memo?file=my%20proj%2Fmemo%2Fa%20b%20%231%20%28draft%29%3F.md",
    );
    // A parenthesis in the project name would end a Markdown link target just the same.
    expect(projectFileLink("p (old)/memo/x.md")).toBe(
      "/project/p%20%28old%29/memo?file=p%20%28old%29%2Fmemo%2Fx.md",
    );
  });

  it("projectFileLink matches the mockups Copy link target", () => {
    for (const path of ["pavilio/mockups/a (1).html", "archived/demo/mockups/sub/a #2.png"]) {
      // The text has no brackets or parentheses, so the target is all that follows `](`.
      const copied = mockupLink("label", path, mockupProject(path)!);
      expect(copied).toBe(`[label](${projectFileLink(path)})`);
    }
  });

  it("projectFileLink falls back to panelLink for wiki, plans and other files", () => {
    for (const path of [
      "pavilio/wiki/index.md",
      "archived/demo/wiki/x.md",
      "pavilio/plans/x.md",
      "pavilio/notes",
      "pavilio/notes/",
      "archived/notes/x.md",
      "pavilio/PROJECT.md",
      "README.md",
      // An empty project segment names no project tab.
      "/notes/x.md",
    ]) {
      expect(projectFileLink(path)).toBe(panelLink(path));
    }
  });

  it("projectFileLink never emits a host", () => {
    for (const path of [
      "p/notes/x.md",
      "archived/p/notes/x.md",
      "p/x.md",
      "//evil.com/x.md",
      "//evil.com/notes/x.md",
      "/notes/x.md",
      "https://evil.com/notes/x.md",
    ]) {
      expect(projectFileLink(path)).toMatch(/^\/(?!\/)/);
    }
  });

  it("FILE_SECTIONS are project tabs that own the file param", () => {
    expect(FILE_SECTIONS.size).toBeGreaterThan(0);
    for (const section of FILE_SECTIONS) {
      expect(PROJECT_SECTIONS).toContain(section);
      expect(SPECIAL_SECTIONS.has(section)).toBe(false);
    }
  });
});
