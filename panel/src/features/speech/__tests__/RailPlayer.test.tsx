/** The rail form of the speech player: what it is made of and what its disc does. Its look is in `RailPlayer.layout.test.tsx`. */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { preferences } from "../../../preferences/declarations";
import { clearPreference, readPreference, writePreference } from "../../../preferences/store";
import { RowPlayer } from "../CellPlayer";
import { CASCADE, speechEngines } from "../engines";
import type { SpeechHost } from "../speechHostTypes";
import { DEFAULT_SPEECH_VOICE, getStoredEngine, setProjectEngine, voiceForProject } from "../voices";
import { voicesOf } from "../voicesOf";
import { PlayerHost, setRun } from "./playerHost.harness";

vi.mock("../useSpeechHost", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../useSpeechHost")>()),
  ...(await import("./playerHost.stub")).stubHostModule(),
}));
vi.mock("../useMediaSessionTransport", () => ({ useMediaSessionTransport: () => {} }));

const UNITS = ["One.", "Two.", "Three."].map((text) => ({ text, chars: 4, source: text }));

/** The run's voice: the harness's, outside every catalog, or the one `acme` speaks with. */
function renderRail(key: string, run: Partial<SpeechHost> = {}, voiceFor: () => string = () => "a-voice") {
  render(
    <MemoryRouter>
      <PlayerHost sessionOf={() => ({ name: "Terminal a", project: "acme" })} voiceFor={voiceFor}>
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

const EMMA = "en-US-EmmaMultilingualNeural";
const ofAcme = () => voiceForProject("acme");
const voice = () => within(rail()).queryByRole<HTMLSelectElement>("combobox", { name: "Voice" });
const VOICE_PREFERENCES = [preferences.speechEngine, preferences.speechVoice, preferences.speechVoiceByProject, preferences.speechEngineByProject];

afterEach(() => {
  setRun({});
  act(() => VOICE_PREFERENCES.forEach((preference) => clearPreference(preference)));
});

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

it("the rail's voice select shows the run's voice, between the steps and the rate", () => {
  renderRail("cell-a", {}, ofAcme);
  const select = voice()!;
  expect(select.value).toBe(DEFAULT_SPEECH_VOICE);
  // The whole name, which the select's width may cut short.
  expect(select.title).toBe(voicesOf(getStoredEngine()).find(({ id }) => id === DEFAULT_SPEECH_VOICE)!.label);
  expect(select).toHaveAccessibleName("Voice");
  // The engine's catalog, in the Settings picker's groups.
  expect([...select.options].map((option) => option.value).sort()).toEqual(voicesOf(getStoredEngine()).map(({ id }) => id).sort());
  expect(select.querySelector("optgroup")).toHaveAttribute("label", "Multilingual");
  const following = (name: string | RegExp) =>
    select.compareDocumentPosition(within(rail()).getByRole("button", { name })) & Node.DOCUMENT_POSITION_FOLLOWING;
  expect(following("Next sentence")).toBeFalsy();
  expect(following(/speed/)).toBeTruthy();
});

it("a pick sets the engine's voice, as the Settings picker does", () => {
  renderRail("cell-a", {}, ofAcme);
  fireEvent.change(voice()!, { target: { value: EMMA } });
  expect(readPreference(preferences.speechVoice)).toEqual({ [getStoredEngine()]: EMMA });
  expect(readPreference(preferences.speechVoiceByProject)).toEqual({});
  expect(voice()!.value).toBe(EMMA);
});

it("a project with a voice of its own gets the pick, and the default is left alone", () => {
  act(() => writePreference(preferences.speechVoiceByProject, { acme: { [getStoredEngine()]: EMMA } }));
  renderRail("cell-a", {}, ofAcme);
  expect(voice()!.value).toBe(EMMA);
  fireEvent.change(voice()!, { target: { value: DEFAULT_SPEECH_VOICE } });
  expect(readPreference(preferences.speechVoiceByProject)).toEqual({ acme: { [getStoredEngine()]: DEFAULT_SPEECH_VOICE } });
  expect(readPreference(preferences.speechVoice)).toEqual(preferences.speechVoice.default);
  expect(voice()!.value).toBe(DEFAULT_SPEECH_VOICE);
});

it("a project on an engine of its own picks among that engine's voices", () => {
  const own = speechEngines().find((id) => id !== CASCADE && id !== getStoredEngine() && voicesOf(id).length > 1)!;
  act(() => setProjectEngine("acme", own));
  renderRail("cell-a", {}, ofAcme);
  const ids = voicesOf(own).map(({ id }) => id);
  expect([...voice()!.options].map((option) => option.value).sort()).toEqual([...ids].sort());
  const pick = ids.find((id) => id !== voice()!.value)!;
  fireEvent.change(voice()!, { target: { value: pick } });
  expect(readPreference(preferences.speechVoice)).toEqual({ ...preferences.speechVoice.default, [own]: pick });
  expect(voice()!.value).toBe(pick);
});

it("the cascade has no one voice to pick, nor has a voice outside the catalog", () => {
  renderRail("cell-a");
  expect(voice()).toBeNull();
  act(() => writePreference(preferences.speechEngine, CASCADE));
  renderRail("cell-b", {}, ofAcme);
  expect(screen.queryByRole("combobox")).toBeNull();
});

it("a pick tells the host to start the sentence again, once the voice is in effect", () => {
  const inEffect: string[] = [];
  const onRestartUnit = vi.fn(() => void inEffect.push(ofAcme()));
  renderRail("cell-a", { onRestartUnit }, ofAcme);
  fireEvent.change(voice()!, { target: { value: EMMA } });
  expect(onRestartUnit).toHaveBeenCalledExactlyOnceWith("cell-a");
  expect(inEffect).toEqual([EMMA]);
});
