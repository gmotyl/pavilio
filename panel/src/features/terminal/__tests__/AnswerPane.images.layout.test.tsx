/**
 * A screenshot that loads late, in real Chromium inside a whole cell
 * (`TerminalView`) against the shipped stylesheet. Relational: a block's place
 * is compared with its own place before the image changed size.
 *
 * The image's URL is replaced by a `data:` picture of the size its file name
 * gives. "Late" is a real load: the picture starts as a thin strip, and its
 * element is then given a tall picture, which the browser loads and lays out.
 */
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { box, renderAtWidth } from "../../../test/layoutHarness";
import type { GridSpeech } from "../../speech/types";
import { __resetAnswerWaitingForTests } from "../answerWaiting";
import { forgetAnswerPane, setAnswerPaneOpen } from "../answerPaneState";
import { TerminalView } from "../TerminalView";
import { answerSpeech } from "./answerPane.harness";

// Browser-mode mocks must keep every named export, so each spreads the original.
vi.mock("../terminalInstances", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../terminalInstances")>()),
  ...(await import("./answerPane.mocks")).terminalViewInstancesMock(),
}));

vi.mock("../useMobileReconnect", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../useMobileReconnect")>()),
  useMobileReconnect: () => {},
}));

vi.mock("../sessionProject", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../sessionProject")>()),
  projectOfSession: () => "alpha",
}));

vi.mock("../../speech/synth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../speech/synth")>()),
  ...(await import("./answerPane.mocks")).synthMock(),
}));

vi.mock("../../markdown/MermaidDiagram", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../markdown/MermaidDiagram")>()),
  ...(await import("./answerPane.mocks")).mermaidMock(),
}));

/** A picture of the size a name gives, e.g. `800x8`. */
function picture(name: string): string {
  const [, w, h] = /(\d+)x(\d+)/.exec(name)!;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="teal"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

// No server here: the pane's image URL becomes the picture its file name describes.
vi.mock("../../speech/answerImageUrl", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../speech/answerImageUrl")>()),
  answerImageUrl: (_utteranceId: string, src: string) => picture(src),
}));

const KEY = "cell-a";
const READ = "This is the paragraph the voice is reading.";
const paragraphs = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => `Paragraph ${from + i} of a long answer, written out to fill the pane.`);
/** A lone, full-width image directly above the paragraph being read, deep in a long answer. */
const ANSWER = [...paragraphs(1, 14), "![Shot](/home/dev/shots/800x8.png)", READ, ...paragraphs(15, 30)].join("\n\n");

/** The same image inside the paragraph being read, before its text or after it. */
const answerWith = (block: string) => [...paragraphs(1, 14), block, ...paragraphs(15, 30)].join("\n\n");
const IMAGE_BEFORE_TEXT = answerWith(`![Shot](/home/dev/shots/800x8.png)\n${READ}`);
const IMAGE_AFTER_TEXT = answerWith(`${READ}\n![Shot](/home/dev/shots/800x8.png)`);

const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(null)));

async function renderCell(speech: GridSpeech) {
  cleanup();
  setAnswerPaneOpen(KEY, true, { byUser: true });
  await renderAtWidth(
    <MemoryRouter>
      <div style={{ height: 600 }}>
        <TerminalView sessionId={KEY} speech={speech} focused speechBarVisible />
      </div>
    </MemoryRouter>,
    { viewport: 1280, container: 800 },
  );
  await act(frame);
  // The strip has loaded and the layout has settled.
  const img = screen.getByRole<HTMLImageElement>("img", { name: "Shot" });
  await waitFor(() => expect(img.complete && img.naturalHeight).toBe(8));
  await act(frame);
  return img;
}

/** The image loads late: its element gets a tall picture, and the browser lays it out. */
async function loadLate(img: HTMLImageElement) {
  const before = box(img).height;
  await act(async () => {
    const loaded = new Promise((resolve) => img.addEventListener("load", resolve, { once: true }));
    img.src = picture("800x1200");
    await loaded;
    await frame();
    await frame();
  });
  // A real size change, far taller than the pane's body.
  expect(box(img).height - before).toBeGreaterThan(box(body()).height);
}

