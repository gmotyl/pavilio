/**
 * The speech row's width-dependent look, measured in real Chromium against the
 * shipped stylesheet. Assertions compare boxes and computed styles with each
 * other, never with literal sizes or colours, and query by test id, role or
 * `data-*` — so the CSS can move (class names included) without a test edit.
 */
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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

// A project, so the row carries its rate button — the real row is 9 buttons wide.
vi.mock("../sessionProject", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../sessionProject")>()),
  projectOfSession: () => "alpha",
}));

const cacheByText = vi.hoisted(() => new Map<string, "cold" | "warming" | "ready">());
vi.mock("../../speech/synth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../speech/synth")>()),
  isSpeechSynthesized: () => false,
  speechCacheState: (text: string) => cacheByText.get(text) ?? "cold",
  subscribeSpeechCache: () => () => {},
}));

const { SpeechControlBar } = await import("../SpeechControlBar");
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

type Over = { section?: boolean; progress?: typeof PROGRESS | null; units?: never[]; state?: "ready" | "empty"; queue?: typeof QUEUE };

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
const rate = () => screen.getByTestId("speech-bar-rate-alpha");
const separators = () => Array.from(row().querySelectorAll<HTMLElement>(":scope > [data-sep]"));

const TRANSPORT = [
  "speech-bar-autoplay",
  "speech-bar-previous",
  "speech-bar-prev-unit",
  "speech-bar-playpause",
  "speech-bar-section",
  "speech-bar-next-unit",
  "speech-bar-next",
];
const transport = (): HTMLElement[] => [...TRANSPORT.map(byId), rate()];

/** Visible on screen: displayed itself and by every ancestor up to the row. */
function shown(el: Element): boolean {
  for (let node: Element | null = el; node && node !== row().parentElement; node = node.parentElement) {
    if (!isVisible(node)) return false;
  }
  return true;
}

const inFlow = (el: Element) => isVisible(el) && getComputedStyle(el).position !== "absolute";

/** The nearest earlier sibling that takes up room on the line (the underline does not). */
function previousShown(el: Element): Element {
  let node = el.previousElementSibling;
  while (node && !inFlow(node)) node = node.previousElementSibling;
  if (!node) throw new Error("no visible previous sibling");
  return node;
}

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

const color = (el: Element) => getComputedStyle(el).color;
const opacity = (el: Element) => Number(getComputedStyle(el).opacity);

/** Width of each button and the space between each displayed neighbour pair. */
function geometry() {
  const buttons = Array.from(row().querySelectorAll<HTMLElement>("button")).filter(isVisible);
  const widths = buttons.map((b) => box(b).width);
  const gaps = buttons.slice(1).map((b, i) => spaceBetween(buttons[i], b));
  return { buttons, widths, gaps };
}

afterEach(() => {
  cacheByText.clear();
});

