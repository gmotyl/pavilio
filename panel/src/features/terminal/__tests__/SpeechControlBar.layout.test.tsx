/**
 * The speech row's width-dependent look, measured in real Chromium against the
 * shipped stylesheet. Assertions compare boxes and computed styles with each
 * other, never with literal sizes or colours, and query by test id, role or
 * `data-*` — so the CSS can move (class names included) without a test edit.
 */
import { act, cleanup, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { box, isVisible, overflowsX, renderAtWidth } from "../../../test/layoutHarness";
import { makeSpeech } from "../../speech/__tests__/speech.harness";
import type { Utterance } from "../../speech/types";
import { emptyUtteranceQueue } from "../../speech/utteranceQueue";

// Browser-mode mocks must keep every named export, so each spreads the original.
vi.mock("../terminalInstances", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../terminalInstances")>()),
  acquireTerminal: () => {
    throw new Error("the row must not acquire a terminal");
  },
  releaseTerminal: () => {},
  sendDismiss: () => {},
  THEME: new Proxy({}, { get: () => "#000000" }),
  followBottomAcrossResize: (_terminal: unknown, fit: () => void) => fit(),
}));

const { SpeechControlBar } = await import("../SpeechControlBar");
const { dispatch, __resetAnswerWaitingForTests } = await import("../answerWaiting");
const { SpeechRow } = await import("../../speech/SpeechRow");
const { PAGE_LEAD_BUTTON, PAGE_TRAIL_BUTTON } = await import("../../speech/rowClasses");

const KEY = "cell-a";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const unit = (i: number) => ({ text: `Unit ${i}.`, chars: 7, source: `Unit ${i}.` }) as never;
const waiting = (id: string) => ({ id, sessionId: KEY, text: id }) as unknown as Utterance;
const PROGRESS = { unitIndex: 1, unitTime: 0, unitDuration: 2 };
const UNITS = [unit(1), unit(2), unit(3)];
const QUEUE = {
  ...emptyUtteranceQueue,
  current: waiting("u-1"),
  pending: [waiting("u-2"), waiting("u-3")],
};

type Over = { section?: boolean; progress?: typeof PROGRESS | null; units?: never[]; state?: "ready" | "empty" | "preparing"; queue?: typeof QUEUE; hadRun?: boolean };

function bar(over: Over = {}) {
  const progress = over.progress === undefined ? PROGRESS : over.progress;
  const units = over.units ?? (UNITS as never[]);
  const queue = over.queue ?? QUEUE;
  return (
    <SpeechControlBar
      sessionId={KEY}
      answerOpen={false}
      onToggleAnswer={() => {}}
      send={() => true}
      speech={makeSpeech({
        stateFor: () => over.state ?? "ready",
        queueFor: () => queue,
        unitsFor: () => units,
        hasSectionFor: () => over.section ?? true,
        hadRunFor: () => over.hadRun ?? false,
        progressFor: () => progress,
      })}
    />
  );
}

/** A cell that has never spoken: state `empty`, nothing queued, no units. */
const SILENT: Over = { state: "empty", progress: null, units: [], queue: { ...emptyUtteranceQueue } as typeof QUEUE };

/** Fresh render per width: a re-render starts with no colour transition in flight. */
async function renderBar(viewport: number, over: Over = {}, container?: number) {
  cleanup();
  await renderAtWidth(bar(over), { viewport, container });
}

const byId = (id: string) => screen.getByTestId(`${id}-${KEY}`);
const row = () => screen.getByTestId(`speech-bar-${KEY}`).firstElementChild as HTMLElement;
const eye = () => byId("speech-bar-eye");
const eyeWrap = () => eye().parentElement as HTMLElement;
const TRANSPORT = [
  "speech-bar-autoplay",
  "speech-bar-previous",
  "speech-bar-next",
  "speech-bar-play",
  "speech-bar-section",
];
const transport = (): HTMLElement[] => TRANSPORT.map(byId);

/** Visible on screen: displayed itself and by every ancestor up to the row. */
function shown(el: Element): boolean {
  for (let node: Element | null = el; node && node !== row().parentElement; node = node.parentElement) {
    if (!isVisible(node)) return false;
  }
  return true;
}

const inFlow = (el: Element) => isVisible(el) && getComputedStyle(el).position !== "absolute";

/** Horizontal space between `a`'s right edge and `b`'s left edge. */
const spaceBetween = (a: Element, b: Element) => box(b).left - box(a).right;

/** Whether `inner` lies within `outer` (half-pixel tolerance for subpixel layout). */
function inside(inner: Element, outer: Element): boolean {
  const i = box(inner);
  const o = box(outer);
  return i.left >= o.left - 0.5 && i.right <= o.right + 0.5 && i.top >= o.top - 0.5 && i.bottom <= o.bottom + 0.5;
}