const body = () => screen.getByTestId(`answer-pane-body-${KEY}`);
const topInBody = (el: Element) => box(el).top - box(body()).top;

/** The top of the first line of `block`'s own words, in the pane's body. */
function textTopInBody(block: Element): number {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node && !node.textContent?.trim()) node = walker.nextNode();
  const range = document.createRange();
  range.selectNodeContents(node!);
  return range.getBoundingClientRect().top - box(body()).top;
}

/** The cell with the voice on the paragraph that holds the image; the paragraph and its image. */
async function renderReading(answer: string) {
  const { speech, units } = answerSpeech(answer);
  const unitIndex = units.findIndex((unit) => unit.source.includes("the voice is reading"));
  expect(unitIndex).toBeGreaterThan(0);
  // One object: the progress is a store snapshot.
  const progress = { unitIndex, unitTime: 0, unitDuration: null };
  const img = await renderCell({ ...speech, stateFor: () => "speaking", progressFor: () => progress });
  const read = screen.getByText(READ);
  // The image stands inside the paragraph being read, not in a block of its own.
  expect(read.tagName).toBe("P");
  expect(read.contains(img)).toBe(true);
  return { img, read };
}

afterEach(() => {
  forgetAnswerPane(KEY);
  __resetAnswerWaitingForTests();
});

describe("a late screenshot in the answer pane (real browser)", () => {
  it("a late image does not move the reading position", async () => {
    const { speech, units } = answerSpeech(ANSWER);
    const unitIndex = units.findIndex((unit) => unit.source.includes("the voice is reading"));
    expect(unitIndex).toBeGreaterThan(0);
    // One object: the progress is a store snapshot.
    const progress = { unitIndex, unitTime: 0, unitDuration: null };
    const img = await renderCell({ ...speech, stateFor: () => "speaking", progressFor: () => progress });
    const read = screen.getByText(READ);
    const b = body();
    // The pane opened on the voice: the block being read is in view, with the
    // image right above it, also in view.
    const before = topInBody(read);
    expect(before).toBeGreaterThan(0);
    expect(before).toBeLessThan(b.clientHeight);
    expect(box(img).bottom).toBeGreaterThan(box(b).top);
    expect(box(img).bottom).toBeLessThanOrEqual(box(read).top);

    await loadLate(img);

    expect(topInBody(read)).toBeCloseTo(before, 0);
    expect(box(read).bottom).toBeLessThanOrEqual(box(b).bottom);
  });

  it("keeps the text being read in place when an image in its own block loads late", async () => {
    const { img, read } = await renderReading(IMAGE_BEFORE_TEXT);
    const b = body();
    // The image comes first in the paragraph, its words under it, both in view.
    const before = textTopInBody(read);
    expect(box(img).bottom).toBeLessThanOrEqual(before + box(b).top);
    expect(before).toBeGreaterThan(0);
    expect(before).toBeLessThan(b.clientHeight);

    await loadLate(img);

    expect(textTopInBody(read)).toBeCloseTo(before, 0);
  });

  it("does not scroll when an image after the text in the same block loads late", async () => {
    const { img, read } = await renderReading(IMAGE_AFTER_TEXT);
    const b = body();
    const before = textTopInBody(read);
    expect(box(img).top).toBeGreaterThanOrEqual(before + box(b).top);
    expect(before).toBeGreaterThan(0);
    expect(before).toBeLessThan(b.clientHeight);
    const scrolled = b.scrollTop;

    await loadLate(img);

    expect(b.scrollTop).toBe(scrolled);
    expect(textTopInBody(read)).toBeCloseTo(before, 0);
  });

  it("a late image above the text in view does not move it when nothing is being read", async () => {
    const img = await renderCell(answerSpeech(ANSWER).speech);
    const b = body();
    // The reader scrolled past the image on their own.
    const shown = screen.getByText(/^Paragraph 17 /);
    await act(async () => {
      b.scrollTop += topInBody(shown) - 40;
      await frame();
    });
    expect(box(img).bottom).toBeLessThan(box(b).top);
    const before = topInBody(shown);
    expect(before).toBeCloseTo(40, 0);

    await loadLate(img);

    expect(topInBody(shown)).toBeCloseTo(before, 0);
  });
});
