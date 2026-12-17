import { describe, it, expect } from "vitest";
import { screen, fireEvent, waitFor } from "@testing-library/react";
import { renderWithRouter as renderWithRouterOnly, mockFetchResponses } from "../../../test-utils";
import { queryWrapper } from "../../../test-support/queryWrapper";
import ContextTab from "../ContextTab";

/** The tab reads through the query cache: each render gets a provider of its own, fresh cache. */
const renderWithRouter: typeof renderWithRouterOnly = (ui, options = {}) =>
  renderWithRouterOnly(ui, { wrapper: queryWrapper().wrapper, ...options });

const ctx = {
  project: "demo",
  sources: [{ id: "project", label: "project", absoluteRoot: "/p" }],
  contexts: [
    { source: "project", filename: "CONTEXT.md", absolutePath: "/p/CONTEXT.md", modified: 5, relativeToProjectsDir: "demo/CONTEXT.md" },
    { source: "project", filename: "GLOSSARY.md", absolutePath: "/p/GLOSSARY.md", modified: 9, relativeToProjectsDir: "demo/GLOSSARY.md" },
  ],
  adrs: [],
  specs: [],
};

describe("ContextTab filter", () => {
  it("filters context files by substring", async () => {
    mockFetchResponses({ "/context": ctx, "/api/projects/demo/context": ctx });
    renderWithRouter(<ContextTab projectName="demo" />, { initialEntries: ["/"] });
    expect(await screen.findByTestId("context-tab-file-project-GLOSSARY.md")).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("file-list-filter-input"), { target: { value: "gloss" } });
    // The query is debounced; poll until the filter settles instead of racing a
    // fixed delay (which also lets debounce/auto-select state updates run in act).
    await waitFor(() =>
      expect(screen.queryByTestId("context-tab-file-project-CONTEXT.md")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("context-tab-file-project-GLOSSARY.md")).toBeInTheDocument();
  });
});
