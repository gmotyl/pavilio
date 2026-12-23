import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bool, num } from "../codecs";
import { definePreference } from "../types";
import {
  PREFERENCE_PATCH_DEBOUNCE_MS,
  __resetPreferenceStoreForTests,
  preferenceSaved,
  readPreference,
  subscribePreference,
  writePreference,
} from "../store";

/**
 * Where a write and a refetch meet.
 *
 * `store.test.ts` covers a write on its own and `usePreference.test.tsx` the
 * rendering; neither drives a `preferences-change` frame *while* a PATCH is
 * outstanding, which is where the document and the session can diverge. The
 * realtime channel is mocked — jsdom has no WebSocket, and the store only cares
 * that frames arrive.
 */
const { frameListeners } = vi.hoisted(() => ({
  frameListeners: new Set<(frame: { type: string; [key: string]: unknown }) => void>(),
}));

vi.mock("../../features/realtime/channel", () => ({
  subscribeRealtime: (listener: (frame: { type: string; [key: string]: unknown }) => void) => {
    frameListeners.add(listener);
    return () => frameListeners.delete(listener);
  },
}));

type PrefGlobals = { __PAVILIO_PREFS__?: Record<string, unknown> };
const globals = globalThis as unknown as PrefGlobals;

const portableWidth = definePreference({
  key: "test.width",
  scope: "global",
  default: 240,
  codec: num,
  portable: true,
});

const portableFlag = definePreference({
  key: "test.flag",
  scope: "global",
  default: true,
  codec: bool,
  portable: true,
});

