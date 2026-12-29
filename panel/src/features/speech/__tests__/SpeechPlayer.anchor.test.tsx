/** Which slot the floating player stands in. A terminal cell on screen draws its own (`CellPlayer`). */
import { act, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { synthMock } from "./speech.harness";
import { PlayerHost, setRun } from "./playerHost.harness";
import { holdFullscreenLayer } from "../../shell/Layout/fullscreenLayer";
import { PlayerSlot, PlayerSlotOnScreen } from "../PlayerSlot";

vi.mock("../synth", () => synthMock());
vi.mock("../useSpeechHost", async () => (await import("./playerHost.stub")).stubHostModule());
vi.mock("../useMediaSessionTransport", () => ({ useMediaSessionTransport: () => {} }));
vi.mock("../useSpeechKeys", () => ({ useSpeechKeys: () => {} }));

const players = () => screen.queryAllByRole("group", { name: "Speech player" });
const inCell = (id: string) => within(screen.getByTestId(id)).queryAllByRole("group");
const inWindow = () => {
  const slot = screen.queryByTestId("player-window-slot");
  return slot ? within(slot).queryAllByRole("group") : [];
};

/** A source per id, `hidden` ones mounted but not on screen. */
function Panel({ cells, hidden = [] }: { cells: readonly string[]; hidden?: readonly string[] }) {
  return (
    <PlayerHost>
      {cells.map((id) => (
        <div key={id} data-testid={id}>
          <PlayerSlotOnScreen.Provider value={!hidden.includes(id)}>
            <PlayerSlot sourceKey={id} />
          </PlayerSlotOnScreen.Provider>
        </div>
      ))}
    </PlayerHost>
  );
}

afterEach(() => setRun({}));

it("one player while a run exists", () => {
  render(<Panel cells={["a", "b"]} />);
  expect(players()).toHaveLength(0);
  setRun({ speakingSessionId: "a" });
  expect(players()).toHaveLength(1);
});

it("the player renders in the speaking source's slot", () => {
  render(<Panel cells={["a", "b"]} />);
  setRun({ speakingSessionId: "a" });
  expect(inCell("a")).toHaveLength(1);
  expect(inWindow()).toHaveLength(0);
});

it("a neighbour has no player", () => {
  render(<Panel cells={["a", "b"]} />);
  setRun({ speakingSessionId: "a" });
  expect(inCell("b")).toHaveLength(0);
  expect(players()).toHaveLength(1);
});

it("the player falls back to the window slot", () => {
  const { rerender } = render(<Panel cells={["b"]} />);
  setRun({ speakingSessionId: "a" });
  expect(inWindow()).toHaveLength(1);
  // One mounted but not on screen offers nothing either.
  rerender(<Panel cells={["a", "b"]} hidden={["a"]} />);
  expect(inWindow()).toHaveLength(1);
  expect(inCell("a")).toHaveLength(0);
});

it("the player moves into a slot that mounts later", () => {
  const { rerender } = render(<Panel cells={["b"]} />);
  setRun({ speakingSessionId: "a" });
  rerender(<Panel cells={["a", "b"]} />);
  expect(inCell("a")).toHaveLength(1);
  expect(players()).toHaveLength(1);
  // And back out when the source leaves.
  rerender(<Panel cells={["b"]} />);
  expect(inWindow()).toHaveLength(1);
});

it("the player follows the queue to the next source", () => {
  render(<Panel cells={["a", "b"]} />);
  setRun({ speakingSessionId: "a" });
  setRun({ speakingSessionId: "b" });
  expect(inCell("a")).toHaveLength(0);
  expect(inCell("b")).toHaveLength(1);
});

it("the player leaves when the last run ends", () => {
  render(<Panel cells={["a"]} />);
  setRun({ speakingSessionId: "a" });
  setRun({});
  expect(players()).toHaveLength(0);
  expect(screen.queryByTestId("player-window-slot")).toBeNull();
});

it("a paused run keeps the player", () => {
  render(<Panel cells={["a"]} />);
  setRun({ speakingSessionId: "a" });
  setRun({ speakingSessionId: "a", pausedSessionId: "a" });
  expect(inCell("a")).toHaveLength(1);
  setRun({ pausedSessionId: "a" });
  expect(inCell("a")).toHaveLength(1);
});

it("a slot under a fullscreen layer counts as absent, one inside it does not", () => {
  render(<Panel cells={["a"]} />);
  setRun({ speakingSessionId: "a" });
  let release = (): void => {};
  act(() => void (release = holdFullscreenLayer()));
  expect(inWindow()).toHaveLength(1);
  act(() => release());
  expect(inCell("a")).toHaveLength(1);

  screen.getByTestId("a").setAttribute("data-terminal-fullscreen", "cell");
  act(() => void (release = holdFullscreenLayer()));
  expect(inCell("a")).toHaveLength(1);
  act(() => release());
});
