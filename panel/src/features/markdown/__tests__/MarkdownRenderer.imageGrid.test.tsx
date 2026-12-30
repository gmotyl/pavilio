import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import MarkdownRenderer from "../MarkdownRenderer";

const resolveImage = vi.fn((src: string) => `/resolved?src=${src}`);

function renderAnswer(content: string, withResolver = true) {
  return render(
    <MemoryRouter>
      <MarkdownRenderer content={content} resolveImage={withResolver ? resolveImage : undefined} />
    </MemoryRouter>,
  ).container;
}

const grids = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>("[data-image-grid]"));
const captions = (root: HTMLElement) => Array.from(root.querySelectorAll("figcaption")).map((el) => el.textContent);
const dialog = () => screen.getByRole("dialog", { name: "Enlarged view" });
const shownCaption = () => document.getElementById(dialog().getAttribute("aria-describedby")!)!.textContent;

const TWO_GRIDS = [
  "![Legend](/home/dev/shots/a.png) ![Menu](/home/dev/shots/b.png)",
  "",
  "Then the narrow layout:",
  "",
  "![Legend, narrow](/home/dev/shots/c.png)",
  "",
  "![Menu, narrow](/home/dev/shots/d.png)",
].join("\n");

afterEach(() => {
  cleanup();
  resolveImage.mockClear();
});

