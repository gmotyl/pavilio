import { describe, it, expect, beforeEach, afterEach, onTestFinished, vi } from "vitest";
import { screen, waitFor, fireEvent, within } from "@testing-library/react";
import { renderWithRouter as renderWithRouterOnly, mockFetchResponses } from "../../../test-utils";
import { queryWrapper } from "../../../test-support/queryWrapper";
import { startRealtimeBridge, type RealtimeListener } from "../../../lib/query/realtimeBridge";

vi.mock("../../realtime/useWebSocket", () => ({
  useWebSocket: () => ({ lastMessage: null }),
}));

// The page's ▶ layer as a probe: which speech key the rendered markdown sits
// under. `speechKey` stands in for the projects directory the server reports,
// so a test can give the open page a key.
let speechKey: string | null = null;
vi.mock("../docSpeech", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../docSpeech")>();
  return {
    ...actual,
    useDocSpeech: (...args: Parameters<typeof actual.useDocSpeech>) => {
      const real = actual.useDocSpeech(...args);
      return speechKey && args[2] ? { key: speechKey, text: args[1] ?? "" } : real;
    },
  };
});
// The toolbar's speaking half needs the panel's one speech host; these tests
// are about the page under it, so a keyed page gets no toolbar.
vi.mock("../ViewerActions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../ViewerActions")>();
  const Real = actual.default;
  return {
    ...actual,
    default: (props: import("react").ComponentProps<typeof Real>) => (speechKey ? null : <Real {...props} />),
  };
});
vi.mock("../../speech/PagePlayFromHere", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../speech/PagePlayFromHere")>();
  return {
    ...actual,
    PagePlayFromHere: ({ docKey, children }: { docKey?: string; children: import("react").ReactNode }) => (
      <div data-testid="play-from-here" data-doc-key={docKey ?? ""}>
        {children}
      </div>
    ),
  };
});

import PlansTab from "../PlansTab";
import { readLastSectionFile } from "../../shell/lastPath";

/** The tab reads through the query cache: each render gets a provider of its own, fresh cache. */
const renderWithRouter: typeof renderWithRouterOnly = (ui, options = {}) =>
  renderWithRouterOnly(ui, { wrapper: queryWrapper().wrapper, ...options });

// Legacy (flat) plan sources — files, not OpenSpec changes.
const TREE = {
  project: "contoso",
  sources: [
    {
      id: "project",
      label: "contoso",
      absoluteRoot: "/p/projects/contoso/plans",
      files: [
        {
          source: "project",
          filename: "2026-01-01-foo.md",
          absolutePath: "/p/projects/contoso/plans/2026-01-01-foo.md",
          modified: 2,
          relativeToProjectsDir: "contoso/plans/2026-01-01-foo.md",
        },
      ],
    },
    {
      id: "workspace",
      label: "workspace (.kilo)",
      absoluteRoot: "/p/.kilo/plans",
      files: [
        {
          source: "workspace",
          filename: "woo.md",
          absolutePath: "/p/.kilo/plans/woo.md",
          modified: 1,
          relativeToProjectsDir: null,
        },
      ],
    },
  ],
};

const artifact = (over: Record<string, unknown>) => ({
  kind: "proposal",
  capability: null,
  filename: "proposal.md",
  modified: 5,
  relativeToProjectsDir: null,
  ...over,
});

// Two OpenSpec sources that both carry the SAME change id → one coordinated group.
const OPENSPEC_TREE = {
  project: "contoso",
  sources: [
    TREE.sources[0],
    {
      id: "openspec:project",
      label: "contoso (OpenSpec)",
      kind: "openspec",
      mode: "store",
      openspecDir: "/p/projects/contoso/plans/openspec",
      changes: [
        {
          changeId: "add-fulfillment-api",
          source: "openspec:project",
          status: "active",
          archiveDate: null,
          artifacts: [
            artifact({
              kind: "proposal",
              filename: "proposal.md",
              absolutePath: "/p/openspec/changes/add-fulfillment-api/proposal.md",
            }),
          ],
        },
      ],
    },
    {
      id: "openspec:repo:storefront",
      label: "storefront (OpenSpec)",
      kind: "openspec",
      mode: "native",
      openspecDir: "/r/storefront/openspec",
      changes: [
        {
          changeId: "add-fulfillment-api",
          source: "openspec:repo:storefront",
          status: "active",
          archiveDate: null,
          artifacts: [
            artifact({
              kind: "design",
              filename: "design.md",
              absolutePath: "/r/storefront/openspec/changes/add-fulfillment-api/design.md",
            }),
            artifact({
              kind: "spec",
              capability: "fulfillment",
              filename: "spec.md",
              absolutePath:
                "/r/storefront/openspec/changes/add-fulfillment-api/specs/fulfillment/spec.md",
            }),
          ],
        },
      ],
    },
  ],
};

