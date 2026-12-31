import { describe, it, expect, vi, afterEach } from "vitest";
import { act, render, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import type { SpeechHostProvider } from "../../speech/SpeechHostProvider";

/**
 * `TerminalSpeechHost` is the one component that sees both features: it reads
 * the terminal's stores and hands the speech provider its ports. The provider
 * is stubbed so the suite reads exactly what it was given.
 */
type ProviderProps = ComponentProps<typeof SpeechHostProvider>;

const state = vi.hoisted(() => ({
  props: null as ProviderProps | null,
  sessions: [] as Array<{ id: string; project: string; name: string }>,
  drawerVisible: false,
  drawerReady: false,
}));

vi.mock("../../speech/SpeechHostProvider", () => ({
  SpeechHostProvider: (props: ProviderProps) => {
    state.props = props;
    return props.children;
  },
}));
vi.mock("../sessionStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../sessionStore")>()),
  getSessions: () => state.sessions,
}));
vi.mock("../useTerminalDrawer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../useTerminalDrawer")>()),
  useTerminalDrawerVisible: () => state.drawerVisible,
  useTerminalDrawerReady: () => state.drawerReady,
}));

import { preferences } from "../../../preferences/declarations";
import { clearPreference, writePreference } from "../../../preferences/store";
import { jsonResponse, stubFetch } from "../../../test-utils";
import { __resetOpenaiVoicesForTests, reloadOpenaiVoices } from "../../speech/useOpenaiVoices";
import { voiceForProject } from "../../speech/voices";
import { LIVE_VOICES, OPENAI_VOICES_URL, PL_FEMALE, voicesBody } from "../../speech/__tests__/openaiVoiceFixtures";
import { TerminalSpeechHost } from "../TerminalSpeechHost";
import { dismissAttentionOnArrival } from "../attentionArrival";
import {
  __resetAnswerWaitingForTests,
  dispatch,
  getAnswerWaiting,
  isAnswerHeld,
  subscribeAnswerWaiting,
} from "../answerWaiting";
import { voiceForSession } from "../sessionVoice";
import { readTerminalFocus, TERMINAL_FOCUS_EVENT } from "../useTerminalSessions";
import {
  publishStandaloneTerminalFocus,
  readStandaloneTerminalFocus,
} from "../standaloneTerminalFocus";

afterEach(() => {
  state.props = null;
  state.sessions = [];
  state.drawerVisible = false;
  state.drawerReady = false;
  publishStandaloneTerminalFocus(null);
  __resetOpenaiVoicesForTests();
  clearPreference(preferences.speechEngine);
  clearPreference(preferences.speechVoiceByProject);
  clearPreference(preferences.speechEngineByProject);
  vi.unstubAllGlobals();
});

