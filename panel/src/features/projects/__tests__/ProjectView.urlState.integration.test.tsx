/**
 * Integration tests for last-path persistence loop.
 *
 * ProjectView is a large component that requires many providers and fetch calls.
 * Per the task spec, we replace the first two tests with lightweight harnesses
 * that exercise the real useLastPath hook and ProjectRedirect component directly,
 * preserving the three intents:
 *   (a) useLastPath writes on navigation
 *   (b) ProjectRedirect redirects to stored path
 *   (c) per-project isolation
 */
import { render as renderUi, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useParams } from "react-router-dom";
import { beforeEach, describe, expect, it, vi, afterEach } from "vitest";
import ProjectRedirect from "../ProjectRedirect";
import ProjectView from "../ProjectView";
import { useLastPath } from "../../shell/useLastPath";
import { readLastPath, writeLastPath } from "../../shell/lastPath";
import { jsonResponse, stubFetch } from "../../../test-utils";
import { projectFileLink } from "../../../../server/lib/wiki/panel-link";
import type { ReactElement } from "react";
import { queryWrapper } from "../../../test-support/queryWrapper";

/** ProjectView reads the todo count from the query cache: each render gets a fresh one. */
const render = (ui: ReactElement) => renderUi(ui, { wrapper: queryWrapper().wrapper });

/** Minimal stand-in for ProjectView: just calls useLastPath so storage is written. */
function FakeProjectView() {
  const { name } = useParams<{ name: string }>();
  useLastPath(name);
  return <div data-testid="project-view" />;
}

/** File reads answer with a body; every list endpoint answers empty. */
const stubProjectFetch = () =>
  stubFetch(
    {
      "/api/files/read/": (url: string) =>
        jsonResponse({ content: "stub content", absolutePath: url }),
    },
    [],
  );

describe("ProjectView URL state persistence", () => {
  beforeEach(() => {
    sessionStorage.clear();
    stubProjectFetch();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("writes last path to storage on navigation inside a project", async () => {
    render(
      <MemoryRouter
        initialEntries={["/project/pavilio/notes?file=pavilio/notes/foo.md"]}
      >
        <Routes>
          <Route
            path="/project/:name"
            element={<ProjectRedirect fallback={<FakeProjectView />} />}
          />
          <Route path="/project/:name/:section" element={<FakeProjectView />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() =>
      expect(readLastPath("pavilio")).toBe(
        "/project/pavilio/notes?file=pavilio/notes/foo.md",
      ),
    );
  });

  it("redirects /project/:name to the stored last path", async () => {
    writeLastPath(
      "pavilio",
      "/project/pavilio/notes?file=pavilio/notes/foo.md",
    );
    render(
      <MemoryRouter initialEntries={["/project/pavilio"]}>
        <Routes>
          <Route
            path="/project/:name"
            element={<ProjectRedirect fallback={<FakeProjectView />} />}
          />
          <Route path="/project/:name/:section" element={<FakeProjectView />} />
        </Routes>
      </MemoryRouter>,
    );
    // After redirect, useLastPath writes the new location back to storage —
    // it should equal the stored path.
    await waitFor(() =>
      expect(readLastPath("pavilio")).toBe(
        "/project/pavilio/notes?file=pavilio/notes/foo.md",
      ),
    );
  });

  it("keeps each project's last path independent", () => {
    writeLastPath("a", "/project/a/notes?file=a.md");
    writeLastPath("b", "/project/b/repos?repo=r&file=x.ts");
    expect(readLastPath("a")).toBe("/project/a/notes?file=a.md");
    expect(readLastPath("b")).toBe("/project/b/repos?repo=r&file=x.ts");
  });
});

describe("ProjectView opened from a generated panel link", () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("requests the linked file when its name holds # and ?", async () => {
    const fetchMock = stubProjectFetch();
    render(
      <MemoryRouter initialEntries={[projectFileLink("demo/memo/release #2?.md")]}>
        <Routes>
          <Route path="/project/:name/:section" element={<ProjectView />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText("stub content")).toBeTruthy();
    const reads = fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith("/api/files/read/"));
    expect(reads).toEqual(["/api/files/read/demo/memo/release%20%232%3F.md"]);
  });
});

/**
 * ProjectView backs the notes/memo/progress/QA file lists, and it renders the
 * shared useFileListControls bar. The archived checkbox is composed by PlansTab
 * alone (ContextTab.test.tsx pins the same guard for the context tab), so no
 * section tab may grow one. The real component renders here on the same
 * `stubProjectFetch()` the tests above use.
 */
describe("ProjectView file-list controls", () => {
  beforeEach(() => {
    sessionStorage.clear();
    stubProjectFetch();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(["notes", "memo", "progress", "qa"])(
    "the %s tab renders no archived checkbox",
    async (section) => {
      render(
        <MemoryRouter initialEntries={[`/project/pavilio/${section}`]}>
          <Routes>
            <Route path="/project/:name/:section" element={<ProjectView />} />
          </Routes>
        </MemoryRouter>,
      );
      // The shared filter/sort bar is up, so a null checkbox query means the
      // checkbox is absent — not that the controls never rendered.
      expect(await screen.findByTestId("file-list-filter-input")).toBeTruthy();
      expect(screen.queryByTestId("plans-tab-archived-toggle")).toBeNull();
      expect(screen.queryByRole("checkbox")).toBeNull();
    },
  );
});
