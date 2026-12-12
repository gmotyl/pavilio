/**
 * The answer pane, its composer and the boot legend, laid out in real Chromium
 * inside a whole cell (`TerminalView`) against the shipped stylesheet.
 * Relational: boxes are compared with each other, never with literal sizes,
 * and nothing is found by CSS class, so the rules can move without these
 * assertions changing.
 */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { box, isVisible, renderAtWidth } from "../../../test/layoutHarness";
import type { GridSpeech } from "../../speech/types";
import { __resetAnswerWaitingForTests, dispatch } from "../answerWaiting";
import { forgetAnswerPane, setAnswerPaneOpen } from "../answerPaneState";
import { BOTH_CALLOUTS_MIN_CELL } from "../BootLegend";
import { TerminalView } from "../TerminalView";
import { answerSpeech, readySpeech } from "./answerPane.harness";

// Browser-mode mocks must keep every named export, so each spreads the original.
vi.mock("../terminalInstances", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../terminalInstances")>()),
  ...(await import("./answerPane.mocks")).terminalViewInstancesMock(),
}));

// The stub socket has no event target; reconnecting is no part of layout.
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

// A paste always carries an image and its upload always lands, so a chip can
// be made without a clipboard or a server.
vi.mock("../imagePaste", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../imagePaste")>()),
  imageFromClipboardItems: () => new File(["x"], "shot.png", { type: "image/png" }),
  uploadPastedImage: async () => "/tmp/paste/shot.png",
}));

const KEY = "cell-a";
const CELL_HEIGHT = 600;

const SHORT = "# Deploy plan\n\nThe migration has to finish before traffic moves.\n";
const LONG = Array.from(
  { length: 40 },
  (_, i) => `Paragraph ${i + 1} of a long answer, written out to more than fill the pane's body.`,
).join("\n\n");
/**
 * A first paragraph of one-letter words, so its first line wraps within a
 * letter of the column's edge — into the corner the copy button sits in.
 */
const WIDE = [Array.from({ length: 200 }, () => "a").join(" "), "", "A second paragraph."].join("\n");

async function renderCell(speech: GridSpeech, { viewport = 1280, width = 800 } = {}) {
  cleanup();
  setAnswerPaneOpen(KEY, true, { byUser: true });
  const result = await renderAtWidth(
    <MemoryRouter>
      <div style={{ height: CELL_HEIGHT }}>
        <TerminalView sessionId={KEY} speech={speech} focused speechBarVisible />
      </div>
    </MemoryRouter>,
    { viewport, container: width },
  );
  // The pane measures its area in a layout effect and re-reads it on resize.
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
  });
  return result;
}

const pane = () => screen.getByTestId(`answer-pane-${KEY}`);
const body = () => screen.getByTestId(`answer-pane-body-${KEY}`);
const field = () => screen.getByTestId(`answer-pane-composer-${KEY}`);
const send = () => screen.getByTestId(`answer-pane-send-${KEY}`);
const area = () => pane().closest("[data-terminal-area]") as HTMLElement;

/** The boxes of the rendered text's lines — glyphs, not the blocks around them. */
function textLines(root: Element): DOMRect[] {
  const lines: DOMRect[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent?.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    lines.push(...Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0));
  }
  return lines;
}

/**
 * The field takes the composer row: it starts at the row's content edge, the
 * send button ends at the other, and the gap between them is narrower than
 * the button — so the field, not slack, fills what the button leaves.
 */
function expectFieldTakesTheRow() {
  const s = send();
  const row = s.parentElement as HTMLElement;
  const rs = getComputedStyle(row);
  const r = box(row);
  const left = r.left + Number.parseFloat(rs.borderLeftWidth) + Number.parseFloat(rs.paddingLeft);
  const right = r.right - Number.parseFloat(rs.borderRightWidth) - Number.parseFloat(rs.paddingRight);
  const f = box(field());
  const b = box(s);
  expect(f.left).toBeCloseTo(left, 0);
  expect(b.right).toBeCloseTo(right, 0);
  expect(b.left - f.right).toBeGreaterThanOrEqual(-0.5);
  expect(b.left - f.right).toBeLessThan(b.width);
}

function expectPaneFillsArea() {
  const p = box(pane());
  const a = box(area());
  expect(a.height).toBeGreaterThan(0);
  expect(p.top).toBeCloseTo(a.top, 0);
  expect(p.left).toBeCloseTo(a.left, 0);
  expect(p.width).toBeCloseTo(a.width, 0);
  expect(p.height).toBeCloseTo(a.height, 0);
}

const overlaps = (a: DOMRect, b: DOMRect) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

afterEach(() => {
  forgetAnswerPane(KEY);
  __resetAnswerWaitingForTests();
});

