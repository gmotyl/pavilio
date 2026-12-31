import { describe, it, expect, vi, afterEach } from "vitest";
import { act, render } from "@testing-library/react";
import { useContext, useEffect } from "react";
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from "react-router-dom";
import {
  SpeechHostProvider,
  usePageSpeech,
  usePanelSpeech,
  type FocusedCellPort,
} from "../SpeechHostProvider";
import type { AnswerWaitingPort, PageSpeech, SpeechRunEvent } from "../useSpeechHost";
import { PlayerContext } from "../playerParts";
import { registerPlayerSlot } from "../playerSlots";
import type { PlayerSourcePort } from "../playerSource";
import type { GridSpeech, Utterance } from "../types";
import { __resetAlertsForTests, getAlertsSnapshot, userActivateAlert } from "../../alerts/store";
import { preferences } from "../../../preferences/declarations";
import { clearPreference } from "../../../preferences/store";
import { writeLastPath } from "../../shell/lastPath";
import { readTerminalFocus, writeTerminalFocus } from "../../terminal/useTerminalSessions";

/**
 * The provider knows nothing about terminals: sessions, focus, drawer
 * visibility, arrival dismissal, answer waiting and voices all come in as
 * props. The host and the two document-wide hooks are stubbed so the suite can
 * see exactly what the provider hands them.
 */
const seen = vi.hoisted(() => ({
  hostArgs: [] as Array<Record<string, unknown>>,
  transportArrivals: [] as unknown[],
  keyArrivals: [] as unknown[],
  host: {
    marker: "the host",
    speakDocument: vi.fn(),
    stopDocument: vi.fn(),
    onSpeak: vi.fn(),
    onStop: vi.fn(),
  } as unknown as {
    speakDocument: ReturnType<typeof vi.fn>;
    stopDocument: ReturnType<typeof vi.fn>;
    onSpeak: ReturnType<typeof vi.fn>;
    onStop: ReturnType<typeof vi.fn>;
  },
}));

vi.mock("../useSpeechHost", () => {
  const useSpeechHost = (args: Record<string, unknown>) => {
    seen.hostArgs.push(args);
    return seen.host;
  };
  return { useSpeechHost, default: useSpeechHost };
});
vi.mock("../useMediaSessionTransport", () => ({
  useMediaSessionTransport: (_target: unknown, onArrival: unknown) => {
    seen.transportArrivals.push(onArrival);
  },
}));
// The wait for the arrived cell's socket: there is no socket here to wait for.
vi.mock("../../terminal/attentionArrival", async (original) => ({
  ...(await original<object>()),
  dismissAttentionWhenReady: () => () => {},
}));
vi.mock("../useSpeechKeys", () => ({
  useSpeechKeys: (_target: unknown, onArrival: unknown) => {
    seen.keyArrivals.push(onArrival);
  },
}));

afterEach(() => {
  __resetAlertsForTests();
  seen.hostArgs.length = 0;
  seen.host.speakDocument.mockClear();
  seen.host.stopDocument.mockClear();
  seen.host.onSpeak.mockClear();
  seen.host.onStop.mockClear();
  seen.transportArrivals.length = 0;
  seen.keyArrivals.length = 0;
});

