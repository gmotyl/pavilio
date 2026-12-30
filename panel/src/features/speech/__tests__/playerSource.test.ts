import { expect, it } from "vitest";
import { derivedProjectColor } from "../../projects/projectIdentity";
import { prSpeechKey } from "../../repos/PrDescription";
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

it("a page is named by its file", () => {
  expect(playerSource("doc:acme/notes/speech-row.md", deps()).title).toBe("speech-row.md");
  expect(playerSource("doc:../AGENTS.md", deps())).toMatchObject({ title: "AGENTS.md", project: null });
});

it.each([
  ["its description", "", "PR 12"],
  ["a comment", "/c/999", "PR 12"],
  ["a thread", "/t/999", "PR 12"],
  ["a rendered file", "/f/docs/readme.md", "readme.md"],
  ["a rendered file at the root", "/f/readme.md", "readme.md"],
  ["a file under a folder that looks like a comment", "/f/3/c/9", "9"],
])("a pull request's page is named for what is read: %s", (_what, suffix, title) => {
  for (const repo of ["demo", "acme/demo", "34"]) {
    const key = prSpeechKey("acme", { repo, number: 12 }) + suffix;
    expect(playerSource(key, deps())).toMatchObject({ title, project: { name: "acme" } });
  }
});

it("a source that is gone does not exist", () => {
  expect(playerSource("gone", deps())).toMatchObject({ title: "Terminal", project: null, exists: false });
  expect(playerSource("doc:acme/a.md", deps({ isPageOpen: () => false })).exists).toBe(false);
});

it("a padded project name is the project the host's voice goes by", () => {
  const padded = deps({ sessionOf: () => ({ name: "zsh-1", project: " acme ", title: "" }) });
  expect(playerSource("s1", padded).project?.name).toBe("acme");
  expect(playerSource("s1", padded).onScreenProject).toBe(true);
  // A blank one is no project.
  expect(playerSource("s1", deps({ sessionOf: () => ({ name: "zsh-1", project: "  ", title: "" }) })).project).toBeNull();
  // Nor is one the server left out.
  const none = { name: "zsh-1" } as ReturnType<PlayerSourceDeps["sessionOf"]>;
  expect(playerSource("s1", deps({ sessionOf: () => none })).project).toBeNull();
});
