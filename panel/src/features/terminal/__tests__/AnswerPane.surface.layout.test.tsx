/**
 * The answer pane's surface — its grounds, its rows' shares of the column, the
 * composer's chips and status strip, the waiting wave and the boot legend —
 * measured in real Chromium inside a whole cell against the shipped utilities.
 * Relational like `AnswerPane.layout.test.tsx`: computed colours and boxes are
 * compared with each other, with design tokens resolved in place, or with the
 * constants the components export; nothing is found by CSS class.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cdp, userEvent } from "vitest/browser";
import { preferences } from "../../../preferences/declarations";
import {
  __resetPreferenceStoreForTests,
  clearPreference,
  writePreference,
} from "../../../preferences/store";
import { box, isVisible, renderAtWidth } from "../../../test/layoutHarness";
import type { GridSpeech } from "../../speech/types";
import { ANSWER_PANE_COMPOSER_CHROME } from "../AnswerPane";
import { __resetAnswerRetryForTests, armRetryOffer, beginRetryTicket, RETRY_OFFER_MS } from "../answerRetry";
import { __resetAnswerWaitingForTests, dispatch } from "../answerWaiting";
import { forgetAnswerPane, setAnswerPaneOpen } from "../answerPaneState";
import { AnswerWaiting, AnswerWaitingNext } from "../AnswerWaitingView";
import { BOTH_CALLOUTS_MIN_CELL, CALLOUT_INSET, CALLOUT_MAX_WIDTH } from "../BootLegend";
import { clearDraft } from "../composerDrafts";
import { __resetPtySubmitForTests } from "../ptySubmit";
import { TerminalView } from "../TerminalView";
import { answerSpeech, readySpeech } from "./answerPane.harness";

// What the cell's PTY write answers: a refused write is how the status strip
// is brought up.
const socket = vi.hoisted(() => ({ accepts: true }));

// Browser-mode mocks must keep every named export, so each spreads the original.
vi.mock("../terminalInstances", async (importOriginal) => {
  const pool = (await import("./answerPane.mocks")).terminalViewInstancesMock();
  return {
    ...(await importOriginal<typeof import("../terminalInstances")>()),
    ...pool,
    acquireTerminal: (sessionId: string) => {
      const instance = pool.acquireTerminal(sessionId);
      return { ...instance, send: (data: string) => socket.accepts && instance.send(data) };
    },
  };
});

vi.mock("../useMobileReconnect", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../useMobileReconnect")>()),
  useMobileReconnect: () => {},
}));

vi.mock("../sessionProject", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../sessionProject")>()),
  projectOfSession: () => PROJECT,
}));

vi.mock("../../speech/synth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../speech/synth")>()),
  ...(await import("./answerPane.mocks")).synthMock(),
}));

vi.mock("../../markdown/MermaidDiagram", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../markdown/MermaidDiagram")>()),
  ...(await import("./answerPane.mocks")).mermaidMock(),
}));

vi.mock("../imagePaste", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../imagePaste")>()),
  imageFromClipboardItems: () => new File(["x"], "shot.png", { type: "image/png" }),
  uploadPastedImage: async () => "/tmp/paste/shot.png",
}));

const KEY = "cell-a";
// One object, so the progress snapshot is stable across reads.
const PLAYING_FIRST = { unitIndex: 0, unitTime: 0, unitDuration: 4 };
const PROJECT = "alpha";

const SHORT = "# Deploy plan\n\nThe migration has to finish before traffic moves.\n";
const LONG = Array.from(
  { length: 40 },
  (_, i) => `Paragraph ${i + 1} of a long answer, written out to more than fill the pane's body.`,
).join("\n\n");

async function renderCell(
  speech: GridSpeech,
  { viewport = 1280, width = 800, height = 600 } = {},
) {
  cleanup();
  clearDraft(KEY);
  setAnswerPaneOpen(KEY, true, { byUser: true });
  const result = await renderAtWidth(
    <MemoryRouter>
      <div style={{ height }}>
        <TerminalView sessionId={KEY} speech={speech} focused speechBarVisible />
      </div>
    </MemoryRouter>,
    { viewport, container: width },
  );
  await frame();
  return result;
}

/** The pane measures its area in a layout effect and re-reads it on resize. */
async function frame() {
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
  });
}

