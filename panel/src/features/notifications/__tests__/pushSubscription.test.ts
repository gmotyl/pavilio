/**
 * The device's push subscription against a fake browser and server
 * (`fakePushBrowser`). Each test loads the module afresh: its state lasts one
 * page load.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deferred, fakePushBrowser, SERVER_KEY, SERVER_KEY_BYTES } from "./fakePushBrowser";

type Browser = ReturnType<typeof fakePushBrowser>;
let browser: Browser;
let warn: ReturnType<typeof vi.spyOn>;

/** A page load: fresh module state, storage and browser kept. */
async function loadPage() {
  vi.resetModules();
  const push = await import("../pushSubscription");
  const { setNotificationsEnabled } = await import("../notificationsEnabled");
  return { ...push, setNotificationsEnabled };
}

async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  browser = fakePushBrowser();
  (await loadPage()).setNotificationsEnabled(true);
});

afterEach(() => {
  browser.restore();
  vi.useRealTimers();
});

describe("subscribing", () => {
  it("subscribes and posts on every load when switched on", async () => {
    const first = await loadPage();
    const seen: string[] = [];
    first.subscribePushState(() => seen.push(first.getPushState()));
    first.syncPushSubscription();
    expect(first.getPushState()).toBe("pending");
    await settle();

    expect(first.getPushState()).toBe("subscribed");
    expect(seen).toEqual(["pending", "subscribed"]);
    expect(browser.pushManager.subscribe).toHaveBeenCalledTimes(1);
    const options = browser.pushManager.subscribe.mock.calls[0][0];
    expect(options).toMatchObject({ userVisibleOnly: true });
    expect([...options.applicationServerKey]).toEqual(SERVER_KEY_BYTES);
    expect(browser.sent("POST")).toEqual([
      expect.objectContaining({
        endpoint: "https://push.example/1",
        keys: { p256dh: "p", auth: "a" },
      }),
    ]);

    // The next load keeps the subscription and posts it again.
    const second = await loadPage();
    expect(second.getPushState()).toBe("off");
    second.syncPushSubscription();
    await settle();
    expect(second.getPushState()).toBe("subscribed");
    expect(browser.pushManager.subscribe).toHaveBeenCalledTimes(1);
    expect(browser.log).toEqual([
      "subscribe https://push.example/1",
      "POST https://push.example/1",
      "POST https://push.example/1",
    ]);
  });

  it("is subscribed only once the server has confirmed", async () => {
    const answer = deferred<Response>();
    const page = await loadPage();
    const respond = browser.request.getMockImplementation()!;
    browser.request.mockImplementation((url, init) =>
      init?.method === "POST" ? answer.promise : respond(url, init),
    );
    page.syncPushSubscription();
    await settle();
    expect(browser.sent("POST")).toHaveLength(1);
    expect(page.getPushState()).toBe("pending");

    answer.resolve(new Response(null, { status: 204 }));
    await settle();
    expect(page.getPushState()).toBe("subscribed");
  });

  it("posts once for concurrent calls", async () => {
    const page = await loadPage();
    page.syncPushSubscription();
    page.syncPushSubscription();
    await settle();
    expect(page.getPushState()).toBe("subscribed");
    expect(browser.sent("POST")).toHaveLength(1);
  });

  it.each([
    "localhost",
    "127.0.0.1",
    "::1",
    "[::1]",
    "192.168.1.20",
    "panel.example.com",
    "panel.example.ts.net.example",
    "panel.examplets.net",
    "ts.net",
  ])("never subscribes on %s", async (hostname) => {
    browser.restore();
    browser = fakePushBrowser({ hostname });
    const leftover = browser.hold(SERVER_KEY_BYTES);
    const page = await loadPage();
    page.syncPushSubscription();
    page.recheckPushSubscription();
    await settle();
    page.setNotificationsEnabled(false);
    page.syncPushSubscription();
    page.recheckPushSubscription();
    await settle();

    expect(page.getPushState()).toBe("local");
    expect(browser.pushManager.getSubscription).not.toHaveBeenCalled();
    expect(browser.pushManager.subscribe).not.toHaveBeenCalled();
    expect(browser.held()).toBe(leftover);
    expect(browser.request).not.toHaveBeenCalled();
  });

  it.each(["Panel.Example.TS.NET", "panel.example.ts.net."])(
    "subscribes on a tailnet name spelled %s",
    async (hostname) => {
      browser.restore();
      browser = fakePushBrowser({ hostname });
      const page = await loadPage();
      page.syncPushSubscription();
      await settle();
      expect(page.getPushState()).toBe("subscribed");
      expect(browser.sent("POST")).toHaveLength(1);
    },
  );

  it("replaces a subscription made with another key", async () => {
    // Same length, a longer one, and a browser that does not say.
    for (const key of [[1, 2, 3, 4, 5], [...SERVER_KEY_BYTES, 0], null]) {
      const old = browser.hold(key);
      browser.log.length = 0;
      const page = await loadPage();
      page.syncPushSubscription();
      await settle();

      expect(page.getPushState()).toBe("subscribed");
      const held = browser.held()!;
      expect(held.endpoint).not.toBe(old.endpoint);
      expect(browser.log).toEqual([
        `unsubscribe ${old.endpoint}`,
        `subscribe ${held.endpoint}`,
        `POST ${held.endpoint}`,
      ]);
    }
  });

  it("fails without throwing when a step is refused", async () => {
    const respond = browser.request.getMockImplementation()!;
    const refusals: (() => void)[] = [
      () => browser.request.mockRejectedValueOnce(new TypeError("Failed to fetch")),
      () => browser.request.mockResolvedValueOnce(new Response("<html>", { status: 200 })),
      () => browser.pushManager.subscribe.mockRejectedValueOnce(new Error("no push service")),
      () =>
        browser.request.mockImplementation(async (url, init) =>
          init?.method === "POST" ? new Response(null, { status: 401 }) : respond(url, init),
        ),
    ];
    for (const refuse of refusals) {
      refuse();
      const page = await loadPage();
      page.syncPushSubscription();
      await settle();
      expect(page.getPushState()).toBe("failed");
    }
    expect(warn).toHaveBeenCalledTimes(refusals.length);
  });

  it("fails when the browser has no push", async () => {
    Reflect.deleteProperty(window, "PushManager");
    const noPush = await loadPage();
    noPush.syncPushSubscription();
    expect(noPush.getPushState()).toBe("failed");

    Reflect.deleteProperty(navigator, "serviceWorker");
    const noWorker = await loadPage();
    noWorker.syncPushSubscription();
    await settle();
    expect(noWorker.getPushState()).toBe("failed");
    expect(browser.request).not.toHaveBeenCalled();
  });

  it("does not subscribe without permission", async () => {
    vi.stubGlobal("Notification", { permission: "denied" });
    const page = await loadPage();
    page.syncPushSubscription();
    await settle();
    expect(page.getPushState()).toBe("off");
    expect(browser.pushManager.subscribe).not.toHaveBeenCalled();
  });

  it("gives up on a worker that never becomes ready", async () => {
    browser.container.ready = new Promise(() => {});
    const page = await loadPage();
    page.syncPushSubscription();
    await vi.advanceTimersByTimeAsync(page.STEP_LIMIT_MS - 1);
    expect(page.getPushState()).toBe("pending");
    await vi.advanceTimersByTimeAsync(1);
    expect(page.getPushState()).toBe("failed");
  });

  it("takes up a subscription the push service made too late", async () => {
    const slow = deferred<void>();
    const subscribe = browser.pushManager.subscribe.getMockImplementation()!;
    browser.pushManager.subscribe.mockImplementationOnce(async (options) => {
      await slow.promise;
      return subscribe(options);
    });
    const page = await loadPage();
    page.syncPushSubscription();
    await vi.advanceTimersByTimeAsync(page.STEP_LIMIT_MS);
    expect(page.getPushState()).toBe("failed");

    slow.resolve();
    await settle();
    expect(page.getPushState()).toBe("subscribed");
    expect(browser.stored).toEqual(new Set([browser.held()!.endpoint]));
  });

  it("subscribes when the outdated subscription is removed too late", async () => {
    const old = browser.hold([1, 2, 3, 4, 5]);
    const { unsubscribe } = old;
    const slow = deferred<void>();
    old.unsubscribe = async () => {
      await slow.promise;
      return unsubscribe();
    };
    const page = await loadPage();
    page.syncPushSubscription();
    await vi.advanceTimersByTimeAsync(page.STEP_LIMIT_MS);
    expect(page.getPushState()).toBe("failed");

    slow.resolve();
    await settle();
    expect(page.getPushState()).toBe("subscribed");
    expect(browser.stored).toEqual(new Set([browser.held()!.endpoint]));
  });
});

