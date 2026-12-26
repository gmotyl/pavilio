import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { agentSettingsApi } from "../agentSettings";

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

it("agentSettingsApi sends the method, address and body of each endpoint", async () => {
  await agentSettingsApi.list();
  await agentSettingsApi.read("/home/acme/my agents/a&b.md");
  await agentSettingsApi.write("/home/acme/a.md", "");
  await agentSettingsApi.actions();
  await agentSettingsApi.runAction("init:codex");
  expect(fetchMock.mock.calls).toEqual([
    ["/api/agent-settings"],
    ["/api/agent-settings/read?path=%2Fhome%2Facme%2Fmy%20agents%2Fa%26b.md"],
    ["/api/agent-settings/write", { method: "POST", headers, body: '{"path":"/home/acme/a.md","content":""}' }],
    ["/api/agent-settings/actions"],
    ["/api/agent-settings/run-action", { method: "POST", headers, body: '{"action":"init:codex"}' }],
  ]);
});

it("a write succeeds on any 2xx, whatever its body", async () => {
  fetchMock.mockImplementation(async () => new Response("not json"));
  await expect(agentSettingsApi.write("/home/acme/a.md", "x")).resolves.toBeUndefined();
});