const style = (el: Element) => getComputedStyle(el);
const pane = () => screen.getByTestId(`answer-pane-${KEY}`);
const body = () => screen.getByTestId(`answer-pane-body-${KEY}`);
const field = () => screen.getByTestId(`answer-pane-composer-${KEY}`) as HTMLTextAreaElement;
const send = () => screen.getByTestId(`answer-pane-send-${KEY}`);
const paneRow = (name: string) => pane().querySelector<HTMLElement>(`[data-pane-row="${name}"]`);
const chips = () => [
  screen.getByTestId(`answer-pane-skills-chip-${KEY}`),
  screen.getByTestId(`answer-pane-shortcut-0-${KEY}`),
  screen.getByTestId(`answer-pane-attachment-${KEY}-0`),
];

/** A colour token resolved in place, as the cascade under `within` resolves it. */
function token(name: string, within: Element = pane()): string {
  const probe = document.createElement("div");
  probe.style.backgroundColor = `var(${name})`;
  within.append(probe);
  const colour = style(probe).backgroundColor;
  probe.remove();
  return colour;
}

/** `rgb()`/`rgba()` channels of a computed colour. */
function channels(colour: string): [number, number, number, number] {
  const found = colour.match(/rgba?\(([^)]+)\)/);
  if (!found) throw new Error(`not an rgb colour: ${colour}`);
  const [r, g, b, a = 1] = found[1].split(",").map((part) => Number(part.trim()));
  return [r, g, b, a];
}

/** WCAG 2.x relative luminance of an opaque computed colour. */
function luminance(colour: string): number {
  const [r, g, b] = channels(colour);
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** A translucent colour laid over an opaque one, as the compositor lays it. */
function over(front: string, back: string): string {
  const [r, g, b, a] = channels(front);
  const [br, bg, bb] = channels(back);
  const mix = (f: number, k: number) => Math.round(f * a + k * (1 - a));
  return `rgb(${mix(r, br)}, ${mix(g, bg)}, ${mix(b, bb)})`;
}

async function withReducedMotion(run: () => Promise<void>) {
  // The Playwright provider's CDP session; its type is not augmented here.
  const session = cdp() as unknown as { send(method: string, params: object): Promise<unknown> };
  await session.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  try {
    await run();
  } finally {
    await session.send("Emulation.setEmulatedMedia", { features: [] });
  }
}

/** Puts a reply through the field, as Enter sends it. */
async function reply(text: string) {
  field().focus();
  await userEvent.type(field(), text);
  await userEvent.keyboard("{Enter}");
  await frame();
}

type PrefsGlobal = { __PAVILIO_PREFS__?: Record<string, unknown> };

beforeEach(() => {
  // The portable tier's document, as the server would inject it.
  (globalThis as PrefsGlobal).__PAVILIO_PREFS__ = {};
});

afterEach(() => {
  socket.accepts = true;
  forgetAnswerPane(KEY);
  __resetAnswerWaitingForTests();
  __resetAnswerRetryForTests();
  __resetPtySubmitForTests();
  clearPreference(preferences.answerComposerHeight, PROJECT);
  clearPreference(preferences.answerOpacityBottom);
  clearPreference(preferences.composerShortcuts);
  __resetPreferenceStoreForTests();
  delete (globalThis as PrefsGlobal).__PAVILIO_PREFS__;
});

describe("the answer pane's grounds (real browser)", () => {
  it("every row under the body paints the speech row's ground; the pane, faded, paints none", async () => {
    writePreference(preferences.answerOpacityBottom, 40);
    await renderCell(answerSpeech(SHORT).speech);
    const ground = token("--speech-surface");
    // The row the pane continues, painted with the same token.
    expect(style(screen.getByTestId(`speech-bar-${KEY}`)).backgroundColor).toBe(ground);
    // Transparent behind a faded body, so the fade shows the terminal.
    expect(channels(style(pane()).backgroundColor)[3]).toBe(0);
    await reply("hello");
    // The offer to press Return again, its row among the rest.
    act(() => armRetryOffer(KEY, beginRetryTicket(KEY)));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, RETRY_OFFER_MS + 100));
    });
    const rows = ["grip", "chips", "composer", "retry", "hint", "drag"].map(paneRow);
    for (const [i, row] of rows.entries()) {
      expect(row, `row ${i}`).not.toBeNull();
      expect(style(row!).backgroundColor).toBe(ground);
    }
    // The Retry Enter gutter is the row's padding, not the button's margin.
    const retry = screen.getByTestId(`answer-pane-retry-enter-${KEY}`);
    expect(style(retry).marginLeft).toBe("0px");
    expect(box(retry).left).toBeGreaterThan(box(paneRow("retry")!).left);
    // The body is still the positioned grid the scroll targets are summed in,
    // and nothing masks the last line of the answer.
    expect(style(body()).position).toBe("relative");
    expect(style(body()).display).toBe("grid");
    expect(style(body()).maskImage).toBe("none");
  });

  it("the pane's inline ground resolves to the speech row's token, solid and faded", async () => {
    await renderCell(answerSpeech(SHORT).speech);
    const ground = token("--speech-surface");
    // At 100 the pane and the body each paint the token's colour inline.
    expect(style(pane()).backgroundColor).toBe(ground);
    expect(style(body()).backgroundColor).toBe(ground);
    // Faded, the body's gradient runs from that colour to a share of it.
    act(() => writePreference(preferences.answerOpacityBottom, 40));
    const probe = document.createElement("div");
    probe.style.backgroundImage = `linear-gradient(to bottom, ${ground} 0%, color-mix(in srgb, ${ground} 40%, transparent) 100%)`;
    body().append(probe);
    const expected = style(probe).backgroundImage;
    probe.remove();
    expect(expected).toContain("linear-gradient");
    expect(style(body()).backgroundImage).toBe(expected);
  });

  it("the field's well is darker than the pane's ground and the xterm's", async () => {
    await renderCell(answerSpeech(SHORT).speech);
    const { THEME } = await vi.importActual<typeof import("../terminalInstances")>("../terminalInstances");
    const well = style(field()).backgroundColor;
    const xterm = document.createElement("div");
    xterm.style.backgroundColor = THEME.background as string;
    pane().append(xterm);
    const terminal = style(xterm).backgroundColor;
    xterm.remove();
    expect(luminance(well)).toBeLessThan(luminance(style(paneRow("hint")!).backgroundColor));
    expect(luminance(well)).toBeLessThan(luminance(terminal));
  });

  it("the key hint's skills fact wears the accent the send button wears", async () => {
    await renderCell(answerSpeech(SHORT).speech);
    const fact = screen.getByText("/ FOR SKILLS");
    expect(style(fact).color).toBe(style(send()).color);
    expect(style(fact).color).not.toBe(style(paneRow("hint")!).color);
  });
});

