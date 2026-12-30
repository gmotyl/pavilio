import { describe, it, expect, vi, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { makeSpeech, resetSpeechHarness, synthMock } from "./speech.harness";
import type { AnswerWaitingPort, SpeechHost } from "../useSpeechHost";
import type { SpeechUnit } from "../types";
import { __resetAlertsForTests, getAlertsSnapshot } from "../../alerts/store";
import { preferences } from "../../../preferences/declarations";
import { clearPreference, readPreference } from "../../../preferences/store";

/**
 * The host is stubbed, NOT `usePanelSpeech`: the bar is required to read the
 * panel's one host, and mocking the hook would delete the provider's throw.
 * So the real `SpeechHostProvider` is mounted and only the host it publishes
 * is swapped; the two document-wide hooks it runs are stubbed out.
 */
const stub = vi.hoisted(() => ({ host: null as SpeechHost | null }));

/**
 * The page cache the bar reads its share from, made writable: `share` is what
 * `pageCachedShare` answers for any key, `changed()` is the module announcing
 * an upload landed. Everything else in `pageCache` stays real, so the segment
 * states keep reading it as they do in production.
 */
const cache = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    share: { cached: 0, bytes: 0 },
    listeners,
    changed: () => {
      for (const listener of [...listeners]) listener();
    },
    clearPage: null as unknown as import("vitest").Mock<(docKey: string) => Promise<void>>,
    loadPageList: null as unknown as import("vitest").Mock<(docKey: string) => Promise<boolean>>,
  };
});

vi.mock("../pageCache", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../pageCache")>();
  cache.clearPage = vi.fn(async (_docKey: string) => {});
  cache.loadPageList = vi.fn(async (_docKey: string) => false);
  return {
    ...actual,
    loadPageList: (docKey: string) => cache.loadPageList(docKey),
    pageCachedShare: () => cache.share,
    clearPage: (docKey: string) => cache.clearPage(docKey),
    subscribePageCache: (listener: () => void) => {
      cache.listeners.add(listener);
      const unsubscribe = actual.subscribePageCache(listener);
      return () => {
        cache.listeners.delete(listener);
        unsubscribe();
      };
    },
  };
});

vi.mock("../synth", async (importOriginal) => ({
  ...synthMock(),
  // The real voice resolution: a page's default voice resolves through it.
  resolveSpeechVoice: (await importOriginal<typeof import("../synth")>()).resolveSpeechVoice,
}));
vi.mock("../useSpeechHost", () => {
  const useSpeechHost = () => stub.host;
  return { useSpeechHost, default: useSpeechHost };
});
vi.mock("../useMediaSessionTransport", () => ({ useMediaSessionTransport: () => {} }));
vi.mock("../useSpeechKeys", () => ({ useSpeechKeys: () => {} }));

import { SpeechHostProvider, usePageSpeech } from "../SpeechHostProvider";
import { DocumentSpeechBar } from "../DocumentSpeechBar";
import { SpeechControlBar } from "../../terminal/SpeechControlBar";

const KEY = "doc:pavilio/wiki/page.md";

const answerWaiting: AnswerWaitingPort = {
  transport: () => {},
  transportBack: (_sessionId, { hasOlderAnswer }) => (hasOlderAnswer ? "moved" : "none"),
  transportForward: () => "moved",
  snapshot: () => ({ waiting: false, pending: false }),
};

function Host({ children }: { children: ReactNode }) {
  return (
    <SpeechHostProvider
      sessionOf={() => undefined}
      isSessionOpen={() => false}
      focusedCell={{ read: () => null, readStandalone: () => null, subscribe: () => () => {} }}
      drawerVisible={false}
      onArrival={() => {}}
      answerWaiting={answerWaiting}
      voiceFor={() => "a-voice"}
      languageFor={() => "en"}
    >
      {children}
    </SpeechHostProvider>
  );
}

