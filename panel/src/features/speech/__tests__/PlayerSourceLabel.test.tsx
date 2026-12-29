import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { preferences } from "../../../preferences/declarations";
import { clearPreference, writePreference } from "../../../preferences/store";
import { readTerminalFocus } from "../../terminal/useTerminalSessions";
import { PlayerSourceLabel } from "../PlayerSourceLabel";
import { PlayerSlot } from "../PlayerSlot";
import { usePageSpeech } from "../SpeechHostProvider";
import { PlayerHost, setRun } from "./playerHost.harness";

vi.mock("../synth", async () => (await import("./speech.harness")).synthMock());
vi.mock("../useSpeechHost", async () => (await import("./playerHost.stub")).stubHostModule());
vi.mock("../useMediaSessionTransport", () => ({ useMediaSessionTransport: () => {} }));
vi.mock("../useSpeechKeys", () => ({ useSpeechKeys: () => {} }));

const PAGE = "doc:acme/notes/speech-row.md";
type Session = { name: string; project: string; title?: string };
let sessions: Record<string, Session | undefined> = {};
let changed = (): void => {};

let path = "";
let locationKey = "";
let pages: ReturnType<typeof usePageSpeech>;
function Probe() {
  const location = useLocation();
  path = location.pathname;
  locationKey = location.key;
  pages = usePageSpeech();
  return null;
}

/** The panel at `route`, with a slot for each of `cells`. */
function renderPanel(route: string, cells: string[] = []) {
  sessions = { s1: { name: "zsh-1", project: "acme", title: "Release status" } };
  return render(
    <MemoryRouter initialEntries={[route]}>
      <PlayerHost
        sessionOf={(id) => sessions[id]}
        subscribeSessions={(onChange) => {
          changed = onChange;
          return () => {};
        }}
      >
        <Probe />
        {cells.map((id) => (
          <PlayerSlot key={id} sourceKey={id} />
        ))}
      </PlayerHost>
    </MemoryRouter>,
  );
}

const player = () => screen.getByRole("group", { name: "Speech player" });
const label = () => within(player()).queryByRole("button", { name: /^Go to/ });

afterEach(() => {
  setRun({});
  clearPreference(preferences.projectColor, "acme");
  clearPreference(preferences.projectMark, "acme");
});

it("shows the project mark, the terminal title and the project name", () => {
  renderPanel("/project/acme/iterm");
  setRun({ speakingSessionId: "s1" });
  const button = screen.getByRole("button", { name: "Go to Release status in acme" });
  expect(within(button).getByText("Release status")).toBeInTheDocument();
  expect(within(button).getByText("acme").tagName).toBe("SMALL");
  expect(button.querySelector("svg.lucide-arrow-up-right")).toBeInTheDocument();

  // The identity is live: a colour or mark set while it speaks reaches the player.
  act(() => {
    writePreference(preferences.projectColor, "#123456", "acme");
    writePreference(preferences.projectMark, "lucide:rocket", "acme");
  });
  expect(screen.getByTestId("project-mark")).toHaveAttribute("data-color", "#123456");
  expect(screen.getByTestId("project-mark-icon-rocket")).toBeInTheDocument();
});

it("follows the title to its fallback, the session name", () => {
  renderPanel("/project/acme/iterm");
  setRun({ speakingSessionId: "s1" });
  sessions = { s1: { name: "zsh-1", project: "acme" } };
  act(() => changed());
  expect(label()).toHaveAccessibleName("Go to zsh-1 in acme");
});

it("shows a page's file name", () => {
  renderPanel("/view/acme/notes/speech-row.md");
  act(() => pages.speakDocument({ key: PAGE, text: "Hello." }));
  setRun({ speakingSessionId: PAGE });
  expect(label()).toHaveAccessibleName("Go to speech-row.md in acme");
  expect(player()).not.toHaveAttribute("data-elsewhere");
  // A speaking page is on screen by construction, and leaving it would end its run.
  const before = locationKey;
  fireEvent.click(label()!);
  expect(path).toBe("/view/acme/notes/speech-row.md");
  expect(locationKey).toBe(before);
});

it("shows no part and no unit count", () => {
  renderPanel("/project/acme/iterm");
  const range = { from: 2, to: 5 };
  setRun({ speakingSessionId: "s1", runRangeFor: () => range });
  // The rate is the only text the controls add.
  expect(player()).toHaveTextContent(/^Release statusacme1\.0×$/);
});

it("marks a source from another project", () => {
  renderPanel("/project/demo/iterm");
  setRun({ speakingSessionId: "s1" });
  expect(player()).toHaveAttribute("data-elsewhere");
  expect(player().style.borderColor).not.toBe("");
});

it("a source of the project on screen, or standing in its own cell, has no accent", () => {
  const { unmount } = renderPanel("/project/acme/notes");
  setRun({ speakingSessionId: "s1" });
  expect(player().style.borderColor).toBe("");
  unmount();
  // `/terminals` shows every project's cells and is no project's page.
  renderPanel("/terminals", ["s1"]);
  expect(player()).not.toHaveAttribute("data-elsewhere");
});

it("pressing the label opens the source", () => {
  const openSource = vi.fn();
  const source = { title: "t", project: null, onScreenProject: true, exists: true };
  const { unmount } = render(<PlayerSourceLabel sourceKey="s1" source={source} openSource={openSource} />);
  fireEvent.click(screen.getByRole("button", { name: "Go to t" }));
  expect(openSource.mock.calls).toEqual([["s1"]]);
  unmount();

  renderPanel("/project/demo/notes");
  setRun({ speakingSessionId: "s1" });
  fireEvent.click(label()!);
  expect(path).toBe("/project/acme/iterm");
  expect(readTerminalFocus("acme")).toBe("s1");
});

it("a run start never navigates", () => {
  renderPanel("/project/demo/notes");
  setRun({ speakingSessionId: "s1" });
  setRun({});
  setRun({ speakingSessionId: "s1", pausedSessionId: "s1" });
  expect(path).toBe("/project/demo/notes");
});

it("a vanished source is plain text", () => {
  renderPanel("/project/acme/iterm");
  setRun({ speakingSessionId: "s1" });
  sessions = {};
  act(() => changed());
  expect(player()).toHaveTextContent("Terminal");
  expect(label()).toBeNull();
  // Its run can still be held; with no project there is no rate to step.
  expect(within(player()).getByRole("button", { name: "Pause" })).toBeEnabled();
  expect(within(player()).queryByRole("button", { name: /speed/ })).toBeNull();
});