describe("the answer pane's layout (real browser)", () => {
  it("the open pane fills the terminal area", async () => {
    await renderCell(answerSpeech(SHORT).speech);
    expectPaneFillsArea();
    // Desktop has grips, so the phone's "no separators" below means something.
    const p = pane();
    expect(screen.queryAllByRole("separator").filter((el) => p.contains(el)).length).toBeGreaterThan(0);
    expectFieldTakesTheRow();
  });

  it("on a phone the open pane fills the terminal area too", async () => {
    // A measured desktop pane carries its own height; only here does the
    // stylesheet alone decide how far down it reaches.
    await renderCell(answerSpeech(SHORT).speech, { viewport: 375, width: 375 });
    expectPaneFillsArea();
  });

  it("a long body scrolls and the composer stays at the foot", async () => {
    await renderCell(answerSpeech(LONG).speech);
    const b = body();
    expect(b.scrollHeight).toBeGreaterThan(b.clientHeight);
    // Scrolls rather than spills: the body itself takes the scroll.
    b.scrollTop = b.scrollHeight;
    expect(b.scrollTop).toBeGreaterThan(0);
    const p = box(pane());
    const f = box(field());
    expect(box(b).bottom).toBeLessThanOrEqual(f.top + 0.5);
    expect(f.bottom).toBeLessThanOrEqual(p.bottom + 0.5);
    expect(box(send()).bottom).toBeLessThanOrEqual(p.bottom + 0.5);
    // At the foot: less of the pane under the field than the field itself.
    expect(p.bottom - f.bottom).toBeLessThan(f.height);
  });

  it("a pending reply shows the wave instead of the text", async () => {
    await renderCell(answerSpeech(SHORT).speech);
    act(() => dispatch(KEY, { type: "beginWaiting", sentOn: "u-1" }));
    const wave = screen.getByTestId(`answer-pane-wave-${KEY}`);
    const status = screen.getByTestId(`answer-pane-waiting-${KEY}`);
    expect(isVisible(wave)).toBe(true);
    const b = body();
    const s = getComputedStyle(b);
    const inner = box(b);
    const left = inner.left + Number.parseFloat(s.borderLeftWidth) + Number.parseFloat(s.paddingLeft);
    const right = inner.right - Number.parseFloat(s.borderRightWidth) - Number.parseFloat(s.paddingRight);
    const top = inner.top + Number.parseFloat(s.borderTopWidth) + Number.parseFloat(s.paddingTop);
    const bottom = inner.bottom - Number.parseFloat(s.borderBottomWidth) - Number.parseFloat(s.paddingBottom);
    const w = box(wave);
    expect(w.left + w.width / 2).toBeCloseTo((left + right) / 2, 0);
    // The state (wave and its label) is centred as a group, so the wave is
    // in the body's middle third rather than pinned to an edge.
    const st = box(status);
    expect(st.top + st.height / 2).toBeCloseTo((top + bottom) / 2, 0);
    const third = (bottom - top) / 3;
    expect(w.top).toBeGreaterThan(top + third - w.height);
    expect(w.bottom).toBeLessThan(bottom - third + w.height);
    const text = screen.queryByText(/The migration has to finish/);
    expect(text === null || !isVisible(text)).toBe(true);
  });

  it("attachment chips sit above the field", async () => {
    await renderCell(answerSpeech(SHORT).speech);
    fireEvent.paste(field());
    const chip = await screen.findByTestId(`answer-pane-attachment-${KEY}-0`);
    expect(isVisible(chip)).toBe(true);
    const c = box(chip);
    const f = box(field());
    expect(c.bottom).toBeLessThanOrEqual(f.top + 0.5);
    expect(overlaps(c, f)).toBe(false);
    expect(c.top).toBeGreaterThanOrEqual(box(body()).bottom - 0.5);
  });

  it("a narrow cell shows only the eye's callout", async () => {
    const cell = BOTH_CALLOUTS_MIN_CELL - 40;
    await renderCell(readySpeech(), { width: cell });
    const legend = screen.getByTestId(`boot-legend-${KEY}`);
    const eye = screen.getByTestId(`boot-legend-callout-${KEY}-eye`);
    expect(screen.queryByTestId(`boot-legend-callout-${KEY}-transport`)).toBeNull();
    expect(isVisible(eye)).toBe(true);
    // The overlay is the cell, and the one callout left spans it evenly.
    const l = box(legend);
    expect(l.width).toBeCloseTo(cell, 0);
    const e = box(eye);
    expect(e.left).toBeGreaterThanOrEqual(l.left);
    expect(e.right).toBeLessThanOrEqual(l.right);
    expect(e.left - l.left).toBeCloseTo(l.right - e.right, 0);
  });

  it("on a phone the composer collapses and hides the key hints", async () => {
    await renderCell(answerSpeech(SHORT).speech, { viewport: 375, width: 375 });
    const p = pane();
    expect(isVisible(send())).toBe(true);
    // No grip on the composer or the pane: the send button is what is left.
    expect(screen.queryAllByRole("separator").filter((el) => p.contains(el))).toEqual([]);
    const hint = screen.queryByTestId(`answer-pane-hint-${KEY}`);
    expect(hint === null || !isVisible(hint)).toBe(true);
    // Field and send on one row, the button at its end.
    const f = box(field());
    const s = box(send());
    expect(s.left).toBeGreaterThanOrEqual(f.right - 0.5);
    expect(s.bottom).toBeLessThanOrEqual(box(p).bottom + 0.5);
    expectFieldTakesTheRow();
  });

  it("copy as markdown sits in the top-right corner clear of the text", async () => {
    await renderCell(answerSpeech(WIDE).speech);
    const copy = screen.getByRole("button", { name: "Copy answer as Markdown" });
    expect(isVisible(copy)).toBe(true);
    const c = box(copy);
    const p = box(pane());
    const size = Math.max(c.width, c.height);
    // In the corner: nearer the top and right edges than its own size twice over.
    expect(c.top).toBeGreaterThanOrEqual(p.top);
    expect(c.right).toBeLessThanOrEqual(p.right);
    expect(c.top - p.top).toBeLessThan(size * 2);
    expect(p.right - c.right).toBeLessThan(size * 2);
    const lines = textLines(body());
    expect(lines.length).toBeGreaterThan(0);
    // The first line runs right up to the button, and still stops short of it.
    expect(lines[0].right).toBeGreaterThan(c.left - c.width);
    for (const line of lines) expect(overlaps(c, line)).toBe(false);
  });
});
