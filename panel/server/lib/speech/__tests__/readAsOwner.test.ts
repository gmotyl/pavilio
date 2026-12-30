import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { readAsOwner, type ReadAsOwnerOptions } from "../readAsOwner";

type SpawnReader = NonNullable<ReadAsOwnerOptions["spawn"]>;

const PANEL = { uid: 1000, gid: 1000 };
const OTHER = { uid: 1001, gid: 1002 };

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "panel-read-as-owner-"));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

/** A child that never touches the disk: the test feeds its stdout by hand. */
function fakeChild() {
  const child = new EventEmitter() as EventEmitter & {
    stdout: PassThrough;
    kill: ReturnType<typeof vi.fn>;
  };
  child.stdout = new PassThrough();
  child.kill = vi.fn(() => true);
  const finish = (code: number) => {
    child.stdout.end();
    child.stdout.once("end", () => child.emit("close", code, null));
  };
  const spawnFn = vi.fn<SpawnReader>(() => child as unknown as ChildProcess);
  return { child, finish, spawnFn };
}

describe("readAsOwner", () => {
  it("reads through a child with the owner's uid and gid", async () => {
    const { child, finish, spawnFn } = fakeChild();
    // The path does not exist, so the bytes can only have come from the child:
    // the panel process itself never opened anything.
    const path = join(dir, "only-the-owner-can-read.png");
    const pending = readAsOwner(OTHER, path, { spawn: spawnFn, panel: PANEL });
    child.stdout.write(Buffer.from("first "));
    child.stdout.write(Buffer.from("second"));
    finish(0);

    await expect(pending).resolves.toEqual({ ok: true, bytes: Buffer.from("first second") });
    expect(spawnFn).toHaveBeenCalledTimes(1);
    const [, , options] = spawnFn.mock.calls[0];
    expect(options).toMatchObject({ uid: OTHER.uid, gid: OTHER.gid });
    // The child belongs to another account, which can read its environment:
    // nothing of the panel's own may be handed over.
    expect(options.env).toEqual({});
    expect(child.kill).not.toHaveBeenCalled();

    // Only one of the two ids has to differ.
    const sameUid = fakeChild();
    const second = readAsOwner({ uid: PANEL.uid, gid: 7 }, path, {
      spawn: sameUid.spawnFn,
      panel: PANEL,
    });
    sameUid.finish(0);
    await expect(second).resolves.toEqual({ ok: true, bytes: Buffer.alloc(0) });
    expect(sameUid.spawnFn.mock.calls[0][2]).toMatchObject({ uid: PANEL.uid, gid: 7 });

    // Another user in the panel's own group is still another user.
    const sameGid = fakeChild();
    const sameGroup = readAsOwner({ uid: 1001, gid: PANEL.gid }, path, {
      spawn: sameGid.spawnFn,
      panel: PANEL,
    });
    sameGid.finish(0);
    await expect(sameGroup).resolves.toEqual({ ok: true, bytes: Buffer.alloc(0) });
    expect(sameGid.spawnFn).toHaveBeenCalledTimes(1);
    expect(sameGid.spawnFn.mock.calls[0][2]).toMatchObject({ uid: 1001, gid: PANEL.gid });

    // A child that cannot read the file is a refusal, not empty content.
    const denied = fakeChild();
    const third = readAsOwner(OTHER, path, { spawn: denied.spawnFn, panel: PANEL });
    denied.finish(1);
    await expect(third).resolves.toMatchObject({ ok: false, reason: "unreadable" });

    // So is a child that could not be started, e.g. a panel without the right
    // to switch users.
    const unstartable = fakeChild();
    const fourth = readAsOwner(OTHER, path, { spawn: unstartable.spawnFn, panel: PANEL });
    unstartable.child.emit("error", Object.assign(new Error("spawn EPERM"), { code: "EPERM" }));
    await expect(fourth).resolves.toMatchObject({ ok: false, reason: "spawn-failed" });
    const throwing = vi.fn<SpawnReader>(() => {
      throw Object.assign(new Error("spawn EPERM"), { code: "EPERM" });
    });
    await expect(
      readAsOwner(OTHER, path, { spawn: throwing, panel: PANEL }),
    ).resolves.toMatchObject({ ok: false, reason: "spawn-failed" });
  });

  it("passes the path without a shell", async () => {
    for (const path of ["-n", "--help", join(dir, "a b; rm -rf $(id) `id` | & > *.png")]) {
      const { finish, spawnFn } = fakeChild();
      const pending = readAsOwner(OTHER, path, { spawn: spawnFn, panel: PANEL });
      finish(0);
      await pending;

      const [command, args, options] = spawnFn.mock.calls[0];
      // An absolute program, so no PATH lookup decides what runs as the owner.
      expect(command).toBe("/bin/cat");
      // `--` ends the options: whatever follows is a file name, even `-n`.
      expect(args).toEqual(["--", path]);
      expect(options.shell).toBe(false);
      // Nothing to read from: a lone `-` (cat's name for stdin) yields no bytes.
      expect(options.stdio).toEqual(["ignore", "pipe", "ignore"]);
    }
  });

  it("reads directly when the owner is the panel user", async () => {
    const path = join(dir, "shot.png");
    writeFileSync(path, "direct bytes");
    const spawnFn = vi.fn<SpawnReader>();

    // The panel's own user.
    await expect(readAsOwner(PANEL, path, { spawn: spawnFn, panel: PANEL })).resolves.toEqual({
      ok: true,
      bytes: Buffer.from("direct bytes"),
    });
    // No owner on a host without POSIX uids, where no session has one.
    await expect(
      readAsOwner(undefined, path, { spawn: spawnFn, panel: { uid: -1, gid: -1 } }),
    ).resolves.toEqual({ ok: true, bytes: Buffer.from("direct bytes") });
    // The panel itself has no uid there either (`userInfo()` gives -1).
    await expect(
      readAsOwner(OTHER, path, { spawn: spawnFn, panel: { uid: -1, gid: -1 } }),
    ).resolves.toEqual({ ok: true, bytes: Buffer.from("direct bytes") });
    // The default identity is the running process, so its own uid/gid reads directly.
    const self = { uid: process.getuid?.() ?? -1, gid: process.getgid?.() ?? -1 };
    await expect(readAsOwner(self, path, { spawn: spawnFn })).resolves.toMatchObject({ ok: true });

    await expect(
      readAsOwner(PANEL, join(dir, "missing.png"), { spawn: spawnFn, panel: PANEL }),
    ).resolves.toMatchObject({ ok: false, reason: "unreadable" });
    await expect(readAsOwner(PANEL, dir, { spawn: spawnFn, panel: PANEL })).resolves.toMatchObject({
      ok: false,
      reason: "not-a-file",
    });
    expect(spawnFn).not.toHaveBeenCalled();
  });

  it("refuses an unknown owner where sessions have one", async () => {
    // With POSIX uids every live session has an owner, so none means the
    // session is unknown or has ended: nobody's rights are left to read with.
    const path = join(dir, "shot.png");
    writeFileSync(path, "readable by the panel");
    const spawnFn = vi.fn<SpawnReader>();

    await expect(
      readAsOwner(undefined, path, { spawn: spawnFn, panel: PANEL }),
    ).resolves.toEqual({ ok: false, reason: "no-owner" });
    // The default identity is the running process, which has a uid here.
    if (process.platform !== "win32") {
      await expect(readAsOwner(undefined, path, { spawn: spawnFn })).resolves.toEqual({
        ok: false,
        reason: "no-owner",
      });
    }
    expect(spawnFn).not.toHaveBeenCalled();
  });

  it("stops at 20 MB and kills the child", async () => {
    const limit = 20 * 1024 * 1024;

    // Exactly the limit is still served.
    const atLimit = fakeChild();
    const fits = readAsOwner(OTHER, "/any", { spawn: atLimit.spawnFn, panel: PANEL });
    atLimit.child.stdout.write(Buffer.alloc(limit));
    atLimit.finish(0);
    const served = await fits;
    expect(served.ok && served.bytes.length).toBe(limit);
    expect(atLimit.child.kill).not.toHaveBeenCalled();

    // One byte more is refused the moment it arrives, without waiting for the
    // child to finish (this one never does).
    const over = fakeChild();
    const tooLarge = readAsOwner(OTHER, "/any", { spawn: over.spawnFn, panel: PANEL });
    over.child.stdout.write(Buffer.alloc(limit));
    over.child.stdout.write(Buffer.alloc(1));
    await expect(tooLarge).resolves.toMatchObject({ ok: false, reason: "too-large" });
    expect(over.child.kill).toHaveBeenCalledWith("SIGKILL");

    // The panel's own read has the same limit.
    const path = join(dir, "big.png");
    writeFileSync(path, Buffer.alloc(65));
    await expect(
      readAsOwner(PANEL, path, { panel: PANEL, maxBytes: 64 }),
    ).resolves.toMatchObject({ ok: false, reason: "too-large" });
    writeFileSync(path, Buffer.alloc(64, 7));
    await expect(readAsOwner(PANEL, path, { panel: PANEL, maxBytes: 64 })).resolves.toEqual({
      ok: true,
      bytes: Buffer.alloc(64, 7),
    });
  });

  it.skipIf(process.platform === "win32")(
    "stops after the time limit on a named pipe",
    async () => {
      // Nobody ever writes to this pipe, so opening it for reading never returns.
      const pipe = join(dir, "pipe.png");
      execFileSync("mkfifo", [pipe]);

      // A real `cat`, started as the test's own user: switching users needs root.
      let child: ChildProcess | undefined;
      const spawnFn = vi.fn<SpawnReader>((command, args, options) => {
        const { uid: _uid, gid: _gid, ...rest } = options;
        child = spawn(command, args, rest);
        return child;
      });
      const started = Date.now();
      await expect(
        readAsOwner(OTHER, pipe, { spawn: spawnFn, panel: PANEL, timeoutMs: 150 }),
      ).resolves.toMatchObject({ ok: false, reason: "timeout" });
      expect(Date.now() - started).toBeLessThan(2000);
      if (child!.signalCode === null) await once(child!, "exit");
      expect(child!.signalCode).toBe("SIGKILL");

      // The panel's own read does not even wait for the limit: the pipe opens
      // at once without blocking and is refused for what it is.
      await expect(
        readAsOwner(PANEL, pipe, { panel: PANEL, timeoutMs: 150 }),
      ).resolves.toMatchObject({ ok: false, reason: "not-a-file" });
      expect(Date.now() - started).toBeLessThan(2000);

      // Without an override the limit is 5 seconds.
      vi.useFakeTimers();
      const silent = fakeChild();
      const settled = vi.fn();
      const pending = readAsOwner(OTHER, pipe, { spawn: silent.spawnFn, panel: PANEL });
      void pending.then(settled);
      await vi.advanceTimersByTimeAsync(4999);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toHaveBeenCalledWith(expect.objectContaining({ ok: false, reason: "timeout" }));
      expect(silent.child.kill).toHaveBeenCalledWith("SIGKILL");
    },
  );
});
