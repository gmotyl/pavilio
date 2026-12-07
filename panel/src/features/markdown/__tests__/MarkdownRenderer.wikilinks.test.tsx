import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MarkdownRenderer from "../MarkdownRenderer";

vi.mock("../MermaidDiagram", () => ({
  default: () => null,
}));

const BASE = "pavilio/wiki/concepts/utterance.md";

/** Paths the mocked `POST /api/files/exists` reports as present. */
let existing = new Set<string>();
const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
  const { paths } = JSON.parse(String(init?.body ?? "{}")) as { paths: string[] };
  const exists = Object.fromEntries(paths.map((p) => [p, existing.has(p)]));
  return new Response(JSON.stringify({ exists }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
});

function renderMd(content: string, basePath = BASE) {
  return render(
    <MemoryRouter>
      <MarkdownRenderer content={content} basePath={basePath} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  existing = new Set();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("MarkdownRenderer wikilinks", () => {
  it("renders a project-root wikilink as a viewer link", async () => {
    existing.add("pavilio/progress/2026-10-19-tts-relay-node20.md");
    renderMd("See [[progress/2026-10-19-tts-relay-node20]] for details.");

    const link = screen.getByRole("link", { name: "tts relay node20" });
    expect(link.getAttribute("href")).toBe("/view/pavilio/progress/2026-10-19-tts-relay-node20.md");

    // The existence check ran for the owning project's path and kept the link.
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/files/exists");
    await waitFor(() =>
      expect(screen.getByRole("link", { name: "tts relay node20" })).toBeTruthy(),
    );
  });

  it("renders a prefixed wikilink with its label", async () => {
    existing.add("northwind/wiki/entities/jane-doe.md");
    renderMd("Owner: [[northwind:wiki/entities/jane-doe|Jane]].");

    const link = screen.getByRole("link", { name: "Jane" });
    expect(link.getAttribute("href")).toBe("/project/northwind/wiki?file=northwind%2Fwiki%2Fentities%2Fjane-doe.md");
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const { paths } = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(paths).toEqual(["northwind/wiki/entities/jane-doe.md"]);
    expect(screen.getByRole("link", { name: "Jane" })).toBeTruthy();
  });

  it("percent-encodes each path segment of the viewer href", async () => {
    existing.add("pavilio/memo/a b#c?d.md");
    renderMd("See [[memo/a b#c?d|Odd]].");

    const link = screen.getByRole("link", { name: "Odd" });
    expect(link.getAttribute("href")).toBe("/view/pavilio/memo/a%20b%23c%3Fd.md");
    // The existence check still uses the raw path.
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const { paths } = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(paths).toEqual(["pavilio/memo/a b#c?d.md"]);
    expect(screen.getByRole("link", { name: "Odd" })).toBeTruthy();
  });

  it("opens a wiki page target in the wiki tab, not the bare viewer", async () => {
    existing.add("pavilio/wiki/sources/progress-2026-07-31-pavilio-search-robustness.md");
    renderMd("From [[wiki/sources/progress-2026-07-31-pavilio-search-robustness|search robustness]].");

    const link = screen.getByRole("link", { name: "search robustness" });
    expect(link.getAttribute("href")).toBe(
      "/project/pavilio/wiki?file=pavilio%2Fwiki%2Fsources%2Fprogress-2026-07-31-pavilio-search-robustness.md",
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const { paths } = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(paths).toEqual(["pavilio/wiki/sources/progress-2026-07-31-pavilio-search-robustness.md"]);
  });

  it("navigates in-app to the wiki tab on a plain click", async () => {
    existing.add("pavilio/wiki/concepts/x.md");
    function Where() {
      const { pathname, search } = useLocation();
      return <output data-testid="where">{pathname + search}</output>;
    }
    render(
      <MemoryRouter initialEntries={["/project/pavilio/wiki?file=pavilio%2Fwiki%2Fconcepts%2Futterance.md"]}>
        <Routes>
          <Route
            path="*"
            element={
              <>
                <MarkdownRenderer content="See [[wiki/concepts/x|X]]." basePath={BASE} />
                <Where />
              </>
            }
          />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("link", { name: "X" }), { button: 0 });
    expect(screen.getByTestId("where").textContent).toBe(
      "/project/pavilio/wiki?file=pavilio%2Fwiki%2Fconcepts%2Fx.md",
    );
  });

  it("renders a missing target as warning text", async () => {
    renderMd("Broken: [[wiki/concepts/nope|Nope]] here.");

    const warning = await screen.findByText("Nope", { selector: ".wikilink-missing" });
    expect(warning.tagName).not.toBe("A");
    expect(warning.closest("a")).toBeNull();
    expect(screen.queryByRole("link", { name: "Nope" })).toBeNull();
  });

  it("renders an unprefixed wikilink without a basePath as warning text, unchecked", async () => {
    render(
      <MemoryRouter>
        <MarkdownRenderer content="See [[wiki/concepts/x|X]]." />
      </MemoryRouter>,
    );

    const warning = screen.getByText("X", { selector: ".wikilink-missing" });
    expect(warning.closest("a")).toBeNull();
    // Past the debounce: nothing to check, so no request.
    await new Promise((r) => setTimeout(r, 400));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps the links when the existence check fails", async () => {
    fetchMock.mockImplementationOnce(async () => {
      throw new TypeError("network down");
    });
    renderMd("See [[wiki/concepts/x|X]].");

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByRole("link", { name: "X" }).getAttribute("href")).toBe(
      "/project/pavilio/wiki?file=pavilio%2Fwiki%2Fconcepts%2Fx.md",
    );
    expect(document.querySelector(".wikilink-missing")).toBeNull();
  });

  it("keeps missing marks while the next check is pending", async () => {
    const { rerender } = renderMd("Broken: [[wiki/concepts/nope|Nope]].");
    await screen.findByText("Nope", { selector: ".wikilink-missing" });

    rerender(
      <MemoryRouter>
        <MarkdownRenderer content="Broken: [[wiki/concepts/nope|Nope]] and [[wiki/b|B]]." basePath={BASE} />
      </MemoryRouter>,
    );
    // No flash back to a link before the new answer arrives.
    expect(screen.getByText("Nope", { selector: ".wikilink-missing" })).toBeTruthy();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await screen.findByText("B", { selector: ".wikilink-missing" });
    expect(screen.getByText("Nope", { selector: ".wikilink-missing" })).toBeTruthy();
  });

  it("renders an unlabelled source citation as its short label", async () => {
    existing.add("pavilio/wiki/sources/context-snapshot-2026-10-21-speech.md");
    existing.add("pavilio/wiki/sources/progress-2026-09-23-repos-resize-answer-pane.md");
    const { container } = renderMd(
      "Cited ([[wiki/sources/context-snapshot-2026-10-21-speech]]; [[wiki/sources/progress-2026-09-23-repos-resize-answer-pane]]).",
    );

    expect(container.textContent).toContain("(speech; repos resize answer pane)");
    expect(screen.getByRole("link", { name: "speech" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "repos resize answer pane" })).toBeTruthy();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  });

  it("keeps the href and data-wikilink of a shortened link", async () => {
    existing.add("pavilio/wiki/sources/progress-2026-09-23-repos-resize-answer-pane.md");
    renderMd("See [[wiki/sources/progress-2026-09-23-repos-resize-answer-pane]].");

    const link = screen.getByRole("link", { name: "repos resize answer pane" });
    expect(link.getAttribute("href")).toBe(
      "/project/pavilio/wiki?file=pavilio%2Fwiki%2Fsources%2Fprogress-2026-09-23-repos-resize-answer-pane.md",
    );
    expect(link.getAttribute("data-wikilink")).toBe(
      "pavilio/wiki/sources/progress-2026-09-23-repos-resize-answer-pane.md",
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  });

  it("shows the short label in a missing-link span", async () => {
    renderMd("Broken: [[wiki/sources/context-snapshot-2026-10-21-speech]] here.");

    const warning = await screen.findByText("speech", { selector: ".wikilink-missing" });
    expect(warning.getAttribute("title")).toBe(
      "Missing: pavilio/wiki/sources/context-snapshot-2026-10-21-speech.md",
    );
    expect(warning.closest("a")).toBeNull();
  });

  it("leaves wikilinks in code untouched", () => {
    const { container } = renderMd(
      "Inline `[[wiki/concepts/x]]` code.\n\n```\n[[wiki/concepts/y]]\n```\n",
    );

    expect(screen.queryAllByRole("link")).toHaveLength(0);
    const codes = Array.from(container.querySelectorAll("code")).map((c) => c.textContent);
    expect(codes).toContain("[[wiki/concepts/x]]");
    expect(codes.some((t) => t?.includes("[[wiki/concepts/y]]"))).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("survives content that is not a string, as before wikilinks", () => {
    // A file endpoint that answers without `content` hands the renderer undefined at
    // runtime; react-markdown renders that as nothing, and so must the wikilink scan.
    renderMd(undefined as unknown as string);

    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