/** The body `GET /api/preferences.js` serves for `doc`. */
function scriptBody(doc: Record<string, unknown>): string {
  return `window.__PAVILIO_PREFS__ = ${JSON.stringify(doc)};\nwindow.__PAVILIO_HOME__ = "/root";\n`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** One debounce window plus slack — long enough for the PATCH to have left. */
function afterDebounce(): Promise<void> {
  return sleep(PREFERENCE_PATCH_DEBOUNCE_MS + 60);
}

/** Wake the store with a `preferences-change` frame and let the refetch land. */
async function deliverFrame(keys: string[]): Promise<void> {
  for (const listener of [...frameListeners]) listener({ type: "preferences-change", keys });
  await sleep(0);
}

/** Keeps the store attached to the mocked channel for the length of a test. */
function attach(): () => void {
  return subscribePreference(portableFlag, undefined, () => {});
}

beforeEach(() => {
  globals.__PAVILIO_PREFS__ = { version: 1 };
});

afterEach(() => {
  delete globals.__PAVILIO_PREFS__;
  __resetPreferenceStoreForTests();
  frameListeners.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a refetch racing a write", () => {
  it("does not clobber a write whose PATCH is still in flight", async () => {
    // The server has not applied the PATCH yet — it is still holding it — so
    // the document it serves is the pre-PATCH one. Nothing but the store's own
    // memory knows about the new width.
    let releasePatch!: () => void;
    const held = new Promise<void>((resolve) => {
      releasePatch = resolve;
    });
    const serverDoc: Record<string, unknown> = { version: 1 };
    const patched: Array<Record<string, unknown>> = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/preferences.js") {
          return new Response(scriptBody(serverDoc), { status: 200 });
        }
        patched.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        await held;
        Object.assign(serverDoc, patched.at(-1));
        return new Response('{"ok":true}', { status: 200 });
      }),
    );
    const unsubscribe = attach();

    writePreference(portableWidth, 512);
    await afterDebounce();
    // Flushed: `pending` is empty, the PATCH is in flight and unacked.
    expect(patched).toEqual([{ "test.width": 512 }]);

    // A frame for an UNRELATED key — so nothing re-renders to expose the loss.
    await deliverFrame(["something.else"]);

    expect(readPreference(portableWidth)).toBe(512);
    expect(globals.__PAVILIO_PREFS__?.["test.width"]).toBe(512);

    releasePatch();
    await sleep(0);
    unsubscribe();
  });

  it("does not clobber a write whose ack landed after the refetch was answered", async () => {
    // The mirror of the test above, on the far side of the ack. The server
    // answers the GET from the document as it stands BEFORE the PATCH is
    // applied, the PATCH then acks (so `inFlightKeys` drops the key), and only
    // afterwards does that stale GET resolve. An overlay that consults only
    // `pendingKeys` and `inFlightKeys` finds the key in neither and writes the
    // server's older value into `__PAVILIO_PREFS__`, erasing a write this page
    // is still showing.
    let releaseGet!: () => void;
    const heldGet = new Promise<void>((resolve) => {
      releaseGet = resolve;
    });
    let releasePatch!: () => void;
    const heldPatch = new Promise<void>((resolve) => {
      releasePatch = resolve;
    });
    const serverDoc: Record<string, unknown> = { version: 1, "test.width": 240 };

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/preferences.js") {
          const served = { ...serverDoc };
          await heldGet;
          return new Response(scriptBody(served), { status: 200 });
        }
        await heldPatch;
        Object.assign(serverDoc, JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response('{"ok":true}', { status: 200 });
      }),
    );
    const unsubscribe = attach();

    globals.__PAVILIO_PREFS__ = { version: 1, "test.width": 240 };
    writePreference(portableWidth, 512);
    await afterDebounce();

    // The frame names an UNRELATED key, so nothing re-renders to expose the
    // loss: the document is corrupted in silence.
    await deliverFrame(["something.else"]);
    releasePatch();
    await sleep(0);
    releaseGet();
    await sleep(0);

    expect(globals.__PAVILIO_PREFS__?.["test.width"]).toBe(512);
    expect(readPreference(portableWidth)).toBe(512);
    unsubscribe();
  });

  it("stops shielding an acked key once a later refetch has asked for it", async () => {
    // The other direction: protection past the ack must expire, or a genuine
    // change made in another tab could never reach this page again. The first
    // refetch after the ask is the one entitled to speak for the key.
    const serverDoc: Record<string, unknown> = { version: 1 };

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/preferences.js") {
          return new Response(scriptBody(serverDoc), { status: 200 });
        }
        Object.assign(serverDoc, JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response('{"ok":true}', { status: 200 });
      }),
    );
    const unsubscribe = attach();

    writePreference(portableWidth, 512);
    await afterDebounce();
    expect(readPreference(portableWidth)).toBe(512);

    // Another tab moves the same key.
    serverDoc["test.width"] = 800;
    await deliverFrame(["test.width"]);
    expect(readPreference(portableWidth)).toBe(800);

    // And again, to prove the first refetch cleared the shield rather than
    // merely outlasting it.
    serverDoc["test.width"] = 900;
    await deliverFrame(["test.width"]);
    expect(readPreference(portableWidth)).toBe(900);
    unsubscribe();
  });

  it("the newest refetch wins, however slowly the older one answers", async () => {
    // Two frames, two unsequenced fetches. The first answers last and with the
    // older document; taking it would walk the store backwards.
    let releaseFirst!: () => void;
    const first = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let call = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url !== "/api/preferences.js") return new Response('{"ok":true}', { status: 200 });
        call += 1;
        if (call === 1) {
          await first;
          return new Response(scriptBody({ version: 1, "test.flag": false }), { status: 200 });
        }
        return new Response(scriptBody({ version: 1, "test.flag": true }), { status: 200 });
      }),
    );
    const unsubscribe = attach();

    await deliverFrame(["test.flag"]);
    await deliverFrame(["test.flag"]);
    expect(call).toBe(2);

    releaseFirst();
    await sleep(10);

    expect(readPreference(portableFlag)).toBe(true);
    unsubscribe();
  });
});

describe("unsubscribing", () => {
  it("is idempotent — a second call cannot detach a later subscriber", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response('{"ok":true}', { status: 200 })),
    );
    const first = vi.fn();
    const second = vi.fn();

    const off = subscribePreference(portableFlag, undefined, first);
    off();
    // The set for this key was dropped when it emptied, so this subscriber gets
    // a brand-new one. A stale unsubscribe still holds the old set.
    subscribePreference(portableFlag, undefined, second);
    off();

    writePreference(portableFlag, false);
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });
});