describe("MarkdownRenderer image grid", () => {
  it("puts consecutive images in one grid", () => {
    // A space, a line break and a blank line: all of them keep the grid going.
    const root = renderAnswer(
      "Before.\n\n![A](/home/dev/shots/a.png) ![B](/home/dev/shots/b.png)\n![C](/home/dev/shots/c.png)\n\n![D](/home/dev/shots/d.png)\n\nAfter.",
    );
    expect(grids(root)).toHaveLength(1);
    const thumbs = within(grids(root)[0]).getAllByRole("button");
    expect(thumbs).toHaveLength(4);
    expect(within(thumbs[1]).getByRole("img", { name: "B" }).getAttribute("src")).toBe("/resolved?src=/home/dev/shots/b.png");
    // The paragraphs around the grid are still paragraphs, and the only ones.
    expect(Array.from(root.querySelectorAll("p, li")).map((el) => el.textContent)).toEqual(["Before.", "After."]);
  });

  it("numbers images through the whole answer", () => {
    expect(captions(renderAnswer(TWO_GRIDS))).toEqual(["1Legend", "2Menu", "3Legend, narrow", "4Menu, narrow"]);
  });

  it("falls back to the file name as caption", () => {
    const root = renderAnswer("![](/home/dev/shots/first%20shot.png) ![B](/home/dev/shots/b.png)");
    expect(captions(root)).toEqual(["1first shot.png", "2B"]);
    // Decoded for display only: the resolver gets the source as the parser gives it.
    expect(resolveImage).toHaveBeenCalledWith("/home/dev/shots/first%20shot.png");
  });

  it("starts a new grid after text", () => {
    const root = renderAnswer(TWO_GRIDS);
    const [first, second] = grids(root);
    expect(grids(root)).toHaveLength(2);
    expect(within(first).getAllByRole("button")).toHaveLength(2);
    expect(within(second).getAllByRole("button")).toHaveLength(2);
    const text = screen.getByText("Then the narrow layout:");
    expect(first.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(text.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows the path of a missing image", () => {
    const root = renderAnswer(
      "![Encoded folder](/home/dev/a%2Fb/x.png) ![Space](</home/dev/my shots/y.png>) ![Kept](/home/dev/shots/z.png)",
    );
    // The parser encodes the space; the resolver gets its form, the reader the written one.
    expect(resolveImage).toHaveBeenCalledWith("/home/dev/my%20shots/y.png");
    fireEvent.error(screen.getByRole("img", { name: "Encoded folder" }));
    fireEvent.error(screen.getByRole("img", { name: "Space" }));
    const missing = screen.getAllByText("Screenshot not found");
    expect(missing).toHaveLength(2);
    expect(missing.map((el) => el.querySelector("code")?.textContent)).toEqual([
      "/home/dev/a%2Fb/x.png",
      "/home/dev/my shots/y.png",
    ]);
    // In place of the thumbnail: its figure keeps the number and the caption, without a button.
    expect(within(grids(root)[0]).getAllByRole("button")).toHaveLength(1);
    expect(captions(root)).toEqual(["1Encoded folder", "2Space", "3Kept"]);
  });

  it("opens the enlarged view by click and Enter", async () => {
    renderAnswer(TWO_GRIDS);
    fireEvent.click(screen.getByRole("button", { name: "Enlarge 2: Menu" }));
    expect(shownCaption()).toBe("2Menu");
    expect(within(dialog()).getByRole("img", { name: "Menu" }).getAttribute("src")).toBe("/resolved?src=/home/dev/shots/b.png");
    for (const name of ["Previous", "Next", "Close"]) expect(within(dialog()).getByRole("button", { name })).toBeTruthy();
    fireEvent.click(within(dialog()).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    screen.getByRole("button", { name: "Enlarge 3: Legend, narrow" }).focus();
    await userEvent.keyboard("{Enter}");
    expect(shownCaption()).toBe("3Legend, narrow");
  });

  it("steps through all grids and skips missing images", () => {
    renderAnswer(TWO_GRIDS);
    fireEvent.error(screen.getByRole("img", { name: "Menu" }));
    fireEvent.click(screen.getByRole("button", { name: "Enlarge 1: Legend" }));
    const next = within(dialog()).getByRole("button", { name: "Next" });
    const seen = [shownCaption()];
    for (let i = 0; i < 3; i++) {
      fireEvent.click(next);
      seen.push(shownCaption());
    }
    expect(seen).toEqual(["1Legend", "3Legend, narrow", "4Menu, narrow", "1Legend"]);
    expect(within(dialog()).getByText("1 / 3")).toBeTruthy();
  });

  it("leaves other documents unchanged", () => {
    // The markup the renderer gave for this document before the grid existed.
    const root = renderAnswer(`Intro.\n\n${TWO_GRIDS}\n\n[![Linked](/home/dev/shots/l.png)](https://example.com)`, false);
    expect(root.innerHTML).toMatchInlineSnapshot(`
      "<div class="prose prose-invert prose-zinc max-w-none"><p>Intro.</p>
      <p><img alt="Legend" src="/home/dev/shots/a.png"> <img alt="Menu" src="/home/dev/shots/b.png"></p>
      <p>Then the narrow layout:</p>
      <p><img alt="Legend, narrow" src="/home/dev/shots/c.png"></p>
      <p><img alt="Menu, narrow" src="/home/dev/shots/d.png"></p>
      <p><a href="https://example.com" node="[object Object]"><img alt="Linked" src="/home/dev/shots/l.png"></a></p></div>"
    `);
    expect(resolveImage).not.toHaveBeenCalled();
  });

  it("leaves images in links and tables in place", () => {
    const root = renderAnswer(
      "[![Linked](/home/dev/shots/l.png)](https://example.com)\n\n| Shot |\n| --- |\n| ![In a cell](/home/dev/shots/t.png) |\n",
    );
    expect(grids(root)).toHaveLength(0);
    expect(root.querySelector("figure")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    const linked = screen.getByRole("img", { name: "Linked" });
    const inCell = screen.getByRole("img", { name: "In a cell" });
    expect(linked.closest("a")?.getAttribute("href")).toBe("https://example.com");
    expect(inCell.closest("td")).not.toBeNull();
    expect(linked.getAttribute("src")).toBe("/resolved?src=/home/dev/shots/l.png");
    expect(inCell.getAttribute("src")).toBe("/resolved?src=/home/dev/shots/t.png");
  });
});
