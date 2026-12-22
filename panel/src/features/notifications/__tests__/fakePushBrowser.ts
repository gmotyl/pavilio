/**
 * A browser that supports push, on a chosen origin: one registration holding at
 * most one subscription, as a real browser does, and a server that records what
 * it is asked. Undo it with `restore()`.
 */
import { vi } from "vitest";

/** "AQID-_8" is base64url for these bytes; plain base64 would spell it "AQID+/8". */
export const SERVER_KEY = "AQID-_8";
export const SERVER_KEY_BYTES = [1, 2, 3, 0xfb, 0xff];

/**
 * Far more requests than any test needs. Checks that repeat without end never
 * yield to a timer, so without a limit they would hang the test, not fail it.
 */
const MAX_REQUESTS = 100;

export interface FakeSubscription {
  endpoint: string;
  options: { applicationServerKey: ArrayBuffer | null };
  unsubscribe: () => Promise<boolean>;
  toJSON: () => unknown;
}

export function fakePushBrowser({ hostname = "panel.example.ts.net" } = {}) {
  let current: FakeSubscription | null = null;
  let made = 0;
  /** Everything that happened, in order. */
  const log: string[] = [];

  const makeSubscription = (key: ArrayBuffer | null): FakeSubscription => {
    made += 1;
    const endpoint = `https://push.example/${made}`;
    const subscription: FakeSubscription = {
      endpoint,
      options: { applicationServerKey: key },
      unsubscribe: vi.fn(async () => {
        log.push(`unsubscribe ${endpoint}`);
        if (current === subscription) current = null;
        return true;
      }),
      toJSON: () => ({ endpoint, expirationTime: null, keys: { p256dh: "p", auth: "a" } }),
    };
    return subscription;
  };

  const pushManager = {
    getSubscription: vi.fn(async () => current),
    subscribe: vi.fn(async (options: { applicationServerKey: Uint8Array<ArrayBuffer> }) => {
      current ??= makeSubscription(options.applicationServerKey.slice().buffer);
      log.push(`subscribe ${current.endpoint}`);
      return current;
    }),
  };
  const registration = { pushManager, showNotification: vi.fn(async () => {}) };
  const container = Object.assign(new EventTarget(), {
    register: vi.fn(async () => registration),
    ready: Promise.resolve(registration) as Promise<unknown>,
  });
  Object.defineProperty(navigator, "serviceWorker", { value: container, configurable: true });

  /** Endpoints the server holds. */
  const stored = new Set<string>();
  const request = vi.fn(async (url: string, init?: RequestInit): Promise<Response> => {
    if (url === "/api/push/key") return Response.json({ publicKey: SERVER_KEY });
    if (url !== "/api/push/subscriptions") throw new Error(`unexpected request to ${url}`);
    const { endpoint } = JSON.parse(String(init?.body)) as { endpoint: string };
    log.push(`${init?.method} ${endpoint}`);
    if (init?.method === "POST") stored.add(endpoint);
    if (init?.method === "DELETE") stored.delete(endpoint);
    return new Response(null, { status: 204 });
  });

  const original = Object.getOwnPropertyDescriptor(window, "location")!;
  Object.defineProperty(window, "location", {
    configurable: true,
    writable: true,
    value: { ...window.location, hostname },
  });
  vi.stubGlobal("PushManager", class {});
  vi.stubGlobal("Notification", { permission: "granted" });
  // Around `request`, so the limit holds for the answers a test puts in its place.
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (request.mock.calls.length >= MAX_REQUESTS) {
      // Not a TypeError, which would read as "no answer" and start another check.
      throw new Error(`more than ${MAX_REQUESTS} requests: the checks repeat without end`);
    }
    return request(url, init);
  });

  return {
    pushManager,
    registration,
    container,
    request,
    stored,
    log,
    /** The subscription the browser holds. */
    held: () => current,
    /** Puts a subscription from an earlier visit in the browser. */
    hold: (key: number[] | null) => {
      current = makeSubscription(key && new Uint8Array(key).buffer);
      return current;
    },
    /** Every call of `method` on the subscriptions route. */
    sent: (method: string) =>
      request.mock.calls
        .filter(([, init]) => init?.method === method)
        .map(([, init]) => JSON.parse(String(init?.body)) as unknown),
    restore: () => {
      Object.defineProperty(window, "location", original);
      Reflect.deleteProperty(navigator, "serviceWorker");
      vi.unstubAllGlobals();
    },
  };
}

/** A promise settled by hand. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
