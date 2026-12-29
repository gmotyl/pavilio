import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useMobileAccessStatus } from "../useMobileAccessStatus";

const offEnvelope = {
  tailscale: { state: "off", selfHost: "x" },
  lan: { state: "off", lanIp: null },
  host: { wsl: false, wslVmIp: null, platform: "linux" },
};

const fetchCalls = () =>
  (fetch as unknown as { mock: { calls: [string, RequestInit?][] } }).mock.calls;

beforeEach(() => {
  global.fetch = vi.fn(async () =>
    ({ ok: true, json: async () => offEnvelope }) as Response,
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useMobileAccessStatus", () => {
  it("fetches status on mount and polls periodically when enabled", async () => {
    const { result } = renderHook(() => useMobileAccessStatus(true));
    await waitFor(() =>
      expect(result.current.status?.tailscale.state).toBe("off"),
    );
    const initialCalls = (fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
    expect(initialCalls).toBeGreaterThanOrEqual(1);
    await waitFor(
      () =>
        expect(
          (fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length,
        ).toBeGreaterThan(initialCalls),
      { timeout: 3500 },
    );
  });

  it("does not poll when disabled prop is false", async () => {
    const { result } = renderHook(() => useMobileAccessStatus(false));
    await new Promise((r) => setTimeout(r, 50));
    expect(result.current.status).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refresh requests a fresh status probe", async () => {
    const { result } = renderHook(() => useMobileAccessStatus(false));
    await act(async () => {
      await result.current.refresh();
    });
    expect(
      fetchCalls().map(([url]) => url),
    ).toEqual(["/api/mobile-access/status?fresh=1"]);
  });

  it("interval polling does not request a fresh probe", async () => {
    const { result } = renderHook(() => useMobileAccessStatus(true, 20));
    await waitFor(() => expect(result.current.status).not.toBeNull());
    // Mount plus at least two interval ticks, so this cannot pass on the mount call alone.
    await waitFor(() => expect(fetchCalls().length).toBeGreaterThanOrEqual(3));
    expect(
      fetchCalls().every(([url]) => url === "/api/mobile-access/status"),
    ).toBe(true);
  });

  it("exposes enableLan / disableLan that POST to the LAN endpoints", async () => {
    const { result } = renderHook(() => useMobileAccessStatus(true));
    await waitFor(() => expect(result.current.status).not.toBeNull());

    await act(async () => {
      await result.current.enableLan();
    });
    const calls = (fetch as unknown as { mock: { calls: [string, RequestInit?][] } })
      .mock.calls;
    expect(calls.some(([url, init]) =>
      url === "/api/mobile-access/lan/enable" && init?.method === "POST"
    )).toBe(true);

    await act(async () => {
      await result.current.disableLan();
    });
    const calls2 = (fetch as unknown as { mock: { calls: [string, RequestInit?][] } })
      .mock.calls;
    expect(calls2.some(([url, init]) =>
      url === "/api/mobile-access/lan/disable" && init?.method === "POST"
    )).toBe(true);
  });

  const answer = (status: number, body: unknown = {}) =>
    new Response(JSON.stringify(body), { status });
  const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  it("a 403 marks the settings as refused and stops polling", async () => {
    vi.useFakeTimers();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(fetch)
      .mockResolvedValueOnce(answer(200, offEnvelope))
      .mockResolvedValueOnce(answer(403, { error: "loopback only" }));
    const { result, rerender } = renderHook(({ ms }) => useMobileAccessStatus(true, ms), {
      initialProps: { ms: 20 },
    });
    await tick(0);
    expect(result.current.status).not.toBeNull();
    expect(result.current.refused).toBe(false);

    await tick(20);
    expect(result.current.refused).toBe(true);
    expect(result.current.status).toBeNull();

    await tick(500);
    // The sidebar changes its interval when a modal opens; that must not start over.
    rerender({ ms: 10 });
    await tick(500);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(logged).not.toHaveBeenCalled();
  });

  it("a 403 to an action marks the settings as refused", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(answer(403));
    const { result } = renderHook(() => useMobileAccessStatus(false));
    await act(() => result.current.enableLan());
    expect(result.current.refused).toBe(true);
    expect(result.current.status).toBeNull();
  });

  it("a poll in flight during the refusal neither resumes polling nor restores the status", async () => {
    vi.useFakeTimers();
    let settle!: (res: Response) => void;
    vi.mocked(fetch)
      .mockResolvedValueOnce(answer(200, offEnvelope))
      .mockReturnValueOnce(new Promise((resolve) => (settle = resolve)))
      .mockResolvedValueOnce(answer(403));
    const { result } = renderHook(() => useMobileAccessStatus(true, 20));
    await tick(20);
    await act(() => result.current.enable());
    expect(result.current.refused).toBe(true);

    settle(answer(200, offEnvelope));
    await tick(500);
    expect(result.current.refused).toBe(true);
    expect(result.current.status).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it.each([401, 500])("another error keeps polling (%i)", async (code) => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(fetch)
      .mockResolvedValueOnce(answer(code))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const { result } = renderHook(() => useMobileAccessStatus(true, 20));
    await tick(20);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result.current.refused).toBe(false);

    await tick(20);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(result.current.refused).toBe(false);
    expect(result.current.status?.tailscale.state).toBe("off");
  });
});
