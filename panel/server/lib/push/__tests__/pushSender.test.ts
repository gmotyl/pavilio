import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Agent } from "node:https";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebPushError, sendNotification } from "web-push";
import type { PushPayload } from "../../../../shared/api/push";
import { loadAuthState } from "../../mobile-auth";
import { activeSubscriptions, removeSubscription, setPushStatePort, storeSubscription, vapidKeys } from "../pushState";

vi.mock("web-push", async (importOriginal) => ({
  ...(await importOriginal<typeof import("web-push")>()),
  sendNotification: vi.fn(),
}));

const send = vi.mocked(sendNotification);
let dir: string;
let warn: ReturnType<typeof vi.spyOn>;
let sendPush: (payload: PushPayload) => Promise<void>;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "panel-push-"));
  vi.stubEnv("PANEL_AUTH_STATE_DIR", dir);
  vi.useFakeTimers();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  send.mockReset().mockResolvedValue({});
  await loadAuthState();
  setPushStatePort(4321);
  // A fresh log limiter per test. The mocked library and the state stay shared with this file.
  vi.resetModules();
  vi.doMock("../pushState", () => ({ activeSubscriptions, removeSubscription, vapidKeys }));
  vi.doMock("web-push", () => ({ sendNotification: send, WebPushError }));
  ({ sendPush } = await import("../pushSender"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const sub = (n: number) => ({
  endpoint: `https://push.example.com/send/endpoint-${n}`,
  keys: { p256dh: `p256dh-${n}`, auth: `auth-${n}` },
});
const payload = (sessionId = "session-1"): PushPayload => ({
  title: "demo",
  body: "Terminal 1",
  tag: sessionId,
  data: { sessionId, project: "demo" },
});
const answer = (status: number, n = 1) =>
  new WebPushError("Received unexpected response code", status, { location: sub(n).endpoint }, `no ${sub(n).endpoint}`, sub(n).endpoint);
const failure = (code: string) => Object.assign(new Error(`${code} ${sub(1).endpoint}`), { code });
/** Fails sends to the first device only. */
const failFirst = (fail: () => Promise<unknown>) =>
  send.mockImplementation(async ({ endpoint }) => (endpoint === sub(1).endpoint ? fail() : {}));
const logged = () => warn.mock.calls.map((args: unknown[]) => args.join(" "));

describe("sendPush", () => {
  it("sends to every active subscription with urgency, TTL and topic", async () => {
    storeSubscription(sub(1));
    storeSubscription(sub(2));
    await sendPush(payload());

    expect(send.mock.calls.map(([subscription]) => subscription)).toEqual([sub(1), sub(2)]);
    for (const [, body, options] of send.mock.calls) {
      expect(JSON.parse(body)).toEqual(payload());
      expect(options).toEqual({
        vapidDetails: { subject: "https://github.com/gmotyl/pavilio", ...vapidKeys() },
        urgency: "high",
        TTL: 3600,
        topic: expect.any(String),
        timeout: expect.any(Number),
        agent: expect.any(Agent),
      });
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it("gives one session the same valid topic every time", async () => {
    storeSubscription(sub(1));
    const ids = ["session-1", "session-1", "session-2", `ż/+= ${"x".repeat(200)}`];
    for (const id of ids) await sendPush(payload(id));

    const topics = send.mock.calls.map(([, , options]) => options.topic);
    for (const topic of topics) expect(topic).toMatch(/^[\w-]{1,32}$/);
    expect(topics[1]).toBe(topics[0]);
    expect(new Set(topics).size).toBe(3);
  });

  it.each([404, 410])("removes a subscription the push service reports gone (%i)", async (status) => {
    storeSubscription(sub(1));
    storeSubscription(sub(2));
    failFirst(() => Promise.reject(answer(status)));
    await sendPush(payload());
    expect(send).toHaveBeenCalledTimes(2);
    expect(activeSubscriptions()).toEqual([sub(2)]);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ["400", () => Promise.reject(answer(400))],
    ["403", () => Promise.reject(answer(403))],
    ["429", () => Promise.reject(answer(429))],
    ["500", () => Promise.reject(answer(500))],
    ["network", () => Promise.reject(failure("ECONNRESET"))],
    ["unusable keys", () => Promise.reject(new Error("The subscription p256dh value should be 65 bytes long."))],
  ])("keeps the subscription on other failures and does not retry (%s)", async (_label, fail) => {
    storeSubscription(sub(1));
    storeSubscription(sub(2));
    failFirst(fail);
    await sendPush(payload());
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(send.mock.calls.map(([subscription]) => subscription)).toEqual([sub(1), sub(2)]);
    expect(activeSubscriptions()).toEqual([sub(1), sub(2)]);
    expect(logged()).toHaveLength(1);
  });

  it("gives up on a push service that never finishes answering", async () => {
    storeSubscription(sub(1));
    storeSubscription(sub(2));
    failFirst(() => new Promise(() => {}));
    let settled = false;
    const sending = sendPush(payload()).then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).toBe(true);
    await sending;
    expect(activeSubscriptions()).toEqual([sub(1), sub(2)]);
    expect(logged()).toEqual([expect.stringContaining("timed out")]);
  });

  it("handles a send that fails after it was given up on", async () => {
    storeSubscription(sub(1));
    let failLate!: (err: unknown) => void;
    send.mockReturnValue(new Promise((_, reject) => (failLate = reject)));
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const sending = sendPush(payload());
      await vi.advanceTimersByTimeAsync(15_000);
      await sending;
      failLate(failure("ECONNRESET"));
      // Node reports an unhandled rejection only once the microtasks have run.
      vi.useRealTimers();
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      process.off("unhandledRejection", unhandled);
    }
    expect(unhandled).not.toHaveBeenCalled();
    expect(logged()).toEqual([expect.stringContaining("timed out")]);
  });

  it("leaves no timer behind after a send", async () => {
    storeSubscription(sub(1));
    await sendPush(payload());
    expect(vi.getTimerCount()).toBe(0);
  });

  it("logs the same failure at most once a minute", async () => {
    storeSubscription(sub(1));
    storeSubscription(sub(2));
    send.mockImplementation(({ endpoint }) => Promise.reject(answer(500, endpoint === sub(1).endpoint ? 1 : 2)));
    await sendPush(payload());
    await vi.advanceTimersByTimeAsync(59_000);
    await sendPush(payload());
    expect(logged()).toHaveLength(1);

    send.mockRejectedValue(answer(429));
    await sendPush(payload());
    expect(logged()).toHaveLength(2);

    send.mockRejectedValue(answer(500));
    await vi.advanceTimersByTimeAsync(1_000);
    await sendPush(payload());
    expect(logged()).toHaveLength(3);
  });

  it("never logs an endpoint", async () => {
    storeSubscription(sub(1));
    const secrets = [sub(1).endpoint, "endpoint-1", sub(1).keys.p256dh, sub(1).keys.auth, vapidKeys().privateKey];
    const leaky = secrets.join(" ");
    const errors = [
      answer(500),
      failure("ENOTFOUND"),
      new Error(leaky),
      Object.assign(new Error(leaky), { code: leaky }),
      Object.assign(new TypeError("Invalid URL"), { code: "ERR_INVALID_URL", input: leaky }),
      leaky,
      undefined,
    ];
    for (const error of errors) {
      send.mockRejectedValueOnce(error);
      await sendPush(payload());
    }
    expect(logged().length).toBeGreaterThan(3);
    // The arguments themselves, so an error object passed along would show its fields too.
    const everything = JSON.stringify(warn.mock.calls.map((args: unknown[]) => args.map((a) => (typeof a === "string" ? a : { ...(a as object), text: String(a) }))));
    for (const secret of secrets) expect(everything).not.toContain(secret);
  });

  it("resolves when the push state cannot be read or written", async () => {
    storeSubscription(sub(1));
    // The state file goes bad while the send is in flight, so the removal fails.
    send.mockImplementation(async () => {
      rmSync(join(dir, "push-state-4321.json"));
      mkdirSync(join(dir, "push-state-4321.json"));
      throw answer(410);
    });
    await expect(sendPush(payload())).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
    await expect(sendPush(payload())).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
    expect(logged()).toHaveLength(2);
  });

  it("creates no keys when no device is subscribed", async () => {
    await sendPush(payload());
    expect(send).not.toHaveBeenCalled();
    expect(() => rmSync(join(dir, "push-state-4321.json"))).toThrow("ENOENT");
  });
});