// Active + archived on both families: a legacy `:archived` source and an
// archived OpenSpec change, next to their active counterparts.
const ARCHIVED_LEGACY_FILE = "2025-12-01-old-design.md";
const ARCHIVED_TREE = {
  project: "contoso",
  sources: [
    TREE.sources[0],
    {
      id: "project:archived",
      label: "Archived",
      absoluteRoot: "/p/projects/contoso/plans/archived",
      files: [
        {
          source: "project:archived",
          filename: ARCHIVED_LEGACY_FILE,
          absolutePath: `/p/projects/contoso/plans/archived/${ARCHIVED_LEGACY_FILE}`,
          modified: 1,
          relativeToProjectsDir: `contoso/plans/archived/${ARCHIVED_LEGACY_FILE}`,
        },
      ],
    },
    {
      id: "openspec:project",
      label: "contoso (OpenSpec)",
      kind: "openspec",
      mode: "store",
      openspecDir: "/p/openspec",
      changes: [
        {
          changeId: "live-change",
          source: "openspec:project",
          status: "active",
          archiveDate: null,
          artifacts: [
            artifact({
              kind: "proposal",
              modified: 9,
              absolutePath: "/p/openspec/changes/live-change/proposal.md",
            }),
          ],
        },
        {
          changeId: "done-change",
          source: "openspec:project",
          status: "archived",
          archiveDate: "2026-01-05",
          artifacts: [
            artifact({
              kind: "proposal",
              modified: 3,
              absolutePath: "/p/openspec/changes/archive/done-change/proposal.md",
            }),
            artifact({
              kind: "design",
              filename: "design.md",
              modified: 4,
              absolutePath: "/p/openspec/changes/archive/done-change/design.md",
            }),
          ],
        },
      ],
    },
  ],
};

// Same shape as ARCHIVED_TREE, but the archived items are the NEWEST things in
// the tree — the archived OpenSpec artifact (99) and the archived legacy file
// (98) both out-rank the active artifact (10) and the active flat file (2).
// An auto-select that took plain max-mtime over everything would land on an
// archived path here, so this fixture is what makes the candidate set's
// active-only filters observable.
const NEWEST_ARCHIVED_LEGACY_FILE = "2025-11-01-ancient.md";
const ACTIVE_ARTIFACT_PATH = "/p/openspec/changes/live-change/proposal.md";
const ARCHIVED_NEWEST_TREE = {
  project: "contoso",
  sources: [
    TREE.sources[0],
    {
      id: "project:archived",
      label: "Archived",
      absoluteRoot: "/p/projects/contoso/plans/archived",
      files: [
        {
          source: "project:archived",
          filename: NEWEST_ARCHIVED_LEGACY_FILE,
          absolutePath: `/p/projects/contoso/plans/archived/${NEWEST_ARCHIVED_LEGACY_FILE}`,
          modified: 98,
          relativeToProjectsDir: `contoso/plans/archived/${NEWEST_ARCHIVED_LEGACY_FILE}`,
        },
      ],
    },
    {
      id: "openspec:project",
      label: "contoso (OpenSpec)",
      kind: "openspec",
      mode: "store",
      openspecDir: "/p/openspec",
      changes: [
        {
          changeId: "live-change",
          source: "openspec:project",
          status: "active",
          archiveDate: null,
          artifacts: [
            artifact({
              kind: "proposal",
              modified: 10,
              absolutePath: ACTIVE_ARTIFACT_PATH,
            }),
          ],
        },
        {
          changeId: "done-change",
          source: "openspec:project",
          status: "archived",
          archiveDate: "2026-01-05",
          artifacts: [
            artifact({
              kind: "proposal",
              modified: 99,
              absolutePath: "/p/openspec/changes/archive/done-change/proposal.md",
            }),
          ],
        },
      ],
    },
  ],
};