const unitList = (count: number): SpeechUnit[] =>
  Array.from({ length: count }, (_, i) => {
    const text = `Paragraph ${i + 1}.`;
    return { text, chars: text.length, source: text } as SpeechUnit;
  });

/** Read through `useSyncExternalStore`, so it must be one object, not one per call. */
const PLAYING_FIRST = { unitIndex: 0, unitTime: 0, unitDuration: 2 };

function renderBar(overrides: Partial<SpeechHost>) {
  stub.host = makeSpeech(overrides);
  return render(
    <Host>
      <DocumentSpeechBar docKey={KEY} />
    </Host>,
  );
}

afterEach(() => {
  stub.host = null;
  cache.share = { cached: 0, bytes: 0 };
  cache.clearPage.mockReset();
  cache.clearPage.mockImplementation(async () => {});
  cache.loadPageList.mockReset();
  cache.loadPageList.mockImplementation(async () => false);
  __resetAlertsForTests();
  clearPreference(preferences.speechPageCacheEnabled);
  resetSpeechHarness();
});

const clearButton = () => screen.queryByTestId(`speech-bar-clear-cache-${KEY}`);
const cachedLabel = () => screen.queryByTestId(`speech-bar-cached-${KEY}`);
/** Rendered but disabled: the icon never leaves the row. */
const clearDisabled = () => (clearButton() as HTMLButtonElement | null)?.disabled === true;

