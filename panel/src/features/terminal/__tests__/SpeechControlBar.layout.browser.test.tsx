/**
 * The speech row's width-dependent look — the "(mockup check)" criteria of the
 * unit-step change, asserted against the SHIPPED stylesheet at 1280 / 360 / 320px
 * (and the breakpoint edges 768/767, 410/409, 350/349).
 *
 * ## What this does and does not exercise
 *
 * The `browser` vitest project here is jsdom, not a real browser: there is no
 * Playwright/`@vitest/browser` in the panel, and jsdom neither lays anything
 * out nor evaluates media queries in `getComputedStyle`. So this file does the
 * one thing that can be done honestly: it puts the real `src/index.css` in the
 * document, walks the parsed rules, keeps those whose `@media` conditions hold
 * at the given viewport width, and resolves the cascade (specificity, then
 * source order, `var()` included) on the RENDERED elements. It proves the
 * CASCADE — which declaration wins at each width — not what pixels a browser
 * paints. A mutation of any value pinned below fails its test.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSpeech } from "../../speech/__tests__/speech.harness";
import type { Utterance } from "../../speech/types";
import { emptyUtteranceQueue } from "../../speech/utteranceQueue";

vi.mock("../terminalInstances", () => ({
  acquireTerminal: () => {
    throw new Error("the row must not acquire a terminal");
  },
  releaseTerminal: () => {},
  sendDismiss: () => {},
  THEME: new Proxy({}, { get: () => "#000000" }),
  followBottomAcrossResize: (_terminal: unknown, fit: () => void) => fit(),
}));

// A project, so the row carries its rate button — the real row is 8 buttons wide.
vi.mock("../sessionProject", () => ({ projectOfSession: () => "alpha" }));

const cacheByText = vi.hoisted(() => new Map<string, "cold" | "warming" | "ready">());
vi.mock("../../speech/synth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../speech/synth")>()),
  isSpeechSynthesized: () => false,
  speechCacheState: (text: string) => cacheByText.get(text) ?? "cold",
  subscribeSpeechCache: () => () => {},
}));

const { SpeechControlBar } = await import("../SpeechControlBar");
const { SpeechRow } = await import("../../speech/SpeechRow");

const KEY = "cell-a";
const css = readFileSync(join(__dirname, "..", "..", "..", "index.css"), "utf8");

// ---------------------------------------------------------------------------
// A tiny cascade over the parsed stylesheet.
// ---------------------------------------------------------------------------

/** Whether a media condition such as `(min-width: 768px) and (max-width: 900px)` holds at `width`. */
function mediaMatches(condition: string, width: number): boolean {
  return condition.split(/\band\b/).every((part) => {
    const m = /\(\s*(min|max)-width\s*:\s*(\d+(?:\.\d+)?)px\s*\)/.exec(part);
    if (!m) return false; // anything this helper cannot evaluate never matches
    return m[1] === "min" ? width >= Number(m[2]) : width <= Number(m[2]);
  });
}

/** Specificity as one comparable number: ids, then classes/attributes/pseudo-classes, then types. */
function specificity(selector: string): number {
  const bare = selector.replace(/:not\(|\)/g, " ");
  const ids = (bare.match(/#[\w-]+/g) ?? []).length;
  const classes =
    (bare.match(/\.[\w-]+/g) ?? []).length +
    (bare.match(/\[[^\]]*\]/g) ?? []).length +
    (bare.match(/(?<!:):[\w-]+/g) ?? []).length;
  const types = (bare.replace(/\[[^\]]*\]/g, "").match(/(?:^|[\s>+~])[a-z][\w-]*/gi) ?? []).length;
  return ids * 10000 + classes * 100 + types;
}

interface Won {
  value: string;
  spec: number;
  order: number;
}

/**
 * The width of `.speech-bar`, the size container, when it differs from the
 * viewport (a narrow tile on a wide screen). Null: the bar fills the viewport,
 * as it does on a phone.
 */
