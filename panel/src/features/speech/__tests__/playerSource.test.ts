import { expect, it } from "vitest";
import { derivedProjectColor } from "../../projects/projectIdentity";
import { playerSource, type PlayerSourceDeps } from "../playerSource";

const deps = (over: Partial<PlayerSourceDeps> = {}): PlayerSourceDeps => ({
  sessionOf: (id) => (id === "s1" ? { name: "zsh-1", project: "acme", title: " " } : undefined),
  isPageOpen: () => true,
  projectOnScreen: "acme",
  ...over,
});

it("falls back to the session name", () => {
  expect(playerSource("s1", deps())).toEqual({
    title: "zsh-1",
    project: { name: "acme", color: derivedProjectColor("acme"), mark: "" },
    onScreenProject: true,
    exists: true,
  });
  expect(playerSource("s1", deps({ projectOnScreen: null })).onScreenProject).toBe(false);
});

it("a page is named by its file, a pull request description by its number", () => {
  expect(playerSource("doc:acme/notes/speech-row.md", deps()).title).toBe("speech-row.md");
  expect(playerSource("doc:acme//pr/demo/12", deps()).title).toBe("PR 12");
  expect(playerSource("doc:../AGENTS.md", deps())).toMatchObject({ title: "AGENTS.md", project: null });
});

it("a source that is gone does not exist", () => {
  expect(playerSource("gone", deps())).toMatchObject({ title: "Terminal", project: null, exists: false });
  expect(playerSource("doc:acme/a.md", deps({ isPageOpen: () => false })).exists).toBe(false);
});
