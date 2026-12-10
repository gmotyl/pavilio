import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { ApiError, apiGet, apiPost } from "../client";

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function lastInit(): RequestInit {
  return fetchMock.mock.lastCall?.[1] as RequestInit;
}

describe("api client core", () => {
  it("apiGet resolves parsed JSON on 2xx", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ items: [1, 2] }));
    await expect(apiGet<{ items: number[] }>("/api/x")).resolves.toEqual({ items: [1, 2] });
    expect(fetchMock.mock.calls[0][0]).toBe("/api/x");
  });

  it("apiGet resolves undefined on 204", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(apiGet("/api/x")).resolves.toBeUndefined();
  });

  it("non-2xx with an error field throws ApiError with that message", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "conflict", reason: "dirty" }, 409));
    const err = await apiGet("/api/x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 409,
      body: { error: "conflict", reason: "dirty" },
      message: "conflict",
    });
  });

  it("non-2xx with a text body throws ApiError with HTTP <status>", async () => {
    fetchMock.mockResolvedValueOnce(new Response("Bad Gateway", { status: 502 }));
    const err = await apiGet("/api/x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 502, body: "Bad Gateway", message: "HTTP 502" });
  });

  it("network errors and aborts propagate unchanged", async () => {
    const network = new TypeError("Failed to fetch");
    fetchMock.mockRejectedValueOnce(network);
    await expect(apiGet("/api/x")).rejects.toBe(network);

    const abort = new DOMException("The operation was aborted.", "AbortError");
    fetchMock.mockRejectedValueOnce(abort);
    const controller = new AbortController();
    await expect(apiPost("/api/x", { a: 1 }, { signal: controller.signal })).rejects.toBe(abort);
    expect(lastInit().signal).toBe(controller.signal);
  });

  it("apiGet forwards the signal", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}));
    const controller = new AbortController();
    await apiGet("/api/x", { signal: controller.signal });
    expect(lastInit().signal).toBe(controller.signal);
  });

  it("apiGet without init calls fetch with the URL only", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}));
    await apiGet("/api/x");
    expect(fetchMock.mock.calls[0]).toEqual(["/api/x"]);
  });

  it("apiPost without a body or signal sends only the method", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }));
    await apiPost("/api/x");
    expect(fetchMock.mock.calls[0]).toEqual(["/api/x", { method: "POST" }]);
    expect(Object.keys(lastInit())).toEqual(["method"]);
  });

  it("apiPost sends JSON with a content-type header", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }));
    await expect(apiPost("/api/x", { name: "a" })).resolves.toEqual({ ok: true });
    const init = lastInit();
    expect(init.method).toBe("POST");
    expect(init.body).toBe(JSON.stringify({ name: "a" }));
    expect(new Headers(init.headers).get("Content-Type")).toBe("application/json");
  });

  it("apiPost sends FormData without a content-type header", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }));
    const form = new FormData();
    form.append("file", "content");
    await apiPost("/api/upload", form);
    const init = lastInit();
    expect(init.body).toBe(form);
    expect(new Headers(init.headers).has("Content-Type")).toBe(false);
  });

  it("apiPost honours the method override", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(apiPost("/api/x", undefined, { method: "DELETE" })).resolves.toBeUndefined();
    expect(lastInit().method).toBe("DELETE");
  });
});
