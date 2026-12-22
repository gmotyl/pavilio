/** Settings → "PhoneBox": the preference, the write-only key, and what a test or a send reports. */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PhoneBoxFailureCode, PhoneBoxStatusResponse } from "../../../../shared/api/phonebox";
import { preferences } from "../../../preferences/declarations";
import { readPreference } from "../../../preferences/store";
import AgentSettings from "../../agents/AgentSettings";
import { PhoneBoxSection, STATUS_POLL_MS } from "../PhoneBoxSection";

const KEY = "webhook-key-1";
const WIDGET = "<style>\n  .tile { color: red }\n</style>\n<p>zażółć</p>\n";

type Answer = () => Response | Promise<Response>;
const ok = () => new Response(null, { status: 204 });
const failure = (code: PhoneBoxFailureCode, error = code) => () => Response.json({ code, error }, { status: 502 });

/** The panel server: `status` is what it reports, `on` what each write answers. */
function stubServer(initial: Partial<PhoneBoxStatusResponse> = {}, on: Record<string, Answer> = {}) {
  const server = {
    status: { hasKey: false, hasPin: false, detectedHost: "192.0.2.1", lastSuccessAt: null, lastError: null, ...initial } as PhoneBoxStatusResponse,
    on: { "/api/phonebox/widget": () => new Response(WIDGET), ...on } as Record<string, Answer>,
    calls: [] as { url: string; method: string; body: unknown }[],
    to: (url: string) => server.calls.filter((c) => c.url === url),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      server.calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (server.on[url]) return server.on[url]();
      if (url === "/api/phonebox/status") return Response.json(server.status);
      return url.startsWith("/api/phonebox/") ? ok() : new Response("{}");
    }),
  );
  return server;
}

const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const statusLine = () => screen.getByRole("status").textContent;

/** Rendered, with the first status and the widget code loaded. */
async function open(...args: Parameters<typeof stubServer>) {
  const server = stubServer(...args);
  render(<PhoneBoxSection />);
  await waitFor(() => expect(field("Address").placeholder).toBe("192.0.2.1"));
  return server;
}

