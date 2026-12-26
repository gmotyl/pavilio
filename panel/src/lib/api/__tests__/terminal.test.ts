import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "../client";
import { terminalApi } from "../terminal";

const fetchMock = vi.fn();
const headers = { "Content-Type": "application/json" };

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => new Response("{}"));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("terminalApi sends the method, address and body of each endpoint", async () => {
  const { signal } = new AbortController();
  const metric = { sessionId: "s1", wsReadyState: -1, stale: false, trigger: "disconnect" as const };
  await terminalApi.sessions();
  await terminalApi.sessions({ signal });
  await terminalApi.createSession({ cwd: undefined, name: "acme-1", project: "acme" });
  await terminalApi.updateSession("s1", { name: "api" });
  await terminalApi.closeSession("s1");
  await terminalApi.osUsers();
  await terminalApi.restorable();
  await terminalApi.restore(["s1", "s2"]);
  await terminalApi.logReconnect(metric);
  expect(fetchMock.mock.calls).toEqual([
    ["/api/terminal/sessions"],
    ["/api/terminal/sessions", { signal }],
    ["/api/terminal/sessions", { method: "POST", headers, body: '{"name":"acme-1","project":"acme"}' }],
    ["/api/terminal/sessions/s1", { method: "PATCH", headers, body: '{"name":"api"}' }],
    ["/api/terminal/sessions/s1", { method: "DELETE" }],
    ["/api/terminal/os-users"],
    ["/api/terminal/restorable"],
    ["/api/terminal/restore", { method: "POST", headers, body: '{"ids":["s1","s2"]}' }],
    ["/api/terminal/reconnect-log", { method: "POST", headers, body: JSON.stringify(metric) }],
  ]);
});

it("terminalApi sends a pasted image without a Content-Type header", async () => {
  const form = new FormData();
  form.append("sessionId", "s1");
  fetchMock.mockResolvedValue(new Response('{"path":"/tmp/paste-1.png"}'));
  expect(await terminalApi.pasteImage(form)).toEqual({ path: "/tmp/paste-1.png" });
  expect(fetchMock.mock.calls).toEqual([["/api/terminal/paste-image", { method: "POST", body: form }]]);
});

it("updating, closing and logging succeed on any 2xx, whatever its body, and reject on a refusal", async () => {
  const answers: Response[] = [];
  fetchMock.mockImplementation(async () => {
    const answer = new Response("not json");
    answers.push(answer);
    return answer;
  });
  await expect(terminalApi.updateSession("s1", { name: "api" })).resolves.toBeUndefined();
  await expect(terminalApi.closeSession("s1")).resolves.toBeUndefined();
  await expect(terminalApi.logReconnect({ sessionId: "s1" })).resolves.toBeUndefined();
  // Not even read and thrown away.
  expect(answers.map((answer) => answer.bodyUsed)).toEqual([false, false, false]);
  fetchMock.mockImplementation(async () => new Response('{"error":"Session not found"}', { status: 404 }));
  const refused = await terminalApi.closeSession("s1").catch((e: unknown) => e);
  expect(refused).toBeInstanceOf(ApiError);
  expect(refused).toMatchObject({ status: 404, message: "Session not found" });
});
