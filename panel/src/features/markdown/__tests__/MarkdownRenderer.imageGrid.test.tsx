import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import MarkdownRenderer from "../MarkdownRenderer";
import { PlayFromHere } from "../../speech/PlayFromHere";
import { prepare } from "../../speech/prepare";

/** A source named `embedded` resolves to a `data:` URL, as a resolver may answer. */
const resolveImage = vi.fn((src: string) => (src.includes("embedded") ? "data:image/png;base64,AAAA" : `/resolved?src=${src}`));

const answer = (content: string, withResolver = true) => (
  <MemoryRouter>
    <MarkdownRenderer content={content} resolveImage={withResolver ? resolveImage : undefined} />
  </MemoryRouter>
);

const renderAnswer = (content: string, withResolver = true) => render(answer(content, withResolver)).container;

const grids = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>("[data-image-grid]"));
/**
 * Number and caption of every numbered image, in page order. Between blocks
 * they are a `figcaption`'s text; inside a block of the answer's text they are
 * drawn by CSS, and the figure's name carries them.
 */
const captions = (root: HTMLElement) =>
  Array.from(root.querySelectorAll("figure, [role=figure]")).map((el) =>
    el.tagName === "FIGURE" ? el.querySelector("figcaption")!.textContent : el.getAttribute("aria-label")!.replace(": ", ""),
  );
/** The text of every heading, paragraph and list item that has any: what the speech feature matches. */
const blockTexts = (root: HTMLElement) =>
  Array.from(root.querySelectorAll("h1, h2, h3, h4, h5, h6, p, li"))
    .map((el) => el.textContent ?? "")
    .filter((text) => text.trim());
