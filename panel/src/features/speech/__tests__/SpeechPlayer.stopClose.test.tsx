/**
 * Stop and Close on the player, end to end: the real host and terminal stores
 * under the real cells, with only the audio, the socket and the terminals stubbed.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useContext, useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  emitUtterance,
  endRun,
  pageCache,
  pageCacheMock,
  resetSpeechHarness,
  response,
  selectSynth,
  settle,
  synthMock,
  tieredSynth,
  useWebSocketMock,
} from "./speech.harness";

vi.mock("../synth", () => synthMock());
vi.mock("../pageCache", () => pageCacheMock());
vi.mock("../../realtime/useWebSocket", () => useWebSocketMock());
vi.mock("../useMediaSessionTransport", () => ({ useMediaSessionTransport: () => {} }));
vi.mock("../../shell/vscode", () => ({ openInVSCode: vi.fn() }));
vi.mock("../../terminal/useMobileReconnect", () => ({ useMobileReconnect: () => {} }));
vi.mock("../../terminal/terminalInstances", async () =>
  (await import("../../terminal/__tests__/answerPane.mocks")).terminalViewInstancesMock(),
);
vi.mock("../../terminal/sessionStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../terminal/sessionStore")>()),
  getSessions: () => [
    { id: "cell-a", project: "acme", name: "Player design" },
    { id: "cell-b", project: "acme", name: "Release status" },
  ],
}));

import { StubResizeObserver } from "../../../test-utils";
import MarkdownRenderer from "../../markdown/MarkdownRenderer";
import ViewerActions from "../../projects/ViewerActions";
import { __resetAnswerWaitingForTests, dispatch } from "../../terminal/answerWaiting";
import { forgetAnswerPane, setAnswerPaneOpen } from "../../terminal/answerPaneState";
import { TerminalSpeechHost } from "../../terminal/TerminalSpeechHost";
import { TerminalView } from "../../terminal/TerminalView";
import { PagePlayFromHere } from "../PagePlayFromHere";
import { PageStage } from "../PageStage";
import { PlayerContext } from "../playerParts";
import type { PlayerSourcePort } from "../playerSource";
import { usePageSpeech, usePanelSpeech } from "../SpeechHostProvider";
import type { GridSpeech } from "../types";
import type { PageSpeech, SpeechHost } from "../useSpeechHost";
import { unplayedSinceLastPlayed } from "../unreadAnswers";

const CELLS = ["cell-a", "cell-b"];
const PAGE = "doc:acme/notes/page.md";
const STOP = "Stop — done with this answer";
const PAGE_STOP = "Stop — done with this page";
const CLOSE = "Close — stop and clear the queue";

let speech: GridSpeech;

function Cells() {
  speech = usePanelSpeech();
  return CELLS.map((id) => (
    <div key={id} data-testid={`grid-${id}`}>
      <TerminalView sessionId={id} speech={speech} focused={id === "cell-a"} />
    </div>
  ));
}

let pages: PageSpeech;
let port: PlayerSourcePort;
let showPage: (shown: boolean) => void = () => {};

/** The page's viewer; `showPage(false)` takes it away, as leaving the page does. */
function Page() {
  const [shown, setShown] = useState(true);
  showPage = setShown;
  pages = usePageSpeech();
  port = useContext(PlayerContext)!.port;
  if (!shown) return null;
  return (
    <PageStage>
      <ViewerActions
        absolutePath="/x/page.md"
        relativePath="projects/acme/notes/page.md"
        content="A page."
        speech={{ key: PAGE, text: "A page." }}
      />
      <PagePlayFromHere docKey={PAGE} text="A page.">
        <MarkdownRenderer content="A page." />
      </PagePlayFromHere>
    </PageStage>
  );
}

/** Both cells on autoplay. */
async function mount() {
  render(
    <MemoryRouter initialEntries={["/project/acme"]}>
      <TerminalSpeechHost>
        <Cells />
        <Page />
      </TerminalSpeechHost>
    </MemoryRouter>,
  );
  for (const id of CELLS) {
    setAnswerPaneOpen(id, true, { byUser: true });
    await settle(() => speech.cycleSpeechMode(id));
    await settle(() => speech.cycleSpeechMode(id));
  }
}

