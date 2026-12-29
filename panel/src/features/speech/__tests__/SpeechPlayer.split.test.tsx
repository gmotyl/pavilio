/**
 * A run keeps the split it started with. The cell, once its session is placed,
 * shows the answer in the split of its own language, so what the cell says of
 * the run has to be said in that one.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  emitUtterance,
  endCurrentUnit,
  pageCacheMock,
  resetSpeechHarness,
  settle,
  synthMock,
  useWebSocketMock,
} from "./speech.harness";

vi.mock("../synth", () => synthMock());
vi.mock("../pageCache", () => pageCacheMock());
vi.mock("../../realtime/useWebSocket", () => useWebSocketMock());
vi.mock("../useMediaSessionTransport", () => ({ useMediaSessionTransport: () => {} }));
vi.mock("../../terminal/useMobileReconnect", () => ({ useMobileReconnect: () => {} }));
vi.mock("../../terminal/terminalInstances", async () =>
  (await import("../../terminal/__tests__/answerPane.mocks")).terminalViewInstancesMock(),
);

import { StubResizeObserver } from "../../../test-utils";
import { __resetAnswerWaitingForTests } from "../../terminal/answerWaiting";
import { forgetAnswerPane, setAnswerPaneOpen } from "../../terminal/answerPaneState";
import { TerminalView } from "../../terminal/TerminalView";
import { prepare } from "../prepare";
import { usePanelSpeech } from "../SpeechHostProvider";
import type { VoiceLanguage } from "../voiceLanguage";
import { storeAnswerWaiting } from "./answerWaitingPort";
import { PlayerHost } from "./playerHost.harness";

/** Its first block is one unit in English and two in Polish, over the ceiling there. */
const ID = "0a1b2c3d-0000-4000-8000-000000000000";
const ids = (n: number) => `Ids: ${Array(n).fill(ID).join(" ")}.`;
const TEXT = `${ids(36)}\n\nTwo.\n\nThree.\n\nFour.`;

function Cell() {
  return <TerminalView sessionId="cell-a" speech={usePanelSpeech()} />;
}

const tree = (language: VoiceLanguage | undefined) => (
  <MemoryRouter>
    <PlayerHost answerWaiting={storeAnswerWaiting} languageFor={() => language}>
      <Cell />
    </PlayerHost>
  </MemoryRouter>
);

const blocks = () => [...document.querySelectorAll(".prose > p")];
/** The start of the block the pinned ▶ stands at: jsdom has no layout, so `beforeEach` gives each block a top. */
const marked = () => {
  const top = Number.parseFloat(screen.getByTestId("play-from-here-pinned").style.top);
  return blocks()[Math.floor(top / BLOCK_TOP)].textContent!.slice(0, 5);
};
const BLOCK_TOP = 100;
const eye = () => screen.getByTestId("speech-bar-eye-cell-a").getAttribute("aria-label");
const press = (el: HTMLElement) => settle(() => void fireEvent.click(el));

beforeEach(() => {
  resetSpeechHarness();
  __resetAnswerWaitingForTests();
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, Math.max(0, blocks().indexOf(this)) * BLOCK_TOP, 300, 20);
  });
});
afterEach(() => {
  forgetAnswerPane("cell-a");
  vi.unstubAllGlobals();
});

it("the pane marks the spoken block, and the eye its place, when the session is placed during the run", async () => {
  expect([prepare(TEXT, { language: "en" }), prepare(TEXT, { language: "pl" })].map(({ units }) => units.length)).toEqual([4, 5]);
  const view = render(tree(undefined));
  setAnswerPaneOpen("cell-a", true, { byUser: true });
  await emitUtterance("cell-a", "a-1", TEXT);
  await press(screen.getByTestId("speech-bar-play-cell-a"));
  expect([marked(), eye()]).toEqual(["Ids: ", "Answer, unit 1 of 4"]);

  await settle(() => view.rerender(tree("pl")));
  expect([marked(), eye()]).toEqual(["Ids: ", "Answer, unit 1 of 5"]);
  await endCurrentUnit();
  expect([marked(), eye()]).toEqual(["Two.", "Answer, unit 3 of 5"]);
  const player = screen.getByRole("group", { name: "Speech player" });
  await press(within(player).getByRole("button", { name: "Next sentence" }));
  expect([marked(), eye()]).toEqual(["Three", "Answer, unit 4 of 5"]);
});

it("the pane marks nothing, and the eye names no unit, in a block the two splits cut elsewhere", async () => {
  const text = `${ids(80)}\n\nTwo.`;
  const [en, pl] = (["en", "pl"] as const).map((language) => prepare(text, { language }).units);
  expect(en.filter(({ block }) => block === 0).length).toBeGreaterThan(1);
  const view = render(tree(undefined));
  setAnswerPaneOpen("cell-a", true, { byUser: true });
  await emitUtterance("cell-a", "a-1", text);
  await press(screen.getByTestId("speech-bar-play-cell-a"));
  await endCurrentUnit();
  expect([marked(), eye()]).toEqual(["Ids: ", `Answer, unit 2 of ${en.length}`]);

  await settle(() => view.rerender(tree("pl")));
  expect(screen.queryByTestId("play-from-here-pinned")).toBeNull();
  expect(eye()).toBe(`Answer, ${pl.length} units`);
  for (let left = en.length - 2; left > 0; left--) await endCurrentUnit();
  expect([marked(), eye()]).toEqual(["Two.", `Answer, unit ${pl.length} of ${pl.length}`]);
});
