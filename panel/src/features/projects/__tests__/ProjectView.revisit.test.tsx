import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";

import ProjectView from "../ProjectView";
import { mockFetchResponses } from "../../../test-utils";
import { renderWithQuery } from "../../../test-support/queryWrapper";
import type { WikiPageInfo, WikiTree } from "../useProjectWiki";

const PROJECT = "pavilio";
const WIKI_URL = `/api/projects/${PROJECT}/wiki`;

function page(path: string, title: string): WikiPageInfo {
  return {
    path,
    title,
    description: null,
    type: "concept",
    sourceCount: 0,
    updated: null,
    created: null,
    backlinks: [],
    sources: [],
  };
}

const TREE: WikiTree = {
  project: PROJECT,
  overview: null,
  entities: { count: 0, kinds: [] },
  concepts: { count: 1, pages: [page("wiki/concepts/speech-relay.md", "Speech relay")] },
  repos: { count: 0, repos: [] },
  interaction: { count: 0, openQuestions: null, openQuestionsCount: null, notes: [], questions: [] },
  sources: { count: 0, kinds: [] },
  other: [],
};

/** Switches the section the way a tab link does: a route change under the same ProjectView. */
function SectionSwitch() {
  const navigate = useNavigate();
  return (
    <>
      <button type="button" data-testid="to-notes" onClick={() => navigate(`/project/${PROJECT}/notes`)} />
      <button type="button" data-testid="to-wiki" onClick={() => navigate(`/project/${PROJECT}/wiki`)} />
    </>
  );
}

const wikiRequests = (fetchMock: ReturnType<typeof mockFetchResponses>) =>
  fetchMock.mock.calls.map(([input]) => String(input)).filter((url) => url.endsWith(WIKI_URL));

describe("ProjectView tab revisit", () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("switching back to a tab renders from cache", async () => {
    const fetchMock = mockFetchResponses({
      "/api/projects": [{ name: PROJECT, path: "/root/git/prv/pavilio", repos: [] }],
      [WIKI_URL]: TREE,
      "/api/files/index": [
        { relativePath: `${PROJECT}/notes/2026-12-01-a.md`, project: PROJECT, modified: 0 },
      ],
      "/api/scripts": [],
    });
    renderWithQuery(
      <MemoryRouter initialEntries={[`/project/${PROJECT}/wiki`]}>
        <Routes>
          <Route
            path="/project/:name/:section"
            element={
              <>
                <ProjectView />
                <SectionSwitch />
              </>
            }
          />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Speech relay")).toBeTruthy();
    expect(wikiRequests(fetchMock)).toHaveLength(1);

    fireEvent.click(screen.getByTestId("to-notes"));
    await screen.findByTestId("section-files-count");
    expect(screen.queryByText("Speech relay")).toBeNull();

    fireEvent.click(screen.getByTestId("to-wiki"));
    // First paint after the switch, with no await in between: the list is already there.
    expect(screen.queryByText("Loading wiki…")).toBeNull();
    expect(screen.getByText("Speech relay")).toBeTruthy();
    expect(wikiRequests(fetchMock)).toHaveLength(1);
  });
});
