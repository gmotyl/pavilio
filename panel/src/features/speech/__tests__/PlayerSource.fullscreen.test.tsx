/** A press on the player's label, with the source in view or behind a terminal's fullscreen layer. */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { useFullscreenLayerActive } from "../../shell/Layout/fullscreenLayer";
import { dismissAttentionWhenReady } from "../../terminal/attentionArrival";
import { TerminalFullscreenLayer } from "../../terminal/TerminalFullscreenLayer";
import { useTerminalFullscreen } from "../../terminal/useTerminalFullscreen";
import { readTerminalFocus, TERMINAL_FOCUS_EVENT, writeTerminalFocus } from "../../terminal/useTerminalSessions";
import { PlayerSlot, PlayerSlotOnScreen } from "../PlayerSlot";
import { usePageSpeech } from "../SpeechHostProvider";
import { PlayerHost, setRun } from "./playerHost.harness";

vi.mock("../synth", async () => (await import("./speech.harness")).synthMock());
vi.mock("../useSpeechHost", async () => (await import("./playerHost.stub")).stubHostModule());
vi.mock("../useMediaSessionTransport", () => ({ useMediaSessionTransport: () => {} }));
vi.mock("../useSpeechKeys", () => ({ useSpeechKeys: () => {} }));

vi.mock("../../terminal/attentionArrival", async (original) => ({
  ...(await original<object>()),
  dismissAttentionWhenReady: vi.fn(() => () => {}),
}));

const PAGE = "doc:acme/notes/speech-row.md";
const URL = "/project/acme/notes?file=notes%2Fspeech-row.md#part";
const TERMINALS = "/project/acme/iterm";

let fullscreen: ReturnType<typeof useTerminalFullscreen>;
let layerActive = false;
let at = "";
let locationKey = "";
const pageGone = vi.fn();

function Page() {
  const pages = usePageSpeech();
  useEffect(() => {
    pages.speakDocument({ key: PAGE, text: "Hello." });
    return pageGone;
  }, [pages]);
  // On screen: a page's viewer offers its slot, as a cell does.
  return <PlayerSlot sourceKey={PAGE} />;
}

/** The two cells of the drawer, or of the terminals route, hidden behind a lifted one as the terminal grid hides them. */
function Cells() {
  fullscreen = useTerminalFullscreen();
  layerActive = useFullscreenLayerActive();
  const { pathname, search, hash, key } = useLocation();
  at = pathname + search + hash;
  locationKey = key;
  const { state } = fullscreen;
  const lifted = state.kind === "cell" ? state.sessionId : null;
  return (
    <TerminalFullscreenLayer open={state.kind === "terminal"} kind="terminal">
      {["a", "b"].map((id) => (
        <PlayerSlotOnScreen.Provider key={id} value={lifted === null || lifted === id}>
          <TerminalFullscreenLayer open={lifted === id} kind="cell">
            <div data-testid={id}>
              <PlayerSlot sourceKey={id} />
            </div>
          </TerminalFullscreenLayer>
        </PlayerSlotOnScreen.Provider>
      ))}
    </TerminalFullscreenLayer>
  );
}

function renderPanel(url = URL) {
  pageGone.mockClear();
  render(
    <MemoryRouter initialEntries={[url]}>
      <PlayerHost
        drawerVisible={url === URL}
        sessionOf={(id) => (id === "a" || id === "b" ? { name: id, project: "acme" } : undefined)}
      >
        <Routes>
          <Route path="/project/:name/:section" element={<Page />} />
        </Routes>
        <Cells />
      </PlayerHost>
    </MemoryRouter>,
  );
}

const pressLabel = () => fireEvent.click(screen.getByRole("button", { name: /^Go to/ }));

afterEach(() => setRun({}));

it("a page behind a fullscreen cell is uncovered, and stays mounted", async () => {
  renderPanel();
  setRun({ speakingSessionId: PAGE });
  act(() => fullscreen.toggleCell("a"));
  expect(layerActive).toBe(true);
  pressLabel();
  await waitFor(() => expect(layerActive).toBe(false));
  expect(at).toBe(URL);
  expect(pageGone).not.toHaveBeenCalled();
});

it("a drawer cell behind another's fullscreen layer is uncovered, over the same page", async () => {
  renderPanel();
  setRun({ speakingSessionId: "a" });
  act(() => fullscreen.toggleCell("b"));
  expect(within(screen.getByTestId("a")).queryByRole("group")).toBeNull();
  pressLabel();
  await waitFor(() => expect(layerActive).toBe(false));
  expect(within(screen.getByTestId("a")).getByRole("group")).toBeInTheDocument();
  expect(readTerminalFocus("acme")).toBe("a");
  expect(at).toBe(URL);
  expect(pageGone).not.toHaveBeenCalled();
});

it("a source in view is left as it is, its own layer included", () => {
  renderPanel();
  const before = locationKey;
  setRun({ speakingSessionId: PAGE });
  pressLabel();
  setRun({ speakingSessionId: "a" });
  pressLabel();
  act(() => fullscreen.toggleCell("a"));
  pressLabel();
  expect(fullscreen.state).toEqual({ kind: "cell", sessionId: "a" });
  act(() => fullscreen.toggleTerminal());
  pressLabel();
  expect(fullscreen.state).toEqual({ kind: "terminal" });
  expect(locationKey).toBe(before);
  expect(pageGone).not.toHaveBeenCalled();
});

it.each([
  ["in its own fullscreen layer", () => fullscreen.toggleCell("a"), { kind: "cell", sessionId: "a" }],
  ["in the terminal container's fullscreen layer", () => fullscreen.toggleTerminal(), { kind: "terminal" }],
  ["in the grid", () => {}, { kind: "closed" }],
])("on the terminals route, a source in view %s is focused without a navigation", async (_, open, state) => {
  vi.mocked(dismissAttentionWhenReady).mockClear();
  writeTerminalFocus("acme", "b");
  const focused: unknown[] = [];
  const onFocus = (e: Event) => focused.push((e as CustomEvent).detail);
  window.addEventListener(TERMINAL_FOCUS_EVENT, onFocus);
  onTestFinished(() => window.removeEventListener(TERMINAL_FOCUS_EVENT, onFocus));
  renderPanel(TERMINALS);
  setRun({ speakingSessionId: "a" });
  act(open);
  const before = locationKey;
  pressLabel();
  await waitFor(() => expect(focused).toEqual([{ project: "acme", sessionId: "a" }]));
  expect(readTerminalFocus("acme")).toBe("a");
  expect(vi.mocked(dismissAttentionWhenReady).mock.calls.map(([id]) => id)).toEqual(["a"]);
  expect(locationKey).toBe(before);
  expect(fullscreen.state).toEqual(state);
});

it("on the terminals route, a source behind another cell's layer is still uncovered", async () => {
  renderPanel(TERMINALS);
  setRun({ speakingSessionId: "a" });
  act(() => fullscreen.toggleCell("b"));
  pressLabel();
  await waitFor(() => expect(layerActive).toBe(false));
  expect(at).toBe(TERMINALS);
  expect(readTerminalFocus("acme")).toBe("a");
});
