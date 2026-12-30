/**
 * The rail form of the speech player in a cell's and a page's Speech row, measured in real
 * Chromium against the shipped stylesheet: option A of
 * `projects/pavilio/mockups/2026-12-30-docked-speech-player-options.html`.
 */
import { act, cleanup, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { box, isVisible, overflowsX, renderAtWidth } from "../../../test/layoutHarness";
import { SpeechControlBar } from "../../terminal/SpeechControlBar";
import { ROW_PLAYER_MIN_WIDTH } from "../CellPlayer";
import { DocumentSpeechBar } from "../DocumentSpeechBar";
import { PlayerDock } from "../PlayerDock";
import { PlayerSlot } from "../PlayerSlot";
import { RAIL_VOICE_MIN_WIDTH } from "../RailVoiceSelect";
import type { SpeechHost } from "../speechHostTypes";
import { voiceForProject } from "../voices";
import { PlayerHost, setRun } from "./playerHost.harness";
import { makeSpeech } from "./speech.harness";

// Browser-mode mocks must keep every named export, so each spreads the original.
const cache = vi.hoisted(() => new Map<string, "warming" | "ready">());
vi.mock("../synth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../synth")>()),
  speechCacheState: (text: string) => cache.get(text) ?? "cold",
  subscribeSpeechCache: () => () => {},
}));
vi.mock("../useSpeechHost", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../useSpeechHost")>()),
  ...(await import("./playerHost.stub")).stubHostModule(),
}));
vi.mock("../useMediaSessionTransport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../useMediaSessionTransport")>()),
  useMediaSessionTransport: () => {},
}));

const CELL = "cell-a";
const PAGE = "doc:acme/notes/page.md";
const UNITS = ["One.", "Two.", "Three.", "Four.", ...Array.from({ length: 19 }, (_, i) => `Later ${i}.`)].map((text) => ({ text, chars: 5, source: text }));
const at = (unitIndex: number) => ({ unitIndex, unitTime: 0, unitDuration: 2 });
const PROGRESS = { unitIndex: 1, unitTime: 0, unitDuration: 2 };
// The mockup's `--live`, `--blocked` and the disc's dark glyph.
const GREEN = "rgb(158, 206, 106)";
const RED = "rgb(248, 113, 113)";
const DARK = "rgb(20, 24, 14)";
const CLEAR = "rgba(0, 0, 0, 0)";

/** Each Speech row with its player on it; the cell's slot keeps the floating form away. */
const ROWS: Record<string, { key: string; row: ReactNode }> = {
  cell: {
    key: CELL,
    row: (
      <div data-terminal-area="" className="relative">
        <SpeechControlBar sessionId={CELL} speech={makeSpeech({ stateFor: () => "heard", hasSectionFor: () => true })} answerOpen={false} onToggleAnswer={() => {}} send={() => true} player="row" />
        <PlayerSlot sourceKey={CELL} />
      </div>
    ),
  },
  page: { key: PAGE, row: <DocumentSpeechBar docKey={PAGE} /> },
};

const speak = (key: string, over: Partial<SpeechHost> = {}) =>
  setRun({ speakingSessionId: key, unitsFor: () => UNITS, progressFor: () => PROGRESS, ...over });

/** Renders `ui` under the host in a box `width` px wide, a run of `key` speaking. */
async function renderSpeaking(ui: ReactNode, key: string, over: Partial<SpeechHost> = {}, width = 1000) {
  cleanup();
  await renderAtWidth(
    <MemoryRouter>
      <PlayerHost sessionOf={() => ({ name: "Terminal a", project: "acme" })} voiceFor={() => voiceForProject("acme")}>
        <div style={{ width }}>{ui}</div>
      </PlayerHost>
    </MemoryRouter>,
    { viewport: 1280 },
  );
  speak(key, over);
}
const inRow = (name: string, over: Partial<SpeechHost> = {}, width?: number) =>
  renderSpeaking(ROWS[name].row, ROWS[name].key, over, width);

const player = () => screen.getByRole("group", { name: "Speech player" });
const control = (name: string | RegExp) => within(player()).getByRole("button", { name });
const style = (el: Element) => getComputedStyle(el);
const size = (el: Element) => [box(el).width, box(el).height];
const voice = () => player().querySelector<HTMLSelectElement>('select[data-testid^="speech-player-voice-"]')!;
/** The colour a token of the stylesheet resolves to. */
function ink(token: string): string {
  const probe = document.body.appendChild(document.createElement("i"));
  probe.style.color = `var(${token})`;
  const { color } = style(probe);
  probe.remove();
  return color;
}

beforeEach(() => cache.clear());
afterEach(() => setRun({}));

