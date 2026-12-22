import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pushApi } from "../push";

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("pushApi sends each request to its route with its body and signal", async () => {
  const { signal } = new AbortController();
  const subscription = { endpoint: "https://push.example/1", keys: { p256dh: "p", auth: "a" } };
  const headers = { "Content-Type": "application/json" };
  await pushApi.key({ signal });
  await pushApi.subscribe(subscription, { signal });
  await pushApi.unsubscribe(subscription.endpoint, { signal });
  expect(fetchMock.mock.calls).toEqual([
    ["/api/push/key", { signal }],
    ["/api/push/subscriptions", { method: "POST", signal, headers, body: JSON.stringify(subscription) }],
    [
      "/api/push/subscriptions",
      { method: "DELETE", signal, headers, body: JSON.stringify({ endpoint: subscription.endpoint }) },
    ],
  ]);
});