describe("when the page is shown again", () => {
  type Page = Awaited<ReturnType<typeof loadPage>>;

  /** A page whose subscription was confirmed long enough ago to be checked again. */
  async function confirmedPage(): Promise<{ page: Page; seen: string[] }> {
    const page = await loadPage();
    page.syncPushSubscription();
    await settle();
    expect(page.getPushState()).toBe("subscribed");
    await vi.advanceTimersByTimeAsync(page.RECHECK_INTERVAL_MS);
    const seen: string[] = [];
    page.subscribePushState(() => seen.push(page.getPushState()));
    return { page, seen };
  }

  it("stays subscribed while the server confirms again", async () => {
    const { page, seen } = await confirmedPage();
    browser.stored.clear();
    page.recheckPushSubscription();
    await settle();
    expect(browser.stored).toEqual(new Set([browser.held()!.endpoint]));
    expect(seen).toEqual([]);
  });

  /** The next request of `method` goes to `respond` instead of the server. */
  function intercept(method: "GET" | "POST", respond: () => Promise<Response>) {
    const real = browser.request.getMockImplementation()!;
    browser.request.mockImplementation((url, init) => {
      if ((init?.method ?? "GET") !== method) return real(url, init);
      browser.request.mockImplementation(real);
      return respond();
    });
  }
  const unreachable = () => Promise.reject(new TypeError("Failed to fetch"));
  const hangs = () => new Promise<Response>(() => {});

  it.each([
    ["the key request fails", "GET", unreachable],
    ["the key request hangs", "GET", hangs],
    ["the post fails", "POST", unreachable],
    ["the post hangs", "POST", hangs],
  ] as const)(
    "no answer keeps subscribed and re-checks at the next return: %s",
    async (_, method, respond) => {
      const { page, seen } = await confirmedPage();
      browser.stored.clear();
      intercept(method, respond);
      page.recheckPushSubscription();
      await vi.advanceTimersByTimeAsync(page.STEP_LIMIT_MS);
      expect(seen).toEqual([]);
      expect(browser.stored.size).toBe(0);

      page.recheckPushSubscription();
      await settle();
      expect(seen).toEqual([]);
      expect(browser.stored).toEqual(new Set([browser.held()!.endpoint]));
      expect(warn).not.toHaveBeenCalled();
    },
  );

  /** Counts key requests: every check starts with one. */
  const checks = () => browser.request.mock.calls.filter(([url]) => url === "/api/push/key").length;

  it("checks once more after no answer when the page was shown again meanwhile", async () => {
    const { page, seen } = await confirmedPage();
    browser.stored.clear();
    intercept("GET", hangs);
    const before = checks();
    page.recheckPushSubscription();
    await settle();
    page.recheckPushSubscription();
    page.recheckPushSubscription();
    await vi.advanceTimersByTimeAsync(page.STEP_LIMIT_MS);
    expect(checks() - before).toBe(2);
    expect(browser.stored).toEqual(new Set([browser.held()!.endpoint]));
    expect(seen).toEqual([]);
  });

  it("does not keep checking while there is still no answer", async () => {
    const { page, seen } = await confirmedPage();
    browser.request.mockImplementation(unreachable);
    const before = checks();
    page.recheckPushSubscription();
    page.recheckPushSubscription();
    await vi.advanceTimersByTimeAsync(page.STEP_LIMIT_MS * 5);
    expect(checks() - before, "checks for two returns without an answer").toBe(2);
    expect(seen).toEqual([]);
  });

  it("checks once more when the first check of a load got no answer", async () => {
    const page = await loadPage();
    intercept("GET", unreachable);
    page.syncPushSubscription();
    page.recheckPushSubscription();
    await settle();
    expect(page.getPushState()).toBe("subscribed");
  });

  it.each([
    ["confirmed", async () => Response.json({ publicKey: SERVER_KEY })],
    ["refused", async () => new Response(null, { status: 502 })],
  ] as const)("does not check once more after an answer: %s", async (_, respond) => {
    const { page } = await confirmedPage();
    intercept("GET", respond);
    const before = checks();
    page.recheckPushSubscription();
    page.recheckPushSubscription();
    await settle();
    expect(checks() - before).toBe(1);
  });

  it("lets the page notify during the extra check when the subscription is gone", async () => {
    const { page, seen } = await confirmedPage();
    await browser.held()!.unsubscribe();
    const real = browser.request.getMockImplementation()!;
    browser.request.mockImplementationOnce(unreachable).mockImplementationOnce(hangs);
    page.recheckPushSubscription();
    page.recheckPushSubscription();
    await settle();
    expect(seen).toEqual(["failed", "pending"]);
    browser.request.mockImplementation(real);
  });

  it("checks again when the clock was set back", async () => {
    const { page } = await confirmedPage();
    vi.setSystemTime(Date.now() - 24 * 3_600_000);
    page.recheckPushSubscription();
    await settle();
    expect(browser.sent("POST")).toHaveLength(2);
  });

  it.each([
    ["the key request is refused", "GET", async () => new Response(null, { status: 502 })],
    ["the key is unreadable", "GET", async () => new Response("<html>", { status: 200 })],
    ["the post is refused", "POST", async () => new Response(null, { status: 401 })],
  ] as const)("an error answer hands back to the page: %s", async (_, method, respond) => {
    const { page, seen } = await confirmedPage();
    intercept(method, respond);
    page.recheckPushSubscription();
    await settle();
    expect(seen).toEqual(["failed"]);

    // Handed back, so no answer now is a failure like on the first run.
    intercept("POST", unreachable);
    page.recheckPushSubscription();
    await settle();
    expect(page.getPushState()).toBe("failed");

    page.recheckPushSubscription();
    await settle();
    expect(page.getPushState()).toBe("subscribed");
  });

  it("hands back to the page when the subscription is gone and cannot be replaced", async () => {
    const offline = await confirmedPage();
    await browser.held()!.unsubscribe();
    intercept("GET", unreachable);
    offline.page.recheckPushSubscription();
    await settle();
    expect(offline.seen).toEqual(["failed"]);

    const refused = await confirmedPage();
    await browser.held()!.unsubscribe();
    browser.pushManager.subscribe.mockRejectedValueOnce(new Error("no push service"));
    refused.page.recheckPushSubscription();
    await settle();
    expect(refused.seen).toEqual(["pending", "failed"]);
  });

  it("hands back to the page when the server never heard of the subscription held now", async () => {
    const { page, seen } = await confirmedPage();
    browser.hold(SERVER_KEY_BYTES);
    intercept("POST", unreachable);
    page.recheckPushSubscription();
    await settle();
    expect(seen).toEqual(["failed"]);
  });

  it("hands back to the page when the worker is what does not answer", async () => {
    const { page, seen } = await confirmedPage();
    browser.container.ready = new Promise(() => {});
    page.recheckPushSubscription();
    await vi.advanceTimersByTimeAsync(page.STEP_LIMIT_MS);
    expect(seen).toEqual(["failed"]);
  });

  it("lets the page notify while a dropped subscription is replaced", async () => {
    const { page, seen } = await confirmedPage();
    await browser.held()!.unsubscribe();
    page.recheckPushSubscription();
    await settle();
    expect(seen).toEqual(["pending", "subscribed"]);
    expect(browser.stored).toContain(browser.held()!.endpoint);
  });

  it("checks a confirmed subscription once per interval", async () => {
    const { page } = await confirmedPage();
    page.recheckPushSubscription();
    await settle();
    expect(browser.sent("POST")).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(page.RECHECK_INTERVAL_MS - 1);
    page.recheckPushSubscription();
    await settle();
    expect(browser.sent("POST")).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(1);
    page.recheckPushSubscription();
    await settle();
    expect(browser.sent("POST")).toHaveLength(3);
  });

  it("does not wait for the interval once permission was seen revoked", async () => {
    const page = await loadPage();
    page.syncPushSubscription();
    await settle();
    await browser.held()!.unsubscribe();
    vi.stubGlobal("Notification", { permission: "denied" });
    page.recheckPushSubscription();
    expect(page.getPushState()).toBe("off");

    vi.stubGlobal("Notification", { permission: "granted" });
    page.recheckPushSubscription();
    await settle();
    expect(page.getPushState()).toBe("subscribed");
    expect(browser.stored).toContain(browser.held()!.endpoint);
  });
});

