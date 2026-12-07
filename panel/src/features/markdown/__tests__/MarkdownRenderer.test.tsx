import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import MarkdownRenderer from "../MarkdownRenderer";

// mermaid pulls in a browser-only rendering stack; the wiring under test is
// whether the code-fence override runs at all, not what mermaid draws.
vi.mock("../MermaidDiagram", () => ({
  default: ({ chart }: { chart: string }) => <div data-testid="mermaid">{chart}</div>,
}));

const doc = ["# Title", "", "```mermaid", "flowchart TD", "  A --> B", "```", ""].join("\n");

function renderMd(props: { content: string; basePath?: string }) {
  return render(
    <MemoryRouter>
      <MarkdownRenderer {...props} />
    </MemoryRouter>,
  );
}

describe("MarkdownRenderer mermaid fences", () => {
  it("renders a diagram for a file inside projectsDir", async () => {
    renderMd({ content: doc, basePath: "northwind/plans/design.md" });
    await waitFor(() => expect(screen.getByTestId("mermaid")).toBeTruthy());
  });

  it("renders a diagram when there is no basePath", async () => {
    // A design doc in an OpenSpec backend outside projectsDir resolves to no
    // relative path. It used to fall through to a plain <pre><code> block.
    renderMd({ content: doc });
    await waitFor(() => expect(screen.getByTestId("mermaid")).toBeTruthy());
  });

  it("passes the fence body through as the chart", async () => {
    renderMd({ content: doc });
    await waitFor(() => {
      expect(screen.getByTestId("mermaid").textContent).toBe("flowchart TD\n  A --> B");
    });
  });

  it("a mermaid fence keeps its pre wrapper", async () => {
    // WHY the shape is pinned and not just the diagram: the `pre` override has
    // a branch that returns a bare Fragment, and if react-markdown ever changed
    // what it hands `pre`, that branch would fire and the diagram would lose its
    // `pre` — and with it the `.prose pre` typography that gives the diagram its
    // block. Every other mermaid test would stay green, because they only look
    // for the diagram itself.
    const { container } = renderMd({ content: doc });
    await waitFor(() => expect(screen.getByTestId("mermaid")).toBeTruthy());

    const pre = screen.getByTestId("mermaid").closest("pre");
    expect(pre).not.toBeNull();
    // A mermaid fence renders a diagram, so there is nothing to copy: it must
    // not be wrapped in the `.code-block` context that positions the button.
    expect(pre!.closest(".code-block")).toBeNull();
    expect(container.querySelector(".code-block")).toBeNull();
  });

  it("still renders non-mermaid fences as code, with or without a basePath", () => {
    const ts = ["```ts", "const a = 1;", "```", ""].join("\n");
    const { container, unmount } = renderMd({ content: ts });
    expect(container.querySelector("pre code")).toBeTruthy();
    expect(screen.queryByTestId("mermaid")).toBeNull();
    unmount();

    const withBase = renderMd({ content: ts, basePath: "northwind/plans/design.md" });
    expect(withBase.container.querySelector("pre code")).toBeTruthy();
  });
});
