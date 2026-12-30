/**
 * The image grid in real Chromium against the shipped stylesheet. Relational:
 * boxes are compared with each other and with the column, and nothing is found
 * by CSS class.
 */
import { screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { box, renderAtWidth } from "../../../test/layoutHarness";
import MarkdownRenderer from "../MarkdownRenderer";

/** A picture of the size its file name gives, e.g. `/home/dev/shots/400x100.png`. */
function resolveImage(src: string): string {
  const [, w, h] = /(\d+)x(\d+)/.exec(src)!;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="teal"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const shots = (sizes: string[]) => sizes.map((size, i) => `![Shot ${i + 1}](/home/dev/shots/${size}.png)`).join("\n");

async function renderColumn(content: string, width: number) {
  await renderAtWidth(
    <MemoryRouter>
      <MarkdownRenderer content={content} resolveImage={resolveImage} />
    </MemoryRouter>,
    { viewport: Math.max(width, 390), container: width },
  );
  const images = screen.getAllByRole<HTMLImageElement>("img");
  await waitFor(() => expect(images.every((img) => img.complete && img.naturalWidth > 0)).toBe(true));
  return images;
}

/** How many of the boxes stand in the first row. */
const inFirstRow = (els: Element[]) => els.filter((el) => Math.abs(box(el).top - box(els[0]).top) < 1).length;

describe("MarkdownRenderer image grid layout", () => {
  it("uses two columns at 390 px", async () => {
    const four = shots(["400x100", "400x100", "400x100", "400x100"]);
    // The answer pane's text column on a 390 px screen is a little narrower than the screen.
    await renderColumn(four, 358);
    const narrow = screen.getAllByRole("button");
    expect(inFirstRow(narrow)).toBe(2);
    expect(box(narrow[2]).top).toBeGreaterThan(box(narrow[0]).bottom);
    document.body.replaceChildren();

    // On a desktop column as many as fit: all four in one row.
    await renderColumn(four, 900);
    expect(inFirstRow(screen.getAllByRole("button"))).toBe(4);
  });

  it("does not crop a thumbnail", async () => {
    const images = await renderColumn(shots(["400x100", "100x400", "40x30"]), 358);
    const heights = new Set<number>();
    for (const img of images) {
      const thumb = box(img.closest("button")!);
      const shown = box(img);
      heights.add(Math.round(thumb.height));
      // The whole picture is inside its thumbnail, in its own proportions.
      expect(shown.width / shown.height).toBeCloseTo(img.naturalWidth / img.naturalHeight, 1);
      expect(shown.left).toBeGreaterThanOrEqual(thumb.left);
      expect(shown.right).toBeLessThanOrEqual(thumb.right);
      expect(shown.top).toBeGreaterThanOrEqual(thumb.top);
      expect(shown.bottom).toBeLessThanOrEqual(thumb.bottom);
    }
    // One fixed height whatever the picture, so a late image moves nothing.
    expect(heights.size).toBe(1);
  });

  it("shows a lone image at full width", async () => {
    const [img] = await renderColumn(`Before.\n\n${shots(["400x100"])}\n\nAfter.`, 600);
    const column = box(screen.getByText("Before."));
    // Wider than its file: it fills the column, in its own proportions.
    expect(box(img).width).toBeGreaterThan(column.width - 4);
    expect(box(img).right).toBeLessThanOrEqual(column.right);
    expect(box(img).width / box(img).height).toBeCloseTo(4, 1);
    expect(screen.getByRole("button", { name: "Enlarge 1: Shot 1" }).contains(img)).toBe(true);
    expect(img.closest("figure")!.querySelector("figcaption")!.textContent).toBe("1Shot 1");
  });
});