describe("switching off", () => {
  /** The switch, as the toggle works it: stored, then synced. */
  function turn(page: Awaited<ReturnType<typeof loadPage>>, on: boolean) {
    page.setNotificationsEnabled(on);
    page.syncPushSubscription();
  }

  function expectOff(page: Awaited<ReturnType<typeof loadPage>>) {
    expect(page.getPushState()).toBe("off");
    expect(browser.held()).toBeNull();
    expect(browser.stored.size).toBe(0);
  }

  it("unsubscribes when switched off, even if the server cannot be reached", async () => {
    const page = await loadPage();
    page.syncPushSubscription();
    await settle();
    turn(page, false);
    expect(page.getPushState()).toBe("off");
    await settle();
    expectOff(page);
    expect(browser.sent("DELETE")).toEqual([{ endpoint: "https://push.example/1" }]);

    turn(page, true);
    await settle();
    expect(page.getPushState()).toBe("subscribed");
    browser.request.mockRejectedValue(new TypeError("Failed to fetch"));
    turn(page, false);
    await settle();
    expect(page.getPushState()).toBe("off");
    expect(browser.held()).toBeNull();
    expect(browser.sent("DELETE")).toHaveLength(2);
  });

  it("asks the server to delete even when the browser fails to unsubscribe", async () => {
    const page = await loadPage();
    page.syncPushSubscription();
    await settle();
    browser.held()!.unsubscribe = () => Promise.reject(new Error("no"));
    turn(page, false);
    await settle();
    expect(page.getPushState()).toBe("off");
    expect(browser.stored.size).toBe(0);
  });

  /** Switched off with the browser and the server both failing to end the pushes. */
  async function leftSubscribed() {
    const page = await loadPage();
    page.syncPushSubscription();
    await settle();
    const subscription = browser.held()!;
    const { unsubscribe } = subscription;
    const respond = browser.request.getMockImplementation()!;
    subscription.unsubscribe = () => Promise.reject(new Error("no"));
    browser.request.mockRejectedValue(new TypeError("Failed to fetch"));
    const seen: string[] = [];
    turn(page, false);
    page.subscribePushState(() => seen.push(page.getPushState()));
    await settle();
    expect(browser.stored.size).toBe(1);
    expect(browser.held()).toBe(subscription);
    const recover = () => {
      subscription.unsubscribe = unsubscribe;
      browser.request.mockImplementation(respond);
    };
    return { page, seen, recover };
  }

  it("retries on every return until a failed removal succeeds", async () => {
    const { page, seen, recover } = await leftSubscribed();
    page.recheckPushSubscription();
    await settle();
    expect(browser.sent("DELETE")).toHaveLength(2);
    expect(browser.stored.size).toBe(1);

    recover();
    page.recheckPushSubscription();
    await settle();
    expectOff(page);
    expect(browser.sent("DELETE")).toHaveLength(3);
    expect(seen).toEqual([]);

    page.recheckPushSubscription();
    await settle();
    expect(browser.sent("DELETE")).toHaveLength(3);
  });

  it("retries a failed removal once more when the page was shown again meanwhile", async () => {
    const { page, recover } = await leftSubscribed();
    const gate = deferred<Response>();
    browser.request.mockImplementationOnce(() => gate.promise);
    page.recheckPushSubscription();
    await settle();
    page.recheckPushSubscription();
    recover();
    gate.reject(new TypeError("Failed to fetch"));
    await settle();
    expectOff(page);
  });

  it("retries when the browser could not say what it holds", async () => {
    const page = await loadPage();
    page.syncPushSubscription();
    await settle();
    browser.pushManager.getSubscription.mockRejectedValueOnce(new Error("no"));
    turn(page, false);
    await settle();
    expect(browser.stored.size).toBe(1);

    page.recheckPushSubscription();
    await settle();
    expectOff(page);
  });

  it.each(["browser", "server"] as const)(
    "does not retry a removal that succeeded only in the %s",
    async (side) => {
      const page = await loadPage();
      page.syncPushSubscription();
      await settle();
      if (side === "server") browser.held()!.unsubscribe = () => Promise.reject(new Error("no"));
      else browser.request.mockRejectedValue(new TypeError("Failed to fetch"));
      turn(page, false);
      await settle();
      page.recheckPushSubscription();
      await settle();
      expect(page.getPushState()).toBe("off");
      expect(browser.sent("DELETE")).toHaveLength(1);
    },
  );

  /** Holds the browser's unsubscribe open until `finish`, past its time limit. */
  async function stalledUnsubscribe() {
    const page = await loadPage();
    page.syncPushSubscription();
    await settle();
    const subscription = browser.held()!;
    const { unsubscribe } = subscription;
    const gate = deferred<void>();
    subscription.unsubscribe = async () => {
      await gate.promise;
      return unsubscribe();
    };
    turn(page, false);
    await vi.advanceTimersByTimeAsync(page.STEP_LIMIT_MS);
    const finish = async () => {
      gate.resolve();
      await settle();
    };
    return { page, subscription, finish };
  }

  it("subscribes anew when a late unsubscribe removes the subscription confirmed since", async () => {
    const { page, subscription, finish } = await stalledUnsubscribe();
    turn(page, true);
    await settle();
    expect(page.getPushState()).toBe("subscribed");
    expect(browser.sent("POST")).toHaveLength(2);
    expect(browser.held()).toBe(subscription);

    const seen: string[] = [];
    page.subscribePushState(() => seen.push(page.getPushState()));
    await finish();
    expect(seen).toEqual(["pending", "subscribed"]);
    expect(browser.held()!.endpoint).not.toBe(subscription.endpoint);
    expect(browser.stored).toContain(browser.held()!.endpoint);
  });

  it("stays off when a late unsubscribe completes while switched off", async () => {
    const { page, finish } = await stalledUnsubscribe();
    await finish();
    expectOff(page);
    expect(browser.pushManager.subscribe).toHaveBeenCalledTimes(1);
  });

  it("ends off when switched off at any step of subscribing", async () => {
    // Each gate holds one step open, the switch goes off, then the step finishes.
    const gates: ((gate: Promise<void>) => void)[] = [
      (gate) => {
        browser.container.ready = gate.then(() => browser.registration);
      },
      (gate) => {
        const respond = browser.request.getMockImplementation()!;
        browser.request.mockImplementationOnce(async (...args) => {
          await gate;
          return respond(...args);
        });
      },
      (gate) => {
        const subscribe = browser.pushManager.subscribe.getMockImplementation()!;
        browser.pushManager.subscribe.mockImplementationOnce(async (options) => {
          await gate;
          return subscribe(options);
        });
      },
      (gate) => {
        const respond = browser.request.getMockImplementation()!;
        browser.request.mockImplementation(async (url, init) => {
          if (init?.method === "POST") await gate;
          return respond(url, init);
        });
      },
    ];
    for (const hold of gates) {
      browser.restore();
      browser = fakePushBrowser();
      const gate = deferred<void>();
      hold(gate.promise);
      const page = await loadPage();
      turn(page, true);
      await settle();
      expect(page.getPushState()).toBe("pending");

      const seen: string[] = [];
      page.subscribePushState(() => seen.push(page.getPushState()));
      turn(page, false);
      await settle();
      expect(page.getPushState()).toBe("off");
      gate.resolve();
      await settle();

      expectOff(page);
      expect(seen).toEqual(["off"]);
    }
  });

  it("ends subscribed after off and on in quick succession", async () => {
    const page = await loadPage();
    page.syncPushSubscription();
    await settle();
    turn(page, false);
    turn(page, true);
    await settle();
    expect(page.getPushState()).toBe("subscribed");
    expect(browser.stored).toEqual(new Set([browser.held()!.endpoint]));

    // On again while the server is still being asked to delete.
    const gate = deferred<void>();
    const respond = browser.request.getMockImplementation()!;
    browser.request.mockImplementation(async (url, init) => {
      if (init?.method === "DELETE") await gate.promise;
      return respond(url, init);
    });
    turn(page, false);
    await settle();
    turn(page, true);
    await settle();
    expect(page.getPushState()).toBe("pending");
    gate.resolve();
    await settle();
    expect(page.getPushState()).toBe("subscribed");
    expect(browser.stored).toEqual(new Set([browser.held()!.endpoint]));
  });

  it("removes a subscription left over from a load that was cut short", async () => {
    browser.stored.add(browser.hold(SERVER_KEY_BYTES).endpoint);
    const page = await loadPage();
    turn(page, false);
    await settle();
    expectOff(page);
  });

  it("ends off when another tab switches off while this one subscribes", async () => {
    const answer = deferred<void>();
    const respond = browser.request.getMockImplementation()!;
    browser.request.mockImplementation(async (url, init) => {
      if (init?.method === "POST") await answer.promise;
      return respond(url, init);
    });
    const page = await loadPage();
    page.syncPushSubscription();
    await settle();
    // Only the shared storage tells this tab.
    page.setNotificationsEnabled(false);
    answer.resolve();
    await settle();
    expectOff(page);
  });
});