describe("the pane's column (real browser)", () => {
  it("stacks over the terminal's own positioned layers", async () => {
    await renderCell(answerSpeech(SHORT).speech);
    // xterm's composition view: an absolutely placed, z-indexed layer of the
    // terminal the pane is drawn over.
    const xterm = document.querySelector(`[data-holder="${KEY}"] .xterm`) as HTMLElement;
    const layer = document.createElement("div");
    layer.className = "composition-view active";
    const area = box(pane());
    Object.assign(layer.style, { top: "0", left: "0", width: `${area.width}px`, height: `${area.height}px` });
    xterm.append(layer);
    const p = box(pane());
    const hit = document.elementFromPoint(p.left + p.width / 2, p.top + p.height / 2);
    expect(style(layer).zIndex).not.toBe("auto");
    expect(pane().contains(hit)).toBe(true);
  });

  it("a long answer in a short cell squeezes the body, never the composer's rows", async () => {
    const ROWS = ["grip", "chips", "hint", "drag"];
    await renderCell(answerSpeech(SHORT).speech);
    const roomy = ROWS.map((name) => box(paneRow(name)!).height);
    // Taller than the field's own content, so only `flex-none` holds it.
    writePreference(preferences.answerComposerHeight, 140, PROJECT);
    await renderCell(answerSpeech(LONG).speech, { height: 360 });
    expect(body().scrollHeight).toBeGreaterThan(body().clientHeight);
    const composer = paneRow("composer")!;
    expect(box(composer).height).toBeCloseTo(Number.parseFloat(composer.style.height), 0);
    for (const [i, name] of ROWS.entries()) {
      expect(box(paneRow(name)!).height, name).toBeCloseTo(roomy[i], 0);
    }
  });

  it("the send button stays square in a narrow cell", async () => {
    await renderCell(answerSpeech(SHORT).speech, { width: 240 });
    const s = box(send());
    expect(s.width).toBeGreaterThan(0);
    expect(s.width).toBeCloseTo(s.height, 0);
  });

  it("the drag row holds its rail and takes none of the slack", async () => {
    await renderCell(answerSpeech(SHORT).speech);
    const drag = paneRow("drag")!;
    const grip = paneRow("grip")!;
    const rail = screen.getByTestId(`pane-resize-answer-pane-${KEY}`);
    const d = box(drag);
    // The same strip as the composer's grip, despite a short answer's slack.
    expect(d.height).toBeCloseTo(box(grip).height, 0);
    expect(d.height).toBeLessThan(box(send()).height);
    // Each rail is placed against its own row, not against the pane's edges.
    expect(box(rail).bottom).toBeCloseTo(d.bottom, 0);
    expect(box(screen.getByTestId("pane-resize-composer")).top).toBeCloseTo(box(grip).top, 0);
    // The gesture it advertises, on both handles.
    expect(style(drag).cursor).toBe(style(grip).cursor);
    expect(style(drag).cursor).toBe("ns-resize");
  });

  it("the chrome constant covers the rows it counts", async () => {
    await renderCell(answerSpeech(SHORT).speech);
    const chrome = ["grip", "chips", "hint", "drag"]
      .map((name) => box(paneRow(name)!).height)
      .reduce((sum, h) => sum + h, 0);
    expect(chrome).toBeGreaterThan(0);
    expect(ANSWER_PANE_COMPOSER_CHROME).toBeGreaterThanOrEqual(chrome);
  });

  it("the chip row sits outside the height the grip drags", async () => {
    await renderCell(answerSpeech(SHORT).speech);
    const before = box(paneRow("chips")!).height;
    const fieldBefore = box(field()).height;
    writePreference(preferences.answerComposerHeight, 140, PROJECT);
    await renderCell(answerSpeech(SHORT).speech);
    expect(box(field()).height).toBeGreaterThan(fieldBefore);
    expect(box(paneRow("chips")!).height).toBeCloseTo(before, 0);
  });

  it("the grip never squeezes the field below one line", async () => {
    for (const stored of [1, preferences.answerComposerHeight.default]) {
      writePreference(preferences.answerComposerHeight, stored, PROJECT);
      await renderCell(answerSpeech(SHORT).speech);
      const s = style(field());
      const content =
        field().clientHeight - Number.parseFloat(s.paddingTop) - Number.parseFloat(s.paddingBottom);
      expect(content, `stored ${stored}`).toBeGreaterThanOrEqual(Number.parseFloat(s.lineHeight) - 0.5);
    }
  });
});