describe("DocumentSpeechBar", () => {
  it("the share follows the cache as uploads land", () => {
    cache.share = { cached: 4, bytes: 212 * 1024 };
    renderBar({ stateFor: () => "ready", unitsFor: () => unitList(6) });
    expect(cachedLabel()!.textContent).toBe("4 of 6 cached · 212 KB");
    cache.share = { cached: 5, bytes: 1.25 * 1024 * 1024 };
    act(() => cache.changed());
    expect(cachedLabel()!.textContent).toBe("5 of 6 cached · 1.3 MB");
  });

  it("cache toggle reflects and flips the preference", () => {
    const OTHER = "doc:pavilio/wiki/other.md";
    stub.host = makeSpeech({ stateFor: () => "ready", unitsFor: () => unitList(3) });
    render(
      <Host>
        <DocumentSpeechBar docKey={KEY} />
        <DocumentSpeechBar docKey={OTHER} />
      </Host>,
    );
    const toggle = (key: string) => screen.getByTestId(`speech-bar-page-cache-${key}`);

    // On by default: pressed, green (`data-page-cache="on"`), and the label
    // names the state and what a click does.
    expect(toggle(KEY).getAttribute("aria-pressed")).toBe("true");
    expect(toggle(KEY).getAttribute("data-page-cache")).toBe("on");
    expect(toggle(KEY).getAttribute("aria-label")).toBe("Page cache on — click to turn off");
    expect(toggle(KEY).getAttribute("title")).toBe("Page cache on — click to turn off");
    expect(toggle(KEY).querySelector("svg")).not.toBeNull();

    fireEvent.click(toggle(KEY));
    expect(readPreference(preferences.speechPageCacheEnabled)).toBe(false);
    // Both mounted rows read the flip.
    for (const key of [KEY, OTHER]) {
      expect(toggle(key).getAttribute("aria-pressed")).toBe("false");
      expect(toggle(key).getAttribute("data-page-cache")).toBe("off");
      expect(toggle(key).getAttribute("aria-label")).toBe("Page cache off — click to turn on");
    }

    fireEvent.click(toggle(OTHER));
    expect(readPreference(preferences.speechPageCacheEnabled)).toBe(true);
    expect(toggle(KEY).getAttribute("aria-pressed")).toBe("true");
  });

  it("clear-cache icon is disabled with nothing cached", () => {
    renderBar({ stateFor: () => "ready", unitsFor: () => unitList(3) });

    // Always on the row, so the row never moves; disabled with nothing to clear.
    expect(clearButton()).not.toBeNull();
    expect((clearButton() as HTMLButtonElement).disabled).toBe(true);
    expect(cachedLabel()!.textContent).toBe("0 of 3 cached");

    cache.share = { cached: 1, bytes: 2048 };
    act(() => cache.changed());
    expect((clearButton() as HTMLButtonElement).disabled).toBe(false);
  });

  it("clear-cache icon stops the run and clears the page", async () => {
    cache.share = { cached: 2, bytes: 4096 };
    renderBar({
      stateFor: () => "speaking",
      speakingSessionId: KEY,
      unitsFor: () => unitList(3),
      progressFor: () => PLAYING_FIRST,
    });

    fireEvent.click(clearButton()!);
    expect(stub.host?.onStop).toHaveBeenCalledWith(KEY);
    expect(cache.clearPage).toHaveBeenCalledWith(KEY);
    // Stopped before cleared: the run must not still be reading audio that is
    // being deleted under it.
    expect(vi.mocked(stub.host!.onStop).mock.invocationCallOrder[0]).toBeLessThan(
      cache.clearPage.mock.invocationCallOrder[0],
    );
    await waitFor(() => expect(clearButton()?.hasAttribute("disabled") ?? false).toBe(false));
    expect(getAlertsSnapshot()).toHaveLength(0);
  });

  it("clear cache on a page that is only warming does not stop the answer playing", async () => {
    cache.share = { cached: 2, bytes: 4096 };
    // The page's first unit is warming in the background ("preparing") while
    // a terminal answer owns the player.
    renderBar({
      stateFor: (key) => (key === KEY ? "preparing" : "speaking"),
      speakingSessionId: "cell-a",
      unitsFor: () => unitList(3),
    });

    fireEvent.click(clearButton()!);

    expect(stub.host?.onStop).not.toHaveBeenCalled();
    expect(cache.clearPage).toHaveBeenCalledWith(KEY);
    await waitFor(() => expect(clearButton()?.hasAttribute("disabled") ?? false).toBe(false));
  });

  it("stopPageRuns stops only an open page that owns the player", () => {
    const OTHER = "doc:pavilio/wiki/other.md";
    stub.host = makeSpeech({
      // Both pages read as holding the element; only OTHER's run owns it.
      stateFor: (key) => (key === KEY ? "preparing" : "speaking"),
      speakingSessionId: OTHER,
    });
    let pages: ReturnType<typeof usePageSpeech> | null = null;
    function Probe() {
      pages = usePageSpeech();
      return null;
    }
    render(
      <Host>
        <Probe />
      </Host>,
    );
    act(() => {
      pages!.speakDocument({ key: KEY, text: "Page one." });
      pages!.speakDocument({ key: OTHER, text: "Page two." });
    });

    act(() => pages!.stopPageRuns());
    expect(stub.host.onStop).toHaveBeenCalledTimes(1);
    expect(stub.host.onStop).toHaveBeenCalledWith(OTHER);
  });

  it("stopPageRuns leaves an answer playing while a page only warms", () => {
    stub.host = makeSpeech({
      stateFor: (key) => (key === KEY ? "preparing" : "speaking"),
      speakingSessionId: "cell-a",
    });
    let pages: ReturnType<typeof usePageSpeech> | null = null;
    function Probe() {
      pages = usePageSpeech();
      return null;
    }
    render(
      <Host>
        <Probe />
      </Host>,
    );
    act(() => pages!.speakDocument({ key: KEY, text: "Page one." }));

    act(() => pages!.stopPageRuns());
    expect(stub.host.onStop).not.toHaveBeenCalled();
  });

  it("failed clear keeps the icon enabled and alerts", async () => {
    cache.share = { cached: 2, bytes: 4096 };
    cache.clearPage.mockImplementation(async () => {
      // The local listing is emptied whatever the server said.
      cache.share = { cached: 0, bytes: 0 };
      cache.changed();
      throw new Error("DELETE answered 500");
    });
    renderBar({ stateFor: () => "ready", unitsFor: () => unitList(3) });

    fireEvent.click(clearButton()!);
    // Not playing: nothing to stop, and a cell that speaks must not be silenced.
    expect(stub.host?.onStop).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(getAlertsSnapshot().map(({ kind, title }) => ({ kind, title }))).toEqual([
        { kind: "error", title: "Couldn't clear the cache: DELETE answered 500" },
      ]),
    );
    // 0 cached now, yet the retry stays pressable.
    await waitFor(() => expect((clearButton() as HTMLButtonElement).disabled).toBe(false));
  });

  it("a failed clear re-reads the listing so the clear icon is enabled again", async () => {
    cache.share = { cached: 2, bytes: 4096 };
    cache.clearPage.mockImplementation(async () => {
      // The local listing is emptied whatever the server said.
      cache.share = { cached: 0, bytes: 0 };
      cache.changed();
      throw new Error("DELETE answered 500");
    });
    // The server still holds the audio: the re-read lists it again.
    cache.loadPageList.mockImplementation(async () => {
      cache.share = { cached: 2, bytes: 4096 };
      cache.changed();
      return true;
    });
    renderBar({ stateFor: () => "ready", unitsFor: () => unitList(3) });

    fireEvent.click(clearButton()!);

    await waitFor(() => expect(cache.loadPageList).toHaveBeenCalledWith(KEY));
    await waitFor(() => expect(clearDisabled()).toBe(false));
    expect(cachedLabel()?.textContent).toContain("2 of 3 cached");
  });

  it("a failed clear whose re-read also fails keeps the clear icon enabled until a clear succeeds", async () => {
    cache.share = { cached: 2, bytes: 4096 };
    cache.clearPage.mockImplementationOnce(async () => {
      cache.share = { cached: 0, bytes: 0 };
      cache.changed();
      throw new Error("DELETE answered 500");
    });
    // The re-read failed too: `loadPageList` swallows it, lists nothing and
    // answers that it read nothing.
    cache.loadPageList.mockImplementation(async () => {
      cache.share = { cached: 0, bytes: 0 };
      cache.changed();
      return false;
    });
    renderBar({ stateFor: () => "ready", unitsFor: () => unitList(3) });

    fireEvent.click(clearButton()!);
    await waitFor(() => expect(cache.loadPageList).toHaveBeenCalledWith(KEY));
    await waitFor(() => expect(clearButton()?.hasAttribute("disabled") ?? true).toBe(false));

    // The audio may still be on disk: the retry stays, and the label says so.
    expect(clearDisabled()).toBe(false);
    expect(cachedLabel()?.textContent).toContain("cache state unknown");

    fireEvent.click(clearButton()!);
    await waitFor(() => expect(clearDisabled()).toBe(true));
    expect(cachedLabel()?.textContent).toBe("0 of 3 cached");
  });

  it("a failed clear whose re-read succeeds with an empty listing stops reading as unknown", async () => {
    cache.share = { cached: 2, bytes: 4096 };
    cache.clearPage.mockImplementationOnce(async () => {
      cache.share = { cached: 0, bytes: 0 };
      cache.changed();
      throw new Error("DELETE answered 500");
    });
    // The server answered, and holds nothing for the page.
    cache.loadPageList.mockImplementation(async () => {
      cache.share = { cached: 0, bytes: 0 };
      cache.changed();
      return true;
    });
    renderBar({ stateFor: () => "ready", unitsFor: () => unitList(3) });

    fireEvent.click(clearButton()!);
    await waitFor(() => expect(cache.loadPageList).toHaveBeenCalledWith(KEY));

    await waitFor(() => expect(cachedLabel()?.textContent).toBe("0 of 3 cached"));
    expect(clearDisabled()).toBe(true);
  });

  it("a failed clear stops reading as unknown once a listing comes back with data", async () => {
    cache.share = { cached: 2, bytes: 4096 };
    cache.clearPage.mockImplementationOnce(async () => {
      cache.share = { cached: 0, bytes: 0 };
      cache.changed();
      throw new Error("DELETE answered 500");
    });
    cache.loadPageList.mockImplementation(async () => false);
    renderBar({ stateFor: () => "ready", unitsFor: () => unitList(3) });

    fireEvent.click(clearButton()!);
    await waitFor(() => expect(cachedLabel()?.textContent).toContain("cache state unknown"));

    // A later listing (the next Play) lists the page again.
    act(() => {
      cache.share = { cached: 1, bytes: 2048 };
      cache.changed();
    });
    expect(cachedLabel()?.textContent).toContain("1 of 3 cached");
    // …and then a listing that is truly empty disables the clear icon again.
    act(() => {
      cache.share = { cached: 0, bytes: 0 };
      cache.changed();
    });
    expect(clearDisabled()).toBe(true);
    expect(cachedLabel()?.textContent).toBe("0 of 3 cached");
  });

  it("a successful clear does not re-read the listing", async () => {
    cache.share = { cached: 2, bytes: 4096 };
    renderBar({ stateFor: () => "ready", unitsFor: () => unitList(3) });

    fireEvent.click(clearButton()!);
    await waitFor(() => expect(cache.clearPage).toHaveBeenCalled());
    await waitFor(() => expect(clearButton()?.hasAttribute("disabled") ?? false).toBe(false));

    expect(cache.loadPageList).not.toHaveBeenCalled();
  });

  const players = () => screen.queryAllByRole("group", { name: "Speech player" });
  const stop = () => within(players()[0]).getByTestId(/^speech-player-stop-/);

  it("a speaking page has the player in its row", () => {
    renderBar({ speakingSessionId: KEY, unitsFor: () => unitList(3) });
    expect(players()).toHaveLength(1);
    // Between the cached share and the clear-cache icon, and nothing floats.
    expect(cachedLabel()!.nextElementSibling).toBe(players()[0]);
    expect(players()[0].nextElementSibling).toBe(clearButton());
    expect(screen.queryByTestId("player-window-slot")).toBeNull();
  });

  it("Stop is named for a page", () => {
    renderBar({ speakingSessionId: KEY });
    expect(screen.getByTestId(`document-speech-bar-${KEY}`)).toContainElement(stop());
    expect(stop()).toHaveAccessibleName("Stop — done with this page");

    // The page not on screen: the window slot, which names its source.
    cleanup();
    stub.host = makeSpeech({ speakingSessionId: KEY });
    render(<Host>{null}</Host>);
    expect(players()).toHaveLength(1);
    expect(screen.getByTestId("player-window-slot")).toContainElement(stop());
    expect(players()[0]).toHaveTextContent("page.md");
    expect(stop()).toHaveAccessibleName("Stop — done with this page");
  });

  it("the cell bar has no cache controls", () => {
    const CELL = "cell-a";
    // Whatever the cache would say, the cell bar never asks it.
    cache.share = { cached: 3, bytes: 9000 };
    render(
      <SpeechControlBar
        sessionId={CELL}
        speech={makeSpeech({ stateFor: () => "ready", unitsFor: () => unitList(3) })}
        answerOpen={false}
        onToggleAnswer={() => {}}
        send={() => true}
      />,
    );

    expect(screen.getByTestId(`speech-bar-play-${CELL}`)).toBeEnabled();
    expect(screen.queryByTestId(`speech-bar-cached-${CELL}`)).toBeNull();
    expect(screen.queryByTestId(`speech-bar-clear-cache-${CELL}`)).toBeNull();
    expect(screen.queryByText(/cached/)).toBeNull();
    expect(screen.queryByText("Clear cache")).toBeNull();
  });
});