const answer = (cell: string, id: string, at: number) => emitUtterance(cell, id, response(1, id), at);
const player = () => screen.queryByRole("group", { name: "Speech player" });
const control = (name: string) => within(player()!).getByRole("button", { name });
const grid = (id: string) => screen.getByTestId(`grid-${id}`);
const owed = (id: string) => unplayedSinceLastPlayed(speech.queueFor(id), speech.heardFor(id));
/** The host behind the grid's view of it: who has the voice, and who is on autoplay. */
const host = () => speech as SpeechHost;
const pageButton = () => screen.getByTestId("file-viewer-play");
/** Whether the key is open for the host: a page's, while the provider holds it. */
const open = (key: string) => (speech as GridSpeech & { isSessionOpen: (key: string) => boolean }).isSessionOpen(key);
const ahead = ({ tier }: { tier?: string }) => tier === "warm" || tier === "preload";
/** The signal of every synthesis the host asked for the page: its warm and its preloads. */
const pageSyntheses = () =>
  pageCache.pageAudio.mock.calls
    .filter(([key, , options]) => key === PAGE && ahead(options ?? {}))
    .map(([, , options]) => options?.signal);
/** As a person at the keyboard: the control has the focus when it is pressed. */
const press = (el: HTMLElement) =>
  settle(() => {
    el.focus();
    fireEvent.click(el);
  });

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  resetSpeechHarness();
  __resetAnswerWaitingForTests();
});
afterEach(() => {
  CELLS.forEach(forgetAnswerPane);
  vi.unstubAllGlobals();
});

