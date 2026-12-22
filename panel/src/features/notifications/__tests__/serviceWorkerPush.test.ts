/**
 * A push arriving at the REAL `public/sw.js`, loaded into a sandbox with a fake
 * `self`, network and canvas. No panel page runs when a push arrives, so what
 * the worker shows is all the user gets.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deferred } from "./fakePushBrowser";

// panel/public/sw.js, four levels above `src/features/notifications/__tests__/`.
const swPath = resolve(__dirname, "../../../../public/sw.js");

const ORIGIN = "https://panel.example.ts.net";
const MARK_URL = "/api/push/icon/demo";
const PNG_BYTES = [0x89, 0x50, 0x4e, 0x47];
const PNG_DATA_URL = `data:image/png;base64,${btoa(String.fromCharCode(...PNG_BYTES))}`;

const PAYLOAD = {
  title: "demo",
  body: "Terminal 1\nAll done.",
  tag: "s1",
  data: { sessionId: "s1", project: "demo" },
};

type ShownOptions = Record<string, unknown> & { icon?: string; badge?: string };
type FakeFetch = (url: string, init?: { signal?: AbortSignal }) => Promise<unknown>;

const never = () => new Promise<never>(() => {});

function pngResponse(extra: Record<string, unknown> = {}) {
  return {
    ok: true,
    headers: new Headers({ "content-type": "image/png" }),
    arrayBuffer: () => Promise.resolve(new Uint8Array(PNG_BYTES).buffer),
    ...extra,
  };
}

/** Records what is drawn; `convertToBlob` yields the same bytes as the network. */
function fakeCanvas() {
  const drawn: { text: string; background: unknown; ink: unknown }[] = [];
  let background: unknown;
  class OffscreenCanvas {
    getContext() {
      return {
        fillStyle: "",
        fillRect() {
          background = this.fillStyle;
        },
        fillText(text: string) {
          drawn.push({ text, background, ink: this.fillStyle });
        },
      };
    }
    convertToBlob() {
      return Promise.resolve(new Blob([new Uint8Array(PNG_BYTES)], { type: "image/png" }));
    }
  }
  return { OffscreenCanvas, drawn };
}

