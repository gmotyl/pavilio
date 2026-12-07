import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createTerminalSession } from "../createTerminalSession";
import { getSessions } from "../sessionStore";
import { readTerminalFocus, writeTerminalFocus } from "../useTerminalSessions";

/**
 * `writeTerminalFocus` is spied on rather than stubbed out: every test but the
 * last one wants the real thing, and the last one needs it to throw. Spreading
 * the original module keeps `readTerminalFocus` — which those tests assert
 * through — the real implementation.
 */
vi.mock("../useTerminalSessions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../useTerminalSessions")>();
  return { ...actual, writeTerminalFocus: vi.fn(actual.writeTerminalFocus) };
});

describe("createTerminalSession", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(writeTerminalFocus).mockClear();
  });

  afterEach(() => vi.restoreAllMocks());

  it("posts, persists focus, and returns the created session", async () => {
    const created = { id: "s9", project: "tailspin", name: "tailspin-2" };
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => created });
    const result = await createTerminalSession("tailspin", []);
    expect(result).toEqual(created);
    expect(readTerminalFocus("tailspin")).toBe("s9");
    const body = JSON.parse((global.fetch as any).mock.calls[0][1].body);
    expect(body.project).toBe("tailspin");
    expect(typeof body.name).toBe("string");
  });

  it("loads the created session into the tab's store before returning", async () => {
    // Without this the store learns of a new terminal only on its next 8s poll,
    // and anything reading it in that window — the `start` pill composing
    // `pavilio-session-start <project>` — finds no such session.
    const created = { id: "s9", project: "tailspin", name: "tailspin-2" };
    global.fetch = vi.fn((_url: string, init?: RequestInit) =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: async () => (init?.method === "POST" ? created : [created]),
      }),
    ) as unknown as typeof fetch;

    await createTerminalSession("tailspin", []);

    expect(getSessions().find((s) => s.id === "s9")?.project).toBe("tailspin");
  });

  it("returns null on non-ok response without persisting focus", async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false });
    const result = await createTerminalSession("tailspin", []);
    expect(result).toBeNull();
    expect(readTerminalFocus("tailspin")).toBeNull();
  });

  it("returns null when fetch throws", async () => {
    global.fetch = vi.fn().mockRejectedValue(new Error("network"));
    const result = await createTerminalSession("tailspin", []);
    expect(result).toBeNull();
  });

  it("still returns the session when remembering its focus throws", async () => {
    // The focus write used to sit INSIDE the try that guards the POST, so a
    // throw from it reported a session the server had already created as a
    // failure. The caller reads `null` as "creation failed": no navigation, no
    // focus broadcast, and a live terminal left behind with nothing pointing
    // at it. Losing the remembered focus costs a differently-selected tab.
    const created = { id: "s9", project: "tailspin", name: "tailspin-2" };
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => created });
    vi.mocked(writeTerminalFocus).mockImplementationOnce(() => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await createTerminalSession("tailspin", []);

    expect(result).toEqual(created);
    expect(vi.mocked(writeTerminalFocus)).toHaveBeenCalledWith("tailspin", "s9");
    expect(warn).toHaveBeenCalled();
  });
});