describe("the composer's chips and strip (real browser)", () => {
  async function withChips(viewport: number) {
    await renderCell(answerSpeech(SHORT).speech, { viewport, width: Math.min(viewport, 800) });
    fireEvent.paste(field());
    await screen.findByTestId(`answer-pane-attachment-${KEY}-0`);
    return chips().map((chip) => box(chip).height);
  }

  it("on a phone every chip is a taller touch target than on a desktop", async () => {
    const desktop = await withChips(1280);
    const phone = await withChips(375);
    for (const [i, h] of phone.entries()) expect(h, `chip ${i}`).toBeGreaterThan(desktop[i]);
    // One target size on a phone, whatever each chip's own padding.
    expect(new Set(phone.map(Math.round)).size).toBe(1);
  });

  it("with no quick replies to stretch the line, a phone's chips are still touch targets", async () => {
    writePreference(preferences.composerShortcuts, []);
    const ids = [`answer-pane-skills-chip-${KEY}`, `answer-pane-attachment-${KEY}-0`];
    const heights = async (viewport: number) => {
      await renderCell(answerSpeech(SHORT).speech, { viewport, width: Math.min(viewport, 800) });
      fireEvent.paste(field());
      await screen.findByTestId(ids[1]);
      return ids.map((id) => box(screen.getByTestId(id)).height);
    };
    const desktop = await heights(1280);
    const phone = await heights(375);
    for (const [i, h] of phone.entries()) expect(h, ids[i]).toBeGreaterThan(desktop[i]);
  });

  it("a long quick-reply label is cut with an ellipsis rather than widening the row", async () => {
    writePreference(preferences.composerShortcuts, [{ label: "W".repeat(24), text: "yes" }]);
    await renderCell(answerSpeech(SHORT).speech);
    const chip = screen.getByTestId(`answer-pane-shortcut-0-${KEY}`);
    const label = chip.firstElementChild as HTMLElement;
    expect(label.scrollWidth).toBeGreaterThan(label.clientWidth);
    expect(style(label).textOverflow).toBe("ellipsis");
    expect(box(chip).width).toBeLessThan(box(paneRow("chips")!).width / 2);
  });

  it("the picker's key line is shown on a desktop and not on a phone", async () => {
    for (const [viewport, shown] of [
      [1280, true],
      [375, false],
    ] as const) {
      await renderCell(answerSpeech(SHORT).speech, { viewport, width: Math.min(viewport, 800) });
      field().focus();
      await userEvent.type(field(), "/");
      await screen.findByTestId("command-picker");
      expect(isVisible(screen.getByText(/↑↓ move/)), `${viewport}px`).toBe(shown);
    }
  });

  it("the send status reads at AA in both verdicts, on its own ground", async () => {
    await renderCell(answerSpeech(SHORT).speech);
    socket.accepts = false;
    await reply("did this go?");
    const status = screen.getByTestId(`answer-pane-send-failed-${KEY}`);
    expect(status.dataset.state).toBe("pending");
    const ground = style(status).backgroundColor;
    const pending = style(status).color;
    expect(contrast(pending, ground)).toBeGreaterThanOrEqual(4.5);
    // The refusal's ink, on the same element: the state is the attribute.
    status.dataset.state = "failed";
    const failed = style(status).color;
    expect(failed).not.toBe(pending);
    expect(failed).toBe(token("--red"));
    expect(contrast(failed, ground)).toBeGreaterThanOrEqual(4.5);
  });

  it("the Retry Enter control reads at AA on its own tinted ground", async () => {
    await renderCell(answerSpeech(SHORT).speech);
    act(() => armRetryOffer(KEY, beginRetryTicket(KEY)));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, RETRY_OFFER_MS + 100));
    });
    const retry = screen.getByTestId(`answer-pane-retry-enter-${KEY}`);
    const s = style(retry);
    // Its own ground under the tint: the pane behind it may be transparent.
    expect(s.backgroundColor).toBe(token("--speech-surface"));
    const tint = s.backgroundImage.match(/rgba?\([^)]+\)/)?.[0];
    expect(tint).toBeDefined();
    expect(s.color).toBe(token("--accent"));
    expect(contrast(s.color, over(tint!, s.backgroundColor))).toBeGreaterThanOrEqual(4.5);
  });
});

