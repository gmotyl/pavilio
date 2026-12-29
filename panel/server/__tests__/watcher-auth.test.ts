import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Request, Response } from "express";
import { WebSocket, type WebSocketServer } from "ws";

// `lib/auth.ts` reads the token when it is imported. Without one, only the pairing gate can refuse.
vi.hoisted(() => {
  delete process.env.PANEL_TOKEN;
});

import { issueSessionCookie, loadAuthState } from "../lib/mobile-auth";
import * as terminalManager from "../lib/terminal-manager";
import { _resetForTests, recordOutput } from "../lib/terminalActivity";
import { _resetReplayForTests, createReplay, feedReplay } from "../lib/terminalReplay";
import { tailscaleServeHeaders } from "../test-kit";
import { setupWebSocket } from "../watcher";

const SESSION = "s1";
const SCREEN = "text on the terminal screen";
const TYPED = "echo typed\r";
/** One path per kind of socket, with a piece of the data that it sends at once. */
const SOCKETS = [
  { path: "/ws/terminal-activity", data: `"sessionId":"${SESSION}"` },
  { path: `/ws/terminal/${SESSION}`, data: SCREEN },
  { path: "/ws", data: `"type":"connected"` },
];
const ptyWrite = vi.fn();

let stateDir: string;
let server: Server;
let wss: WebSocketServer;
let port: number;
let pairedCookie: string;

/**
 * Open a socket, type into it at once, and report what came first: the close code, or the data the
 * socket exists for. The client never closes a refused socket itself. The server ends the connection
 * only after it read the client's close frame, so a close code means it also read all the input.
 */
function open(path: string, data: string, headers: Record<string, string>) {
  return new Promise<{ code: number | null; messages: string[] }>((resolve, reject) => {
    const messages: string[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers });
    ws.on("open", () => {
      const send = (message: object) => ws.send(JSON.stringify(message), (err) => err && reject(err));
      send({ type: "input", data: TYPED });
      // The terminal answers the first resize with its replay, so ask as the page does.
      send({ type: "resize", cols: 80, rows: 24 });
    });
    ws.on("message", (raw) => {
      messages.push(raw.toString());
      if (!messages.at(-1)!.includes(data)) return;
      resolve({ code: null, messages });
      ws.terminate();
    });
    ws.on("close", (code) => resolve({ code, messages }));
    ws.on("error", reject);
  });
}

async function expectRefused(headers: Record<string, string>): Promise<void> {
  const outcomes = await Promise.all(SOCKETS.map(({ path, data }) => open(path, data, headers)));
  // Compared together, so a failure shows what each of the sockets sent.
  expect(outcomes).toEqual(SOCKETS.map(() => ({ code: 4003, messages: [] })));
  expect(ptyWrite).not.toHaveBeenCalled();
  expect(terminalManager.resizeSession).not.toHaveBeenCalled();
}

async function expectServed(headers: Record<string, string>): Promise<void> {
  for (const { path, data } of SOCKETS) {
    const { code, messages } = await open(path, data, headers);
    expect(code, path).toBeNull();
    expect(messages.join(""), path).toContain(data);
  }
  // The same messages do reach the terminal here, so their absence after a refusal means something.
  expect(ptyWrite.mock.calls).toEqual([[TYPED]]);
  expect(vi.mocked(terminalManager.resizeSession).mock.calls).toEqual([[SESSION, 80, 24]]);
}

beforeAll(async () => {
  stateDir = mkdtempSync(join(tmpdir(), "pavilio-watcher-auth-"));
  vi.stubEnv("PANEL_AUTH_STATE_DIR", stateDir);
  await loadAuthState();
  issueSessionCookie({ headers: {} } as Request, {
    cookie: (name: string, value: string) => (pairedCookie = `${name}=${value}`),
  } as unknown as Response);

  server = createServer();
  wss = setupWebSocket(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = (server.address() as AddressInfo).port;
});

beforeEach(() => {
  _resetForTests();
  recordOutput(SESSION);
  _resetReplayForTests();
  createReplay(SESSION, 80, 24);
  feedReplay(SESSION, SCREEN);
  ptyWrite.mockClear();
  vi.spyOn(terminalManager, "resizeSession").mockClear();
  const subscription = () => ({ dispose: () => {} });
  vi.spyOn(terminalManager, "getSession").mockReturnValue({
    id: SESSION,
    pty: { cols: 80, rows: 24, onData: subscription, onExit: subscription, write: ptyWrite, resize: () => {} },
  } as never);
});

afterAll(async () => {
  for (const client of wss.clients) client.terminate();
  wss.close();
  await new Promise((done) => server.close(done));
  _resetForTests();
  _resetReplayForTests();
  vi.unstubAllEnvs();
  rmSync(stateDir, { recursive: true, force: true });
});

describe("the pairing gate of the panel's sockets", () => {
  it("closes a proxied socket with a forged local Host before sending anything", async () => {
    await expectRefused({ Host: "localhost", ...tailscaleServeHeaders("localhost") });
  });

  it("closes a socket opened by a foreign page", async () => {
    const Host = `localhost:${port}`;
    for (const Origin of ["https://example.com", `http://localhost:${port + 1}`, "null"]) {
      await expectRefused({ Host, Origin });
    }
  });

  it("serves a socket opened by the panel's own page on localhost", async () => {
    await expectServed({ Host: `localhost:${port}`, Origin: `http://localhost:${port}` });
  });

  it("serves a socket with a paired session", async () => {
    const Host = "panel.example.com";
    await expectServed({ Host, Origin: `https://${Host}`, Cookie: pairedCookie, ...tailscaleServeHeaders(Host) });
  });
});
