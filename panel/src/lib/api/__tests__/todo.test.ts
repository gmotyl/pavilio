import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { todoApi } from "../todo";

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  // A fresh Response per call: a body can be read only once.
  fetchMock.mockImplementation(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const P = "my proj";
const E = encodeURIComponent(P);
const ID = "a/b";
const T = `/api/todo/${E}/tasks/${encodeURIComponent(ID)}`;
const JSON_POST = (body?: unknown) =>
  body === undefined
    ? { method: "POST" }
    : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };

describe("todoApi", () => {
  it("todoApi sends each todo request to its encoded URL with its body", async () => {
    await todoApi.list(P);
    await todoApi.comments(P, ID);
    await todoApi.close(P, ID);
    await todoApi.due(P, ID, { day: "none", dropRecurrence: true });
    await todoApi.progress(P, ID, { on: false });
    await todoApi.claim(P, ID);
    expect(fetchMock.mock.calls).toEqual([
      [`/api/todo/${E}`],
      [`${T}/comments`],
      [`${T}/close`, JSON_POST()],
      [`${T}/due`, JSON_POST({ day: "none", dropRecurrence: true })],
      [`${T}/progress`, JSON_POST({ on: false })],
      [`${T}/claim`, JSON_POST()],
    ]);
  });
});