describe("the waiting wave (real browser)", () => {
  const crestsOf = (ornament: Element) => Array.from(ornament.firstElementChild!.children);

  it("paints in the scrubber's playing-segment colour", async () => {
    await renderCell(
      answerSpeech(SHORT, {
        stateFor: vi.fn(() => "speaking" as const),
        progressFor: vi.fn(() => PLAYING_FIRST),
      }).speech,
    );
    const segment = screen.getByTestId(`speech-bar-segment-${KEY}-0`);
    expect(segment.dataset.segment).toBe("playing");
    act(() => dispatch(KEY, { type: "beginWaiting", sentOn: "u-1" }));
    const crests = crestsOf(screen.getByTestId(`answer-pane-wave-${KEY}`));
    expect(crests.length).toBeGreaterThan(2);
    for (const crest of crests) expect(style(crest).backgroundColor).toBe(style(segment).backgroundColor);
  });

  /** Moving, or still with a shape that is a wave: tallest in the middle, symmetric. */
  function expectWave(ornament: Element, moving: boolean) {
    const crests = crestsOf(ornament);
    expect(crests.length).toBeGreaterThan(2);
    for (const crest of crests) {
      expect(style(crest).animationName === "none").toBe(!moving);
      expect(isVisible(crest)).toBe(true);
    }
    if (moving) return;
    const heights = crests.map((crest) => box(crest).height);
    expect(new Set(heights).size).toBeGreaterThan(1);
    expect(heights).toEqual([...heights].reverse());
    expect(Math.max(...heights)).toBe(heights[Math.floor(heights.length / 2)]);
  }

  it("the Next control's halo brightens on hover and on keyboard focus", async () => {
    await renderAtWidth(
      <div>
        <button type="button">before</button>
        <AnswerWaitingNext sessionId={KEY} onActivate={() => {}} />
      </div>,
      { viewport: 1280 },
    );
    const next = screen.getByTestId(`answer-pane-waiting-next-${KEY}`);
    const halo = () => style(screen.getByTestId(`answer-pane-wave-${KEY}`)).backgroundImage;
    const idle = halo();

    await userEvent.hover(next);
    const hovered = halo();
    expect(hovered).toContain("radial-gradient");
    expect(hovered).not.toBe(idle);
    await userEvent.unhover(next);
    expect(halo()).toBe(idle);

    screen.getByText("before").focus();
    await userEvent.tab();
    expect(document.activeElement).toBe(next);
    expect(next.matches(":focus-visible")).toBe(true);
    expect(halo()).toBe(hovered);
  });

  it("moves in the body and on the Next answer control", async () => {
    await renderCell(answerSpeech(SHORT).speech);
    act(() => dispatch(KEY, { type: "beginWaiting", sentOn: "u-1" }));
    expectWave(screen.getByTestId(`answer-pane-wave-${KEY}`), true);
    cleanup();
    render(<AnswerWaitingNext sessionId={KEY} onActivate={() => {}} />);
    expectWave(screen.getByTestId(`answer-pane-wave-${KEY}`), true);
  });

  it("stops under reduced motion and keeps its shape, in the body and on the control", async () => {
    await withReducedMotion(async () => {
      await renderCell(answerSpeech(SHORT).speech);
      act(() => dispatch(KEY, { type: "beginWaiting", sentOn: "u-1" }));
      expectWave(screen.getByTestId(`answer-pane-wave-${KEY}`), false);
      cleanup();
      render(<AnswerWaitingNext sessionId={KEY} onActivate={() => {}} />);
      expectWave(screen.getByTestId(`answer-pane-wave-${KEY}`), false);
    });
  });

  it("names the state and its backlog in text that is laid out", async () => {
    await renderAtWidth(<AnswerWaiting sessionId={KEY} notPlayed={2} />, { viewport: 1280 });
    expect(isVisible(screen.getByText(/waiting for agent/i))).toBe(true);
    expect(isVisible(screen.getByTestId(`answer-pane-waiting-count-${KEY}`))).toBe(true);
  });
});