let copied: string[];
beforeEach(() => {
  copied = [];
  Object.defineProperty(window, "isSecureContext", { value: false, configurable: true });
  Object.assign(document, {
    execCommand: vi.fn(() => {
      copied.push((document.activeElement as HTMLTextAreaElement).value);
      return true;
    }),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("PhoneBoxSection", () => {
  it("the section is off by default and shows the detected host", async () => {
    await open();
    expect(screen.getByRole("heading", { name: "PhoneBox" })).toBeTruthy();
    expect(field("Send session states and banners").checked).toBe(false);
    expect(field("Address").value).toBe("");
    expect(screen.queryByText("Saved")).toBeNull();
    expect(statusLine()).toBe("");
  });

  it("stands in Settings after Activity LED", async () => {
    stubServer({}, { "/api/agent-settings": () => Response.json([]), "/api/agent-settings/actions": () => Response.json([]) });
    render(<AgentSettings />);
    const section = await screen.findByTestId("phonebox");
    expect(screen.getByTestId("activity-led").compareDocumentPosition(section)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    await waitFor(() => expect(field("Address").placeholder).toBe("192.0.2.1"));
  });

  it("says which PhoneBox option it needs", async () => {
    await open();
    const hint = document.getElementById("phonebox-hint")!.textContent;
    expect(hint).toContain("General > Wi-Fi & Tailscale");
    expect(hint).toContain("Let the phone connect without the USB cable");
  });

  it("saves the switch and the address, which may be emptied again", async () => {
    const user = userEvent.setup();
    await open();
    await user.click(field("Send session states and banners"));
    await user.type(field("Address"), " 192.0.2.7 {Enter}");
    expect(readPreference(preferences.phonebox)).toEqual({ enabled: true, host: "192.0.2.7" });
    await user.clear(field("Address"));
    await user.tab();
    expect(readPreference(preferences.phonebox)).toEqual({ enabled: true, host: "" });
  });

  it("stores the key, empties the field and shows Saved", async () => {
    const user = userEvent.setup();
    const server = await open();
    server.on["/api/phonebox/key"] = () => {
      server.status.hasKey = true;
      return ok();
    };
    const key = field("Webhook key");
    expect(key.type).toBe("password");
    expect(key.autocomplete).toBe("off");
    expect(button("Save key").disabled).toBe(true);

    await user.type(key, KEY);
    await user.click(button("Save key"));

    expect(await screen.findByText("Saved")).toBeTruthy();
    expect(key.value).toBe("");
    expect(server.to("/api/phonebox/key")).toEqual([{ url: "/api/phonebox/key", method: "PUT", body: { key: KEY } }]);
    expect(document.body.innerHTML).not.toContain(KEY);
    expect(JSON.stringify(readPreference(preferences.phonebox))).not.toContain(KEY);
  });

  it("keeps a refused key in the field and says why", async () => {
    const user = userEvent.setup();
    await open({}, { "/api/phonebox/key": () => Response.json({ error: "The key may hold only visible ASCII characters" }, { status: 400 }) });
    await user.type(field("Webhook key"), "sécret{Enter}");
    await waitFor(() => expect(statusLine()).toContain("visible ASCII"));
    expect(field("Webhook key").value).toBe("sécret");
  });

  it("removes a stored key", async () => {
    const user = userEvent.setup();
    const server = await open({ hasKey: true });
    server.on["/api/phonebox/key"] = () => {
      server.status.hasKey = false;
      return ok();
    };
    await user.click(button("Remove key"));
    await waitFor(() => expect(screen.queryByText("Saved")).toBeNull());
    expect(server.to("/api/phonebox/key")[0].body).toEqual({ key: "" });
  });

  it("tests once, however often it is pressed, and reports success", async () => {
    let answer: (res: Response) => void = () => {};
    const server = await open({ hasKey: true }, { "/api/phonebox/test": () => new Promise((resolve) => (answer = resolve)) });
    fireEvent.click(button("Test"));
    fireEvent.click(button("Test"));
    await waitFor(() => expect(server.to("/api/phonebox/test")).toHaveLength(1));
    expect(button("Test").disabled).toBe(true);
    expect(statusLine()).toContain("Testing");
    await act(async () => answer(ok()));
    await waitFor(() => expect(statusLine()).toBe("Test notification sent"));
    expect(server.to("/api/phonebox/test")).toHaveLength(1);
    await waitFor(() => expect(button("Test").disabled).toBe(false));
  });

  it("an address typed just before Test is saved before the test runs", async () => {
    const user = userEvent.setup();
    let answer: (res: Response) => void = () => {};
    const server = await open({ hasKey: true }, { "/api/preferences": () => new Promise((resolve) => (answer = resolve)) });
    await user.type(field("Address"), "192.0.2.7");
    await user.click(button("Test"));
    await waitFor(() => expect(server.to("/api/preferences")).toHaveLength(1));
    expect(server.to("/api/phonebox/test")).toHaveLength(0);
    await act(async () => answer(new Response("{}")));
    await waitFor(() => expect(server.to("/api/phonebox/test")).toHaveLength(1));
  });

  it("does not test the old address when the new one could not be saved", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const user = userEvent.setup();
    const server = await open({ hasKey: true }, { "/api/preferences": () => new Response("", { status: 500 }) });
    await user.type(field("Address"), "192.0.2.7");
    await user.click(button("Test"));
    await waitFor(() => expect(statusLine()).toBe("The address could not be saved. Try again."));
    expect(server.to("/api/phonebox/test")).toHaveLength(0);
  });

  it.each([
    ["no-key", /Webhooks.*Copy key/],
    ["refused", /refused the key.*Copy key.*again/],
    ["unreachable", /Start PhoneBox on Windows.*Let the phone connect without the USB cable.*check the address/],
  ] as const)("a test that fails with %s says what to do", async (code, text) => {
    const user = userEvent.setup();
    await open({}, { "/api/phonebox/test": failure(code) });
    await user.click(button("Test"));
    await waitFor(() => expect(statusLine()).toMatch(text));
    expect(screen.queryByRole("button", { name: "Trust the new certificate" })).toBeNull();
  });

  it("shows any other failure in the server's words", async () => {
    const user = userEvent.setup();
    await open({}, { "/api/phonebox/test": failure("bad-response", "PhoneBox answered 500" as never) });
    await user.click(button("Test"));
    await waitFor(() => expect(statusLine()).toBe("PhoneBox answered 500"));
  });

  it("offers to trust a new certificate", async () => {
    const user = userEvent.setup();
    const server = await open({ hasKey: true, hasPin: true }, { "/api/phonebox/test": failure("untrusted-certificate") });
    expect(screen.queryByRole("button", { name: "Trust the new certificate" })).toBeNull();
    await user.click(button("Test"));
    await user.click(await screen.findByRole("button", { name: "Trust the new certificate" }));

    await waitFor(() => expect(statusLine()).toContain("trusted"));
    expect(server.to("/api/phonebox/trust")).toEqual([{ url: "/api/phonebox/trust", method: "POST", body: {} }]);
    expect(screen.queryByRole("button", { name: "Trust the new certificate" })).toBeNull();
  });

  it("offers it after a background send as well, and reads the status again", async () => {
    const user = userEvent.setup();
    const server = await open({ lastError: { code: "untrusted-certificate", message: "not trusted" } });
    expect(statusLine()).toMatch(/expected after PhoneBox was reinstalled/);
    server.on["/api/phonebox/trust"] = () => {
      server.status.lastError = null;
      return ok();
    };
    await user.click(button("Trust the new certificate"));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Trust the new certificate" })).toBeNull());
  });

  it("keeps offering it after an action that does not touch the certificate", async () => {
    await open({ lastError: { code: "untrusted-certificate", message: "not trusted" } });
    fireEvent.click(button("Copy widget code"));
    await waitFor(() => expect(statusLine()).toMatch(/^Widget code copied.*new certificate/));
    expect(button("Trust the new certificate")).toBeTruthy();
  });

  const error = (code: PhoneBoxFailureCode) => ({ lastError: { code, message: code } });
  const never = () => new Promise<Response>(() => {});

  it("shows an error that a saved key does not answer beside the confirmation", async () => {
    const user = userEvent.setup();
    await open(error("unreachable"));
    await user.type(field("Webhook key"), `${KEY}{Enter}`);
    await waitFor(() => expect(statusLine()).toMatch(/^Key saved.*Start PhoneBox/));
  });

  it.each([
    ["Test", "unreachable", "Test notification sent"],
    ["Test", "bad-response", "Test notification sent"],
    ["Trust the new certificate", "untrusted-certificate", "The new certificate is trusted"],
    ["Save key", "refused", "Key saved"],
  ] as const)("%s shows no outdated %s beside its success, before the new status is there", async (name, code, text) => {
    const user = userEvent.setup();
    const server = await open(error(code));
    server.on["/api/phonebox/status"] = never;
    await user.type(field("Webhook key"), KEY);
    await user.click(button(name));
    await waitFor(() => expect(statusLine()).toBe(text));
  });

  it.each([
    ["Copy widget code", /^Widget code copied.*Start PhoneBox/],
    ["Save key", /^Key saved.*Start PhoneBox/],
  ])("%s keeps an error it does not answer, before the new status is there", async (name, text) => {
    const user = userEvent.setup();
    const server = await open(error("unreachable"));
    server.on["/api/phonebox/status"] = never;
    await user.type(field("Webhook key"), KEY);
    await user.click(button(name));
    await waitFor(() => expect(statusLine()).toMatch(text));
  });

  it("Trust keeps an error about the key, before the new status is there", async () => {
    const user = userEvent.setup();
    const server = await open(error("refused"), { "/api/phonebox/test": failure("untrusted-certificate") });
    server.on["/api/phonebox/status"] = never;
    await user.click(button("Test"));
    await user.click(await screen.findByRole("button", { name: "Trust the new certificate" }));
    await waitFor(() => expect(statusLine()).toMatch(/^The new certificate is trusted.*refused the key/));
  });

  it("shows an error about the key beside a trusted certificate", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const server = await open(error("untrusted-certificate"));
    server.on["/api/phonebox/trust"] = () => {
      server.status = { ...server.status, ...error("refused") };
      return ok();
    };
    fireEvent.click(button("Trust the new certificate"));
    await waitFor(() => expect(statusLine()).toMatch(/^The new certificate is trusted.*refused the key/));
  });

  it("goes on when the status is not answered after an action", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const server = await open({ hasKey: true });
    let late: (res: Response) => void = () => {};
    server.on["/api/phonebox/status"] = () => new Promise((resolve) => (late = resolve));
    fireEvent.click(button("Test"));
    await waitFor(() => expect(statusLine()).toBe("Test notification sent"));
    expect(button("Test").disabled).toBe(false);

    // The next poll brings what the test itself changed, which is no reason to drop its outcome.
    delete server.on["/api/phonebox/status"];
    const before = server.status;
    server.status = { ...before, lastSuccessAt: Date.now() };
    await act(() => vi.advanceTimersByTimeAsync(STATUS_POLL_MS));
    await waitFor(() => expect(screen.getByText(/^Last sent/)).toBeTruthy());
    expect(statusLine()).toBe("Test notification sent");

    await act(async () => late(Response.json(before)));
    expect(screen.getByText(/^Last sent/)).toBeTruthy();

    server.status = { ...server.status, ...error("unreachable") };
    await act(() => vi.advanceTimersByTimeAsync(STATUS_POLL_MS));
    await waitFor(() => expect(statusLine()).toMatch(/^PhoneBox cannot be reached/));
  });

  it("keeps a key typed while the one before it is saved", async () => {
    const user = userEvent.setup();
    let answer: (res: Response) => void = () => {};
    await open({}, { "/api/phonebox/key": () => new Promise((resolve) => (answer = resolve)) });
    await user.type(field("Webhook key"), `${KEY}{Enter}`);
    await user.type(field("Webhook key"), "2");
    await act(async () => answer(ok()));
    await waitFor(() => expect(statusLine()).toBe("Key saved"));
    expect(field("Webhook key").value).toBe(`${KEY}2`);
  });

  it("ignores a status answer older than the one shown", async () => {
    const answers: ((res: Response) => void)[] = [];
    const server = stubServer({}, { "/api/phonebox/status": () => new Promise((resolve) => answers.push(resolve)) });
    render(<PhoneBoxSection />);
    fireEvent.click(button("Test"));
    await waitFor(() => expect(answers).toHaveLength(2));
    await act(async () => answers[1](Response.json({ ...server.status, hasKey: true })));
    expect(await screen.findByText("Saved")).toBeTruthy();
    await act(async () => answers[0](Response.json({ ...server.status, hasKey: false })));
    expect(screen.queryByText("Saved")).toBeTruthy();
  });

  it("stops asking once it is closed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const server = stubServer();
    const { unmount } = render(<PhoneBoxSection />);
    await act(() => vi.advanceTimersByTimeAsync(STATUS_POLL_MS));
    const asked = server.to("/api/phonebox/status").length;
    expect(asked).toBeGreaterThan(1);
    unmount();
    await vi.advanceTimersByTimeAsync(STATUS_POLL_MS * 3);
    expect(server.to("/api/phonebox/status")).toHaveLength(asked);
  });

  it("follows what the bridge reports while the page is open", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const server = await open({ hasKey: true });
    fireEvent.click(button("Test"));
    await waitFor(() => expect(statusLine()).toBe("Test notification sent"));
    server.status = { ...server.status, lastError: { code: "unreachable", message: "x" } };
    await act(() => vi.advanceTimersByTimeAsync(STATUS_POLL_MS));
    await waitFor(() => expect(statusLine()).toMatch(/Start PhoneBox/));
    server.status = { ...server.status, lastError: null, lastSuccessAt: Date.now() };
    await act(() => vi.advanceTimersByTimeAsync(STATUS_POLL_MS));
    await waitFor(() => expect(statusLine()).toBe(""));
    // Outside the live region, or every heartbeat would be read out.
    expect(screen.getByText(/^Last sent/)).toBeTruthy();
  });

  it("copies the widget code", async () => {
    const server = await open();
    await waitFor(() => expect(server.to("/api/phonebox/widget")).toHaveLength(1));
    await act(async () => {});
    fireEvent.click(button("Copy widget code"));
    // Within the click itself: Safari refuses a copy that comes after a request.
    expect(copied).toEqual([WIDGET]);
    await waitFor(() => expect(statusLine()).toBe("Widget code copied"));
    expect(server.to("/api/phonebox/widget")).toHaveLength(1);
  });

  it("loads the widget code on the press when it was not there yet", async () => {
    const server = await open({}, { "/api/phonebox/widget": () => new Response("", { status: 500 }) });
    server.on["/api/phonebox/widget"] = () => new Response(WIDGET);
    fireEvent.click(button("Copy widget code"));
    await waitFor(() => expect(copied).toEqual([WIDGET]));
  });

  it("says when the browser refuses the copy", async () => {
    vi.mocked(document.execCommand).mockReturnValue(false);
    await open();
    fireEvent.click(button("Copy widget code"));
    await waitFor(() => expect(statusLine()).toContain("refused"));
  });
});