it("the rail has no box and no separator", async () => {
  for (const name of Object.keys(ROWS)) {
    await inRow(name);
    const row = player().closest('[data-testid*="speech-bar-"]')!;
    expect(row, name).not.toBeNull();
    const own = style(player());
    expect([own.borderTopWidth, own.borderRightWidth, own.borderBottomWidth, own.borderLeftWidth], name).toEqual(Array(4).fill("0px"));
    expect([own.backgroundColor, own.boxShadow], name).toEqual([CLEAR, "none"]);
    expect(within(player()).queryByRole("separator")).toBeNull();
    // Inside the row, which keeps its height.
    expect(box(row).height).toBe(57);
    expect(box(player()).top).toBeGreaterThanOrEqual(box(row).top);
    expect(box(player()).bottom).toBeLessThanOrEqual(box(row).bottom);
  }
});

it("the rail's controls come in the mockup's order", async () => {
  for (const name of Object.keys(ROWS)) {
    await inRow(name);
    const controls = ["Previous sentence", "Pause", "Next sentence", /speed/, /^Stop/, /^Close/].map(control);
    expect(within(player()).getAllByRole("button"), name).toEqual(controls);
    const [previous, disc, next, rate, stop, close] = controls;
    controls.slice(1).forEach((b, i) => expect(box(b).left, b.title).toBeGreaterThanOrEqual(box(controls[i]).right));
    for (const button of [previous, next, stop, close]) expect(size(button), button.title).toEqual([40, 40]);
    // The disc's 2px margins within the rail's 2px gaps.
    expect(box(disc).left - box(previous).right).toBeCloseTo(4, 1);
    expect(box(next).left - box(disc).right).toBeCloseTo(4, 1);
    expect(box(close).left - box(stop).right).toBeCloseTo(2, 1);
    // A 16px spacer sets the ends apart, between the rail's gaps.
    const gap = rate.nextElementSibling!;
    expect(gap.nextElementSibling).toBe(stop);
    expect(box(gap).width).toBe(16);
    expect(box(stop).left - box(rate).right).toBeCloseTo(20, 1);
  }
});

it("play/pause is a solid green disc, pause while speaking and a triangle while paused", async () => {
  for (const name of Object.keys(ROWS)) {
    await inRow(name);
    for (const [label, glyph] of [["Pause", "lucide-pause"], ["Play", "lucide-play"]]) {
      if (label === "Play") speak(ROWS[name].key, { speakingSessionId: null, pausedSessionId: ROWS[name].key });
      const disc = control(label);
      expect(size(disc), `${name} ${label}`).toEqual([36, 36]);
      expect(style(disc).borderRadius).toBe("50%");
      expect([style(disc).backgroundColor, style(disc).color]).toEqual([GREEN, DARK]);
      const icon = disc.querySelector("svg")!;
      expect(icon).toHaveClass(glyph);
      expect(style(icon).fill).toBe(DARK);
      // The row's one filled control.
      for (const other of within(player()).getAllByRole("button")) {
        if (other !== disc) expect(style(other).backgroundColor, other.title).toBe(CLEAR);
      }
    }
  }
});

it("a stalled run turns the disc and the next step red", async () => {
  for (const name of Object.keys(ROWS)) {
    cache.set("Three.", "warming");
    await inRow(name, { stateFor: () => "stalled" });
    expect(style(control("Pause")).backgroundColor, name).toBe(RED);
    expect(size(control("Pause"))).toEqual([36, 36]);
    const next = control("Next sentence");
    expect(next.title).toBe("Next sentence (still loading)");
    await vi.waitFor(() => expect(style(next).color, name).toBe(RED));
    expect(style(control("Previous sentence")).color).toBe(GREEN);
  }
});

it("the dock and the floating player wear the rail's disc", async () => {
  const forms = <div data-testid="dock"><PlayerDock /></div>;
  for (const place of ["player-window-slot", "dock"]) {
    const disc = (name: string) => within(screen.getByTestId(place)).getByRole("button", { name });
    await renderSpeaking(forms, "elsewhere");
    for (const [label, glyph] of [["Pause", "lucide-pause"], ["Play", "lucide-play"]]) {
      if (label === "Play") speak("elsewhere", { speakingSessionId: null, pausedSessionId: "elsewhere" });
      expect(size(disc(label)), `${place} ${label}`).toEqual([36, 36]);
      expect(style(disc(label)).borderRadius).toBe("50%");
      expect([style(disc(label)).backgroundColor, style(disc(label)).color]).toEqual([GREEN, DARK]);
      const icon = disc(label).querySelector("svg")!;
      expect(icon).toHaveClass(glyph);
      expect([box(icon).width, style(icon).fill]).toEqual([18, DARK]);
      // The voice is picked on the rail alone.
      expect(within(screen.getByTestId(place)).queryByRole("combobox"), place).toBeNull();
      // The steps beside it stand where a 40px button's would: the disc and its margins take 40px.
      const [previous, next] = ["Previous sentence", "Next sentence"].map(disc);
      expect(box(next).left - box(previous).right, place).toBeCloseTo(44, 1);
    }
    await renderSpeaking(forms, "elsewhere", { stateFor: () => "stalled" });
    expect([style(disc("Pause")).backgroundColor, style(disc("Pause")).color], place).toEqual([RED, "rgb(28, 13, 13)"]);
  }
});