describe("the boot legend (real browser)", () => {
  const callout = (key: "transport" | "eye") => screen.getByTestId(`boot-legend-callout-${KEY}-${key}`);

  it.each([BOTH_CALLOUTS_MIN_CELL, 720, 1200])(
    "a %ipx cell parks both callouts on their insets, clear of each other",
    async (width) => {
      await renderCell(readySpeech(), { width });
      const l = box(screen.getByTestId(`boot-legend-${KEY}`));
      const t = box(callout("transport"));
      const e = box(callout("eye"));
      expect(t.left - l.left).toBeCloseTo(CALLOUT_INSET, 0);
      expect(l.right - e.right).toBeCloseTo(CALLOUT_INSET, 0);
      expect(t.width).toBeLessThanOrEqual(CALLOUT_MAX_WIDTH + 0.5);
      expect(e.width).toBeLessThanOrEqual(CALLOUT_MAX_WIDTH + 0.5);
      // The utility's cap is the constant the threshold is built from.
      expect(style(callout("transport")).maxWidth).toBe(`${CALLOUT_MAX_WIDTH}px`);
      expect(style(callout("eye")).maxWidth).toBe(`${CALLOUT_MAX_WIDTH}px`);
      // At the narrowest cell that carries both, the gutter the constant
      // reserves is what is left between them.
      const gutter = BOTH_CALLOUTS_MIN_CELL - 2 * CALLOUT_INSET - 2 * CALLOUT_MAX_WIDTH;
      expect(e.left - t.right).toBeGreaterThanOrEqual(gutter - 0.5);
    },
  );

  it("the callouts arrive animated, and stand still under reduced motion", async () => {
    await renderCell(readySpeech());
    for (const key of ["transport", "eye"] as const) {
      expect(style(callout(key)).animationName).not.toBe("none");
    }
    await withReducedMotion(async () => {
      await renderCell(readySpeech());
      const legend = screen.getByTestId(`boot-legend-${KEY}`);
      for (const node of [legend, ...Array.from(legend.querySelectorAll("*"))]) {
        expect(style(node).animationName).toBe("none");
      }
    });
  });
});