/** `img` reports a loaded picture of this size. */
function loadAs(img: HTMLElement, width: number, height: number) {
  Object.defineProperty(img, "naturalWidth", { value: width });
  Object.defineProperty(img, "naturalHeight", { value: height });
  fireEvent.load(img);
}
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
    const linkedAndCell =
      "See [![Linked](/home/dev/shots/l.png)](https://example.com) here.\n\n| Shot |\n| --- |\n| ![In a cell](/home/dev/shots/t.png) |\n";
    const root = renderAnswer(linkedAndCell);
    expect(grids(root)).toHaveLength(0);
    expect(captions(root)).toEqual([]);
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();

    // They take no number either: the image after them is the first.
    const withOne = renderAnswer(`${linkedAndCell}\n![After](/home/dev/shots/z.png)`);
    expect(captions(withOne)).toEqual(["1After"]);
    expect(screen.getAllByRole("button").map((el) => el.getAttribute("aria-label"))).toEqual(["Enlarge 1: After"]);
    const linked = screen.getByRole("img", { name: "Linked" });
    const inCell = screen.getByRole("img", { name: "In a cell" });
    expect(linked.closest("a")?.getAttribute("href")).toBe("https://example.com");
    expect(inCell.closest("td")).not.toBeNull();
    expect(linked.getAttribute("src")).toBe("/resolved?src=/home/dev/shots/l.png");
    expect(inCell.getAttribute("src")).toBe("/resolved?src=/home/dev/shots/t.png");
  });

  it("leaves a picture element whole", () => {
    const root = renderAnswer(
      [
        '<picture><source srcset="/home/dev/shots/wide.webp" type="image/webp"><img src="/home/dev/shots/fallback.png" alt="Fallback"></picture>',
        "",
        "![After](/home/dev/shots/z.png)",
      ].join("\n"),
    );
    const picture = root.querySelector("picture")!;
    // The `<source>` candidates are only of use next to the `<img>` they belong to.
    expect(Array.from(picture.children).map((el) => el.tagName)).toEqual(["SOURCE", "IMG"]);
    expect(picture.querySelector("source")!.getAttribute("srcset")).toBe("/home/dev/shots/wide.webp");
    expect(picture.querySelector("[data-image-grid], figure, [role=figure], button")).toBeNull();
    // As for an image in a link: resolved, but not numbered.
    expect(picture.querySelector("img")!.getAttribute("src")).toBe("/resolved?src=/home/dev/shots/fallback.png");
    expect(captions(root)).toEqual(["1After"]);
    expect(screen.getAllByRole("button").map((el) => el.getAttribute("aria-label"))).toEqual(["Enlarge 1: After"]);
  });

  it("numbers and enlarges an image that shares a paragraph with text", async () => {
    const content = [
      "![First](/home/dev/shots/a.png)",
      "",
      "Screenshot: ![Card](/home/dev/shots/p.png) shows the new card.",
      "",
      "## Result ![Last](/home/dev/shots/z.png)",
    ].join("\n");
    const plain = blockTexts(renderAnswer(content, false));
    cleanup();
    const root = renderAnswer(content);
    // Numbered with the images around it, in document order.
    expect(captions(root)).toEqual(["1First", "2Card", "3Last"]);
    // The paragraph and the heading are one block each, with the text they have without a resolver.
    expect(plain).toEqual(["Screenshot:  shows the new card.", "Result "]);
    expect(blockTexts(root)).toEqual(plain);
    // In its place: after the text before it, before the text after it.
    const card = screen.getByRole("button", { name: "Enlarge 2: Card" });
    const paragraph = card.closest("p")!;
    expect(paragraph.firstChild!.textContent).toBe("Screenshot: ");
    expect(paragraph.lastChild!.textContent).toBe(" shows the new card.");
    expect(paragraph.firstChild!.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(card.compareDocumentPosition(paragraph.lastChild!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(card).getByRole("img", { name: "Card" }).getAttribute("src")).toBe("/resolved?src=/home/dev/shots/p.png");

    fireEvent.click(card);
    expect(shownCaption()).toBe("2Card");
    // The view steps through every image of the answer, whatever block holds it.
    expect(within(dialog()).getByText("2 / 3")).toBeTruthy();
    fireEvent.click(within(dialog()).getByRole("button", { name: "Next" }));
    expect(shownCaption()).toBe("3Last");
    fireEvent.click(within(dialog()).getByRole("button", { name: "Close" }));

    card.focus();
    await userEvent.keyboard("{Enter}");
    expect(shownCaption()).toBe("2Card");
  });

  it("puts a run of images inside a paragraph in one grid", () => {
    const content = "Compare ![A](/home/dev/shots/a.png) ![B](/home/dev/shots/b.png)\n![C](/home/dev/shots/c.png) and then ![D](/home/dev/shots/d.png) alone.";
    const plain = blockTexts(renderAnswer(content, false));
    cleanup();
    const root = renderAnswer(content);
    expect(grids(root)).toHaveLength(1);
    expect(within(grids(root)[0]).getAllByRole("button")).toHaveLength(3);
    // The text between two runs ends the first: the image after it stands alone, outside a grid.
    const alone = screen.getByRole("button", { name: "Enlarge 4: D" });
    expect(alone.closest("[data-image-grid]")).toBeNull();
    expect(screen.getByText(/and then/).compareDocumentPosition(alone) & Node.DOCUMENT_POSITION_CONTAINED_BY).toBeTruthy();
    expect(blockTexts(root)).toEqual(plain);
  });

  it("shows the placeholder for a missing image inside a list item", () => {
    const root = renderAnswer("- ![Gone](/home/dev/my%2Fshots/gone.png)\n- The second item\n- Card: ![Kept](/home/dev/shots/k.png)");
    fireEvent.error(screen.getByRole("img", { name: "Gone" }));
    // In its place, with the path as written; its number and caption stay.
    const missing = screen.getByRole("img", { name: "Screenshot not found: /home/dev/my%2Fshots/gone.png" });
    expect(missing.closest("li")).toBe(root.querySelectorAll("li")[0]);
    expect(captions(root)).toEqual(["1Gone", "2Kept"]);
    expect(screen.getAllByRole("button").map((el) => el.getAttribute("aria-label"))).toEqual(["Enlarge 2: Kept"]);
    // Neither the caption nor the placeholder is text of the list item.
    expect(blockTexts(root)).toEqual(["The second item", "Card: "]);
  });

  it("keeps Play from here on the same blocks as without the images", () => {
    const withImages = [
      "## Card layout",
      "",
      "The first paragraph of the answer says what was changed in the card.",
      "",
      "![Before](/home/dev/shots/before.png) ![After](/home/dev/shots/after.png)",
      "",
      "The legend now sits ![Legend](/home/dev/shots/legend.png) under the chart, where the reader looks for it.",
      "",
      "- The menu opens ![Menu](/home/dev/shots/menu.png) from the right edge of the card.",
      "- ![Alone](/home/dev/shots/alone.png)",
      "- The last item of the list has no picture at all.",
      "",
      "1. ![Loose one](/home/dev/shots/l1.png)",
      "",
      "2. ![Loose two](/home/dev/shots/l2.png)",
      "",
      "The closing paragraph sums the change up in one sentence.",
    ].join("\n");
    const withoutImages = withImages.replace(/ ?!\[[^\]]*\]\([^)]*\)/g, "");

    /** Text and unit of every block Play from here marks, in page order. */
    const marked = (content: string, spokenAs: string, withResolver: boolean) => {
      const { container } = render(
        <MemoryRouter>
          <PlayFromHere speechKey="session-1" units={prepare(spokenAs).units} playingUnit={null} paused={false} onPlay={() => {}} onPause={() => {}}>
            <MarkdownRenderer content={content} resolveImage={withResolver ? resolveImage : undefined} />
          </PlayFromHere>
        </MemoryRouter>,
      );
      const marks = Array.from(container.querySelectorAll("[data-speak-unit]"))
        .filter((el) => !el.closest("[data-play-from-here-layer]"))
        .map((el) => [el.textContent!.replace(/\s+/g, " ").trim(), Number(el.getAttribute("data-speak-unit"))] as const);
      const texts = blockTexts(container);
      cleanup();
      return { marks, texts, words: marks.map(([text]) => text) };
    };

    const grid = marked(withImages, withImages, true);
    const plain = marked(withImages, withImages, false);
    const bare = marked(withoutImages, withoutImages, true);
    // Every block of text is marked, and none of them is an image's caption or number.
    expect(grid.words).toEqual([
      "Card layout",
      "The first paragraph of the answer says what was changed in the card.",
      "The legend now sits under the chart, where the reader looks for it.",
      "The menu opens from the right edge of the card.",
      "The last item of the list has no picture at all.",
      "The closing paragraph sums the change up in one sentence.",
    ]);
    // The same blocks on the same units as the renderer gives without the image grid…
    expect(grid.marks).toEqual(plain.marks);
    expect(grid.texts).toEqual(plain.texts);
    // …and the same blocks as the answer has with its images taken out.
    expect(grid.words).toEqual(bare.words);
    expect(grid.texts.map((text) => text.replace(/\s+/g, " ").trim())).toEqual(bare.texts.map((text) => text.trim()));
  });

  it("gives a list item that holds only an image no text", () => {
    // A loose list: each item's image is in a paragraph of its own.
    const root = renderAnswer("- ![A](/home/dev/shots/a.png)\n\n- ![B](/home/dev/shots/b.png)\n\n  ![C](/home/dev/shots/c.png)");
    expect(captions(root)).toEqual(["1A", "2B", "3C"]);
    expect(Array.from(root.querySelectorAll("li")).map((el) => el.textContent!.trim())).toEqual(["", ""]);
    // Images with only a blank line between them are one grid inside the item too.
    expect(within(root.querySelectorAll("li")[1]).getAllByRole("button")).toHaveLength(2);
    expect(grids(root)).toHaveLength(1);
  });

  it("shows an unsafe source as missing and never resolves it", () => {
    const root = renderAnswer("![Bad](javascript:alert(1)) ![Ok](/home/dev/shots/a.png)\n\nInline ![Worse](javascript:alert(2)) too.");
    expect(resolveImage.mock.calls.map(([src]) => src)).not.toContainEqual(expect.stringContaining("javascript"));
    for (const img of Array.from(root.querySelectorAll("img"))) expect(img.getAttribute("src")).not.toContain("javascript");
    expect(screen.getByText("Screenshot not found").querySelector("code")?.textContent).toBe("javascript:alert(1)");
    expect(screen.getByRole("img", { name: "Screenshot not found: javascript:alert(2)" })).toBeTruthy();
    expect(captions(root)).toEqual(["1Bad", "2Ok", "3Worse"]);
    // The one loaded image is all the enlarged view has.
    expect(screen.getAllByRole("button")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Enlarge 2: Ok" }));
    expect(within(dialog()).queryByRole("button", { name: "Next" })).toBeNull();
  });

  it("starts fresh when the answer changes", () => {
    const first = "![Legend](/home/dev/shots/a.png) ![Menu](/home/dev/shots/b.png)";
    const { rerender } = render(answer(first));
    fireEvent.error(screen.getByRole("img", { name: "Menu" }));
    fireEvent.click(screen.getByRole("button", { name: "Enlarge 1: Legend" }));
    expect(shownCaption()).toBe("1Legend");

    // Another answer: the view showed the old one's image, and its failures are not this one's.
    rerender(answer("The same file again:\n\n![Menu](/home/dev/shots/b.png) ![Chart](/home/dev/shots/c.png)"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Screenshot not found")).toBeNull();
    expect(screen.getAllByRole("button").map((el) => el.getAttribute("aria-label"))).toEqual(["Enlarge 1: Menu", "Enlarge 2: Chart"]);
  });

  it("does not reserve another image's size", () => {
    const { rerender } = render(answer("![Wide](/home/dev/shots/wide.png)"));
    loadAs(screen.getByRole("img", { name: "Wide" }), 800, 200);
    expect(screen.getByRole("img", { name: "Wide" }).getAttribute("width")).toBe("800");

    // The next answer's lone image has the same number and another file.
    rerender(answer("![Tall](/home/dev/shots/tall.png)"));
    expect(screen.getByRole("img", { name: "Tall" }).getAttribute("width")).toBeNull();
    // The first one, shown again, has its place at once.
    rerender(answer("Again:\n\n![Wide](/home/dev/shots/wide.png)"));
    expect(screen.getByRole("img", { name: "Wide" }).getAttribute("height")).toBe("200");
  });

  it("remembers the sizes of a bounded number of images, and of no data: URL", () => {
    const { rerender } = render(answer("![Old](/home/dev/shots/old.png)"));
    loadAs(screen.getByRole("img", { name: "Old" }), 640, 480);
    rerender(answer("![Embedded](/home/dev/shots/embedded.png)"));
    loadAs(screen.getByRole("img", { name: "Embedded" }), 10, 10);
    rerender(answer("Shown again: ![Embedded](/home/dev/shots/embedded.png)"));
    expect(screen.getByRole("img", { name: "Embedded" }).getAttribute("width")).toBeNull();

    // More images than are remembered push the oldest out.
    rerender(answer(Array.from({ length: 120 }, (_, i) => `![Shot ${i}](/home/dev/shots/many-${i}.png)`).join("\n")));
    for (const img of screen.getAllByRole("img")) loadAs(img, 100, 100);
    rerender(answer("![Old](/home/dev/shots/old.png)"));
    expect(screen.getByRole("img", { name: "Old" }).getAttribute("width")).toBeNull();
    rerender(answer("![Recent](/home/dev/shots/many-119.png)"));
    expect(screen.getByRole("img", { name: "Recent" }).getAttribute("width")).toBe("100");
  });
});