/** Loads the shipped worker against fake globals and returns a push dispatcher. */
function loadWorker(
  options: {
    windows?: { url: string; visibilityState: string }[] | Error;
    fetch?: FakeFetch;
    OffscreenCanvas?: unknown;
  } = {},
) {
  const handlers = new Map<string, (event: unknown) => void>();
  const { windows = [] } = options;
  const matchAll = vi.fn(() =>
    windows instanceof Error ? Promise.reject(windows) : Promise.resolve(windows),
  );
  const showNotification = vi.fn((_title: string, _options: ShownOptions) => Promise.resolve());
  const fetch = vi.fn<FakeFetch>(options.fetch ?? (() => Promise.resolve(pngResponse())));
  const self = {
    addEventListener: (type: string, fn: (event: unknown) => void) => handlers.set(type, fn),
    skipWaiting: vi.fn(),
    clients: { matchAll, claim: vi.fn() },
    registration: { showNotification },
    location: { origin: ORIGIN },
  };
  runInNewContext(readFileSync(swPath, "utf8"), {
    self,
    URL,
    console,
    fetch,
    btoa,
    AbortController,
    setTimeout,
    clearTimeout,
    ...(options.OffscreenCanvas ? { OffscreenCanvas: options.OffscreenCanvas } : {}),
  });

  /** Dispatches without waiting; `done` is what the browser keeps the worker alive for. */
  const dispatch = (data: unknown): Promise<unknown> => {
    const handler = handlers.get("push");
    if (!handler) throw new Error("sw.js registers no push handler");
    const waited: Promise<unknown>[] = [];
    handler({ data, waitUntil: (p: Promise<unknown>) => waited.push(p) });
    // Work outside `waitUntil` may be cut off before the notification shows.
    expect(waited).toHaveLength(1);
    return waited[0];
  };
  const push = (payload: unknown) => dispatch({ json: () => payload });

  /** The one notification shown. */
  const shown = () => {
    expect(showNotification).toHaveBeenCalledTimes(1);
    const [title, opts] = showNotification.mock.calls[0];
    return { title, options: opts };
  };

  return { dispatch, push, shown, showNotification, fetch, matchAll };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("push in sw.js", () => {
  it("shows the payload when no panel window is visible", async () => {
    const worker = loadWorker({
      windows: [
        { url: `${ORIGIN}/`, visibilityState: "hidden" },
        { url: "https://other.example/", visibilityState: "visible" },
      ],
    });

    await worker.push(PAYLOAD);

    expect(worker.matchAll).toHaveBeenCalledWith({ type: "window", includeUncontrolled: true });
    const { title, options } = worker.shown();
    expect(title).toBe(PAYLOAD.title);
    expect(options).toMatchObject({
      body: PAYLOAD.body,
      tag: PAYLOAD.tag,
      data: PAYLOAD.data,
      renotify: true,
    });
  });

  it("stays silent while a panel window is visible", async () => {
    const worker = loadWorker({
      windows: [
        { url: `${ORIGIN}/`, visibilityState: "hidden" },
        { url: `${ORIGIN}/project/demo/iterm`, visibilityState: "visible" },
      ],
    });

    await worker.push(PAYLOAD);

    expect(worker.showNotification).not.toHaveBeenCalled();
    // Decided before the icon is loaded, not only after.
    expect(worker.fetch).not.toHaveBeenCalled();
  });

  it("shows the payload when the windows cannot be listed", async () => {
    const worker = loadWorker({ windows: new Error("shutting down") });

    await worker.push(PAYLOAD);

    expect(worker.shown().title).toBe(PAYLOAD.title);
  });

  it("stays silent when a panel window became visible during the icon load", async () => {
    const icon = deferred<unknown>();
    const window = { url: `${ORIGIN}/`, visibilityState: "hidden" };
    const worker = loadWorker({ windows: [window], fetch: () => icon.promise });

    const done = worker.push({ ...PAYLOAD, icon: { url: MARK_URL } });
    await vi.advanceTimersByTimeAsync(0);
    expect(worker.fetch).toHaveBeenCalledTimes(1);
    window.visibilityState = "visible";
    icon.resolve(pngResponse());
    await done;

    expect(worker.showNotification).not.toHaveBeenCalled();
  });

  it("shows the payload when the windows cannot be listed after the icon load", async () => {
    const worker = loadWorker();
    worker.matchAll.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("shutting down"));

    await worker.push(PAYLOAD);

    expect(worker.matchAll).toHaveBeenCalledTimes(2);
    expect(worker.shown().title).toBe(PAYLOAD.title);
  });

  it("passes a loaded mark on as a data URL", async () => {
    const worker = loadWorker();

    await worker.push({ ...PAYLOAD, icon: { url: MARK_URL } });

    expect(worker.fetch.mock.calls.map(([url]) => url)).toEqual([MARK_URL]);
    expect(worker.shown().options.icon).toBe(PNG_DATA_URL);
    // The limit's timer must not outlive the load.
    expect(vi.getTimerCount()).toBe(0);
  });

  it("passes a mark longer than one conversion slice on unchanged", async () => {
    // Over two 8192-byte slices, and never repeating at a slice's distance, so
    // a skipped, doubled or reordered stretch changes the result.
    const bytes = Uint8Array.from({ length: 20_001 }, (_, i) => (i * 31 + (i >> 8) * 7) & 0xff);
    const worker = loadWorker({
      fetch: () => Promise.resolve(pngResponse({ arrayBuffer: () => Promise.resolve(bytes.buffer) })),
    });

    await worker.push({ ...PAYLOAD, icon: { url: MARK_URL } });

    const expected = Buffer.from(bytes).toString("base64");
    // Compared as a boolean: a failure would otherwise print both images.
    expect(worker.shown().options.icon === `data:image/png;base64,${expected}`).toBe(true);
  });

  it("shows without an icon when the mark takes over 2 s", async () => {
    const stalls: FakeFetch[] = [
      never,
      // Headers in time, body never: the limit covers the whole load.
      () => Promise.resolve(pngResponse({ arrayBuffer: never })),
    ];
    for (const fetch of stalls) {
      const worker = loadWorker({ fetch });

      const done = worker.push({ ...PAYLOAD, icon: { url: MARK_URL } });
      await vi.advanceTimersByTimeAsync(1_999);
      expect(worker.showNotification).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await done;

      const { title, options } = worker.shown();
      expect(title).toBe(PAYLOAD.title);
      expect(options).not.toHaveProperty("icon");
      expect(worker.fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
    }
  });

  it("shows without an icon when the mark fails to load", async () => {
    const failures: FakeFetch[] = [
      () => Promise.reject(new TypeError("Failed to fetch")),
      () => {
        throw new Error("fetch threw");
      },
      () => Promise.resolve(pngResponse({ ok: false })),
      () => Promise.resolve(pngResponse({ arrayBuffer: () => Promise.reject(new Error("cut")) })),
      // A page answered in the mark's place is not an image.
      () => Promise.resolve(pngResponse({ headers: new Headers({ "content-type": "text/html" }) })),
    ];
    for (const fetch of failures) {
      const worker = loadWorker({ fetch });

      await worker.push({ ...PAYLOAD, icon: { url: MARK_URL } });

      expect(worker.shown().options).not.toHaveProperty("icon");
    }
  });

  it("draws an emoji mark without a request", async () => {
    const { OffscreenCanvas, drawn } = fakeCanvas();
    const worker = loadWorker({ OffscreenCanvas });

    await worker.push({ ...PAYLOAD, icon: { emoji: "🚀", color: "#123456" } });

    // A glyph without colours of its own takes the ink, which must not be the background.
    expect(drawn).toEqual([{ text: "🚀", background: "#123456", ink: "#fff" }]);
    expect(worker.shown().options.icon).toBe(PNG_DATA_URL);
    expect(worker.fetch).not.toHaveBeenCalled();
  });

  it("shows without an icon when an emoji cannot be drawn", async () => {
    class NoContext {
      getContext() {
        return null;
      }
    }
    for (const OffscreenCanvas of [undefined, NoContext]) {
      const worker = loadWorker({ OffscreenCanvas });

      await worker.push({ ...PAYLOAD, icon: { emoji: "🚀", color: "#123456" } });

      expect(worker.shown().options).not.toHaveProperty("icon");
      expect(worker.fetch).not.toHaveBeenCalled();
    }
  });

  it("falls back to the panel icon without a mark", async () => {
    const worker = loadWorker();
    await worker.push(PAYLOAD);
    expect(worker.fetch.mock.calls.map(([url]) => url)).toEqual(["/icon-192.png"]);
    expect(worker.shown().options.icon).toBe(PNG_DATA_URL);

    const slow = loadWorker({ fetch: never });
    const done = slow.push(PAYLOAD);
    await vi.advanceTimersByTimeAsync(2_000);
    await done;
    expect(slow.shown().options).not.toHaveProperty("icon");
  });

  it("hands the browser no URL to load", async () => {
    const { OffscreenCanvas } = fakeCanvas();
    const icons = [undefined, { url: MARK_URL }, { emoji: "🚀", color: "#123456" }];
    for (const icon of icons) {
      for (const fetch of [undefined, () => Promise.reject(new Error("offline"))]) {
        const worker = loadWorker({ OffscreenCanvas, fetch });

        await worker.push({ ...PAYLOAD, icon });

        const { options } = worker.shown();
        expect(options.badge).toMatch(/^data:image\/png;base64,/);
        const { body, tag, data, renotify, ...rest } = options;
        expect({ body, tag, data, renotify }).toEqual({
          body: PAYLOAD.body,
          tag: PAYLOAD.tag,
          data: PAYLOAD.data,
          renotify: true,
        });
        // Every option that is not the payload's own is an inlined image.
        for (const value of Object.values(rest)) expect(value).toMatch(/^data:/);
      }
    }
  });

  it("shows a plain notification for an unreadable payload", async () => {
    const unreadable: unknown[] = [
      null,
      {
        json: () => {
          throw new SyntaxError("not JSON");
        },
      },
      { json: () => null },
      { json: () => "text" },
      { json: () => ({ title: "demo" }) },
      { json: () => ({ ...PAYLOAD, tag: "" }) },
    ];
    for (const data of unreadable) {
      const worker = loadWorker();

      await worker.dispatch(data);

      const { title, options } = worker.shown();
      expect(title).toBe("Pavilio");
      expect(options.body).toBe("A session needs you");
      // `showNotification` throws on `renotify` with an empty tag.
      expect(options.renotify && !options.tag).toBe(false);
    }
  });
});
