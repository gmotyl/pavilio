/** Which cells offer the speech player a slot: only the ones on screen. */
import { act, render } from "@testing-library/react";
import type { ComponentProps } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { installMatchMedia } from "../../../test-utils";
import { PlayerSlot } from "../../speech/PlayerSlot";
import { usePlayerSlots } from "../../speech/playerSlots";
import { TerminalLayoutGrid } from "../TerminalLayoutGrid";
import { INERT_SPEECH } from "./speech.harness";

vi.mock("../TerminalActivityLed", () => ({ TerminalActivityLed: () => null }));
vi.mock("../TerminalView", () => ({
  TerminalView: ({ sessionId }: { sessionId: string }) => <PlayerSlot sourceKey={sessionId} />,
}));

const sessions = ["a", "b"].map((id, i) => ({
  id,
  name: id,
  project: "acme",
  cwd: "/v",
  pid: i + 1,
  createdAt: "2026-11-14T00:00:00Z",
}));

let offered: string[] = [];
function Slots() {
  offered = usePlayerSlots().map(({ sourceKey }) => sourceKey).sort();
  return null;
}

const grid = (props: Partial<ComponentProps<typeof TerminalLayoutGrid>>) => (
  <MemoryRouter>
    <TerminalLayoutGrid
      sessions={sessions}
      focusedId="a"
      maximized={false}
      onFocus={() => {}}
      onExit={() => {}}
      speech={INERT_SPEECH}
      {...props}
    />
    <Slots />
  </MemoryRouter>
);

beforeAll(() => void installMatchMedia());
afterEach(() => void (offered = []));

it("every cell of the grid offers its slot", () => {
  render(grid({}));
  expect(offered).toEqual(["a", "b"]);
});

it("a maximised cell is the only one to offer a slot, and the slot follows focus", () => {
  const { rerender } = render(grid({ maximized: true }));
  expect(offered).toEqual(["a"]);
  act(() => rerender(grid({ maximized: true, focusedId: "b" })));
  expect(offered).toEqual(["b"]);
});

it("a fullscreen cell is the only one to offer a slot, over Max too", () => {
  const { rerender } = render(grid({ fullscreenCellId: "b" }));
  expect(offered).toEqual(["b"]);
  act(() => rerender(grid({ fullscreenCellId: "b", maximized: true })));
  expect(offered).toEqual(["b"]);
});