it("the disc shows a focus ring from the keyboard, and a held Enter presses it once", async () => {
  const onPause = vi.fn();
  await inRow("cell", { onPause });
  act(() => control("Previous sentence").focus());
  await userEvent.keyboard("{Tab}");
  const disc = control("Pause");
  expect(disc).toHaveFocus();
  expect([style(disc).outlineStyle, style(disc).outlineWidth, style(disc).outlineOffset]).toEqual(["solid", "2px", "2px"]);
  // Nothing of the rail clips it.
  expect(style(player()).overflow).toBe("visible");
  await userEvent.keyboard("{Enter>5/}");
  expect(onPause).toHaveBeenCalledTimes(1);
});

it("a step of the playing sentence moves no other control", async () => {
  const boxes = () => within(player()).getAllByRole("button").map((button) => box(button).toJSON());
  const first = at(0);
  await inRow("cell", { progressFor: () => first });
  const before = boxes();
  for (const unit of [8, 9, 22]) {
    const playing = at(unit);
    speak(CELL, { progressFor: () => playing });
    expect(screen.getByRole("img", { name: `Sentence ${unit + 1} of 23` })).toHaveAttribute("data-testid", `speech-player-scrubber-${CELL}`);
    expect(boxes(), `at unit ${unit}`).toEqual(before);
  }
});

it("the voice select is bare, between the steps and the rate", async () => {
  for (const name of Object.keys(ROWS)) {
    await inRow(name);
    const row = player().closest('[data-testid*="speech-bar-"]')!;
    expect(isVisible(voice()), name).toBe(true);
    expect(within(player()).getByRole("combobox", { name: "Voice" })).toBe(voice());
    expect(box(voice()).left).toBeGreaterThanOrEqual(box(control("Next sentence")).right);
    expect(box(voice()).right).toBeLessThanOrEqual(box(control(/speed/)).left);
    const own = style(voice());
    expect([own.borderTopWidth, own.borderLeftWidth, own.backgroundColor, own.fontSize], name).toEqual(["0px", "0px", CLEAR, "12px"]);
    expect(own.color).toBe(ink("--text-secondary"));
    // The native popup's scrollbar and highlight follow it.
    expect(own.colorScheme).toBe("dark");
    // As wide whatever the voice's name: a pick moves no other control.
    expect(size(voice())).toEqual([128, 40]);
    expect(voice().scrollWidth).toBeLessThanOrEqual(128);
    // The row keeps its height, and the player its place in the middle of the free space.
    expect(box(row).height).toBe(57);
    const [before, after] = [player().previousElementSibling!, player().nextElementSibling!];
    expect(box(player()).left - box(before).right, name).toBeCloseTo(box(after).left - box(player()).right, 0);
  }
});

it("a tight row hides the voice select and clips nothing", async () => {
  for (const name of Object.keys(ROWS)) {
    for (const [width, shown] of [[ROW_PLAYER_MIN_WIDTH, false], [RAIL_VOICE_MIN_WIDTH - 1, false], [RAIL_VOICE_MIN_WIDTH, true]] as const) {
      const playing = at(22);
      await inRow(name, { progressFor: () => playing }, width);
      expect(isVisible(voice()), `${name} at ${width}px`).toBe(shown);
      const row = player().closest('[data-testid*="speech-bar-"]')!;
      expect(box(row).height).toBe(57);
      expect(overflowsX(row.firstElementChild!), `${name} at ${width}px`).toBe(false);
      for (const button of [...within(row as HTMLElement).getAllByRole("button"), ...(shown ? [voice()] : [])]) {
        expect(box(button).left, button.title).toBeGreaterThanOrEqual(box(row).left);
        expect(box(button).right, button.title).toBeLessThanOrEqual(box(row).right);
        const { left, top, width: across, height } = box(button);
        expect(button.contains(document.elementFromPoint(left + across / 2, top + height / 2)), button.title).toBe(true);
      }
    }
  }
});