describe("a failed PATCH", () => {
  it("is re-sent by the next flush, alongside whatever else is pending", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const patched: Array<Record<string, unknown>> = [];
    let fail = true;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        patched.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        if (fail) throw new TypeError("Failed to fetch");
        return new Response('{"ok":true}', { status: 200 });
      }),
    );

    writePreference(portableWidth, 512);
    await afterDebounce();
    expect(patched).toEqual([{ "test.width": 512 }]);
    expect(warn).toHaveBeenCalled();

    fail = false;
    writePreference(portableFlag, false);
    await afterDebounce();

    // The lost key rides along: without this it stays divergent for the whole
    // session and silently reverts on the next reload.
    expect(patched.at(-1)).toEqual({ "test.width": 512, "test.flag": false });
  });

  it("is re-sent at its latest value, never the one that was superseded", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const patched: Array<Record<string, unknown>> = [];
    let fail = true;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        patched.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        if (fail) throw new TypeError("Failed to fetch");
        return new Response('{"ok":true}', { status: 200 });
      }),
    );

    writePreference(portableWidth, 512);
    await afterDebounce();
    expect(patched).toEqual([{ "test.width": 512 }]);

    fail = false;
    writePreference(portableWidth, 640);
    await afterDebounce();

    // A retry queue that replayed the old *body* would resurrect 512.
    expect(patched.at(-1)).toEqual({ "test.width": 640 });
    expect(readPreference(portableWidth)).toBe(640);
    expect(warn).toHaveBeenCalled();
  });
});

describe("writes while a PATCH is on its way", () => {
  type End = "accept" | "refuse" | "fail";

  /** Holds every PATCH until told how it ends; an unanswered one ends with its abort. */
  function heldServer() {
    const serverDoc: Record<string, unknown> = { version: 1 };
    const sent: {
      body: Record<string, unknown>;
      signal?: AbortSignal | null;
      apply: () => void;
      end: (how: End) => Promise<void>;
    }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        if (url === "/api/preferences.js") return Promise.resolve(new Response(scriptBody(serverDoc)));
        return new Promise<Response>((resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          const apply = () => void Object.assign(serverDoc, body);
          sent.push({
            body,
            signal: init?.signal,
            apply,
            end: (how) => {
              if (how === "accept") {
                apply();
                resolve(new Response('{"ok":true}'));
              } else if (how === "refuse") {
                resolve(Response.json({ ok: false, failedKeys: Object.keys(body) }, { status: 503 }));
              } else reject(new TypeError("Failed to fetch"));
              return tick();
            },
          });
        });
      }),
    );
    return { serverDoc, sent };
  }
  const tick = async (ms = 0) => void (await vi.advanceTimersByTimeAsync(ms));
  const flushed = () => tick(PREFERENCE_PATCH_DEBOUNCE_MS);
  async function frame(key: string) {
    for (const listener of [...frameListeners]) listener({ type: "preferences-change", keys: [key] });
    await tick();
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    __resetPreferenceStoreForTests();
    const timersLeft = vi.getTimerCount();
    vi.useRealTimers();
    expect(timersLeft).toBe(0); // also with a PATCH still on its way
  });

  it("wait for its end and then go out merged, with their latest values", async () => {
    const { sent } = heldServer();
    writePreference(portableWidth, 300);
    await flushed();
    writePreference(portableWidth, 400);
    await flushed();
    writePreference(portableWidth, 450);
    writePreference(portableFlag, false);
    await tick(PREFERENCE_PATCH_DEBOUNCE_MS * 5);
    expect(sent).toHaveLength(1);
    await sent[0].end("accept");
    expect(sent.map((s) => s.body)).toEqual([{ "test.width": 300 }, { "test.width": 450, "test.flag": false }]);
  });

  it("keep their debounce when it ends sooner", async () => {
    const { sent } = heldServer();
    writePreference(portableWidth, 300);
    await flushed();
    writePreference(portableWidth, 400);
    await tick(PREFERENCE_PATCH_DEBOUNCE_MS / 2);
    await sent[0].end("accept");
    // Neither at the answer nor a full window after it.
    await tick(PREFERENCE_PATCH_DEBOUNCE_MS / 2 - 1);
    expect(sent).toHaveLength(1);
    await tick(1);
    expect(sent).toHaveLength(2);
  });

  it("are not replaced by the older value when the server announces it before it answers", async () => {
    const { serverDoc, sent } = heldServer();
    const unsubscribe = attach();
    writePreference(portableWidth, 300);
    await flushed();
    writePreference(portableWidth, 400);
    await flushed();
    expect(sent).toHaveLength(1); // so the older one cannot be applied last
    sent[0].apply();
    await frame("test.width");
    expect(readPreference(portableWidth)).toBe(400);
    const saved = preferenceSaved(portableWidth);

    await sent[0].end("accept");
    await frame("test.width");
    expect(readPreference(portableWidth)).toBe(400);
    expect(sent[1].body).toEqual({ "test.width": 400 });
    await sent[1].end("accept");
    expect(await saved).toBe(true);
    expect(serverDoc["test.width"]).toBe(400);
    unsubscribe();
  });

  it.each<End>(["refuse", "fail"])("go out after it with what it lost (%s), and that is all", async (how) => {
    const { sent } = heldServer();
    writePreference(portableWidth, 300);
    await flushed();
    writePreference(portableFlag, false);
    await flushed();
    await sent[0].end(how);
    expect(sent.at(-1)!.body).toEqual({ "test.width": 300, "test.flag": false });
    await sent[1].end(how);
    // Nothing was written meanwhile, so nothing is tried again.
    expect(vi.getTimerCount()).toBe(0);
    await tick(10 * 60_000);
    expect(sent).toHaveLength(2);
  });

  it("wait for one that is never answered no longer than its limit", async () => {
    const { sent } = heldServer();
    writePreference(portableWidth, 300);
    await flushed();
    writePreference(portableFlag, false);
    await tick(9_999);
    expect(sent).toHaveLength(1);
    await tick(1);
    expect(sent.at(-1)!.body).toEqual({ "test.width": 300, "test.flag": false });
  });

  it("are not touched by one from before the store was reset", async () => {
    const { sent } = heldServer();
    writePreference(portableWidth, 300);
    await flushed();
    __resetPreferenceStoreForTests();
    expect(sent[0].signal?.aborted).toBe(true);
    writePreference(portableFlag, false);
    await flushed();
    expect(sent[1].body).toEqual({ "test.flag": false });
    expect(console.warn).not.toHaveBeenCalled();
    writePreference(portableWidth, 400);
    await flushed();
    expect(sent).toHaveLength(2); // the new one is still on its way
    await sent[1].end("accept");
    expect(sent.at(-1)!.body).toEqual({ "test.width": 400 });
  });

  it.each(["given up", "refused"])("leave another tab's later change alone when it was %s", async (how) => {
    const { serverDoc, sent } = heldServer();
    const unsubscribe = attach();
    writePreference(portableWidth, 300);
    await flushed();
    writePreference(portableWidth, 400);
    await flushed();
    if (how === "refused") await sent[0].end("refuse");
    else await tick(10_000);
    await sent[1].end("accept");

    serverDoc["test.width"] = 500;
    await frame("test.width");
    expect(readPreference(portableWidth)).toBe(500);
    writePreference(portableFlag, false);
    await flushed();
    expect(sent.at(-1)!.body).toEqual({ "test.flag": false });
    await sent.at(-1)!.end("accept");
    expect(serverDoc).toMatchObject({ "test.width": 500, "test.flag": false });
    unsubscribe();
  });
});

