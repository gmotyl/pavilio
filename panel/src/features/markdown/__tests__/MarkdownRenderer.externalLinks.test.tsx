import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import MarkdownRenderer from "../MarkdownRenderer";

const navigate = vi.fn();

vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  return { ...actual, useNavigate: () => navigate };
});

vi.mock("../MermaidDiagram", () => ({
  default: () => null,
}));

const MEMO_ROUTE = "/project/my-app/memo?file=my-app%2Fmemo%2Fa.md";

function md(content: string, externalLinksInNewTab?: boolean) {
  return (
    <MemoryRouter>
      <MarkdownRenderer content={content} externalLinksInNewTab={externalLinksInNewTab} />
    </MemoryRouter>
  );
}

function link(name: string): HTMLElement {
  return screen.getByRole("link", { name });
}

function expectNewTab(anchor: HTMLElement) {
  expect(anchor).toHaveAttribute("target", "_blank");
  expect(anchor).toHaveAttribute("rel", "noopener noreferrer");
}

beforeEach(() => {
  navigate.mockReset();
});

describe("MarkdownRenderer externalLinksInNewTab", () => {
  it("opens an external link in a new tab without an opener", () => {
    render(md("[secure](https://example.com/page) and [plain](http://example.com/page)", true));

    expect(link("secure")).toHaveAttribute("href", "https://example.com/page");
    expectNewTab(link("secure"));
    expectNewTab(link("plain"));
  });

  it("treats a protocol-relative link as external", () => {
    // Browsers read a backslash as a slash, so the second one leaves the panel too.
    render(md(String.raw`[slashes](//example.com/page) <a href="/\example.com/page">backslash</a>`, true));

    expect(link("slashes")).toHaveAttribute("href", "//example.com/page");
    expectNewTab(link("slashes"));
    expectNewTab(link("backslash"));
    // The browser opens it; the router stays out.
    expect(fireEvent.click(link("backslash"))).toBe(true);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("overrides an authored target and rel on an external link", () => {
    render(md(`<a href="https://example.com/page" target="_self" rel="opener">authored</a>`, true));

    expectNewTab(link("authored"));
  });

  it("keeps a panel route in the same tab through the router", () => {
    render(md(`[memo](${MEMO_ROUTE})`, true));

    expect(link("memo")).not.toHaveAttribute("target");
    expect(fireEvent.click(link("memo"))).toBe(false); // default navigation prevented
    expect(navigate).toHaveBeenCalledWith(MEMO_ROUTE);
  });

  it("leaves an absolute link to the panel's own origin in the same tab", () => {
    render(md(`[own](${window.location.origin}${MEMO_ROUTE})`, true));

    expect(link("own")).not.toHaveAttribute("target");
  });

  it("leaves fragment, mailto, relative and malformed links without a target", () => {
    render(
      md(
        [
          "[fragment](#section)",
          "[mail](mailto:dev@example.com)",
          "[relative](memo/a.md)",
          `<a href="http://[">malformed</a>`,
        ].join("\n\n"),
        true,
      ),
    );

    for (const name of ["fragment", "mail", "relative", "malformed"]) {
      expect(link(name)).not.toHaveAttribute("target");
    }
    expect(link("malformed")).toHaveAttribute("href", "http://[");
  });

  it.each([undefined, "my-app/memo/a.md"])("does not let a raw base tag redirect links (basePath: %s)", (basePath) => {
    const before = document.baseURI;
    const { container } = render(
      <MemoryRouter>
        <MarkdownRenderer
          content={`<base href="https://example.com/" target="_self">\n\n<a href="page">relative</a>`}
          basePath={basePath}
          externalLinksInNewTab
        />
      </MemoryRouter>,
    );

    expect(document.baseURI).toBe(before);
    expect(container.querySelector("base")).toBeNull();
    expect((link("relative") as HTMLAnchorElement).origin).toBe(window.location.origin);
  });

  it("leaves external links alone when the option is off", () => {
    const content = "[external](https://example.com/page)";
    const { rerender } = render(md(content));
    expect(link("external")).not.toHaveAttribute("target");
    expect(link("external")).not.toHaveAttribute("rel");

    // The option is read live, not only on the first render.
    rerender(md(content, true));
    expectNewTab(link("external"));
    rerender(md(content, false));
    expect(link("external")).not.toHaveAttribute("target");
  });
});