describe("TerminalSpeechHost", () => {
  it("TerminalSpeechHost wires session lookup, focus and arrival dismissal into the provider", () => {
    state.drawerVisible = true;
    const { getByText } = render(
      <TerminalSpeechHost>
        <span>child</span>
      </TerminalSpeechHost>,
    );
    getByText("child");
    const props = state.props!;

    // Sessions: looked up in the store at the moment of asking.
    expect(props.sessionOf("s1")).toBeUndefined();
    state.sessions = [{ id: "s1", project: "alpha", name: "one" }];
    expect(props.sessionOf("s1")).toEqual({ id: "s1", project: "alpha", name: "one" });
    // The player's label follows the list.
    expect(props.subscribeSessions?.(() => {})).toBeTypeOf("function");
    // An empty list is "not loaded yet" and rules nothing out.
    state.sessions = [];
    expect(props.isSessionOpen("gone")).toBe(true);
    state.sessions = [{ id: "s1", project: "alpha", name: "one" }];
    expect(props.isSessionOpen("gone")).toBe(false);
    expect(props.isSessionOpen("s1")).toBe(true);

    // Focus: the project's focus preference and the standalone page's.
    expect(props.focusedCell.read).toBe(readTerminalFocus);
    expect(props.focusedCell.readStandalone).toBe(readStandaloneTerminalFocus);
    const onChange = vi.fn();
    const unsubscribe = props.focusedCell.subscribe(onChange);
    window.dispatchEvent(new Event(TERMINAL_FOCUS_EVENT));
    expect(onChange).toHaveBeenCalledTimes(1);
    publishStandaloneTerminalFocus("s1");
    expect(onChange).toHaveBeenCalledTimes(2);
    unsubscribe();
    window.dispatchEvent(new Event(TERMINAL_FOCUS_EVENT));
    publishStandaloneTerminalFocus("s2");
    expect(onChange).toHaveBeenCalledTimes(2);

    // Drawer visibility, arrival dismissal, answer waiting and voices.
    expect(props.drawerVisible).toBe(true);
    expect(props.onArrival).toBe(dismissAttentionOnArrival);
    expect(props.voiceFor).toBe(voiceForSession);
    // The answer-waiting port is built on the store's `dispatch`: a session
    // with no entry answers `moved` forward and `none` back without an older
    // answer (opening nothing); a back press with one opens it and holds.
    const port = props.answerWaiting;
    expect(Object.keys(port).sort()).toEqual([
      "snapshot",
      "transport",
      "transportBack",
      "transportForward",
    ]);
    expect(port.snapshot).toBe(getAnswerWaiting);
    try {
      expect(port.transportForward("s-port", { atNewest: true, pendingEmpty: true })).toBe("moved");
      expect(
        port.transportBack("s-port", { hasAnswerUnderCursor: true, hasOlderAnswer: false }),
      ).toBe("none");
      expect(isAnswerHeld("s-port")).toBe(false);
      expect(
        port.transportBack("s-port", { hasAnswerUnderCursor: true, hasOlderAnswer: true }),
      ).toBe("moved");
      expect(isAnswerHeld("s-port")).toBe(true);
      expect(port.transportForward("s-port", { atNewest: true, pendingEmpty: true })).toBe(
        "ontoWave",
      );
      expect(isAnswerHeld("s-port")).toBe(false);
      dispatch("s-port", { type: "beginWaiting", sentOn: null });
      port.transport("s-port");
      expect(getAnswerWaiting("s-port")).toEqual({ waiting: false, pending: true });
    } finally {
      __resetAnswerWaitingForTests();
    }
  });

  it("TerminalSpeechHost hands the provider whether the drawer was left open", () => {
    // Left open on a route that cannot show it: ready, not visible.
    state.drawerReady = true;
    const { rerender } = render(<TerminalSpeechHost>before</TerminalSpeechHost>);
    expect(state.props!.drawerReady).toBe(true);
    expect(state.props!.drawerVisible).toBe(false);

    state.drawerReady = false;
    rerender(<TerminalSpeechHost>after</TerminalSpeechHost>);
    expect(state.props!.drawerReady).toBe(false);
  });

  describe("the run holds its cell's body", () => {
    afterEach(() => __resetAnswerWaitingForTests());

    const send = (id: string) => dispatch(id, { type: "beginWaiting", sentOn: "u-1" });
    const waiting = (id: string) => getAnswerWaiting(id).waiting;
    const mount = () => {
      const view = render(<TerminalSpeechHost>{null}</TerminalSpeechHost>);
      return { ...view, run: state.props!.onRunChange! };
    };

    it("from its start to its end, a pause included", () => {
      const { run } = mount();
      run({ type: "start", sessionId: "cell-a" });
      send("cell-a");
      expect(waiting("cell-a")).toBe(false);
      run({ type: "pause" });
      expect(waiting("cell-a")).toBe(false);
      run({ type: "resume" });
      expect(waiting("cell-a")).toBe(false);
      run({ type: "end" });
      expect(waiting("cell-a")).toBe(true);
    });

    it("another cell is not held", () => {
      const { run } = mount();
      run({ type: "start", sessionId: "cell-a" });
      send("cell-b");
      expect(waiting("cell-b")).toBe(true);
    });

    it("a run superseded in the same cell never lets the wave in between", () => {
      const { run } = mount();
      run({ type: "start", sessionId: "cell-a" });
      send("cell-a");
      const seen: boolean[] = [];
      const stop = subscribeAnswerWaiting(() => seen.push(waiting("cell-a")));
      run({ type: "start", sessionId: "cell-a" });
      expect(seen).toEqual([]);
      stop();
      run({ type: "end" });
      expect(waiting("cell-a")).toBe(true);
    });

    it("a run superseded by another cell or by a page ends the hold", () => {
      const { run } = mount();
      for (const next of ["cell-b", "doc:demo/page.md"]) {
        run({ type: "start", sessionId: "cell-a" });
        dispatch("cell-a", { type: "forget" });
        send("cell-a");
        expect(waiting("cell-a")).toBe(false);
        run({ type: "start", sessionId: next });
        expect(waiting("cell-a")).toBe(true);
      }
    });

    it("the host going away ends the hold", () => {
      const { run, unmount } = mount();
      run({ type: "start", sessionId: "cell-a" });
      send("cell-a");
      unmount();
      expect(waiting("cell-a")).toBe(true);
    });
  });

  it("hands the provider the session-to-project lookup the player's rate needs", () => {
    render(<TerminalSpeechHost>{null}</TerminalSpeechHost>);
    state.sessions = [{ id: "s1", project: "alpha", name: "one" }];
    expect(state.props!.projectFor!("s1")).toBe("alpha");
    expect(state.props!.projectFor!("unknown") ?? null).toBeNull();
  });

  it("primes the OmniVoice list, so a saved openai voice resolves after a reload", async () => {
    writePreference(preferences.speechEngine, "openai");
    writePreference(preferences.speechVoice, { openai: PL_FEMALE.id });
    const fetchMock = stubFetch({ [OPENAI_VOICES_URL]: () => jsonResponse(voicesBody(LIVE_VOICES)) });

    render(<TerminalSpeechHost>child</TerminalSpeechHost>);

    await waitFor(() => expect(voiceForProject(undefined)).toBe(PL_FEMALE.id));
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith(OPENAI_VOICES_URL))).toHaveLength(1);
  });

  it("primes the list under a cascade that runs openai, and asks for nothing otherwise", async () => {
    const fetchMock = stubFetch({ [OPENAI_VOICES_URL]: () => jsonResponse(voicesBody(LIVE_VOICES)) });
    const listed = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith(OPENAI_VOICES_URL));

    writePreference(preferences.speechEngine, "edge");
    const edge = render(<TerminalSpeechHost>child</TerminalSpeechHost>);
    expect(listed()).toHaveLength(0);
    edge.unmount();

    writePreference(preferences.speechEngine, "cascade");
    writePreference(preferences.speechCascadeOrder, [
      { id: "edge", on: true },
      { id: "openai", on: true },
    ]);
    render(<TerminalSpeechHost>child</TerminalSpeechHost>);
    await waitFor(() => expect(listed()).toHaveLength(1));
  });
  it("primes the list when a project runs openai under another global engine", async () => {
    const fetchMock = stubFetch({ [OPENAI_VOICES_URL]: () => jsonResponse(voicesBody(LIVE_VOICES)) });
    const listed = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith(OPENAI_VOICES_URL));

    writePreference(preferences.speechEngine, "edge");
    writePreference(preferences.speechEngineByProject, { p: "openai" });
    render(<TerminalSpeechHost>child</TerminalSpeechHost>);
    await waitFor(() => expect(listed()).toHaveLength(1));
  });

  it("a failed OmniVoice load settles the language; a later successful load is a new port", async () => {
    writePreference(preferences.speechEngine, "openai");
    writePreference(preferences.speechVoiceByProject, { p: { openai: PL_FEMALE.id } });
    state.sessions = [{ id: "s1", project: "p", name: "one" }];
    let answers = false;
    const fetchMock = stubFetch({
      [OPENAI_VOICES_URL]: () =>
        answers ? jsonResponse(voicesBody(LIVE_VOICES)) : jsonResponse({ error: "boom" }, { status: 500 }),
    });
    const listed = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith(OPENAI_VOICES_URL));

    render(<TerminalSpeechHost>child</TerminalSpeechHost>);
    const pending = state.props!.languageFor;
    expect(pending("s1")).toBeUndefined();

    // Failed: the language settles without the saved voice, on a new port.
    await waitFor(() => expect(state.props!.languageFor).not.toBe(pending));
    const failed = state.props!.languageFor;
    expect(failed("s1")).toBe("en");

    // Recovered: a new port again, and the saved voice decides.
    answers = true;
    await act(async () => {
      await reloadOpenaiVoices();
    });
    expect(listed().length).toBeGreaterThan(1);
    expect(state.props!.languageFor).not.toBe(failed);
    expect(state.props!.languageFor("s1")).toBe("pl");
  });
});
