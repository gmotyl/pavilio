import { afterEach, expect, it, vi } from "vitest";
import { phoneboxApi } from "../phonebox";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("phoneboxApi sends each request to its route", async () => {
  const fetchMock = vi.fn(async (url: string) => (/status|widget/.test(url) ? new Response("{}") : new Response(null, { status: 204 })));
  vi.stubGlobal("fetch", fetchMock);
  await phoneboxApi.status();
  await phoneboxApi.saveKey("key-1");
  await phoneboxApi.test();
  await phoneboxApi.trust();
  expect(await phoneboxApi.widget()).toBe("{}");
  expect(fetchMock.mock.calls).toEqual([
    ["/api/phonebox/status"],
    ["/api/phonebox/key", { method: "PUT", headers: { "Content-Type": "application/json" }, body: '{"key":"key-1"}' }],
    ["/api/phonebox/test", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }],
    ["/api/phonebox/trust", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }],
    ["/api/phonebox/widget"],
  ]);
});