describe("SpeechControlBar layout (real browser, shipped stylesheet)", () => {
  it("unit step buttons dim when disabled", async () => {
    for (const width of [1280, 360, 320]) {
      await renderBar(width, { progress: { unitIndex: 0, unitTime: 0, unitDuration: 2 } });
      const prev = byId("speech-bar-prev-unit") as HTMLButtonElement; // first unit: nothing behind
      const next = byId("speech-bar-next-unit") as HTMLButtonElement;
      expect(prev.disabled).toBe(true);
      expect(next.disabled).toBe(false);
      expect(opacity(prev), `at ${width}px`).toBeLessThan(opacity(next));
      // Disabled drops the unit-step ink: a dead end is never the enabled colour.
      expect(color(prev), `at ${width}px`).not.toBe(color(next));
    }
  });

  it("the 80/20 start is dimmed without a section and its label fits at every size", async () => {
    for (const width of [1280, 460, 390, 360, 320]) {
      await renderBar(width);
      const enabled = byId("speech-bar-section") as HTMLButtonElement;
      expect(enabled.disabled).toBe(false);
      expect(overflowsX(enabled), `label at ${width}px`).toBe(false);
      expect(inside(enabled.querySelector("span")!, enabled), `label at ${width}px`).toBe(true);
      const lit = opacity(enabled);

      await renderBar(width, { section: false });
      const dimmed = byId("speech-bar-section") as HTMLButtonElement;
      expect(dimmed.disabled).toBe(true);
      expect(shown(dimmed), `at ${width}px`).toBe(true);
      expect(opacity(dimmed), `at ${width}px`).toBeLessThan(lit);
    }
  });

  it("next unit changes colour while it loads, only when enabled", async () => {
    for (const width of [1280, 360, 320]) {
      // Playing unit 0 of 3; the next unit is ready, then still synthesizing.
      cacheByText.set("Unit 2.", "ready");
      await renderBar(width, { progress: { unitIndex: 0, unitTime: 0, unitDuration: 2 } });
      const idle = color(byId("speech-bar-next-unit"));
      const disabledIdle = color(byId("speech-bar-prev-unit"));

      cacheByText.set("Unit 2.", "warming");
      await renderBar(width, { progress: { unitIndex: 0, unitTime: 0, unitDuration: 2 } });
      const next = byId("speech-bar-next-unit") as HTMLButtonElement;
      expect(next.disabled).toBe(false);
      expect(next.getAttribute("data-loading")).toBe("true");
      const warming = color(next);
      expect(warming, `at ${width}px`).not.toBe(idle);

      // Last unit: no next, so a stale warming never colours the disabled button.
      cacheByText.set("Unit 3.", "warming");
      await renderBar(width, { progress: { unitIndex: 2, unitTime: 0, unitDuration: 2 } });
      const last = byId("speech-bar-next-unit") as HTMLButtonElement;
      expect(last.disabled).toBe(true);
      expect(color(last), `at ${width}px`).not.toBe(warming);
      expect(color(last), `at ${width}px`).toBe(disabledIdle);
      cacheByText.clear();
    }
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

  it("at 460px and up the row keeps its full-size buttons and gap", async () => {
    await renderBar(1280);
    const wide = geometry();
    await renderBar(460);
    const at460 = geometry();
    expect(at460.buttons.length).toBe(wide.buttons.length);
    // The "80/20" start alone gives up width: its play glyph goes below 510px.
    const section = wide.buttons.findIndex((b) => b.dataset.testid === `speech-bar-section-${KEY}`);
    at460.widths.forEach((w, i) => {
      if (i !== section) expect(w).toBeCloseTo(wide.widths[i], 1);
    });
    expect(at460.widths[section]).toBeCloseTo(at460.widths[0], 1);
    const step = () => spaceBetween(byId("speech-bar-prev-unit"), byId("speech-bar-playpause"));
    await renderBar(1280);
    const wideStep = step();
    await renderBar(460);
    expect(step()).toBeCloseTo(wideStep, 1);
  });

  it("at 360px buttons shrink and gaps tighten with none hidden", async () => {
    await renderBar(460);
    const full = geometry();
    expect(full.buttons.length).toBe(9);
    await renderBar(360);
    const compact = geometry();
    expect(compact.buttons.length).toBe(full.buttons.length);
    compact.widths.forEach((w, i) => expect(w, `button ${i}`).toBeLessThan(full.widths[i]));
    // The last gap is the eye's free-space margin, not spacing: transport pairs only.
    compact.gaps.slice(0, -1).forEach((g, i) => expect(g, `gap ${i}`).toBeLessThan(full.gaps[i]));
    for (const b of compact.buttons) expect(shown(b)).toBe(true);
  });

  it("at 320px answer steps are hidden and unit steps remain", async () => {
    for (const width of [349, 320]) {
      await renderBar(width);
      for (const id of ["speech-bar-previous", "speech-bar-next"]) {
        expect(shown(byId(id)), `${id} at ${width}px`).toBe(false);
      }
      for (const id of ["speech-bar-prev-unit", "speech-bar-next-unit", "speech-bar-autoplay", "speech-bar-playpause", "speech-bar-section", "speech-bar-eye"]) {
        expect(shown(byId(id)), `${id} at ${width}px`).toBe(true);
      }
    }
    // The breakpoint edge: still shown at 350.
    await renderBar(350);
    expect(shown(byId("speech-bar-previous"))).toBe(true);
    expect(shown(byId("speech-bar-next"))).toBe(true);
  });

  it("the row's content fits the viewport at every width, the breakpoints' edges included (eye never clipped)", async () => {
    for (const width of [768, 510, 509, 460, 459, 424, 410, 409, 390, 384, 383, 360, 350, 349, 320]) {
      await renderBar(width);
      expect(row().querySelectorAll("button").length).toBe(9);
      expect(overflowsX(row()), `row overflows at ${width}px`).toBe(false);
      expect(inside(eye(), row()), `eye inside the row at ${width}px`).toBe(true);
      // The underline is out of flow, on the row's bottom edge.
      const scrub = byId("speech-bar-scrubber");
      expect(inside(scrub, row())).toBe(true);
      expect(box(scrub).bottom).toBeCloseTo(box(row()).bottom, 0);
      expect(box(scrub).bottom).toBeGreaterThan(box(eye()).bottom);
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

  it("on a phone a silent row hides both separators", async () => {
    for (const width of [360, 767]) {
      await renderBar(width, SILENT);
      expect(separators()).toHaveLength(2);
      for (const [i, sep] of separators().entries()) {
        expect(shown(sep), `separator ${i} at ${width}px`).toBe(false);
      }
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
    const narrowSlack = spaceBetween(rate(), eyeWrap());
    const narrowEye = box(eyeWrap()).width;
    await renderBar(1920);
    // Every other group keeps its place and width; the eye stays flush right.
    expect(measure()).toEqual(narrow);
    expect(box(eyeWrap()).width).toBeCloseTo(narrowEye, 1);
    expect(box(eyeWrap()).right).toBeCloseTo(contentRight(row()), 0);
    expect(spaceBetween(rate(), eyeWrap())).toBeGreaterThan(narrowSlack);
    // The rate stays beside the transport, at the row's ordinary spacing.
    expect(spaceBetween(previousShown(rate()), rate())).toBeCloseTo(
      spaceBetween(byId("speech-bar-prev-unit"), byId("speech-bar-playpause")),
      1,
    );
  });

  it("the rate button keeps its margin when the cell first speaks", async () => {
    await renderBar(1280, SILENT);
    const silent = spaceBetween(previousShown(rate()), rate());
    await renderBar(1280);
    const spoken = spaceBetween(previousShown(rate()), rate());
    expect(silent).toBeGreaterThan(0);
    expect(spoken).toBeCloseTo(silent, 1);
  });

  it("a page row keeps its trail at the right edge and the rate beside the transport", async () => {
    // The page's slots, as `DocumentSpeechBar` fills them: cache toggle, cached
    // share, clear-cache icon. Rendered through the shared row, not the page adapter.
    const page = (
      <SpeechRow
        speechKey="doc:p/page.md"
        speech={makeSpeech()}
        voice="test-voice"
        project="alpha"
        testIdPrefix="document-speech-bar"
        stepControls={{ onPrevUnit: () => {}, onNextUnit: () => {}, canPrevUnit: false, canNextUnit: false }}
        lead={<button type="button" className={PAGE_LEAD_BUTTON} data-page-cache="on" data-testid="page-lead" />}
        middleExtra={<span data-testid="page-cached">0 of 3 cached</span>}
        trail={<button type="button" className={PAGE_TRAIL_BUTTON} data-testid="page-clear" />}
      />
    );
    for (const width of [1280, 768, 360]) {
      cleanup();
      await renderAtWidth(page, { viewport: width });
      const pageRow = screen.getByTestId("document-speech-bar-doc:p/page.md").firstElementChild as HTMLElement;
      const clear = screen.getByTestId("page-clear");
      const cached = screen.getByTestId("page-cached");
      const step = spaceBetween(
        screen.getByTestId("speech-bar-playpause-doc:p/page.md"),
        screen.getByTestId("document-speech-bar-next-unit-doc:p/page.md"),
      );
      expect(box(clear).right, `clear-cache at ${width}px`).toBeCloseTo(contentRight(pageRow), 0);
      expect(spaceBetween(previousShown(rate()), rate()), `rate at ${width}px`).toBeCloseTo(step, 1);
      expect(spaceBetween(rate(), cached), `cached share at ${width}px`).toBeCloseTo(step, 1);
    }
  });

  it("with no rate button the eye wrapper leads the right group", async () => {
    for (const width of [1280, 410, 360]) {
      await renderBar(width);
      const step = spaceBetween(byId("speech-bar-prev-unit"), byId("speech-bar-playpause"));
      rate().remove();
      expect(box(eyeWrap()).right, `at ${width}px`).toBeCloseTo(contentRight(row()), 0);
      expect(spaceBetween(previousShown(eyeWrap()), eyeWrap()), `at ${width}px`).toBeGreaterThan(step);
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
    for (const tile of [510, 460, 424, 409, 380, 350, 320, 300]) {
      await renderBar(1920, {}, tile);
      expect(overflowsX(row()), `row overflows a ${tile}px tile`).toBe(false);
      expect(inside(eye(), row()), `eye inside a ${tile}px tile`).toBe(true);
    }
    // The tile, not the screen, decides: a narrow tile drops the answer steps
    // and pins the queue count to the eye even on a desktop viewport.
    await renderBar(1920, {}, 320);
    expect(shown(byId("speech-bar-previous"))).toBe(false);
    expect(intersects(byId("speech-bar-queue"), eye())).toBe(true);
    await renderBar(360, {}, 1000);
    expect(shown(byId("speech-bar-previous"))).toBe(true);
    expect(intersects(byId("speech-bar-queue"), eye())).toBe(false);
  });
});