it("the player ends with Stop and Close after a separator", async () => {
  await mount();
  await answer("cell-a", "a-1", 1);
  const separator = within(player()!).getByRole("separator");
  const after = within(player()!)
    .getAllByRole("button")
    .filter((el) => separator.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
  expect(after).toEqual([control(STOP), control(CLOSE)]);
});

it("Stop and Close are named for what they do", async () => {
  await mount();
  await answer("cell-a", "a-1", 1);
  for (const name of [STOP, CLOSE]) expect(control(name)).toHaveAttribute("title", name);
});

it("Stop moves the player to the next queued source", async () => {
  await mount();
  await answer("cell-a", "a-1", 1);
  await answer("cell-b", "b-1", 2);
  expect(grid("cell-a").contains(player())).toBe(true);
  await press(control(STOP));
  expect(owed("cell-a")).toBe(0);
  expect(speech.stateFor("cell-b")).toBe("speaking");
  expect(grid("cell-b").contains(player())).toBe(true);
  expect(player()).toHaveAttribute("data-speech-player", "cell-b");
  // The keyboard stays on Stop, so the next answer is one press away.
  expect(control(STOP)).toHaveFocus();
  await press(control(STOP));
  expect(player()).toBeNull();

  // The voice has ended: a later player leaves the keyboard where it is.
  await answer("cell-a", "a-2", 3);
  expect(grid("cell-a").contains(player())).toBe(true);
  expect(player()!.contains(document.activeElement)).toBe(false);
});

it("Stop with nothing queued removes the player", async () => {
  await mount();
  await answer("cell-a", "a-1", 1);
  await press(control(STOP));
  expect(player()).toBeNull();
  expect(speech.stateFor("cell-a")).toBe("heard");
  expect(owed("cell-a")).toBe(0);
});

it("Close removes the player and leaves the answers waiting", async () => {
  await mount();
  await answer("cell-a", "a-1", 1);
  await answer("cell-a", "a-2", 2);
  await answer("cell-b", "b-1", 3);
  await press(control(CLOSE));
  expect(player()).toBeNull();
  expect(CELLS.map(owed)).toEqual([2, 1]);
});

it("Stop on a page ends its run", async () => {
  await mount();
  await settle(() => void fireEvent.click(pageButton()));
  expect(player()).toHaveAttribute("data-speech-player", PAGE);
  await press(control(PAGE_STOP));
  expect(player()).toBeNull();
});

it.each([
  ["Stop on a speaking page aborts the page's syntheses", PAGE_STOP],
  ["Close on a speaking page aborts the page's syntheses", CLOSE],
])("%s", async (_name, button) => {
  await mount();
  await settle(() => void fireEvent.click(pageButton()));
  expect(pageSyntheses().length).toBeGreaterThan(0);
  expect(pageSyntheses().some((signal) => signal?.aborted)).toBe(false);
  expect(open(PAGE)).toBe(true);

  await press(control(button));

  expect(player()).toBeNull();
  expect(pageSyntheses().every((signal) => signal?.aborted === true)).toBe(true);
  expect(open(PAGE)).toBe(false);
});

it("a page goes on speaking after its viewer is gone", async () => {
  await mount();
  await settle(() => void fireEvent.click(pageButton()));
  expect(host().speakingSessionId).toBe(PAGE);

  await settle(() => showPage(false));

  expect(host().speakingSessionId).toBe(PAGE);
  expect(player()).toHaveAttribute("data-speech-player", PAGE);
  expect(pageSyntheses().some((signal) => signal?.aborted)).toBe(false);
  expect(open(PAGE)).toBe(true);

  // Back on the page: its toolbar finds the run and offers its Stop.
  await settle(() => showPage(true));
  expect(pageButton()).toHaveAccessibleName("Stop");
});

it("the page toolbar's Stop ends the page's run and leaves the autoplay queue", async () => {
  await mount();
  await answer("cell-a", "a-1", 1);
  await answer("cell-b", "b-1", 2);
  await settle(() => void fireEvent.click(pageButton()));
  expect(host().speakingSessionId).toBe(PAGE);
  const queued = { owed: CELLS.map(owed), autoplay: host().autoplaySessionIds };
  const ends = [vi.spyOn(speech, "onDone"), vi.spyOn(speech, "onClose")];

  await settle(() => void fireEvent.click(pageButton()));

  // Neither of the player's ends. Close would keep the queued answers from following. Stop would
  // mark the page heard, which nothing shows once the page is forgotten: the call itself is watched.
  for (const end of ends) expect(end).not.toHaveBeenCalled();
  expect(CELLS).toContain(host().speakingSessionId);
  expect(pageButton()).toHaveAccessibleName("Play");
  expect(pageSyntheses().every((signal) => signal?.aborted === true)).toBe(true);
  expect(open(PAGE)).toBe(false);
  expect({ owed: CELLS.map(owed), autoplay: host().autoplaySessionIds }).toEqual(queued);
});

it("a page started with nothing to say does not stay open", async () => {
  await mount();

  await settle(() => pages.speakDocument({ key: PAGE, text: "```\ncode only\n```" }));

  expect(host().speakingSessionId).toBeNull();
  expect(open(PAGE)).toBe(false);
  expect(port.sourceFor(PAGE).exists).toBe(false);
});

it("Close on a cell's answer aborts nothing", async () => {
  selectSynth("tiered");
  await mount();
  await answer("cell-a", "a-1", 1);
  await answer("cell-a", "a-2", 2);
  const aborted = () => tieredSynth.calls.filter((call) => ahead(call) && call.signal?.aborted);
  expect(tieredSynth.calls.filter(ahead).length).toBeGreaterThan(0);
  const before = aborted();

  await press(control(CLOSE));

  expect(player()).toBeNull();
  expect(aborted()).toEqual(before);
});

it.each([STOP, CLOSE])("a session still at work shows the waiting state after %s", async (name) => {
  await mount();
  await answer("cell-a", "a-1", 1);
  await settle(() => dispatch("cell-a", { type: "beginWaiting", sentOn: "a-1" }));
  expect(screen.queryByTestId("answer-pane-waiting-cell-a")).toBeNull();
  await press(control(name));
  expect(screen.getByTestId("answer-pane-waiting-cell-a")).toBeInTheDocument();
});

it("the focus rests where the player stood once it is gone, and is not taken from anywhere else", async () => {
  await mount();
  await answer("cell-a", "a-1", 1);
  await press(control(CLOSE));
  expect(document.activeElement).toHaveAttribute("data-player-slot", "cell-a");

  // The next player does not take it, nor does one that ends while the user types.
  await settle(() => speech.onSpeak("cell-a"));
  expect(player()!.contains(document.activeElement)).toBe(false);
  const field = grid("cell-b").querySelector("textarea")!;
  field.focus();
  await endRun();
  expect(player()).toBeNull();
  expect(field).toHaveFocus();
});
