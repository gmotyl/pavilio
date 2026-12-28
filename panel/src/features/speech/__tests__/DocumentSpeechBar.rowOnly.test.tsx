/** The page's speech row without a transport: its cache controls, and nothing that belongs to the run. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { makeSpeech, synthMock } from "./speech.harness";

const cache = vi.hoisted(() => ({ share: { cached: 0, bytes: 0 } }));
vi.mock("../synth", () => synthMock());
vi.mock("../pageCache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../pageCache")>()),
  pageCachedShare: () => cache.share,
}));
vi.mock("../useSpeechHost", async () => (await import("./playerHost.stub")).stubHostModule());
vi.mock("../useMediaSessionTransport", () => ({ useMediaSessionTransport: () => {} }));
vi.mock("../useSpeechKeys", () => ({ useSpeechKeys: () => {} }));

import { SpeechControlBar } from "../../terminal/SpeechControlBar";
import { DocumentSpeechBar } from "../DocumentSpeechBar";
import { PlayerHost, setRun } from "./playerHost.harness";

const KEY = "doc:acme/notes/page.md";
const UNITS = ["One.", "Two."].map((text) => ({ text, chars: 4, source: text }));
const STATES = ["empty", "preparing", "speaking", "stalled", "paused", "heard"] as const;

afterEach(() => setRun({}));

function renderRow(state: (typeof STATES)[number]) {
  cleanup();
  render(
    <PlayerHost>
      <DocumentSpeechBar docKey={KEY} />
    </PlayerHost>,
  );
  setRun({ stateFor: () => state, unitsFor: () => UNITS });
  return screen.getByTestId(`document-speech-bar-${KEY}`).firstElementChild!;
}

it("the page row carries only its cache controls", () => {
  cache.share = { cached: 1, bytes: 2048 };
  for (const state of STATES) {
    const row = renderRow(state);
    expect([...row.children].map((el) => el.getAttribute("aria-label") ?? el.textContent)).toEqual([
      "Page cache on — click to turn off",
      "1 of 2 cached · 2 KB",
      "Clear this page's cached audio",
    ]);
  }
});

it("with nothing cached the clear-cache icon is disabled, not removed", () => {
  cache.share = { cached: 0, bytes: 0 };
  expect(renderRow("speaking").lastElementChild).toBeDisabled();
  cache.share = { cached: 1, bytes: 2048 };
  expect(renderRow("speaking").lastElementChild).toBeEnabled();
});

it("no speech row has a rate button", () => {
  renderRow("speaking");
  render(
    <SpeechControlBar
      sessionId="cell-a"
      speech={makeSpeech({ stateFor: () => "speaking", unitsFor: () => UNITS })}
      answerOpen={false}
      onToggleAnswer={() => {}}
      send={() => true}
    />,
  );
  expect(screen.getByTestId("speech-bar-cell-a")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /speed/ })).toBeNull();
});
