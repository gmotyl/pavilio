/** Settings → "Keep awake": the per-machine `keepAwake` preference, offered only where it works. */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { preferences } from "../../../preferences/declarations";
import { readPreference } from "../../../preferences/store";
import AgentSettings from "../../agents/AgentSettings";
import { KeepAwakeSection } from "../KeepAwakeSection";

const LABEL = "Keep this PC awake while agents work";

function stubServer(answer: () => Response | Promise<Response>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/keep-awake") return answer();
    return url.startsWith("/api/agent-settings") ? Response.json([]) : new Response("{}");
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const supported = () => Response.json({ supported: true });
const findSwitch = () => screen.findByRole<HTMLInputElement>("checkbox", { name: LABEL });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("KeepAwakeSection", () => {
  it("shows the switch, off by default, where it is supported", async () => {
    stubServer(supported);
    render(<KeepAwakeSection />);
    expect((await findSwitch()).checked).toBe(false);
  });

  it("draws nothing where it is not supported or the request fails", async () => {
    const answers: (() => Response | Promise<Response>)[] = [
      () => Response.json({ supported: false }),
      () => Response.json({ error: "no such route" }, { status: 404 }),
      () => Response.json(null),
      () => Promise.reject(new TypeError("Failed to fetch")),
      () => new Promise<Response>(() => {}), // no answer yet
    ];
    for (const answer of answers) {
      const fetchMock = stubServer(answer);
      const { container, unmount } = render(<KeepAwakeSection />);
      expect(fetchMock).toHaveBeenCalledWith("/api/keep-awake");
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(container.innerHTML).toBe("");
      unmount();
    }
  });

  it("saves the switch as this machine's preference", async () => {
    const user = userEvent.setup();
    const fetchMock = stubServer(supported);
    render(<KeepAwakeSection />);
    const saved = () =>
      fetchMock.mock.calls.filter(([url]) => String(url) === "/api/preferences").map(([, init]) => JSON.parse(String(init?.body)));

    await user.click(await findSwitch());
    expect(readPreference(preferences.keepAwake)).toEqual({ enabled: true });
    await waitFor(() => expect(saved()).toEqual([{ keepAwake: { enabled: true } }]));

    await user.keyboard(" ");
    expect((await findSwitch()).checked).toBe(false);
    await waitFor(() => expect(saved().at(-1)).toEqual({ keepAwake: { enabled: false } }));
  });

  it("stands in Settings after Activity LED", async () => {
    stubServer(supported);
    render(<AgentSettings />);
    // The whole page takes over a second to draw on a loaded machine.
    const section = await screen.findByTestId("keep-awake", {}, { timeout: 5000 });
    expect(screen.getByTestId("activity-led").compareDocumentPosition(section)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.getByTestId("phonebox").compareDocumentPosition(section)).toBe(Node.DOCUMENT_POSITION_PRECEDING);
  });

  it("reads a malformed value as off", () => {
    const { parse } = preferences.keepAwake.codec;
    for (const raw of ["{}", '{"enabled":"yes"}', '{"enabled":1}']) expect(parse(raw)).toEqual({ enabled: false });
    // A throw reads as the default, which is off.
    for (const raw of ["true", "null", "[]", '"on"']) expect(() => parse(raw)).toThrow();
    expect(preferences.keepAwake.default).toEqual({ enabled: false });
  });
});
