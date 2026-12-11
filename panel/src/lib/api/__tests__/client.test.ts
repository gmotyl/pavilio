import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { ApiError, apiGet, apiGetText, apiPost, bodyError, statusMessage } from "../client";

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

  it("apiGetText resolves the body as text and throws ApiError on non-2xx", async () => {
    fetchMock.mockResolvedValueOnce(new Response("not { json"));
    await expect(apiGetText("/api/x")).resolves.toBe("not { json");
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "file too large", size: 9 }, 413));
    await expect(apiGetText("/api/x")).rejects.toMatchObject({ status: 413, body: { error: "file too large", size: 9 } });
  });

  it("a non-2xx answer offering only json() still yields its body", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({ error: "push rejected" }) });
    await expect(apiGet("/api/x")).rejects.toMatchObject({ status: 500, body: { error: "push rejected" }, message: "push rejected" });
    fetchMock.mockResolvedValueOnce({ ok: false, status: 502 });
    await expect(apiGet("/api/x")).rejects.toMatchObject({ status: 502, body: "", message: "HTTP 502" });
  });

  it("a non-2xx answer whose body read fails still throws ApiError with its status", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 503,
      text: () => Promise.reject(new TypeError("body stream already read")),
    });
    const err = await apiGet("/api/x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 503, body: "", message: "HTTP 503" });
  });

  it("statusMessage and bodyError read an ApiError the way call sites did", () => {
    const err = new ApiError(404, { error: "missing", code: "x" }, "missing");
    expect(statusMessage(err)).toBe("HTTP 404");
    expect(statusMessage(new TypeError("Failed to fetch"))).toBe("Failed to fetch");
    expect(statusMessage("plain")).toBe("plain");
    expect(bodyError(err.body)).toBe("missing");
    expect(bodyError({ error: 1 })).toBeUndefined();
    expect(bodyError("text")).toBeUndefined();
    expect(bodyError(null)).toBeUndefined();
  });
});