describe("SpeechHostProvider", () => {
  it("the provider serves usePanelSpeech to its children from props alone", () => {
    const answerWaiting: AnswerWaitingPort = {
      transport: () => {},
      transportBack: (_sessionId, { hasOlderAnswer }) => (hasOlderAnswer ? "moved" : "none"),
      transportForward: () => "moved",
      snapshot: () => ({ waiting: false, pending: false }),
    };
    const voiceFor = vi.fn(() => "a-voice");
    const onArrival = vi.fn();
    const onRunChange = vi.fn();
    const isSessionOpen = vi.fn(() => true);
    const unsubscribe = vi.fn();
    const focusedCell: FocusedCellPort = {
      read: vi.fn(() => null),
      readStandalone: vi.fn(() => null),
      subscribe: vi.fn(() => unsubscribe),
    };
    let served: GridSpeech | null = null;
    function Reader() {
      served = usePanelSpeech();
      return null;
    }

    const { unmount } = render(
      <SpeechHostProvider
        sessionOf={() => undefined}
        isSessionOpen={isSessionOpen}
        focusedCell={focusedCell}
        drawerVisible={false}
        onArrival={onArrival}
        answerWaiting={answerWaiting}
        onRunChange={onRunChange}
        voiceFor={voiceFor}
        languageFor={() => "en"}
      >
        <Reader />
      </SpeechHostProvider>,
    );

    expect(served).toBe(seen.host);
    const args = seen.hostArgs.at(-1);
    expect(args?.answerWaiting).toBe(answerWaiting);
    expect(args?.voiceFor).toBe(voiceFor);
    (args?.onRunChange as (event: unknown) => void)({ type: "end" });
    expect(onRunChange).toHaveBeenCalledWith({ type: "end" });
    // Handed through behind the page wrapper: a cell's session is asked of
    // the panel's port as before.
    expect((args?.isSessionOpen as (id: string) => boolean)("sess-1")).toBe(true);
    expect(isSessionOpen).toHaveBeenCalledWith("sess-1");
    expect(seen.transportArrivals.at(-1)).toBe(onArrival);
    expect(seen.keyArrivals.at(-1)).toBe(onArrival);
    // The looked-at rule is rechecked on a focus change the port reports.
    expect(focusedCell.subscribe).toHaveBeenCalledTimes(1);
    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("doc key counts as open only while spoken", () => {
    const isSessionOpen = vi.fn(() => false);
    let page: PageSpeech | null = null;
    function Reader() {
      page = usePageSpeech();
      return null;
    }

    render(
      <SpeechHostProvider
        sessionOf={() => undefined}
        isSessionOpen={isSessionOpen}
        focusedCell={{ read: () => null, readStandalone: () => null, subscribe: () => () => {} }}
        drawerVisible={false}
        onArrival={vi.fn()}
        answerWaiting={{
          transport: () => {},
          transportBack: (_sessionId, { hasOlderAnswer }) => (hasOlderAnswer ? "moved" : "none"),
          transportForward: () => "moved",
          snapshot: () => ({ waiting: false, pending: false }),
        }}
        voiceFor={() => "a-voice"}
        languageFor={() => "en"}
      >
        <Reader />
      </SpeechHostProvider>,
    );
    const isOpen = seen.hostArgs.at(-1)?.isSessionOpen as (id: string) => boolean;
    const key = "doc:p/page.md";
    expect(isOpen(key)).toBe(false);

    page!.speakDocument({ key, text: "Hello." });
    expect(seen.host.speakDocument).toHaveBeenCalledWith({ key, text: "Hello." });
    expect(isOpen(key)).toBe(true);
    // A doc key is the page's to answer, never the terminal port's.
    expect(isSessionOpen).not.toHaveBeenCalledWith(key);

    page!.stopDocument(key);
    expect(seen.host.stopDocument).toHaveBeenCalledWith(key);
    expect(isOpen(key)).toBe(false);
  });

  it("a page the host forgets is no longer open", () => {
    let page: PageSpeech | null = null;
    function Reader() {
      page = usePageSpeech();
      return null;
    }
    render(
      <SpeechHostProvider
        sessionOf={() => undefined}
        isSessionOpen={() => false}
        focusedCell={{ read: () => null, readStandalone: () => null, subscribe: () => () => {} }}
        drawerVisible={false}
        onArrival={vi.fn()}
        answerWaiting={{
          transport: () => {},
          transportBack: (_sessionId, { hasOlderAnswer }) => (hasOlderAnswer ? "moved" : "none"),
          transportForward: () => "moved",
          snapshot: () => ({ waiting: false, pending: false }),
        }}
        voiceFor={() => "a-voice"}
        languageFor={() => "en"}
      >
        <Reader />
      </SpeechHostProvider>,
    );
    const args = seen.hostArgs.at(-1);
    const isOpen = args?.isSessionOpen as (id: string) => boolean;
    const key = "doc:p/page.md";
    page!.speakDocument({ key, text: "Hello." });
    page!.speakDocument({ key: "doc:p/other.md", text: "Hello." });

    // The host's word that the page's run ended, whatever ended it.
    (args?.onPageForgotten as (key: string) => void)(key);

    expect(isOpen(key)).toBe(false);
    expect(isOpen("doc:p/other.md")).toBe(true);
  });

  it("a child effect speaks through the host of the same commit", () => {
    const original = seen.host.speakDocument;
    function Speaker({ text }: { text: string }) {
      const page = usePageSpeech();
      useEffect(() => {
        page.speakDocument({ key: "doc:p/page.md", text });
      }, [page, text]);
      return null;
    }
    const tree = (text: string) => (
      <SpeechHostProvider
        sessionOf={() => undefined}
        isSessionOpen={() => false}
        focusedCell={{ read: () => null, readStandalone: () => null, subscribe: () => () => {} }}
        drawerVisible={false}
        onArrival={vi.fn()}
        answerWaiting={{
          transport: () => {},
          transportBack: (_sessionId, { hasOlderAnswer }) => (hasOlderAnswer ? "moved" : "none"),
          transportForward: () => "moved",
          snapshot: () => ({ waiting: false, pending: false }),
        }}
        voiceFor={() => "a-voice"}
        languageFor={() => "en"}
      >
        <Speaker text={text} />
      </SpeechHostProvider>
    );

    try {
      const { rerender } = render(tree("One."));
      expect(original).toHaveBeenCalledWith({ key: "doc:p/page.md", text: "One." });

      // The host's pair moves in the same commit as the child's effect: a
      // child's passive effect runs before its parent's, so a mirror synced in
      // one would hand the child last render's host.
      const next = vi.fn();
      seen.host.speakDocument = next;
      rerender(tree("Two."));

      expect(next).toHaveBeenCalledWith({ key: "doc:p/page.md", text: "Two." });
      expect(original).toHaveBeenCalledTimes(1);
    } finally {
      seen.host.speakDocument = original;
    }
  });

  it("the host is told the looked-at cell: focus, route and tab visibility", () => {
    let focused: string | null = "cell-a";
    let onFocusChange: () => void = () => {};
    let navigate: (path: string) => void = () => {};
    function Navigator() {
      navigate = useNavigate();
      return null;
    }
    let visibility: DocumentVisibilityState = "visible";
    const visibilitySpy = vi
      .spyOn(document, "visibilityState", "get")
      .mockImplementation(() => visibility);
    const lookedAt = () => seen.hostArgs.at(-1)?.lookedAtSessionId;

    try {
      render(
        <MemoryRouter initialEntries={["/terminals"]}>
          <SpeechHostProvider
            sessionOf={() => undefined}
            isSessionOpen={() => true}
            focusedCell={{
              read: () => null,
              readStandalone: () => focused,
              subscribe: (onChange) => {
                onFocusChange = onChange;
                return () => {};
              },
            }}
            drawerVisible={false}
            onArrival={vi.fn()}
            answerWaiting={{
              transport: () => {},
              transportBack: (_sessionId, { hasOlderAnswer }) =>
                hasOlderAnswer ? "moved" : "none",
              transportForward: () => "moved",
              snapshot: () => ({ waiting: false, pending: false }),
            }}
            voiceFor={() => "a-voice"}
            languageFor={() => "en"}
          >
            <Navigator />
          </SpeechHostProvider>
        </MemoryRouter>,
      );
      // The standalone page's focused cell, read once the route is known.
      expect(lookedAt()).toBe("cell-a");

      // A focus change the port reports.
      focused = "cell-b";
      act(() => onFocusChange());
      expect(lookedAt()).toBe("cell-b");

      // A hidden tab looks at nothing; coming back looks again.
      visibility = "hidden";
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(lookedAt()).toBeNull();
      visibility = "visible";
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(lookedAt()).toBe("cell-b");

      // A route with no cell on screen.
      act(() => navigate("/"));
      expect(lookedAt()).toBeNull();
    } finally {
      visibilitySpy.mockRestore();
    }
  });

  describe("alerts for a cell that is not looked at", () => {
    /**
     * The standalone page with `cell-a` focused and `cell-b` listed but not
     * looked at. Returns the focus port's levers and the host's latest args.
     */
    function mountLookingAtCellA() {
      const focus = { current: "cell-a" as string | null, changed: () => {} };
      render(
        <MemoryRouter initialEntries={["/terminals"]}>
          <SpeechHostProvider
            sessionOf={(sessionId) =>
              sessionId === "cell-b" ? { project: "beta", name: "agent two" } : undefined
            }
            isSessionOpen={() => true}
            focusedCell={{
              read: () => null,
              readStandalone: () => focus.current,
              subscribe: (onChange) => {
                focus.changed = onChange;
                return () => {};
              },
            }}
            drawerVisible={false}
            onArrival={vi.fn()}
            answerWaiting={{
              transport: () => {},
              transportBack: () => "none",
              transportForward: () => "moved",
              snapshot: () => ({ waiting: false, pending: false }),
            }}
            voiceFor={() => "a-voice"}
            languageFor={() => "en"}
          >
            {null}
          </SpeechHostProvider>
        </MemoryRouter>,
      );
      return { focus, hostArgs: () => seen.hostArgs.at(-1) };
    }

    it("a run on a cell that is not looked at raises no speaking alert", () => {
      const { hostArgs } = mountLookingAtCellA();
      const onRunChange = hostArgs()?.onRunChange as (event: SpeechRunEvent) => void;

      // Manual and autoplay runs reach the provider as the same event.
      act(() => onRunChange({ type: "start", sessionId: "cell-b" }));

      expect(getAlertsSnapshot().map((entry) => entry.id)).not.toContain("speech-speaking");
      expect(getAlertsSnapshot()).toEqual([]);
    });

    it("an arriving answer still raises the answer alert", () => {
      const { hostArgs } = mountLookingAtCellA();
      const onAnswer = hostArgs()?.onAnswer as (utterance: Utterance, recovered: boolean) => void;

      act(() => onAnswer({ id: "u-1", sessionId: "cell-b", text: "Done.", at: 1 }, false));

      expect(getAlertsSnapshot()).toEqual([
        expect.objectContaining({ id: "answer-cell-b", project: "beta", detail: "Done." }),
      ]);
    });

    it("a focus change still updates the looked-at cell", () => {
      const { focus, hostArgs } = mountLookingAtCellA();
      expect(hostArgs()?.lookedAtSessionId).toBe("cell-a");

      focus.current = "cell-b";
      act(() => focus.changed());

      expect(hostArgs()?.lookedAtSessionId).toBe("cell-b");
    });
  });

  describe("the way back to a page", () => {
    const PAGE = "doc:acme/notes/page.md";
    const STARTED = "/project/acme/notes?file=notes%2Fpage.md";
    const ELSEWHERE = "/project/demo/iterm";

    /** The panel at `STARTED`, and what a press on the player's label reads and moves. */
    function mountPanel() {
      const panel = {
        pages: null as PageSpeech | null,
        port: null as PlayerSourcePort | null,
        navigate: null as NavigateFunction | null,
        at: "",
        locationKey: "",
      };
      function Probe() {
        panel.pages = usePageSpeech();
        panel.port = useContext(PlayerContext)?.port ?? null;
        panel.navigate = useNavigate();
        const { pathname, search, key } = useLocation();
        panel.at = pathname + search;
        panel.locationKey = key;
        return null;
      }
      render(
        <MemoryRouter initialEntries={[STARTED]}>
          <SpeechHostProvider
            sessionOf={() => undefined}
            isSessionOpen={() => true}
            focusedCell={{ read: () => null, readStandalone: () => null, subscribe: () => () => {} }}
            drawerVisible={false}
            onArrival={vi.fn()}
            answerWaiting={{
              transport: () => {},
              transportBack: () => "none",
              transportForward: () => "moved",
              snapshot: () => ({ waiting: false, pending: false }),
            }}
            voiceFor={() => "a-voice"}
            languageFor={() => "en"}
          >
            <Probe />
          </SpeechHostProvider>
        </MemoryRouter>,
      );
      const forgotten = seen.hostArgs.at(-1)?.onPageForgotten as (key: string) => void;
      return {
        panel,
        speak: () => panel.pages!.speakDocument({ key: PAGE, text: "Hello." }),
        go: (to: string) => act(() => void panel.navigate!(to)),
        pressLabel: () => act(() => panel.port!.openSource(PAGE)),
        /** The host's word that the page's run ended. */
        endRun: () => forgotten(PAGE),
      };
    }

    it("a page left behind still exists for the player", () => {
      const { panel, speak, go, endRun } = mountPanel();
      expect(panel.port!.sourceFor(PAGE).exists).toBe(false);
      speak();
      // Its viewer goes with the route; its run does not.
      go(ELSEWHERE);
      expect(panel.port!.sourceFor(PAGE).exists).toBe(true);

      endRun();
      expect(panel.port!.sourceFor(PAGE).exists).toBe(false);
    });

    it("pressing the label of a page left behind navigates to where it was started", () => {
      const { panel, speak, go, pressLabel } = mountPanel();
      speak();
      go(ELSEWHERE);

      pressLabel();

      expect(panel.at).toBe(STARTED);
      // Playback is not touched: nothing is started again, nothing stopped.
      expect(seen.host.speakDocument).toHaveBeenCalledTimes(1);
      expect(seen.host.stopDocument).not.toHaveBeenCalled();
    });

    it("a page left behind in the same tab under another file is led back to", () => {
      const { panel, speak, go, pressLabel } = mountPanel();
      speak();
      // The same pathname: only the search says which file the tab shows.
      go("/project/acme/notes?file=notes%2Fother.md");

      pressLabel();

      expect(panel.at).toBe(STARTED);
    });

    it("pressing the label of a page on screen navigates nowhere", () => {
      const { panel, speak, go, pressLabel } = mountPanel();
      speak();
      // Shown again somewhere its key does not say: a project tab, a pull request.
      go(ELSEWHERE);
      const unregister = registerPlayerSlot(PAGE, document.createElement("div"));
      const before = panel.locationKey;

      pressLabel();

      unregister();
      expect(panel.at).toBe(ELSEWHERE);
      expect(panel.locationKey).toBe(before);
    });

    it("the start address goes with the run", () => {
      const { panel, speak, go, pressLabel, endRun } = mountPanel();
      speak();
      go(ELSEWHERE);
      // Started again from here: this address replaces the first.
      speak();
      go("/terminals");
      pressLabel();
      expect(panel.at).toBe(ELSEWHERE);

      go("/terminals");
      endRun();
      pressLabel();
      expect(panel.at).toBe("/terminals");
    });
  });

  describe("the way back to a terminal", () => {
    const LAST = "/project/acme/plans?file=x.md";
    const ELSEWHERE = "/project/demo/iterm";
    const TERMINALS = "/project/acme/iterm";

    afterEach(() => clearPreference(preferences.lastPath, "acme"));

    /** Another project's iTerm tab; acme's last tab is a plan, and its focus another cell. */
    function mountElsewhere(drawerReady: boolean) {
      writeLastPath("acme", LAST);
      writeTerminalFocus("acme", "cell-other");
      const panel = { port: null as PlayerSourcePort | null, at: "", locationKey: "" };
      function Probe() {
        panel.port = useContext(PlayerContext)?.port ?? null;
        const { pathname, search, key } = useLocation();
        panel.at = pathname + search;
        panel.locationKey = key;
        return null;
      }
      const ui = (ready: boolean) => (
        <MemoryRouter initialEntries={[ELSEWHERE]}>
          <SpeechHostProvider
            sessionOf={(id) => (id === "cell-a" ? { project: "acme", name: "agent" } : undefined)}
            isSessionOpen={() => true}
            focusedCell={{ read: () => null, readStandalone: () => null, subscribe: () => () => {} }}
            drawerVisible={false}
            drawerReady={ready}
            onArrival={vi.fn()}
            answerWaiting={{
              transport: () => {},
              transportBack: () => "none",
              transportForward: () => "moved",
              snapshot: () => ({ waiting: false, pending: false }),
            }}
            voiceFor={() => "a-voice"}
            languageFor={() => "en"}
          >
            <Probe />
          </SpeechHostProvider>
        </MemoryRouter>
      );
      const { rerender } = render(ui(drawerReady));
      return {
        panel,
        setDrawerReady: (ready: boolean) => rerender(ui(ready)),
        pressLabel: () => act(() => panel.port!.openSource("cell-a")),
      };
    }

    it("pressing a terminal's label from another project's iTerm tab opens the project's last tab", () => {
      const { panel, pressLabel } = mountElsewhere(true);

      pressLabel();

      expect(panel.at).toBe(LAST);
      expect(readTerminalFocus("acme")).toBe("cell-a");
      // Playback is not touched: nothing is started again, nothing stopped.
      expect(seen.host.onSpeak).not.toHaveBeenCalled();
      expect(seen.host.onStop).not.toHaveBeenCalled();
    });

    it("pressing a terminal's label with the drawer closed opens the iTerm tab", () => {
      const { panel, pressLabel } = mountElsewhere(false);
      pressLabel();
      expect(panel.at).toBe(TERMINALS);
      expect(readTerminalFocus("acme")).toBe("cell-a");
    });

    it("a drawer closed after mount is seen by the next press", () => {
      const { panel, setDrawerReady, pressLabel } = mountElsewhere(true);
      setDrawerReady(false);
      pressLabel();
      expect(panel.at).toBe(TERMINALS);
    });

    it("a cell in view is focused without a navigation", () => {
      const { panel, pressLabel } = mountElsewhere(true);
      const unregister = registerPlayerSlot("cell-a", document.createElement("div"));
      const before = panel.locationKey;

      pressLabel();

      unregister();
      expect(panel.at).toBe(ELSEWHERE);
      expect(panel.locationKey).toBe(before);
      expect(readTerminalFocus("acme")).toBe("cell-a");
    });

    it("clicking an answer alert opens the project's last tab", () => {
      const { panel } = mountElsewhere(true);
      const onAnswer = seen.hostArgs.at(-1)?.onAnswer as (u: Utterance, recovered: boolean) => void;
      act(() => onAnswer({ id: "u-1", sessionId: "cell-a", text: "Done.", at: 1 }, false));

      act(() => userActivateAlert("answer-cell-a"));

      expect(panel.at).toBe(LAST);
      expect(readTerminalFocus("acme")).toBe("cell-a");
    });
  });

  it("usePageSpeech throws without a provider", () => {
    function Reader() {
      usePageSpeech();
      return null;
    }
    // React reports the render error on the console as well as throwing it.
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(() => render(<Reader />)).toThrow(/usePageSpeech: no <SpeechHostProvider>/);
    quiet.mockRestore();
  });
});