let containerOverride: number | null = null;

function flatten(rules: CSSRuleList, width: number, out: CSSStyleRule[]): void {
  for (const rule of Array.from(rules)) {
    if (rule.constructor.name === "CSSContainerRule") {
      // Only `.speech-bar` is a container, so a `@container (…-width)` condition
      // is evaluated against its width: the override, or the viewport.
      const container = rule as unknown as CSSGroupingRule & { conditionText: string };
      if (mediaMatches(container.conditionText, containerOverride ?? width)) {
        flatten(container.cssRules, width, out);
      }
    } else if (rule.constructor.name === "CSSMediaRule" || (rule as CSSMediaRule).media !== undefined) {
      const media = rule as CSSMediaRule;
      if (mediaMatches(media.media.mediaText, width)) flatten(media.cssRules, width, out);
    } else if ((rule as CSSStyleRule).selectorText !== undefined) {
      out.push(rule as CSSStyleRule);
    }
  }
}

let sheet: CSSStyleSheet;

/** The declared value of `prop` on `el` at viewport `width`, `var()` resolved, or null. */
function cascaded(el: Element, prop: string, width: number): string | null {
  const rules: CSSStyleRule[] = [];
  flatten(sheet.cssRules, width, rules);
  let best: Won | null = null;
  rules.forEach((rule, order) => {
    for (const selector of rule.selectorText.split(",").map((s) => s.trim())) {
      let hit = false;
      try {
        hit = el.matches(selector);
      } catch {
        hit = false;
      }
      if (!hit) continue;
      const value = rule.style.getPropertyValue(prop);
      if (!value) continue;
      const spec = specificity(selector);
      if (!best || spec > best.spec || (spec === best.spec && order >= best.order)) {
        best = { value, spec, order };
      }
    }
  });
  const value = (best as Won | null)?.value ?? null;
  if (value === null) return null;
  return resolveVars(value, width);
}

function resolveVars(value: string, width: number): string {
  return value.replace(/var\((--[\w-]+)\)/g, (_m, name: string) => {
    const root = cascaded(document.documentElement, name, width);
    return root ?? `UNRESOLVED(${name})`;
  });
}

/** Shorthand-aware: a longhand is looked up directly, then through its shorthand's parts. */
function px(el: Element, prop: string, width: number): number | null {
  const v = cascaded(el, prop, width);
  return v === null ? null : Number.parseFloat(v);
}

function styleOf(el: Element, prop: string, width: number): string {
  const v = cascaded(el, prop, width);
  if (v === null) throw new Error(`no ${prop} declared for ${el.className} at ${width}px`);
  return v.trim();
}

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

function renderBar(
  over: { progress?: typeof PROGRESS | null; units?: never[]; state?: "ready" | "empty"; queue?: typeof QUEUE } = {},
) {
  const progress = over.progress === undefined ? PROGRESS : over.progress;
  const units = over.units ?? (UNITS as never[]);
  const queue = over.queue ?? QUEUE;
  render(
    <SpeechControlBar
      sessionId={KEY}
      answerOpen={false}
      onToggleAnswer={() => {}}
      send={() => true}
      speech={makeSpeech({
        stateFor: () => over.state ?? "ready",
        queueFor: () => queue,
        unitsFor: () => units,
        progressFor: () => progress,
      })}
    />,
  );
}

const byId = (id: string) => screen.getByTestId(`${id}-${KEY}`);
const row = () => screen.getByTestId(`speech-bar-${KEY}`).querySelector(".speech-bar-row") as HTMLElement;
const GREEN = "#9ece6a";

/** A cell that has never spoken: state `empty`, nothing queued, no units — the row carries `data-silent`. */
const renderSilent = () =>
  renderBar({ state: "empty", progress: null, units: [], queue: { ...emptyUtteranceQueue } as typeof QUEUE });

