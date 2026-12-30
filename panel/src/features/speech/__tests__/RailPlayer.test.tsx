/** The rail form of the speech player: what it is made of and what its disc does. Its look is in `RailPlayer.layout.test.tsx`. */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { RowPlayer } from "../CellPlayer";
import type { SpeechHost } from "../speechHostTypes";
import { PlayerHost, setRun } from "./playerHost.harness";

vi.mock("../useSpeechHost", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../useSpeechHost")>()),
  ...(await import("./playerHost.stub")).stubHostModule(),
}));
vi.mock("../useMediaSessionTransport", () => ({ useMediaSessionTransport: () => {} }));

const UNITS = ["One.", "Two.", "Three."].map((text) => ({ text, chars: 4, source: text }));

function renderRail(key: string, run: Partial<SpeechHost> = {}) {
  render(
    <MemoryRouter>
      <PlayerHost sessionOf={() => ({ name: "Terminal a", project: "acme" })}>
        <div data-testid="row">
          <RowPlayer sourceKey={key} />
        </div>
      </PlayerHost>
    </MemoryRouter>,
  );
  setRun({ speakingSessionId: key, unitsFor: () => UNITS, ...run });
}

const rail = () => within(screen.getByTestId("row")).getByRole("group", { name: "Speech player" });
const names = () => within(rail()).getAllByRole("button").map((button) => button.getAttribute("aria-label"));

afterEach(() => setRun({}));

it.each([
  ["cell-a", "Stop — done with this answer"],
  ["doc:acme/notes/page.md", "Stop — done with this page"],
])("the rail's controls come in the mockup's order for %s", (key, stop) => {
  renderRail(key);
  expect(names()).toEqual([
    "Previous sentence",
    "Pause",
    "Next sentence",
    "Playback speed 1.0× — click to change",
    stop,
    "Close — stop and clear the queue",
  ]);
  expect(within(rail()).queryByRole("separator")).toBeNull();
  // Nor a sentence counter: the underline tells the position.
  expect(rail().querySelector('[data-testid^="speech-player-counter-"]')).toBeNull();
  // The underline is the row's, not the rail's.
  expect(rail()).not.toContainElement(screen.getByTestId(`speech-player-scrubber-${key}`));
});

it("the disc pauses a speaking run and resumes a paused one", () => {
  const [onPause, onResume] = [vi.fn(), vi.fn()];
  renderRail("cell-a", { onPause, onResume });
  const pause = within(rail()).getByRole("button", { name: "Pause" });
  fireEvent.click(pause);
  expect(onPause).toHaveBeenCalledWith("cell-a");
  // A held Enter is not a second press.
  expect(fireEvent.keyDown(pause, { key: "Enter", repeat: true })).toBe(false);

  setRun({ pausedSessionId: "cell-a", unitsFor: () => UNITS, onPause, onResume });
  fireEvent.click(within(rail()).getByRole("button", { name: "Play" }));
  expect(onResume).toHaveBeenCalledWith("cell-a");
  expect(onPause).toHaveBeenCalledTimes(1);
});
