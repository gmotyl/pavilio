import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  findUtterance,
  forgetSessionUtterances,
  rememberUtterance,
} from "../recentUtterances";
import { createSession, getSession } from "../../terminal-manager";

// Fake node-pty: a spawn records its onExit handler, so a test can play the
// session's process dying, which is the only way a session ends.
const fake = vi.hoisted(() => ({
  nextPid: 100,
  exits: new Map<number, () => void>(),
}));

vi.mock("node-pty", () => ({
  spawn: () => {
    const pid = fake.nextPid++;
    return {
      pid,
      onData: () => ({ dispose: () => {} }),
      onExit: (cb: () => void) => {
        fake.exits.set(pid, cb);
        return { dispose: () => {} };
      },
      resize: () => {},
      kill: () => {},
      write: () => {},
    };
  },
}));

const post = (sessionId: string, n: number) =>
  rememberUtterance({ id: `${sessionId}-${n}`, sessionId, text: `answer ${n}` });

// The store is module-wide, so every test speaks for session ids of its own.
describe("recent utterances", () => {
  it("finds a remembered answer by id", () => {
    rememberUtterance({ id: "u-1", sessionId: "cell-a", text: "  ![shot](/home/dev/shots/a.png)\n" });

    expect(findUtterance("u-1")).toEqual({
      id: "u-1",
      sessionId: "cell-a",
      text: "  ![shot](/home/dev/shots/a.png)\n",
    });
    expect(findUtterance("u-2")).toBeUndefined();
  });

  it("keeps the last 11 answers per session", () => {
    for (let n = 1; n <= 11; n++) post("cell-1", n);
    expect(findUtterance("cell-1-1")?.text).toBe("answer 1");

    post("cell-1", 12);

    expect(findUtterance("cell-1-1")).toBeUndefined();
    for (let n = 2; n <= 12; n++) expect(findUtterance(`cell-1-${n}`)?.text).toBe(`answer ${n}`);
  });

  it("does not evict another session's answers", () => {
    post("cell-2", 1);
    for (let n = 1; n <= 12; n++) post("cell-3", n);

    expect(findUtterance("cell-2-1")?.sessionId).toBe("cell-2");
  });

  describe("with a live session", () => {
    let previousStateDir: string | undefined;
    let tempDir: string;

    beforeEach(() => {
      vi.useFakeTimers();
      previousStateDir = process.env.PANEL_AUTH_STATE_DIR;
      tempDir = mkdtempSync(join(tmpdir(), "panel-recent-utterances-test-"));
      process.env.PANEL_AUTH_STATE_DIR = tempDir;
    });

    afterEach(() => {
      for (const exit of fake.exits.values()) exit();
      fake.exits.clear();
      vi.useRealTimers();
      if (previousStateDir === undefined) delete process.env.PANEL_AUTH_STATE_DIR;
      else process.env.PANEL_AUTH_STATE_DIR = previousStateDir;
      rmSync(tempDir, { recursive: true, force: true });
    });

    it("drops a session's answers when it ends", () => {
      const ending = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "t" });
      const staying = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "t" });
      post(ending.id, 1);
      post(ending.id, 2);
      post(staying.id, 1);

      fake.exits.get(ending.pid)!();

      expect(getSession(ending.id)).toBeUndefined();
      expect(findUtterance(`${ending.id}-1`)).toBeUndefined();
      expect(findUtterance(`${ending.id}-2`)).toBeUndefined();
      expect(findUtterance(`${staying.id}-1`)?.text).toBe("answer 1");
    });
  });

  it("forgets a session that never spoke without complaint", () => {
    post("cell-4", 1);
    forgetSessionUtterances("cell-9");
    expect(findUtterance("cell-4-1")?.text).toBe("answer 1");
  });
});
