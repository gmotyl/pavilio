/** A press on the player's label while a terminal's fullscreen layer covers the source. */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { useFullscreenLayerActive } from "../../shell/Layout/fullscreenLayer";
import { TerminalFullscreenLayer } from "../../terminal/TerminalFullscreenLayer";
import { useTerminalFullscreen } from "../../terminal/useTerminalFullscreen";
import { readTerminalFocus } from "../../terminal/useTerminalSessions";
import { PlayerSlot, PlayerSlotOnScreen } from "../PlayerSlot";
import { usePageSpeech } from "../SpeechHostProvider";
import { PlayerHost, setRun } from "./playerHost.harness";
import { synthMock } from "./speech.harness";

vi.mock("../synth", () => synthMock());
vi.mock("../useSpeechHost", async () => (await import("./playerHost.stub")).stubHostModule());
vi.mock("../useMediaSessionTransport", () => ({ useMediaSessionTransport: () => {} }));
vi.mock("../useSpeechKeys", () => ({ useSpeechKeys: () => {} }));

const PAGE = "doc:acme/notes/speech-row.md";
const URL = "/project/acme/notes?file=notes%2Fspeech-row.md#part";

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
  return null;
}

/** The drawer's two cells, hidden behind a lifted one as the terminal grid hides them. */
function Drawer() {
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

function renderPanel() {
  pageGone.mockClear();
  render(
    <MemoryRouter initialEntries={[URL]}>
      <PlayerHost
        drawerVisible
        sessionOf={(id) => (id === "a" || id === "b" ? { name: id, project: "acme" } : undefined)}
      >
        <Routes>
          <Route path="/project/:name/:section" element={<Page />} />
        </Routes>
        <Drawer />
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
