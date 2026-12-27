import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listSessions = vi.fn<() => unknown[]>();
vi.mock("../../terminal-manager.js", () => ({
  listSessions: () => listSessions(),
  SHUTDOWN_SCHEDULE: {},
  closeAllSessions: () => Promise.resolve(),
}));
const detectTailscale = vi.fn<(port: number, opts?: { fresh?: boolean }) => Promise<{ state: string }>>();
vi.mock("../../tailscale.js", () => ({
  detectTailscale: (port: number, opts?: { fresh?: boolean }) => detectTailscale(port, opts),
}));
const latestUtteranceText = vi.fn<(id: string) => string | undefined>();
vi.mock("../../../routes/speech.js", () => ({
  latestUtteranceText: (id: string) => latestUtteranceText(id),
}));
const sendPush = vi.fn<(payload: unknown) => Promise<void>>(async () => {});
vi.mock("../pushSender.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../pushSender")>()),
  sendPush: (payload: unknown) => sendPush(payload),
}));
const activeSubscriptions = vi.fn<() => unknown[]>();
vi.mock("../pushState.js", () => ({ activeSubscriptions: () => activeSubscriptions() }));
vi.mock("../projectMark", () => ({ resolveProjectMark: () => null }));
vi.mock("../../preferences-store.js", () => ({ flushPreferences: () => Promise.resolve() }));
vi.mock("../../activityLed/instance.js", () => ({ stopPanelActivityLed: () => {} }));

import { installPreferenceFlush } from "../../shutdown";
import { _resetForTests, BUSY_THRESHOLD_MS, recordOutput } from "../../terminalActivity";
import { startPanelPushScheduler, stopPanelPushScheduler } from "../instance";

const session = { id: "s1", name: "shell", project: "demo", createdAt: "2026-01-02T03:04:05.000Z" };

/** Output for longer than the busy threshold, then silence: the session wants you. */
async function reachAttention(id: string) {
  for (let ms = 0; ms <= BUSY_THRESHOLD_MS; ms += 500) {
    recordOutput(id);
    await vi.advanceTimersByTimeAsync(500);
  }
  await vi.advanceTimersByTimeAsync(500);
}

describe("panel push scheduler", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    listSessions.mockReturnValue([session]);
    detectTailscale.mockReset().mockResolvedValue({ state: "on" });
    activeSubscriptions.mockReset().mockReturnValue([{ endpoint: "https://push.example/1" }]);
    latestUtteranceText.mockReset();
    sendPush.mockClear();
  });
  afterEach(() => {
    stopPanelPushScheduler();
    _resetForTests();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("asks about the bound port, past the status cache, and sends the newest answer once", async () => {
    startPanelPushScheduler(4321);
    startPanelPushScheduler(4321);
    latestUtteranceText.mockReturnValue("Older answer.");
    await reachAttention("s1");
    latestUtteranceText.mockReturnValue("Newest answer.");
    await vi.advanceTimersByTimeAsync(30_000);

    expect(detectTailscale.mock.calls).toEqual([[4321, { fresh: true }]]);
    expect(sendPush).toHaveBeenCalledTimes(1);
    expect(sendPush).toHaveBeenCalledWith(
      expect.objectContaining({ title: "demo", body: "shell\nNewest answer.", tag: "s1" }),
    );

    // A repaint: the same wait goes on.
    recordOutput("s1");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sendPush).toHaveBeenCalledTimes(1);
  });

  it.each(["off", "error", "not_installed", "not_logged_in"])(
    "sends nothing when Mobile access reports %s",
    async (state) => {
      detectTailscale.mockResolvedValue({ state });
      startPanelPushScheduler(4321);
      await reachAttention("s1");
      await vi.advanceTimersByTimeAsync(30_000);
      expect(detectTailscale).toHaveBeenCalledTimes(1);
      expect(sendPush).not.toHaveBeenCalled();
    },
  );

  it.each<[string, () => unknown[], string[]]>([
    ["no device is subscribed", () => [], []],
    [
      "the subscriptions cannot be read",
      () => {
        const file = "/home/someone/push-state-4321.json";
        throw Object.assign(new Error(`EACCES: permission denied, open '${file}'`), {
          code: "EACCES",
          path: file,
        });
      },
      ["[push] reading the push state failed: EACCES"],
    ],
  ])("does not ask Tailscale and sends nothing when %s", async (_, read, logged) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    activeSubscriptions.mockImplementation(read);
    startPanelPushScheduler(4321);
    await reachAttention("s1");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(activeSubscriptions).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls).toEqual(logged.map((line) => [line]));
    expect(detectTailscale).not.toHaveBeenCalled();
    expect(sendPush).not.toHaveBeenCalled();
  });

  it("survives a session the payload cannot be built from", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    listSessions.mockReturnValue([{ ...session, name: 42 }]);
    startPanelPushScheduler(4321);
    await reachAttention("s1");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^\[push\] push failed: /));
    expect(sendPush).not.toHaveBeenCalled();
  });

  it("stops when the panel shuts down", async () => {
    const handlers = new Map<string, () => void>();
    vi.spyOn(process, "on").mockImplementation(((event: string, fn: () => void) => {
      handlers.set(event, fn);
      return process;
    }) as typeof process.on);
    vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    installPreferenceFlush();
    startPanelPushScheduler(4321);
    await reachAttention("s1");
    handlers.get("SIGTERM")!();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(detectTailscale).not.toHaveBeenCalled();
    expect(sendPush).not.toHaveBeenCalled();
  });
});
