import { renderHook, waitFor, act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  useTerminalSessions,
  readTerminalFocus,
  writeTerminalFocus,
  TERMINAL_FOCUS_EVENT,
  SESSION_MOVED_EVENT,
  type TerminalFocusEventDetail,
} from "../useTerminalSessions";
import { preferences } from "../../../preferences/declarations";
import { writePreference } from "../../../preferences/store";

const session = (id: string, name: string, project = "pavilio") => ({
  id,
  name,
  project,
  cwd: "/tmp",
  pid: 1,
  createdAt: new Date().toISOString(),
});

const SESSIONS = [session("a1", "pavilio-grid"), session("b2", "pavilio-tailscale")];

function mockSessions(list = SESSIONS) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, status: 200, json: async () => list })),
  );
}

/**
 * The focused session names a LIVE SESSION, so `terminal.focus` is
 * `portable: false` and stays in `localStorage` — read and written through the
 * registry rather than a hand-built key.
 */
const readFocus = () => readTerminalFocus("pavilio");
const storeFocus = (id: string | null) => writeTerminalFocus("pavilio", id);

beforeEach(() => {
  localStorage.clear();
  mockSessions();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useTerminalSessions — focus the session actually on screen", () => {
  it("adopts the first session when nothing is stored", async () => {
    const { result } = renderHook(() => useTerminalSessions("pavilio"));
    await waitFor(() => expect(result.current.focusedId).toBe("a1"));
    expect(readFocus()).toBe("a1");
  });

  it("adopts a session when the stored id names one that is gone", async () => {
    // A closed terminal, or a panel restart that handed out new ids.
    storeFocus("stale-id-from-a-previous-run");
    const { result } = renderHook(() => useTerminalSessions("pavilio"));
    await waitFor(() => expect(result.current.focusedId).toBe("a1"));
    expect(readFocus()).toBe("a1");
  });

  it("leaves a stored focus alone when it still names a live session", async () => {
    storeFocus("b2");
    const { result } = renderHook(() => useTerminalSessions("pavilio"));
    await waitFor(() => expect(result.current.sessions).toHaveLength(2));
    expect(result.current.focusedId).toBe("b2");
    expect(readFocus()).toBe("b2");
  });

  it("broadcasts the adopted focus so the sidebar can follow", async () => {
    const seen: TerminalFocusEventDetail[] = [];
    const onFocus = (e: Event) =>
      seen.push((e as CustomEvent<TerminalFocusEventDetail>).detail);
    window.addEventListener(TERMINAL_FOCUS_EVENT, onFocus);
    try {
      renderHook(() => useTerminalSessions("pavilio"));
      await waitFor(() => expect(seen).toContainEqual({ project: "pavilio", sessionId: "a1" }));
    } finally {
      window.removeEventListener(TERMINAL_FOCUS_EVENT, onFocus);
    }
  });

  // Focus on a minimised session restores it (the surface treats it as a pick),
  // so a fallback the user never chose must not land there.
  it("adopts the first visible session, not a minimised one", async () => {
    writePreference(preferences.terminalOrder, ["a1", "b2"], "pavilio");
    writePreference(preferences.terminalMinimised, ["a1"], "pavilio");
    const { result } = renderHook(() => useTerminalSessions("pavilio"));
    await waitFor(() => expect(result.current.focusedId).toBe("b2"));
    expect(result.current.minimisedIds).toEqual(["a1"]);
  });

  it("stays unfocused while the project has no sessions", async () => {
    mockSessions([]);
    const { result } = renderHook(() => useTerminalSessions("pavilio"));
    await act(async () => { await Promise.resolve(); });
    expect(result.current.focusedId).toBeNull();
    expect(readFocus()).toBeNull();
  });
});

