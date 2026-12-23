import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { makeApp } from "../../../test-kit";

const env = vi.hoisted(() => ({ dir: "" }));
vi.mock("../../../config.js", () => ({ getConfig: () => ({ projectsDir: env.dir }) }));
vi.mock("../../../watcher.js", () => ({ broadcast: vi.fn() }));
vi.mock("../../hostname.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hostname")>()),
  machineId: () => "here",
}));
vi.mock("../../trackedFiles.js", () => ({ trackedFileNames: async () => undefined }));
const terminals = vi.hoisted(() => ({ list: [] as unknown[], changed: new Set<() => void>() }));
vi.mock("../../terminal-manager.js", () => ({
  listSessions: () => terminals.list,
  onSessionsChanged: (fn: () => void) => {
    terminals.changed.add(fn);
    return () => terminals.changed.delete(fn);
  },
  SHUTDOWN_SCHEDULE: {},
  closeAllSessions: () => Promise.resolve(),
}));
const latestUtteranceText = vi.hoisted(() => vi.fn<(id: string) => string | undefined>());
vi.mock("../../../routes/speech.js", () => ({ latestUtteranceText }));
const post = vi.hoisted(() => vi.fn<(target: unknown, path: string, body: unknown) => Promise<void>>());
vi.mock("../phoneboxClient.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../phoneboxClient")>()),
  postToPhoneBox: post,
}));

import preferencesRouter from "../../../routes/preferences";
import { _resetPreferencesForTests, loadPreferences, patchPreferences } from "../../preferences-store";
import { installPreferenceFlush } from "../../shutdown";
import { _resetForTests, BUSY_THRESHOLD_MS, recordOutput } from "../../terminalActivity";
import type { Feed } from "../feed";
import { _setPhoneBoxBridgeForTests, startPanelPhoneBoxBridge, stopPanelPhoneBoxBridge } from "../instance";

const open = (project: string) => ({ id: project, name: project, project, createdAt: "2026-01-02T03:04:05.000Z" });
const card = (name: string, frontmatter = "") => {
  mkdirSync(join(env.dir, name));
  writeFileSync(join(env.dir, name, "PROJECT.md"), `---\n${frontmatter}\n---\n`);
};
const tick = () => vi.advanceTimersByTimeAsync(10);

beforeEach(() => {
  env.dir = mkdtempSync(join(tmpdir(), "pavilio-phonebox-instance-"));
  loadPreferences(join(env.dir, "here.json"));
  terminals.list = [open("alpha")];
  post.mockReset().mockResolvedValue();
  latestUtteranceText.mockReset();
});
afterEach(() => {
  stopPanelPhoneBoxBridge();
  _setPhoneBoxBridgeForTests(null);
  _resetPreferencesForTests();
  _resetForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(env.dir, { recursive: true, force: true });
});

describe("panel PhoneBox bridge", () => {
  it("is off without a preference", async () => {
    vi.useFakeTimers();
    startPanelPhoneBoxBridge();
    for (const fn of terminals.changed) fn();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(post).not.toHaveBeenCalled();
  });

  it("orders projects by the saved sidebar order and keeps one it cannot find", async () => {
    vi.useFakeTimers();
    card("alpha");
    card("beta", "group: tools");
    card("gamma", "group: tools");
    card("study", "kind: research");
    terminals.list = ["alpha", "beta", "study", "lost", "gamma"].map(open);
    patchPreferences({
      phonebox: { enabled: true, host: " 192.0.2.9 " },
      "shell.sidebarOrder": { top: ["g:tools"], groups: { tools: ["gamma"] } },
    });
    startPanelPhoneBoxBridge();
    await tick();
    expect(post).toHaveBeenCalledTimes(1);
    const [target, path, body] = post.mock.calls[0];
    expect([target, path]).toEqual([{ host: "192.0.2.9" }, "/api/push/pavilio"]);
    expect((body as Feed).projects.map((p) => p.name)).toEqual(["gamma", "beta", "alpha", "lost", "study"]);
  });

  it("puts the session's latest answer on the banner", async () => {
    vi.useFakeTimers();
    latestUtteranceText.mockImplementation((id) => (id === "alpha" ? "All tests pass." : undefined));
    patchPreferences({ phonebox: { enabled: true } });
    startPanelPhoneBoxBridge();
    // Output for longer than the busy threshold, then silence: the session wants you.
    for (let ms = 0; ms <= BUSY_THRESHOLD_MS; ms += 500) {
      recordOutput("alpha");
      await vi.advanceTimersByTimeAsync(500);
    }
    await vi.advanceTimersByTimeAsync(10_000);
    expect(post.mock.calls.filter(([, path]) => path === "/api/notify").map(([, , body]) => body)).toEqual([
      { title: "alpha", text: "alpha\nAll tests pass.", level: "ok" },
    ]);
  });

  it("survives a sidebar order that is not one", async () => {
    vi.useFakeTimers();
    patchPreferences({ phonebox: { enabled: true }, "shell.sidebarOrder": 7 });
    startPanelPhoneBoxBridge();
    await tick();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("hears about its preference from a patch and from a copy, and of no other", async () => {
    const bridge = { settingsChanged: vi.fn(), test: vi.fn(), status: vi.fn(), stop: vi.fn() };
    _setPhoneBoxBridgeForTests(bridge);
    const app = makeApp(preferencesRouter);
    await request(app).patch("/api/preferences").send({ "layout.focus": true });
    expect(bridge.settingsChanged).not.toHaveBeenCalled();
    await request(app).patch("/api/preferences").send({ phonebox: { enabled: true } });
    expect(bridge.settingsChanged).toHaveBeenCalledTimes(1);
    writeFileSync(join(env.dir, "here.json"), '{"version":1}');
    writeFileSync(join(env.dir, "other.json"), '{"version":1}');
    const res = await request(app).post("/api/preferences/copy-from").send({ machine: "other" });
    expect(res.status).toBe(204);
    expect(bridge.settingsChanged).toHaveBeenCalledTimes(2);
  });

  it("stops when the panel shuts down", async () => {
    vi.useFakeTimers();
    const handlers = new Map<string, () => void>();
    vi.spyOn(process, "on").mockImplementation(((event: string, fn: () => void) => {
      handlers.set(event, fn);
      return process;
    }) as typeof process.on);
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    installPreferenceFlush();
    patchPreferences({ phonebox: { enabled: true } });
    startPanelPhoneBoxBridge();
    await tick();
    handlers.get("SIGTERM")!();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(post).toHaveBeenCalledTimes(1);
    // Once from the time limit, once after the real preference flush, which must not outlive the mock.
    await vi.waitFor(() => expect(exit).toHaveBeenCalledTimes(2));
  });
});
