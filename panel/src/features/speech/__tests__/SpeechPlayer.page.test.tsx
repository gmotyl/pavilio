/**
 * A page speaks through the one player: its toolbar and its blocks start it, on
 * the real host. Where the player stands is in the layout suite.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import {
  elements,
  pageCacheMock,
  played,
  resetSpeechHarness,
  settle,
  synthMock,
  useWebSocketMock,
} from "./speech.harness";

vi.mock("../synth", () => synthMock());
vi.mock("../pageCache", () => pageCacheMock());
vi.mock("../../realtime/useWebSocket", () => useWebSocketMock());
vi.mock("../useMediaSessionTransport", () => ({ useMediaSessionTransport: () => {} }));
vi.mock("../../shell/vscode", () => ({ openInVSCode: vi.fn() }));

import MarkdownRenderer from "../../markdown/MarkdownRenderer";
import ViewerActions from "../../projects/ViewerActions";
import { PagePlayFromHere } from "../PagePlayFromHere";
import { PageStage } from "../PageStage";
import { preparePage } from "../pageText";
import { PlayerHost } from "./playerHost.harness";

const KEY = "doc:acme/notes/page.md";
const TEXT = "The first paragraph.\n\nThe second paragraph.\n\nThe third paragraph.";
const UNITS = preparePage(TEXT, "en").units;

const renderPage = () =>
  render(
    <MemoryRouter>
      <PlayerHost>
        <PageStage>
          <ViewerActions
            absolutePath="/x/page.md"
            relativePath="projects/acme/notes/page.md"
            content={TEXT}
            speech={{ key: KEY, text: TEXT }}
          />
          <PagePlayFromHere docKey={KEY} text={TEXT}>
            <MarkdownRenderer content={TEXT} />
          </PagePlayFromHere>
        </PageStage>
      </PlayerHost>
    </MemoryRouter>,
  );

const players = () => screen.queryAllByRole("group", { name: "Speech player" });
const row = () => screen.queryByTestId(`document-speech-bar-${KEY}`);
const toggle = () => settle(() => void fireEvent.click(screen.getByTestId("file-viewer-play")));
const segments = () => [...players()[0].querySelectorAll<HTMLElement>("[data-segment]")];

beforeEach(() => resetSpeechHarness());

it("a page start raises the player", async () => {
  renderPage();
  expect(players()).toHaveLength(0);
  await toggle();
  expect(row()).not.toBeNull();
  expect(players()).toHaveLength(1);
  // In the page's own place, not the window's.
  expect(players()[0].closest("[data-player-slot]")).toHaveAttribute("data-player-slot", KEY);
  expect(screen.queryByTestId("player-window-slot")).toBeNull();
  expect(within(players()[0]).getByRole("button", { name: /^Go to page\.md in acme/ })).toBeEnabled();
  expect(segments()).toHaveLength(UNITS.length);
  // Its transport is the page's: a pause holds the page's audio.
  await settle(() => void fireEvent.click(within(players()[0]).getByRole("button", { name: "Pause" })));
  expect(elements.at(-1)!.paused).toBe(true);
  expect(within(players()[0]).getByRole("button", { name: "Play" })).toBeEnabled();
});

it("play from here starts on the player", async () => {
  const { container } = renderPage();
  const third = [...container.querySelectorAll<HTMLElement>(".prose p")][2];
  const unit = Number(third.getAttribute("data-speak-unit"));
  expect(unit).toBeGreaterThan(0);
  fireEvent.mouseOver(third);
  const index = third.getAttribute("data-speak-index");
  await settle(
    () => void fireEvent.click(container.querySelector(`button[data-speak-index="${index}"]`)!),
  );
  expect(played).toEqual([`blob:${UNITS[unit].text}`]);
  expect(row()).not.toBeNull();
  expect(players()).toHaveLength(1);
  expect(segments()[unit]).toHaveAttribute("data-segment", "playing");
});

it("folding the page row stops the run and removes the player", async () => {
  renderPage();
  await toggle();
  await toggle();
  expect(row()).toBeNull();
  expect(players()).toHaveLength(0);
  expect(elements.at(-1)!.paused).toBe(true);
});

it("a page with no place of its own speaks from the window slot", async () => {
  render(
    <MemoryRouter>
      <PlayerHost>
        <ViewerActions
          absolutePath="/x/page.md"
          relativePath="projects/acme/notes/page.md"
          content={TEXT}
          speech={{ key: KEY, text: TEXT }}
        />
      </PlayerHost>
    </MemoryRouter>,
  );
  await toggle();
  expect(within(screen.getByTestId("player-window-slot")).getAllByRole("group")).toHaveLength(1);
});
