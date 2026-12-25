import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { connect, createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/**
 * The real server entries, spawned with arguments they must refuse.
 *
 * If the check ever stops working, an entry goes on to evaluate the server. HOME,
 * the state dir, the cwd and the port are the sandbox's own, but the workspace
 * root would be this checkout: panel.config.ts derives it from its own location.
 * So PAVILIO_CANONICAL_ROOT is set to a value it rejects. It throws while it is
 * being evaluated, before the modules that write or bind anything, and the entry
 * exits 1. As a last resort the child is killed when it listens, or at the
 * timeout. Node runs tsx in-process here: the `tsx` binary runs the entry in a
 * child of its own, which a kill of the wrapper would leave behind.
 */
const SERVER_DIR = resolve(__dirname, "..");
const TSX = import.meta.resolve("tsx");
const KILL_AFTER_MS = 30_000;

let sandbox: string;
let home: string;
let stateDir: string;
let cwd: string;

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "entry-args-real-"));
  home = join(sandbox, "home");
  stateDir = join(sandbox, "state");
  cwd = join(sandbox, "cwd");
  for (const dir of [home, stateDir, cwd]) mkdirSync(dir);
});

afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}

function portOpen(port: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect(port, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      done(true);
    });
    socket.once("error", () => done(false));
  });
}

async function runEntry(entry: string, arg: string) {
  const port = await freePort();
  const child = spawn(process.execPath, ["--import", TSX, join(SERVER_DIR, entry), arg], {
    cwd,
    env: {
      ...process.env,
      HOME: home,
      PANEL_AUTH_STATE_DIR: stateDir,
      PANEL_PORT: String(port),
      PAVILIO_CANONICAL_ROOT: "relative/workspace",
    },
    stdio: ["ignore", "pipe", "pipe"],
    timeout: KILL_AFTER_MS,
    killSignal: "SIGKILL",
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  let running = true;
  const closed = new Promise<number | null>((done, fail) => {
    child.once("error", fail);
    child.once("close", done);
  }).finally(() => (running = false));

  // Watched while the entry runs: once it has exited the port is free either way.
  let listened = false;
  const watch = (async () => {
    while (running && !listened) {
      listened = await portOpen(port);
      if (listened) child.kill("SIGKILL");
      await new Promise((r) => setTimeout(r, 25));
    }
  })();

  const status = await closed;
  await watch;
  return { status, stdout, stderr, listened };
}

describe("server entries refuse arguments", () => {
  it("the real entries exit on help and on an unknown argument without a port or state", async () => {
    for (const entry of ["index.ts", "dev.ts"]) {
      const help = await runEntry(entry, "--help");
      expect(help, entry).toMatchObject({ status: 0, stderr: "", listened: false });
      expect(help.stdout, entry).toMatch(/^Usage: /);

      const unknown = await runEntry(entry, "--bogus");
      expect(unknown, entry).toMatchObject({ status: 64, stdout: "", listened: false });
      expect(unknown.stderr, entry).toContain("'--bogus'");

      for (const dir of [home, stateDir, cwd]) expect(readdirSync(dir), entry).toEqual([]);
    }
  });
});
