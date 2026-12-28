/** Where the focus goes when a player does: never away from where the user put it. */
import { act, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PlayerHost, setRun } from "./playerHost.harness";
import { PlayerSlot } from "../PlayerSlot";
import { forgetStopFocus } from "../usePlayerFocus";

vi.mock("../useSpeechHost", async () => (await import("./playerHost.stub")).stubHostModule());
vi.mock("../useMediaSessionTransport", () => ({ useMediaSessionTransport: () => {} }));

const stop = () => screen.getByRole("button", { name: /^Stop/ });
const field = () => screen.getByRole("textbox");
/** The commit is over, and what it left for right after it. */
const settled = () => act(async () => {});

beforeEach(() => {
  forgetStopFocus();
  render(
    <MemoryRouter>
      <PlayerHost>
        <PlayerSlot sourceKey="cell-a" />
        <PlayerSlot sourceKey="cell-b" />
        <input />
      </PlayerHost>
    </MemoryRouter>,
  );
  setRun({ speakingSessionId: "cell-a" });
});
afterEach(() => setRun({}));

it("the next player's Stop takes the focus over the gap between two runs", async () => {
  stop().focus();
  setRun({});
  await settled();
  expect(document.activeElement).toHaveAttribute("data-player-slot", "cell-a");
  setRun({ speakingSessionId: "cell-b" });
  expect(stop()).toHaveFocus();
});

it("a field entered between Stop and the next player keeps the focus", async () => {
  stop().focus();
  setRun({});
  await settled();
  field().focus();
  setRun({ speakingSessionId: "cell-b" });
  await settled();
  expect(field()).toHaveFocus();
});

it("a field focused as the player goes keeps the focus", async () => {
  stop().focus();
  setRun({});
  field().focus();
  await settled();
  expect(field()).toHaveFocus();
});

it("a player that never had the focus moves none as it goes", async () => {
  setRun({});
  await settled();
  expect(document.body).toHaveFocus();
});