/** The row's transport, by test id: mode switch, answer steps, unit steps, play/pause, rate. */
const TRANSPORT = [
  "speech-bar-autoplay",
  "speech-bar-previous",
  "speech-bar-prev-unit",
  "speech-bar-playpause",
  "speech-bar-next-unit",
  "speech-bar-next",
];
const transport = (): HTMLElement[] => [...TRANSPORT.map(byId), screen.getByTestId("speech-bar-rate-alpha")];

/** Whether `el` or any ancestor up to the row resolves to `display: none` at `width`. */
function hiddenAt(el: Element, width: number): boolean {
  for (let node: Element | null = el; node && node !== row().parentElement; node = node.parentElement) {
    if (cascaded(node, "display", width) === "none") return true;
  }
  return false;
}

let style: HTMLStyleElement;
beforeEach(() => {
  style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  sheet = style.sheet as CSSStyleSheet;
});
afterEach(() => {
  style.remove();
  cacheByText.clear();
});

describe("SpeechControlBar layout (stylesheet cascade at fixed widths)", () => {
  afterEach(() => {
    containerOverride = null;
  });

  it("unit step buttons are green and dim to 0.6 when disabled", () => {
    renderBar({ progress: { unitIndex: 0, unitTime: 0, unitDuration: 2 } });
    const prev = byId("speech-bar-prev-unit"); // first unit: no neighbour behind
    const next = byId("speech-bar-next-unit");
    expect(prev).toBeDisabled();
    expect(next).not.toBeDisabled();

    for (const width of [1280, 360, 320]) {
      // Enabled: the speech green.
      expect(styleOf(next, "color", width)).toBe(GREEN);
      // Disabled: dimmed to 0.6 and a neutral grey — never the warming red, never green.
      expect(styleOf(prev, "opacity", width)).toBe("0.6");
      const dimmed = styleOf(prev, "color", width);
      expect(dimmed).toBe(styleOf(document.documentElement, "--text-secondary", width));
      expect(dimmed).not.toBe(styleOf(document.documentElement, "--red", width));
      expect(dimmed.toLowerCase()).not.toBe(GREEN);
      // The enabled button is not dimmed.
      expect(cascaded(next, "opacity", width)).toBeNull();
    }
  });

  it("next unit turns the warming red while it loads, only when enabled", () => {
    // Playing unit 0 of 3; unit 1 (the next) is still synthesizing.
    cacheByText.set("Unit 2.", "warming");
    renderBar({ progress: { unitIndex: 0, unitTime: 0, unitDuration: 2 } });
    const next = byId("speech-bar-next-unit");
    expect(next).not.toBeDisabled();
    expect(next.getAttribute("data-loading")).toBe("true");
    for (const width of [1280, 360, 320]) {
      const red = styleOf(document.documentElement, "--red", width);
      expect(styleOf(next, "color", width)).toBe(red);
      expect(styleOf(next, "color", width).toLowerCase()).not.toBe(GREEN);
    }
    cleanup();

    // Same state but the next unit is ready: green.
    cacheByText.set("Unit 2.", "ready");
    renderBar({ progress: { unitIndex: 0, unitTime: 0, unitDuration: 2 } });
    for (const width of [1280, 360, 320]) {
      expect(styleOf(byId("speech-bar-next-unit"), "color", width)).toBe(GREEN);
    }
    cleanup();

    // Last unit: no next, the (stale) warming never paints a disabled button red.
    cacheByText.set("Unit 3.", "warming");
    renderBar({ progress: { unitIndex: 2, unitTime: 0, unitDuration: 2 } });
    const last = byId("speech-bar-next-unit");
    expect(last).toBeDisabled();
    for (const width of [1280, 360, 320]) {
      expect(styleOf(last, "color", width)).toBe(styleOf(document.documentElement, "--text-secondary", width));
    }
  });

  it("queue count is a pill at 1280px and a badge on the eye at 360px", () => {
    renderBar();
    const pill = byId("speech-bar-queue");
    const eye = byId("speech-bar-eye");
    expect(pill.textContent).toBe("+2");
    // One element, beside the eye, inside the eye's wrapper (CSS-only switch).
    expect(pill.parentElement).toBe(eye.parentElement);

    // ≥768: an in-flow pill, mockup look.
    for (const width of [1280, 768]) {
      expect(cascaded(pill, "position", width)).not.toBe("absolute");
      expect(px(pill, "font-size", width)).toBe(12);
      expect(styleOf(pill, "padding", width)).toBe("1px 7px");
      expect(px(pill, "border-radius", width)).toBe(9);
      expect(styleOf(pill, "background-color", width)).toBe(styleOf(document.documentElement, "--bg-elevated", width));
      expect(styleOf(pill, "color", width)).toBe(styleOf(document.documentElement, "--text-secondary", width));
    }

    // <768: the same element is a green badge pinned to the eye's corner.
    for (const width of [767, 360, 320]) {
      const wrap = pill.parentElement!;
      expect(styleOf(wrap, "position", width)).toBe("relative");
      expect(styleOf(pill, "position", width)).toBe("absolute");
      expect(px(pill, "top", width)).toBe(1);
      expect(px(pill, "right", width)).toBe(0);
      expect(px(pill, "min-width", width)).toBe(16);
      expect(px(pill, "height", width)).toBe(16);
      expect(styleOf(pill, "padding", width)).toBe("0px 4px");
      expect(px(pill, "border-radius", width)).toBe(8);
      expect(styleOf(pill, "background-color", width)).toBe(GREEN);
      expect(styleOf(pill, "color", width).toLowerCase()).toBe("rgb(16, 32, 10)");
      expect(px(pill, "font-size", width)).toBe(10);
      expect(styleOf(pill, "font-weight", width)).toBe("700");
      expect(styleOf(pill, "line-height", width)).toBe("16px");
    }
  });

  it("at 410px and up the row keeps its normal 44px buttons and 6px gap", () => {
    renderBar();
    for (const width of [1280, 410]) {
      expect(px(byId("speech-bar-playpause"), "width", width)).toBe(44);
      expect(px(byId("speech-bar-next-unit"), "height", width)).toBe(44);
      expect(px(row(), "gap", width)).toBe(6);
      expect(styleOf(row(), "padding", width)).toBe("6px 8px");
    }
  });

  it("at 360px buttons are 40px with a 2px gap and none hidden", () => {
    renderBar();
    const buttons = Array.from(row().querySelectorAll<HTMLElement>("button"));
    expect(buttons.length).toBeGreaterThanOrEqual(7);
    for (const width of [409, 360, 350]) {
      for (const button of buttons) {
        expect(px(button, "width", width)).toBe(40);
        expect(px(button, "height", width)).toBe(40);
        expect(cascaded(button, "display", width)).not.toBe("none");
      }
      expect(px(row(), "gap", width)).toBe(2);
      expect(styleOf(row(), "padding", width)).toBe("6px 4px");
      expect(px(row(), "height", width)).toBe(56);
    }
  });

  it("at 320px answer steps are hidden and unit steps remain", () => {
    renderBar();
    const answerSteps = [byId("speech-bar-previous"), byId("speech-bar-next")];
    const unitSteps = [byId("speech-bar-prev-unit"), byId("speech-bar-next-unit")];
    for (const width of [349, 320]) {
      for (const button of answerSteps) expect(styleOf(button, "display", width)).toBe("none");
      for (const button of unitSteps) {
        expect(cascaded(button, "display", width)).not.toBe("none");
        expect(px(button, "width", width)).toBe(40);
      }
      // Everything else on the row stays.
      for (const id of ["speech-bar-autoplay", "speech-bar-playpause", "speech-bar-eye"]) {
        expect(cascaded(byId(id), "display", width)).not.toBe("none");
      }
    }
    // The breakpoint edge: still shown at 350.
    for (const button of answerSteps) expect(cascaded(button, "display", 350)).not.toBe("none");
  });

  it("the row's content fits the viewport at 409, 360, 350 and 320px (eye never clipped)", () => {
    renderBar();
    const SEPARATOR = 1; // `.speech-bar-sep` is 1px wide

    /** In-flow width of a flex item: its declared width, else what its in-flow children add up to. */
    const widthOf = (el: Element, width: number): number => {
      const declared = px(el, "width", width);
      if (declared !== null) return declared;
      // A flex item that can shrink no further than its min-width (the old inline scrubber).
      const floor = px(el, "min-width", width);
      if (floor) return floor;
      const inFlow = flowChildren(el, width);
      if (inFlow.length === 0) throw new Error(`no width for ${el.className} at ${width}px`);
      const gap = px(el, "gap", width) ?? 0;
      return inFlow.reduce((sum, child) => sum + widthOf(child, width), 0) + gap * (inFlow.length - 1);
    };
    const flowChildren = (el: Element, width: number): Element[] =>
      Array.from(el.children).filter(
        (child) =>
          cascaded(child, "display", width) !== "none" &&
          cascaded(child, "position", width) !== "absolute",
      );

    expect(row().querySelectorAll("button").length).toBe(8);
    for (const width of [424, 423, 410, 409, 360, 350, 320]) {
      const items = flowChildren(row(), width);
      const gap = px(row(), "gap", width)!;
      const padding = styleOf(row(), "padding", width).split(/\s+/).map(Number.parseFloat);
      const horizontal = padding.length === 1 ? padding[0] * 2 : padding[1] * 2;
      const content =
        items.reduce(
          (sum, item) =>
            sum + (item.classList.contains("speech-bar-sep") ? SEPARATOR : widthOf(item, width)),
          0,
        ) +
        gap * (items.length - 1) +
        horizontal;
      expect(content, `row content at ${width}px`).toBeLessThanOrEqual(width);
      // The eye is one of those in-flow items, so it is on screen with the rest.
      expect(items).toContain(byId("speech-bar-eye").parentElement);
    }
    // The underline is out of flow: it adds no width, and sits on the row's bottom edge.
    const scrub = byId("speech-bar-scrubber");
    for (const width of [409, 360, 350, 320]) {
      expect(styleOf(scrub, "position", width)).toBe("absolute");
      expect(px(scrub, "height", width)).toBe(4);
      expect(px(scrub, "bottom", width)).toBe(0);
      expect(styleOf(scrub, "gap", width)).toBe("0px");
    }
  });
  it("on a phone a silent row displays the mode switch, the launchers and the eye", () => {
    renderSilent();
    expect(screen.getByTestId(`speech-bar-${KEY}`)).toHaveAttribute("data-silent", "1");
    const mode = byId("speech-bar-autoplay");
    const launchers = byId("speech-bar-launchers");
    const eyeWrap = byId("speech-bar-eye").parentElement as HTMLElement;
    expect(mode.parentElement, "mode switch is a direct row child").toBe(row());
    expect(launchers.parentElement, "launcher strip is a direct row child").toBe(row());
    expect(eyeWrap.parentElement, "eye wrapper is a direct row child").toBe(row());
    for (const width of [360, 767]) {
      // The mode switch is the only control that arms autoplay for the first answer.
      expect(hiddenAt(mode, width), `mode switch at ${width}px`).toBe(false);
      for (const control of transport().filter((c) => c !== mode)) {
        expect(hiddenAt(control, width), `${control.dataset.testid} at ${width}px`).toBe(true);
      }
      expect(hiddenAt(launchers, width), `launchers at ${width}px`).toBe(false);
      expect(hiddenAt(eyeWrap, width), `eye wrapper at ${width}px`).toBe(false);
      expect(hiddenAt(byId("speech-bar-eye"), width), `eye at ${width}px`).toBe(false);
      // Only the row's contents change: its reserved height does not.
      expect(px(row(), "height", width)).toBe(56);
    }
  });

  it("on a phone a silent row hides both separators", () => {
    renderSilent();
    const seps = Array.from(row().querySelectorAll(":scope > .speech-bar-sep"));
    expect(seps).toHaveLength(2);
    for (const width of [360, 767]) {
      for (const [i, sep] of seps.entries()) {
        expect(hiddenAt(sep, width), `separator ${i} at ${width}px`).toBe(true);
      }
    }
  });

  it("at 767px a silent row hides the transport; at 768px it does not", () => {
    renderSilent();
    for (const control of transport().filter((c) => c !== byId("speech-bar-autoplay"))) {
      expect(hiddenAt(control, 767), `${control.dataset.testid} at 767px`).toBe(true);
    }
    expect(hiddenAt(byId("speech-bar-autoplay"), 767)).toBe(false);
    for (const width of [768, 1280]) {
      for (const control of transport()) {
        expect(hiddenAt(control, width), `${control.dataset.testid} at ${width}px`).toBe(false);
      }
      expect(hiddenAt(byId("speech-bar-eye"), width)).toBe(false);
      expect(hiddenAt(byId("speech-bar-launchers"), width)).toBe(false);
      expect(px(row(), "height", width)).toBe(56);
    }
  });

  it("on a phone a row that has spoken displays the full transport", () => {
    renderBar();
    expect(screen.getByTestId(`speech-bar-${KEY}`)).not.toHaveAttribute("data-silent");
    for (const control of [...transport(), byId("speech-bar-eye")]) {
      expect(hiddenAt(control, 360), `${control.dataset.testid} at 360px`).toBe(false);
    }
    expect(px(row(), "height", 360)).toBe(56);
  });

  it("only the eye group takes the free space", () => {
    // Cascade only (jsdom lays nothing out): the eye wrapper resolves
    // `margin-left: auto`, which a flex row turns into an eye glued to the
    // right edge; the rate stays beside the transport.
    renderBar();
    const rate = screen.getByTestId("speech-bar-rate-alpha");
    expect(rate.parentElement, "rate button is a direct row child").toBe(row());
    const eyeWrap = byId("speech-bar-eye").parentElement as HTMLElement;
    for (const width of [1280, 768, 410, 360]) {
      expect(styleOf(eyeWrap, "margin-left", width), `eye wrapper at ${width}px`).toBe("auto");
      expect(cascaded(rate, "margin-left", width), `rate at ${width}px`).not.toBe("auto");
      for (const id of ["speech-bar-previous", "speech-bar-prev-unit", "speech-bar-playpause", "speech-bar-next-unit", "speech-bar-next"]) {
        expect(cascaded(byId(id), "margin-left", width), `${id} at ${width}px`).toBeNull();
      }
    }
  });

  it("the rate button keeps its margin when the cell first speaks", () => {
    renderSilent();
    const silent = cascaded(screen.getByTestId("speech-bar-rate-alpha"), "margin-left", 1280);
    cleanup();
    renderBar();
    const spoken = cascaded(screen.getByTestId("speech-bar-rate-alpha"), "margin-left", 1280);
    expect(silent).not.toBe("auto");
    expect(spoken).toBe(silent);
  });

  it("a page row keeps its trail at the right edge and the rate beside the transport", () => {
    // The page's slots, as `DocumentSpeechBar` fills them: cache toggle, cached
    // share, clear-cache icon. Rendered through the shared row, not the page
    // adapter, whose host wiring is beside the point of a cascade check.
    render(
      <SpeechRow
        speechKey="doc:p/page.md"
        speech={makeSpeech()}
        voice="test-voice"
        project="alpha"
        testIdPrefix="document-speech-bar"
        stepControls={{ onPrevUnit: () => {}, onNextUnit: () => {}, canPrevUnit: false, canNextUnit: false }}
        lead={<button type="button" className="speech-bar-btn" data-page-cache="on" data-testid="page-lead" />}
        middleExtra={<span data-testid="page-cached">0 of 3 cached</span>}
        trail={<button type="button" className="speech-bar-btn" data-testid="page-clear" />}
      />,
    );
    const rate = screen.getByTestId("speech-bar-rate-alpha");
    const clear = screen.getByTestId("page-clear");
    for (const width of [1280, 768, 360]) {
      expect(styleOf(clear, "margin-left", width), `clear-cache at ${width}px`).toBe("auto");
      expect(cascaded(rate, "margin-left", width), `rate at ${width}px`).not.toBe("auto");
      expect(cascaded(screen.getByTestId("page-cached"), "margin-left", width)).not.toBe("auto");
    }
  });

  it("with no rate button the eye wrapper leads the right group", () => {
    renderBar();
    screen.getByTestId("speech-bar-rate-alpha").remove();
    const eyeWrap = byId("speech-bar-eye").parentElement as HTMLElement;
    for (const width of [1280, 410, 360]) {
      expect(styleOf(eyeWrap, "margin-left", width)).toBe("auto");
    }
  });

  it("the bar is a size container, so compaction follows the tile and not the viewport", () => {
    renderBar();
    const bar = screen.getByTestId(`speech-bar-${KEY}`);
    expect(styleOf(bar, "container-type", 1920)).toBe("inline-size");
    // No compaction rule is left on the viewport.
    for (const sel of [".speech-bar-sep", ".speech-bar-pill", ".speech-bar-answer-step"]) {
      expect(css).not.toMatch(new RegExp(`@media[^{]*max-width[^{]*\\{\\s*(?:\\.speech-bar-btn)?${sel.replace(".", "\\.")}`));
    }
  });

  it("a narrow tile on a wide viewport still fits the row and keeps the eye in flow", () => {
    renderBar();
    const SEPARATOR = 1;
    const VIEWPORT = 1920;
    const widthOf = (el: Element): number => {
      const declared = px(el, "width", VIEWPORT);
      if (declared !== null) return declared;
      const kids = Array.from(el.children).filter(
        (c) => cascaded(c, "display", VIEWPORT) !== "none" && cascaded(c, "position", VIEWPORT) !== "absolute",
      );
      return kids.reduce((n, c) => n + widthOf(c), 0) + (px(el, "gap", VIEWPORT) ?? 0) * (kids.length - 1);
    };
    // 424 full, 380 / 320 compact, 300 loses the answer steps; the 1920px
    // viewport alone would have kept the full 44px row in every case.
    for (const tile of [424, 409, 380, 350, 320, 300]) {
      containerOverride = tile;
      const items = Array.from(row().children).filter(
        (c) => cascaded(c, "display", VIEWPORT) !== "none" && cascaded(c, "position", VIEWPORT) !== "absolute",
      );
      const padding = styleOf(row(), "padding", VIEWPORT).split(/\s+/).map(Number.parseFloat);
      const content =
        items.reduce((n, c) => n + (c.classList.contains("speech-bar-sep") ? SEPARATOR : widthOf(c)), 0) +
        px(row(), "gap", VIEWPORT)! * (items.length - 1) +
        (padding.length === 1 ? padding[0] * 2 : padding[1] * 2);
      expect(content, `row content in a ${tile}px tile`).toBeLessThanOrEqual(tile);
      expect(items).toContain(byId("speech-bar-eye").parentElement);
    }
    // And the viewport no longer matters: the same tile, any screen, same row.
    containerOverride = 320;
    expect(px(byId("speech-bar-playpause"), "width", 1920)).toBe(40);
    expect(styleOf(byId("speech-bar-previous"), "display", 1920)).toBe("none");
    expect(styleOf(byId("speech-bar-queue"), "position", 1920)).toBe("absolute");
    containerOverride = 1000;
    expect(px(byId("speech-bar-playpause"), "width", 360)).toBe(44);
  });
});
