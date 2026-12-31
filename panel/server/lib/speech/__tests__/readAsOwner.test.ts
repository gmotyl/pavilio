import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { EventEmitter, once } from "node:events";
import {
  chmodSync,
  chownSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { readAsOwner, type ReadAsOwnerOptions } from "../readAsOwner";

type SpawnReader = NonNullable<ReadAsOwnerOptions["spawn"]>;

const PANEL = { uid: 1000, gid: 1000 };
const OTHER = { uid: 1001, gid: 1002 };
const SETPRIV = "/usr/bin/setpriv";

/** What the reading child is started with for `owner`, up to the path. */
const switchTo = (owner: { uid: number; gid: number }) => [
  `--reuid=${owner.uid}`,
  `--regid=${owner.gid}`,
  "--init-groups",
  "--",
  "/bin/cat",
  "--",
];

/**
 * An account of this host that reaches some group only as a supplementary
 * one, read from the account files. Nothing is created: without such an
 * account the test that needs it is skipped.
 */
function supplementaryMember(): { uid: number; gid: number; group: number } | undefined {
  try {
    const accounts = new Map<string, { uid: number; gid: number }>();
    const perUid = new Map<number, number>();
    for (const line of readFileSync("/etc/passwd", "utf8").split("\n")) {
      const [name, , uid, gid] = line.split(":");
      if (!name || !/^\d+$/.test(uid ?? "") || !/^\d+$/.test(gid ?? "")) continue;
      accounts.set(name, { uid: Number(uid), gid: Number(gid) });
      perUid.set(Number(uid), (perUid.get(Number(uid)) ?? 0) + 1);
    }
    const groups = readFileSync("/etc/group", "utf8")
      .split("\n")
      .map((line) => line.split(":"))
      .filter((fields) => /^\d+$/.test(fields[2] ?? ""))
      .map((fields) => ({ gid: Number(fields[2]), members: (fields[3] ?? "").split(",") }));
    for (const { gid: group, members } of groups) {
      if (group === 0) continue;
      for (const member of members) {
        const account = accounts.get(member);
        // Not root, one name per uid, and no member of group 0, which the
        // test uses as the group this account is not in.
        if (!account || account.uid === 0 || account.gid === 0 || account.gid === group) continue;
        if (perUid.get(account.uid) !== 1) continue;
        if (groups.some((g) => g.gid === 0 && g.members.includes(member))) continue;
        return { ...account, group };
      }
    }
  } catch {
    // No account files: nothing to test with.
  }
  return undefined;
}
const MEMBER = supplementaryMember();
const CAN_SWITCH_USER =
  process.platform === "linux" && process.getuid?.() === 0 && existsSync(SETPRIV);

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
    const [, args, options] = spawnFn.mock.calls[0];
    expect(args).toEqual([...switchTo(OTHER), path]);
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
    expect(sameUid.spawnFn.mock.calls[0][1]).toEqual([
      ...switchTo({ uid: PANEL.uid, gid: 7 }),
      path,
    ]);

    // Another user in the panel's own group is still another user.
    const sameGid = fakeChild();
    const sameGroup = readAsOwner({ uid: 1001, gid: PANEL.gid }, path, {
      spawn: sameGid.spawnFn,
      panel: PANEL,
    });
    sameGid.finish(0);
    await expect(sameGroup).resolves.toEqual({ ok: true, bytes: Buffer.alloc(0) });
    expect(sameGid.spawnFn).toHaveBeenCalledTimes(1);
    expect(sameGid.spawnFn.mock.calls[0][1]).toEqual([
      ...switchTo({ uid: 1001, gid: PANEL.gid }),
      path,
    ]);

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

  it("gives the reading child the owner's supplementary groups", async () => {
    const { finish, spawnFn } = fakeChild();
    const path = join(dir, "shot.png");
    const pending = readAsOwner(OTHER, path, { spawn: spawnFn, panel: PANEL });
    finish(0);
    await pending;

    const [command, args, options] = spawnFn.mock.calls[0];
    // The helper switches to the owner and asks for the groups of that
    // account (`initgroups`), which replace the panel's own.
    expect(command).toBe(SETPRIV);
    expect(args).toEqual([
      `--reuid=${OTHER.uid}`,
      `--regid=${OTHER.gid}`,
      "--init-groups",
      "--",
      "/bin/cat",
      "--",
      path,
    ]);
    // Switching in the spawn itself would leave the helper without the right
    // to set any group: it has to start as the panel and switch on its own.
    expect(options).not.toHaveProperty("uid");
    expect(options).not.toHaveProperty("gid");
  });

  it("refuses when the group helper is missing", async () => {
    // The panel could read this file itself; it must not, as that would be a
    // read with the panel's rights and not the owner's.
    const path = join(dir, "shot.png");
    writeFileSync(path, "readable by the panel");
    const { child, spawnFn } = fakeChild();
    const pending = readAsOwner(OTHER, path, { spawn: spawnFn, panel: PANEL });
    child.emit(
      "error",
      Object.assign(new Error(`spawn ${SETPRIV} ENOENT`), { code: "ENOENT" }),
    );

    await expect(pending).resolves.toEqual({ ok: false, reason: "spawn-failed", detail: "ENOENT" });
    expect(spawnFn).toHaveBeenCalledTimes(1);
    expect(spawnFn.mock.calls[0][0]).toBe(SETPRIV);
  });

  // Needs the right to switch users and an account with a supplementary
  // group, so it runs on a root-run panel host and is skipped elsewhere.
  it.skipIf(!CAN_SWITCH_USER || !MEMBER)(
    "reads a file the owner reaches only through a supplementary group",
    async () => {
      const member = MEMBER!;
      // Under /tmp, which every account may pass through; the default temp
      // folder can sit below one that is closed to other users.
      const root = mkdtempSync("/tmp/panel-read-as-owner-groups-");
      try {
        chmodSync(root, 0o755);
        const place = (name: string, group: number) => {
          const folder = join(root, name);
          mkdirSync(folder);
          const file = join(folder, "shot.png");
          writeFileSync(file, "group bytes");
          chownSync(file, 0, group);
          chmodSync(file, 0o640);
          chownSync(folder, 0, group);
          chmodSync(folder, 0o750);
          return file;
        };
        const owner = { uid: member.uid, gid: member.gid };

        // Closed to everybody but root and the group the account is a
        // supplementary member of.
        await expect(readAsOwner(owner, place("shared", member.group))).resolves.toEqual({
          ok: true,
          bytes: Buffer.from("group bytes"),
        });
        // The child got the owner's groups and none of the panel's: a folder
        // of root's own group stays closed.
        await expect(readAsOwner(owner, place("panel-only", 0))).resolves.toMatchObject({
          ok: false,
          reason: "unreadable",
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it("passes the path without a shell", async () => {
    for (const path of ["-n", "--help", join(dir, "a b; rm -rf $(id) `id` | & > *.png")]) {
      const { finish, spawnFn } = fakeChild();
      const pending = readAsOwner(OTHER, path, { spawn: spawnFn, panel: PANEL });
      finish(0);
      await pending;

      const [command, args, options] = spawnFn.mock.calls[0];
      // An absolute program, so no PATH lookup decides what runs as the owner.
      expect(command).toBe(SETPRIV);
      // Each `--` ends the options of the program before it: whatever follows
      // the last one is a file name, even `-n`.
      expect(args).toEqual([...switchTo(OTHER), path]);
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

      // A real `cat`, started as the test's own user: switching users needs
      // root, so the helper in front of it is left out.
      let child: ChildProcess | undefined;
      const spawnFn = vi.fn<SpawnReader>((_command, args, options) => {
        const cat = args.indexOf("/bin/cat");
        child = spawn(args[cat], args.slice(cat + 1), options);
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