describe("useTerminalSessions — superseded session-list responses", () => {
  /** Every GET waits until the test answers it, so responses can land out of order. */
  function deferredSessions() {
    const answers: ((list: ReturnType<typeof session>[]) => void)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise((resolve) => {
            answers.push((list) => resolve({ ok: true, status: 200, json: async () => list }));
          }),
      ),
    );
    return answers;
  }

  it("an older list landing after a newer one is ignored", async () => {
    const answers = deferredSessions();
    const { result } = renderHook(() => useTerminalSessions("pavilio"));
    await waitFor(() => expect(answers).toHaveLength(1));

    // A run launched elsewhere hands focus to a session this list has not fetched yet.
    act(() => {
      window.dispatchEvent(
        new CustomEvent(TERMINAL_FOCUS_EVENT, { detail: { project: "pavilio", sessionId: "c3" } }),
      );
    });
    await waitFor(() => expect(answers).toHaveLength(2));

    await act(async () => answers[1]([...SESSIONS, session("c3", "pavilio-run")]));
    await waitFor(() => expect(result.current.sessions.map((s) => s.id)).toContain("c3"));
    // The GET sent before the create answers last, without the new session.
    await act(async () => answers[0](SESSIONS));

    expect(result.current.sessions.map((s) => s.id)).toEqual(["a1", "b2", "c3"]);
    expect(result.current.focusedId).toBe("c3");
  });

  it("a list asked for the previous project is ignored after a switch", async () => {
    const answers = deferredSessions();
    const { result, rerender } = renderHook(({ project }) => useTerminalSessions(project), {
      initialProps: { project: "pavilio" },
    });
    await waitFor(() => expect(answers).toHaveLength(1));

    // The list is shared across projects, so the switch joins the GET already in
    // flight rather than sending its own; the answer is filtered for the project
    // shown when it lands, never the one that asked.
    rerender({ project: "motyl" });
    const all = [...SESSIONS, session("m1", "motyl-1", "motyl")];
    await act(async () => answers[0](all));
    await waitFor(() => expect(result.current.sessions.map((s) => s.id)).toEqual(["m1"]));
    expect(answers).toHaveLength(1);
  });
});

describe("useTerminalSessions — a failed refresh keeps a launched terminal focused", () => {
  type Answer = { ok: boolean; status: number; list?: ReturnType<typeof session>[]; error?: Error };
  /** Every GET waits until the test answers it with a status, a list, or a network error. */
  function deferredResponses() {
    const answers: ((answer: Answer) => void)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise((resolve, reject) => {
            answers.push(({ ok, status, list, error }) =>
              error ? reject(error) : resolve({ ok, status, json: async () => list ?? [] }),
            );
          }),
      ),
    );
    return answers;
  }

  async function launchUnlisted(answers: ((answer: Answer) => void)[]) {
    const view = renderHook(() => useTerminalSessions("pavilio"));
    await waitFor(() => expect(answers).toHaveLength(1));
    await act(async () => answers[0]({ ok: true, status: 200, list: SESSIONS }));
    await waitFor(() => expect(view.result.current.sessions).toHaveLength(2));
    // A run launched elsewhere hands focus to a session this list has not fetched yet.
    act(() => {
      window.dispatchEvent(
        new CustomEvent(TERMINAL_FOCUS_EVENT, { detail: { project: "pavilio", sessionId: "c3" } }),
      );
    });
    await waitFor(() => expect(answers).toHaveLength(2));
    return view;
  }

  it("a non-2xx refresh keeps focus on the launched session", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const answers = deferredResponses();
    const { result } = await launchUnlisted(answers);

    await act(async () => answers[1]({ ok: false, status: 503 }));

    expect(result.current.focusedId).toBe("c3");
  });

  it("a refresh that throws keeps focus on the launched session", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const answers = deferredResponses();
    const { result } = await launchUnlisted(answers);

    await act(async () => answers[1]({ ok: false, status: 0, error: new Error("offline") }));

    expect(result.current.focusedId).toBe("c3");
  });

  it("a later successful refresh still lacking the session settles focus", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const answers = deferredResponses();
    const { result } = await launchUnlisted(answers);
    await act(async () => answers[1]({ ok: false, status: 503 }));
    expect(result.current.focusedId).toBe("c3");

    act(() => {
      window.dispatchEvent(new CustomEvent(SESSION_MOVED_EVENT));
    });
    await waitFor(() => expect(answers).toHaveLength(3));
    await act(async () => answers[2]({ ok: true, status: 200, list: SESSIONS }));

    await waitFor(() => expect(result.current.focusedId).toBe("a1"));
  });
});