describe("a PATCH the server partly refuses", () => {
  it("keeps only the refused keys pending and re-sends them with the next flush", async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const patched: Array<Record<string, unknown>> = [];
      let refuse = true;

      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          patched.push(body);
          if (refuse && "test.width" in body) {
            return new Response(JSON.stringify({ ok: false, failedKeys: ["test.width"] }), { status: 503 });
          }
          return new Response('{"ok":true}', { status: 200 });
        }),
      );

      writePreference(portableWidth, 512);
      writePreference(portableFlag, false);
      await vi.advanceTimersByTimeAsync(PREFERENCE_PATCH_DEBOUNCE_MS + 10);
      expect(patched).toEqual([{ "test.width": 512, "test.flag": false }]);

      // Once the 503 is handled no timer is left armed, at any delay: the
      // refused key waits for the next write.
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(patched).toHaveLength(1);

      // The accepted key is not dragged along; the refused one is.
      refuse = false;
      const other = definePreference({ key: "test.other", scope: "global", default: 0, codec: num, portable: true });
      writePreference(other, 7);
      await vi.advanceTimersByTimeAsync(PREFERENCE_PATCH_DEBOUNCE_MS + 10);
      expect(patched.at(-1)).toEqual({ "test.width": 512, "test.other": 7 });
    } finally {
      vi.useRealTimers();
    }
  });
});