/** The `archived` checkbox inside the contract-fixed toggle label. */
const archivedCheckbox = () =>
  within(screen.getByTestId("plans-tab-archived-toggle")).getByRole(
    "checkbox",
  ) as HTMLInputElement;

/** Every top-level source header currently in the sidebar, in order. */
const sourceTestIds = () =>
  screen
    .queryAllByTestId(/^plans-tab-source-/)
    .map((el) => el.getAttribute("data-testid"));

beforeEach(() => {
  mockFetchResponses({
    "plans-tree": TREE,
    "plans/read": { absolutePath: "/p/.kilo/plans/woo.md", content: "# Hello plan body" },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("PlansTab", () => {
  it("renders a node per source", async () => {
    renderWithRouter(<PlansTab projectName="contoso" />);
    expect(await screen.findByTestId("plans-tab-source-project")).toBeTruthy();
    expect(screen.getByTestId("plans-tab-source-workspace")).toBeTruthy();
    expect(screen.getByText("plans/ (flat)")).toBeTruthy();
  });

  it("collapses a source when its header is clicked", async () => {
    renderWithRouter(<PlansTab projectName="contoso" />);
    const fileBtn = await screen.findByTestId("plans-tab-file-project-2026-01-01-foo.md");
    expect(fileBtn).toBeTruthy();
    fireEvent.click(screen.getByTestId("plans-tab-source-project"));
    expect(screen.queryByTestId("plans-tab-file-project-2026-01-01-foo.md")).toBeNull();
  });

  it("loads and renders a plan when a file is clicked", async () => {
    renderWithRouter(<PlansTab projectName="contoso" />);
    const fileBtn = await screen.findByTestId("plans-tab-file-workspace-woo.md");
    fireEvent.click(fileBtn);
    await waitFor(() => expect(screen.getByText("Hello plan body")).toBeTruthy());
  });

  it("restores the open plan from the ?file= URL param", async () => {
    renderWithRouter(<PlansTab projectName="contoso" />, {
      initialEntries: [`/?file=${encodeURIComponent("/p/.kilo/plans/woo.md")}`],
    });
    await waitFor(() => expect(screen.getByText("Hello plan body")).toBeTruthy());
  });

  it("persists the open plan to sessionStorage and shows path actions", async () => {
    renderWithRouter(<PlansTab projectName="contoso" />);
    await screen.findByTestId("plans-tab-file-workspace-woo.md");
    await waitFor(() =>
      expect(readLastSectionFile("contoso", "plans")).toBe(
        "/p/projects/contoso/plans/2026-01-01-foo.md",
      ),
    );
    fireEvent.click(screen.getByTestId("plans-tab-file-workspace-woo.md"));
    await waitFor(() => expect(screen.getByText("Hello plan body")).toBeTruthy());
    expect(screen.getByTestId("file-viewer-vscode")).toBeTruthy();
    expect(screen.getByTestId("file-viewer-copy-path")).toBeTruthy();
    await waitFor(() =>
      expect(readLastSectionFile("contoso", "plans")).toBe(
        "/p/.kilo/plans/woo.md",
      ),
    );
  });

  it("renders archived plans as a default-collapsed 'Archived' group", async () => {
    const ARCHIVED_FILE = "2025-12-01-old-design.md";
    mockFetchResponses({
      "plans-tree": {
        project: "contoso",
        sources: [
          TREE.sources[0],
          {
            id: "project:archived",
            label: "Archived",
            absoluteRoot: "/p/projects/contoso/plans/archived",
            files: [
              {
                source: "project:archived",
                filename: ARCHIVED_FILE,
                absolutePath: `/p/projects/contoso/plans/archived/${ARCHIVED_FILE}`,
                modified: 1,
                relativeToProjectsDir: `contoso/plans/archived/${ARCHIVED_FILE}`,
              },
            ],
          },
        ],
      },
      "plans/read": { absolutePath: "/p/projects/contoso/plans/2026-01-01-foo.md", content: "# body" },
    });
    renderWithRouter(<PlansTab projectName="contoso" />);
    // Archived history is behind the toggle now; reveal it first.
    await screen.findByTestId("plans-tab-archived-toggle");
    fireEvent.click(archivedCheckbox());
    const header = screen.getByTestId("plans-tab-source-project:archived");
    expect(screen.getByText("Archived")).toBeTruthy();
    expect(
      screen.queryByTestId(`plans-tab-file-project:archived-${ARCHIVED_FILE}`),
    ).toBeNull();
    fireEvent.click(header);
    expect(
      screen.getByTestId(`plans-tab-file-project:archived-${ARCHIVED_FILE}`),
    ).toBeTruthy();
  });

  it("opens the peek when the open file's name is hovered (collapsed desktop)", async () => {
    renderWithRouter(<PlansTab projectName="contoso" />);
    const toggle = await screen.findByTestId("file-list-sidebar-toggle");
    fireEvent.click(toggle);
    const name = await screen.findByTestId("file-list-peek-trigger");
    expect(screen.queryByTestId("file-list-sidebar-peek")).toBeNull();
    fireEvent.mouseEnter(name);
    expect(screen.getByTestId("file-list-sidebar-peek")).toBeTruthy();
  });

  it("surfaces a configured OpenSpec source whose directory is missing", async () => {
    mockFetchResponses({
      "plans-tree": {
        project: "contoso",
        sources: [
          TREE.sources[0],
          {
            id: "openspec:repo:storefront",
            label: "storefront (OpenSpec)",
            kind: "openspec",
            mode: "store",
            openspecDir: "/p/projects/contoso/projects/contoso/plans/storefront/openspec",
            changes: [],
            missing: true,
          },
        ],
      },
      "plans/read": { content: "# body" },
    });
    renderWithRouter(<PlansTab projectName="contoso" />);
    const header = await screen.findByTestId("plans-tab-source-openspec:repo:storefront");
    expect(header).toBeTruthy();
    // The configured path is on screen so a wrong repos.json root is fixable
    // without reading server logs.
    expect(
      screen.getByText(
        /\/p\/projects\/contoso\/projects\/contoso\/plans\/storefront\/openspec/,
      ),
    ).toBeTruthy();
    expect(screen.getByText(/repos\.json/)).toBeTruthy();
  });

  it("surfaces an OpenSpec config the server rejected", async () => {
    mockFetchResponses({
      "plans-tree": {
        project: "contoso",
        sources: [
          {
            id: "openspec:repo:storefront",
            label: "storefront (OpenSpec)",
            kind: "openspec-error",
            configuredRoot: "../sibling",
            message: "OpenSpec root escapes its boundary: /r/sibling is not under /r/storefront",
          },
          TREE.sources[0],
        ],
      },
      "plans/read": { content: "# body" },
    });
    renderWithRouter(<PlansTab projectName="contoso" />);
    expect(await screen.findByTestId("plans-tab-source-openspec:repo:storefront")).toBeTruthy();
    expect(screen.getByText(/escapes its boundary/)).toBeTruthy();
    expect(screen.getByText("../sibling")).toBeTruthy();
    // The legacy sources still render — a bad config disables one repo, not the tab.
    expect(screen.getByTestId("plans-tab-file-project-2026-01-01-foo.md")).toBeTruthy();
  });

  it("groups equal OpenSpec change ids across sources", async () => {
    mockFetchResponses({
      "plans-tree": OPENSPEC_TREE,
      "plans/read": { content: "# artifact body" },
    });
    renderWithRouter(<PlansTab projectName="contoso" />);
    // A single coordinated change group carries both sources' artifacts.
    expect(
      await screen.findByTestId("plans-tab-source-change:add-fulfillment-api"),
    ).toBeTruthy();
    // Only ONE group for the shared change id.
    expect(
      screen.getAllByTestId("plans-tab-source-change:add-fulfillment-api"),
    ).toHaveLength(1);
    expect(
      screen.getByTestId(
        "plans-tab-change-src-openspec:project-add-fulfillment-api",
      ),
    ).toBeTruthy();
    expect(
      screen.getByTestId(
        "plans-tab-change-src-openspec:repo:storefront-add-fulfillment-api",
      ),
    ).toBeTruthy();
  });

  it("keeps source children distinct inside a coordinated change", async () => {
    mockFetchResponses({
      "plans-tree": OPENSPEC_TREE,
      "plans/read": { content: "# artifact body" },
    });
    renderWithRouter(<PlansTab projectName="contoso" />);
    // The project store's proposal and the repo's design/spec are separate rows,
    // keyed by their owning source id.
    expect(
      await screen.findByTestId(
        "plans-tab-artifact-openspec:project-add-fulfillment-api-proposal",
      ),
    ).toBeTruthy();
    expect(
      screen.getByTestId(
        "plans-tab-artifact-openspec:repo:storefront-add-fulfillment-api-design",
      ),
    ).toBeTruthy();
    expect(
      screen.getByTestId(
        "plans-tab-artifact-openspec:repo:storefront-add-fulfillment-api-spec-fulfillment",
      ),
    ).toBeTruthy();
  });

  it("marks active vs archived changes from directory, not a pointer", async () => {
    mockFetchResponses({
      "plans-tree": {
        project: "contoso",
        sources: [
          {
            id: "openspec:project",
            label: "contoso (OpenSpec)",
            kind: "openspec",
            mode: "store",
            openspecDir: "/p/openspec",
            changes: [
              {
                changeId: "live-change",
                source: "openspec:project",
                status: "active",
                archiveDate: null,
                artifacts: [
                  artifact({
                    kind: "proposal",
                    absolutePath: "/p/openspec/changes/live-change/proposal.md",
                  }),
                ],
              },
              {
                changeId: "done-change",
                source: "openspec:project",
                status: "archived",
                archiveDate: "2026-01-05",
                artifacts: [
                  artifact({
                    kind: "proposal",
                    absolutePath:
                      "/p/openspec/changes/archive/done-change/proposal.md",
                  }),
                ],
              },
            ],
          },
        ],
      },
      "plans/read": { content: "# artifact body" },
    });
    renderWithRouter(<PlansTab projectName="contoso" />);
    // Active change: artifact visible immediately (group open).
    expect(
      await screen.findByTestId(
        "plans-tab-artifact-openspec:project-live-change-proposal",
      ),
    ).toBeTruthy();
    fireEvent.click(archivedCheckbox());
    // Archived change: group present but collapsed → artifact not rendered yet.
    expect(screen.getByTestId("plans-tab-source-change:done-change")).toBeTruthy();
    expect(
      screen.queryByTestId(
        "plans-tab-artifact-openspec:project-done-change-proposal",
      ),
    ).toBeNull();
  });

  it("collapses archived OpenSpec changes by default", async () => {
    mockFetchResponses({
      "plans-tree": {
        project: "contoso",
        sources: [
          // The "project" legacy node is always present (server always emits it),
          // so the sidebar renders per-source group headers.
          TREE.sources[0],
          {
            id: "openspec:project",
            label: "contoso (OpenSpec)",
            kind: "openspec",
            mode: "store",
            openspecDir: "/p/openspec",
            changes: [
              {
                changeId: "done-change",
                source: "openspec:project",
                status: "archived",
                archiveDate: "2026-01-05",
                artifacts: [
                  artifact({
                    kind: "proposal",
                    absolutePath:
                      "/p/openspec/changes/archive/done-change/proposal.md",
                  }),
                ],
              },
            ],
          },
        ],
      },
      "plans/read": { content: "# artifact body" },
    });
    renderWithRouter(<PlansTab projectName="contoso" />);
    await screen.findByTestId("plans-tab-archived-toggle");
    fireEvent.click(archivedCheckbox());
    const header = screen.getByTestId("plans-tab-source-change:done-change");
    expect(
      screen.queryByTestId(
        "plans-tab-artifact-openspec:project-done-change-proposal",
      ),
    ).toBeNull();
    fireEvent.click(header);
    expect(
      screen.getByTestId(
        "plans-tab-artifact-openspec:project-done-change-proposal",
      ),
    ).toBeTruthy();
  });

  it("retains legacy plan sources beside OpenSpec sources", async () => {
    mockFetchResponses({
      "plans-tree": OPENSPEC_TREE,
      "plans/read": { content: "# body" },
    });
    renderWithRouter(<PlansTab projectName="contoso" />);
    // Legacy flat source and the OpenSpec coordinated change both render.
    expect(await screen.findByTestId("plans-tab-source-project")).toBeTruthy();
    expect(
      screen.getByTestId("plans-tab-file-project-2026-01-01-foo.md"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("plans-tab-source-change:add-fulfillment-api"),
    ).toBeTruthy();
  });

  it("refreshes grouped artifacts after a file-change event", async () => {
    mockFetchResponses({
      "plans-tree": OPENSPEC_TREE,
      "plans/read": { content: "# body" },
    });
    // The tree refreshes when the realtime bridge reports a file under the plans root.
    const { client, wrapper } = queryWrapper();
    const listeners = new Set<RealtimeListener>();
    const stop = startRealtimeBridge(client, (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    });
    onTestFinished(stop);
    renderWithRouter(<PlansTab projectName="contoso" />, { wrapper });
    await screen.findByTestId(
      "plans-tab-artifact-openspec:project-add-fulfillment-api-proposal",
    );
    // A teammate adds a change while the tab is open → server now returns it.
    const withNewChange = {
      project: "contoso",
      sources: [
        TREE.sources[0],
        {
          id: "openspec:project",
          label: "contoso (OpenSpec)",
          kind: "openspec",
          mode: "store",
          openspecDir: "/p/projects/contoso/plans/openspec",
          changes: [
            {
              changeId: "add-fulfillment-api",
              source: "openspec:project",
              status: "active",
              archiveDate: null,
              artifacts: [
                artifact({
                  kind: "proposal",
                  absolutePath:
                    "/p/openspec/changes/add-fulfillment-api/proposal.md",
                }),
              ],
            },
            {
              changeId: "add-tax-engine",
              source: "openspec:project",
              status: "active",
              archiveDate: null,
              artifacts: [
                artifact({
                  kind: "proposal",
                  absolutePath: "/p/openspec/changes/add-tax-engine/proposal.md",
                }),
              ],
            },
          ],
        },
      ],
    };
    mockFetchResponses({
      "plans-tree": withNewChange,
      "plans/read": { content: "# body" },
    });
    for (const listener of listeners)
      listener({
        type: "file-change",
        event: "add",
        path: "/p/projects/contoso/plans/openspec/changes/add-tax-engine/proposal.md",
      });
    expect(
      await screen.findByTestId("plans-tab-source-change:add-tax-engine"),
    ).toBeTruthy();
  });
});

describe("PlansTab archived toggle", () => {
  const renderArchived = async (
    options?: Parameters<typeof renderWithRouter>[1],
  ) => {
    mockFetchResponses({
      "plans-tree": ARCHIVED_TREE,
      "plans/read": { content: "# artifact body" },
    });
    const utils = renderWithRouter(<PlansTab projectName="contoso" />, options);
    await screen.findByTestId("plans-tab-archived-toggle");
    return utils;
  };

  it("renders the archived checkbox unchecked by default", async () => {
    await renderArchived();
    expect(archivedCheckbox().checked).toBe(false);
    expect(
      screen.getByTestId("plans-tab-archived-toggle").textContent,
    ).toContain("archived");
  });

  it("hides archived change groups until the box is checked", async () => {
    await renderArchived();
    expect(screen.getByTestId("plans-tab-source-change:live-change")).toBeTruthy();
    expect(screen.queryByTestId("plans-tab-source-change:done-change")).toBeNull();
    fireEvent.click(archivedCheckbox());
    expect(screen.getByTestId("plans-tab-source-change:done-change")).toBeTruthy();
  });

  it("reveals archived change groups, collapsed and archive-date hinted, when checked", async () => {
    await renderArchived();
    fireEvent.click(archivedCheckbox());
    // Same top level as the active group — both are source headers.
    expect(sourceTestIds()).toContain("plans-tab-source-change:live-change");
    const header = screen.getByTestId("plans-tab-source-change:done-change");
    expect(within(header).getByText(/archived 2026-01-05/)).toBeTruthy();
    // Collapsed by default: its artifacts are not rendered until expanded.
    expect(
      screen.queryByTestId(
        "plans-tab-artifact-openspec:project-done-change-proposal",
      ),
    ).toBeNull();
    fireEvent.click(header);
    expect(
      screen.getByTestId(
        "plans-tab-artifact-openspec:project-done-change-proposal",
      ),
    ).toBeTruthy();
  });

  it("the toggle governs the legacy archived source too", async () => {
    await renderArchived();
    expect(screen.queryByTestId("plans-tab-source-project:archived")).toBeNull();
    fireEvent.click(archivedCheckbox());
    expect(screen.getByTestId("plans-tab-source-project:archived")).toBeTruthy();
  });

  it("unchecking hides archived groups again", async () => {
    await renderArchived();
    fireEvent.click(archivedCheckbox());
    expect(screen.getByTestId("plans-tab-source-change:done-change")).toBeTruthy();
    fireEvent.click(archivedCheckbox());
    expect(archivedCheckbox().checked).toBe(false);
    expect(screen.queryByTestId("plans-tab-source-change:done-change")).toBeNull();
    expect(screen.queryByTestId("plans-tab-source-project:archived")).toBeNull();
    expect(screen.getByTestId("plans-tab-source-change:live-change")).toBeTruthy();
  });

  it("count badges exclude archived artifacts until the box is checked", async () => {
    await renderArchived();
    // 1 legacy flat file + 1 active artifact.
    expect(screen.getByTestId("plans-tab-count").textContent).toBe("2");
    fireEvent.click(archivedCheckbox());
    // + 1 legacy archived file + 2 archived artifacts.
    expect(screen.getByTestId("plans-tab-count").textContent).toBe("5");
    expect(
      within(screen.getByTestId("plans-tab-source-change:done-change")).getByText("2"),
    ).toBeTruthy();
  });

  it("the toggle resets to off on remount", async () => {
    const { unmount } = await renderArchived();
    fireEvent.click(archivedCheckbox());
    expect(screen.getByTestId("plans-tab-source-change:done-change")).toBeTruthy();
    unmount();
    await renderArchived();
    expect(archivedCheckbox().checked).toBe(false);
    expect(screen.queryByTestId("plans-tab-source-change:done-change")).toBeNull();
  });

  it("checking the box keeps the open plan selected and auto-selects no archived artifact", async () => {
    await renderArchived({
      initialEntries: [
        `/?file=${encodeURIComponent("/p/openspec/changes/live-change/proposal.md")}`,
      ],
    });
    const openRow = () =>
      screen.getByTestId(
        "plans-tab-artifact-openspec:project-live-change-proposal",
      );
    expect(openRow().style.background).toBe("var(--bg-active)");
    fireEvent.click(archivedCheckbox());
    expect(openRow().style.background).toBe("var(--bg-active)");
    // Expanding the newly visible archived group selects nothing.
    fireEvent.click(screen.getByTestId("plans-tab-source-change:done-change"));
    expect(
      screen.getByTestId(
        "plans-tab-artifact-openspec:project-done-change-design",
      ).style.background,
    ).toBe("transparent");
    expect(openRow().style.background).toBe("var(--bg-active)");
  });

  // The half the test above cannot reach: it mounts with `?file=` already set,
  // so useAutoSelectNewest short-circuits and never picks anything. Here nothing
  // is preselected, so auto-select actually runs — over a tree whose newest
  // items are archived.
  it("auto-selects the newest ACTIVE plan even when archived ones are newer", async () => {
    sessionStorage.clear();
    mockFetchResponses({
      "plans-tree": ARCHIVED_NEWEST_TREE,
      "plans/read": { content: "# artifact body" },
    });
    // No `?file=` — auto-select is free to run.
    renderWithRouter(<PlansTab projectName="contoso" />);
    await screen.findByTestId("plans-tab-archived-toggle");
    const activeRow = () =>
      screen.getByTestId(
        "plans-tab-artifact-openspec:project-live-change-proposal",
      );
    // Toggle off: the active artifact is what opened, not the newer archived one.
    await waitFor(() =>
      expect(activeRow().style.background).toBe("var(--bg-active)"),
    );
    await waitFor(() =>
      expect(readLastSectionFile("contoso", "plans")).toBe(
        ACTIVE_ARTIFACT_PATH,
      ),
    );

    // Toggle on: the archived history appears, but the candidate set is
    // unchanged — the active artifact stays open and nothing archived is picked.
    fireEvent.click(archivedCheckbox());
    expect(activeRow().style.background).toBe("var(--bg-active)");
    fireEvent.click(screen.getByTestId("plans-tab-source-change:done-change"));
    fireEvent.click(screen.getByTestId("plans-tab-source-project:archived"));
    expect(
      screen.getByTestId(
        "plans-tab-artifact-openspec:project-done-change-proposal",
      ).style.background,
    ).toBe("transparent");
    expect(
      screen.getByTestId(
        `plans-tab-file-project:archived-${NEWEST_ARCHIVED_LEGACY_FILE}`,
      ).style.background,
    ).toBe("transparent");
    expect(readLastSectionFile("contoso", "plans")).toBe(
      ACTIVE_ARTIFACT_PATH,
    );
  });

  it("checking the box changes nothing for a project with no archived plans", async () => {
    mockFetchResponses({
      "plans-tree": OPENSPEC_TREE,
      "plans/read": { content: "# artifact body" },
    });
    renderWithRouter(<PlansTab projectName="contoso" />);
    await screen.findByTestId("plans-tab-source-change:add-fulfillment-api");
    const before = sourceTestIds();
    const beforeCount = screen.getByTestId("plans-tab-count").textContent;
    fireEvent.click(archivedCheckbox());
    expect(sourceTestIds()).toEqual(before);
    expect(screen.getByTestId("plans-tab-count").textContent).toBe(beforeCount);
  });

  it("labels the legacy flat source 'plans/ (flat)'", async () => {
    renderWithRouter(<PlansTab projectName="contoso" />);
    await screen.findByTestId("plans-tab-source-project");
    expect(screen.getByText("plans/ (flat)")).toBeTruthy();
    expect(screen.queryByText("projects (current)")).toBeNull();
  });

  it("blanks the previous plan while the next one is still loading", async () => {
    // Plan A → plan B switch with B's read still in flight. The selection
    // effect blanks the content on every change — the same `fileContent` the
    // toolbar gets, and `ViewerActions.test.tsx` owns that a null content is
    // never copied — so A's source can never go out under B's name.
    const PLAN_A = "# Plan A body";
    const PLAN_B_PATH = "/p/.kilo/plans/woo.md";
    vi.stubGlobal(
      "fetch",
      vi.fn((input: string | URL | Request) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.includes("plans-tree")) {
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve(TREE),
          } as Response);
        }
        // Plan B never resolves: it stays "loading" for the whole assertion.
        if (url.includes(encodeURIComponent(PLAN_B_PATH))) {
          return new Promise<Response>(() => {});
        }
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ content: PLAN_A }),
        } as Response);
      }),
    );

    renderWithRouter(<PlansTab projectName="contoso" />);

    // Plan A (auto-selected, newest) is on screen.
    await waitFor(() => expect(screen.getByText("Plan A body")).toBeTruthy());

    // Open plan B while A's text would otherwise still be held in state.
    fireEvent.click(screen.getByTestId("plans-tab-file-workspace-woo.md"));

    expect(screen.queryByText("Plan A body")).toBeNull();
    expect(screen.getByText("Loading…")).toBeTruthy();
  });

  it("copies the open plan's source", async () => {
    Object.defineProperty(window, "isSecureContext", {
      value: true,
      configurable: true,
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });

    renderWithRouter(<PlansTab projectName="contoso" />);
    fireEvent.click(await screen.findByTestId("plans-tab-file-workspace-woo.md"));
    await waitFor(() => expect(screen.getByText("Hello plan body")).toBeTruthy());

    const copy = screen.getByTestId("file-viewer-copy-content");
    expect(copy).not.toBeDisabled();
    fireEvent.click(copy);
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("# Hello plan body"),
    );
  });

  it("renders the open plan under the page's speech key", async () => {
    speechKey = "workspace/woo.md";
    try {
      renderWithRouter(<PlansTab projectName="contoso" />);
      fireEvent.click(await screen.findByTestId("plans-tab-file-workspace-woo.md"));
      await waitFor(() => expect(screen.getByText("Hello plan body")).toBeTruthy());
      const layer = screen.getByTestId("play-from-here");
      expect(layer.getAttribute("data-doc-key")).toBe("workspace/woo.md");
      expect(layer.contains(screen.getByText("Hello plan body"))).toBe(true);
    } finally {
      speechKey = null;
    }
  });
});