function intersects(a: Element, b: Element): boolean {
  const x = box(a);
  const y = box(b);
  return x.left < y.right && y.left < x.right && x.top < y.bottom && y.top < x.bottom;
}

/** The row's inner right edge: where its last item sits when flush. */
const contentRight = (el: Element) => box(el).right - Number.parseFloat(getComputedStyle(el).paddingRight);

const opacity = (el: Element) => Number(getComputedStyle(el).opacity);

/** The two starts, Play then 80/20, each with its triangle and its label. */
const starts = () => [byId("speech-bar-play"), byId("speech-bar-section")];
const glyph = (start: Element) => start.querySelector("svg")!;
const label = (start: Element) => start.querySelector("span")!;
const style = (el: Element) => getComputedStyle(el);

/** Width of each button and the space between each displayed neighbour pair. */
function geometry() {
  const buttons = Array.from(row().querySelectorAll<HTMLElement>("button")).filter(isVisible);
  const widths = buttons.map((b) => box(b).width);
  const gaps = buttons.slice(1).map((b, i) => spaceBetween(buttons[i], b));
  return { buttons, widths, gaps };
}

describe("SpeechControlBar layout (real browser, shipped stylesheet)", () => {
  it("the 80/20 start is dimmed without a section and its label fits at every size", async () => {
    for (const width of [1280, 460, 390, 360, 320]) {
      await renderBar(width);
      const enabled = byId("speech-bar-section") as HTMLButtonElement;
      expect(enabled.disabled).toBe(false);
      expect(overflowsX(enabled), `label at ${width}px`).toBe(false);
      // The label from 410px, the triangle alone under it.
      const content = [...enabled.children].filter(isVisible);
      expect(content, `at ${width}px`).toHaveLength(width >= 410 ? 2 : 1);
      for (const part of content) expect(inside(part, enabled), `content at ${width}px`).toBe(true);
      const lit = opacity(enabled);

      await renderBar(width, { section: false });
      const dimmed = byId("speech-bar-section") as HTMLButtonElement;
      expect(dimmed.disabled).toBe(true);
      expect(shown(dimmed), `at ${width}px`).toBe(true);
      expect(opacity(dimmed), `at ${width}px`).toBeLessThan(lit);
    }
  });

  it("the starts are a filled triangle with a label", async () => {
    for (const width of [1280, 410]) {
      await renderBar(width);
      expect(starts().map((start) => label(start).textContent)).toEqual(["Play", "80/20"]);
      const look = (start: HTMLElement) => {
        // Filled with the start's own ink, and before the label.
        expect(style(glyph(start)).fill, `at ${width}px`).toBe(style(start).color);
        expect(isVisible(glyph(start)) && isVisible(label(start)), `at ${width}px`).toBe(true);
        expect(inside(glyph(start), start) && inside(label(start), start), `at ${width}px`).toBe(true);
        expect(overflowsX(start), `at ${width}px`).toBe(false);
        const own = style(start);
        return {
          box: [box(start).height, own.paddingLeft, own.paddingRight, own.borderRadius],
          glyph: [box(glyph(start)).width, box(glyph(start)).height, spaceBetween(glyph(start), label(start))],
          type: [own.fontSize, own.fontWeight, own.fontFamily],
        };
      };
      // One class and size: the two differ by their label alone.
      const [play, section] = starts().map(look);
      expect(play, `at ${width}px`).toEqual(section);
      expect(play.glyph[2]).toBeGreaterThan(0);
      // As tall as the row's squares, and wider by the label.
      const square = box(byId("speech-bar-previous"));
      expect(play.box[0]).toBe(square.height);
      for (const start of starts()) expect(box(start).width).toBeGreaterThan(square.width);
    }
  });

  it("a narrow row shows the starts as triangles alone", async () => {
    for (const width of [409, 360, 320]) {
      await renderBar(width);
      const square = box(byId("speech-bar-previous"));
      expect([square.width, square.height]).toEqual([40, 40]);
      for (const start of starts()) {
        expect(isVisible(glyph(start)), `${start.title} at ${width}px`).toBe(true);
        expect(isVisible(label(start)), `${start.title} at ${width}px`).toBe(false);
        expect([box(start).width, box(start).height], `${start.title} at ${width}px`).toEqual([40, 40]);
        expect(style(glyph(start)).fill).toBe(style(start).color);
        // The triangle stands in the middle of its square.
        const [g, s] = [box(glyph(start)), box(start)];
        expect(g.left + g.width / 2).toBeCloseTo(s.left + s.width / 2, 0);
      }
      const [play, section] = starts().map((start) => box(glyph(start)));
      expect([play.width, play.height]).toEqual([section.width, section.height]);
    }
  });

  it("a ready answer pulses nothing in the row", async () => {
    __resetAnswerWaitingForTests();
    await renderBar(1280);
    const root = screen.getByTestId(`speech-bar-${KEY}`);
    const still = () => {
      expect(root.querySelector('[data-pulse="1"]')).toBeNull();
      for (const el of [root, ...root.querySelectorAll("*")]) expect(style(el).animationName, el.outerHTML).toBe("none");
      expect(root.getAnimations({ subtree: true }).filter((animation) => animation instanceof CSSAnimation)).toEqual([]);
    };
    expect(byId("speech-bar-play").dataset.speech).toBe("ready");
    still();
    // A reply on its way is a ring on the play start, and no motion either.
    const ringless = style(byId("speech-bar-play")).boxShadow;
    act(() => void dispatch(KEY, { type: "beginWaiting", sentOn: "u-1" }));
    expect(byId("speech-bar-play").dataset.pending).toBe("1");
    expect(style(byId("speech-bar-play")).boxShadow).not.toBe(ringless);
    still();
    __resetAnswerWaitingForTests();
  });

  it("Play is green while a ready answer waits", async () => {
    // The ink alone: the start's ground and the triangle's fill follow the other start's.
    const ink = async (over: Over) => {
      await renderBar(1280, over);
      const [play, section] = starts();
      expect(style(play).backgroundColor).toBe(style(section).backgroundColor);
      expect(style(glyph(play)).fill).toBe(style(play).color);
      return [style(play).color, style(section).color];
    };
    const [neutral, other] = await ink({ hadRun: true });
    expect(neutral).toBe(other);
    // The mockup's `--live` while it waits unheard, `--blocked` while it is synthesized.
    expect(await ink({})).toEqual(["rgb(158, 206, 106)", other]);
    expect(await ink({ state: "preparing" })).toEqual(["rgb(248, 113, 113)", other]);
  });

  it("queue count is a pill at 1280px and a badge on the eye at 360px", async () => {
    await renderBar(1280);
    const pill = byId("speech-bar-queue");
    expect(pill.textContent).toBe("+2");
    expect(pill.parentElement).toBe(eyeWrap());
    // Beside the eye: its own room on the line, clear of the eye.
    expect(intersects(pill, eye())).toBe(false);
    expect(box(pill).right).toBeLessThanOrEqual(box(eye()).left);

    await renderBar(360);
    const badge = byId("speech-bar-queue");
    const e = box(eye());
    const b = box(badge);
    // On the eye's top-right corner.
    expect(intersects(badge, eye())).toBe(true);
    expect(b.left + b.width / 2).toBeGreaterThan(e.left + e.width / 2);
    expect(b.top + b.height / 2).toBeLessThan(e.top + e.height / 2);
    // Out of flow: the eye wrapper is just the eye.
    expect(box(eyeWrap()).width).toBeCloseTo(e.width, 0);
  });

  it("from 410px up the row keeps its full-size buttons and gap", async () => {
    await renderBar(1280);
    const wide = geometry();
    await renderBar(410);
    const at410 = geometry();
    expect(at410.widths).toEqual(wide.widths);
    // The last gap is the eye's free space.
    at410.gaps.slice(0, -1).forEach((gap, i) => expect(gap).toBeCloseTo(wide.gaps[i], 1));
  });

  it("the row's content fits the viewport at every width, the breakpoints' edges included (eye never clipped)", async () => {
    for (const width of [768, 424, 410, 409, 390, 360, 350, 320]) {
      await renderBar(width);
      expect(row().querySelectorAll("button").length).toBe(6);
      expect(overflowsX(row()), `row overflows at ${width}px`).toBe(false);
      expect(inside(eye(), row()), `eye inside the row at ${width}px`).toBe(true);
    }
  });

  it("on a phone a silent row displays the mode switch, the launchers and the eye", async () => {
    for (const width of [360, 767]) {
      await renderBar(width, SILENT);
      expect(screen.getByTestId(`speech-bar-${KEY}`)).toHaveProperty("dataset.silent", "1");
      const mode = byId("speech-bar-autoplay");
      // The mode switch is the only control that arms autoplay for the first answer.
      expect(shown(mode), `mode switch at ${width}px`).toBe(true);
      for (const control of transport().filter((c) => c !== mode)) {
        expect(shown(control), `${control.dataset.testid} at ${width}px`).toBe(false);
      }
      expect(shown(byId("speech-bar-launchers")), `launchers at ${width}px`).toBe(true);
      expect(shown(eye()), `eye at ${width}px`).toBe(true);
      expect(inside(eye(), row())).toBe(true);
    }
  });

  it("at 767px a silent row hides the transport; at 768px it does not", async () => {
    await renderBar(767, SILENT);
    const phoneRow = box(row()).height;
    for (const control of transport().filter((c) => c !== byId("speech-bar-autoplay"))) {
      expect(shown(control), `${control.dataset.testid} at 767px`).toBe(false);
    }
    expect(shown(byId("speech-bar-autoplay"))).toBe(true);
    for (const width of [768, 1280]) {
      await renderBar(width, SILENT);
      for (const control of transport()) {
        expect(shown(control), `${control.dataset.testid} at ${width}px`).toBe(true);
      }
      expect(shown(eye())).toBe(true);
      expect(shown(byId("speech-bar-launchers"))).toBe(true);
      // Only the contents change: the row's height does not.
      expect(box(row()).height).toBe(phoneRow);
    }
  });

  it("on a phone a row that has spoken displays the full transport", async () => {
    await renderBar(360, SILENT);
    const silentHeight = box(row()).height;
    await renderBar(360);
    expect(screen.getByTestId(`speech-bar-${KEY}`).dataset.silent).toBeUndefined();
    for (const control of [...transport(), eye()]) {
      expect(shown(control), `${control.dataset.testid} at 360px`).toBe(true);
    }
    expect(box(row()).height).toBe(silentHeight);
  });

  it("only the eye group takes the free space", async () => {
    const measure = () =>
      Array.from(row().children)
        .filter((c) => c !== eyeWrap() && inFlow(c))
        .map((c) => ({ left: box(c).left, width: box(c).width }));
    await renderBar(1280);
    const narrow = measure();
    const narrowSlack = spaceBetween(byId("speech-bar-section"), eyeWrap());
    const narrowEye = box(eyeWrap()).width;
    await renderBar(1920);
    // Every other group keeps its place and width; the eye stays flush right.
    expect(measure()).toEqual(narrow);
    expect(box(eyeWrap()).width).toBeCloseTo(narrowEye, 1);
    expect(box(eyeWrap()).right).toBeCloseTo(contentRight(row()), 0);
    expect(spaceBetween(byId("speech-bar-section"), eyeWrap())).toBeGreaterThan(narrowSlack);
  });

  it("a page row keeps its trail at the right edge", async () => {
    // The page's own row, with the lead, share and trail as `DocumentSpeechBar` fills them.
    const page = (
      <SpeechRow
        speechKey="doc:p/page.md"
        testIdPrefix="document-speech-bar"
        lead={<button type="button" className={PAGE_LEAD_BUTTON} data-page-cache="on" />}
        middleExtra={<span>0 of 3 cached</span>}
        trail={<button type="button" className={PAGE_TRAIL_BUTTON} data-testid="page-clear" />}
      />
    );
    for (const width of [1280, 768, 360]) {
      cleanup();
      await renderAtWidth(page, { viewport: width });
      const pageRow = screen.getByTestId("document-speech-bar-doc:p/page.md").firstElementChild as HTMLElement;
      const inLine = Array.from(pageRow.children).filter(inFlow);
      expect(inLine).toHaveLength(3);
      expect(box(screen.getByTestId("page-clear")).right, `at ${width}px`).toBeCloseTo(contentRight(pageRow), 0);
      expect(overflowsX(pageRow), `at ${width}px`).toBe(false);
    }
  });

  it("the bar is a size container, so compaction follows the tile and not the viewport", async () => {
    await renderBar(360);
    const phone = geometry();
    await renderBar(1920);
    const desktop = geometry();
    await renderBar(1920, {}, 360);
    const tile = geometry();
    expect(tile.widths).toEqual(phone.widths);
    expect(tile.gaps).toEqual(phone.gaps);
    expect(tile.widths).not.toEqual(desktop.widths.slice(0, tile.widths.length));
    expect(inside(eye(), row())).toBe(true);
    expect(overflowsX(row())).toBe(false);
  });

  it("a narrow tile on a wide viewport still fits the row and keeps the eye in flow", async () => {
    for (const tile of [424, 409, 380, 350, 320, 300]) {
      await renderBar(1920, {}, tile);
      expect(overflowsX(row()), `row overflows a ${tile}px tile`).toBe(false);
      expect(inside(eye(), row()), `eye inside a ${tile}px tile`).toBe(true);
    }
    // The tile, not the screen, decides: a narrow tile pins the queue count to
    // the eye even on a desktop viewport.
    await renderBar(1920, {}, 320);
    expect(intersects(byId("speech-bar-queue"), eye())).toBe(true);
    await renderBar(360, {}, 1000);
    expect(intersects(byId("speech-bar-queue"), eye())).toBe(false);
  });
});
