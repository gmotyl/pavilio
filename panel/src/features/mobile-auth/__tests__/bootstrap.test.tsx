import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MobileAuthBootstrap } from "../MobileAuthBootstrap";

let reload: ReturnType<typeof vi.fn>;

function setHost(host: string) {
  Object.defineProperty(window, "location", {
    writable: true,
    value: { ...window.location, hostname: host, hash: "", pathname: "/", search: "", reload },
  });
}

beforeEach(() => {
  vi.restoreAllMocks();
  reload = vi.fn();
  global.fetch = vi.fn();
});

const status = (code: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status: code });

function renderBootstrap() {
  return render(
    <MobileAuthBootstrap>
      <div>app</div>
    </MobileAuthBootstrap>,
  );
}

describe("MobileAuthBootstrap", () => {
  it("on localhost mounts the panel once the server trusts it", async () => {
    setHost("localhost");
    let answer!: (res: Response) => void;
    vi.mocked(fetch).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    renderBootstrap();

    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        "/api/auth/status",
        expect.objectContaining({ credentials: "include" }),
      ),
    );
    // Nothing mounts before the server has answered.
    expect(screen.getByText("Checking pairing…")).toBeInTheDocument();
    expect(screen.queryByText("app")).not.toBeInTheDocument();

    answer(status(200, { authRequired: false, authenticated: true }));
    expect(await screen.findByText("app")).toBeInTheDocument();
  });

  it("on localhost shows the pairing gate when the server refuses", async () => {
    setHost("localhost");
    vi.mocked(fetch).mockResolvedValueOnce(status(401));
    renderBootstrap();
    expect(await screen.findByText(/scan a fresh QR/i)).toBeInTheDocument();
    expect(screen.queryByText("app")).not.toBeInTheDocument();
  });

  it("on localhost exchanges a pairing link and reloads", async () => {
    // `window.location` is a stub here; `document.URL` is the address the page really has.
    window.history.replaceState(null, "", "/#mt=ABC");
    setHost("localhost");
    window.location.hash = "#mt=ABC";
    let urlAtReload: string | undefined;
    reload.mockImplementation(() => {
      urlAtReload = document.URL;
    });
    vi.mocked(fetch).mockResolvedValueOnce(status(200, { ok: true }));
    renderBootstrap();
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    // A token left in the address would be exchanged again after every reload.
    expect(urlAtReload).toBeDefined();
    expect(urlAtReload).not.toContain("#mt=");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(
      "/api/auth/mobile-login",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ token: "ABC" }) }),
    );
    expect(screen.queryByText("app")).not.toBeInTheDocument();
  });

  it("mounts the panel when only the panel token is missing", async () => {
    setHost("mac.foo.ts.net");
    vi.mocked(fetch).mockResolvedValueOnce(
      status(200, { authRequired: true, authenticated: false }),
    );
    renderBootstrap();
    expect(await screen.findByText("app")).toBeInTheDocument();
  });

  it("on localhost mounts the panel when the server cannot be reached", async () => {
    setHost("localhost");
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderBootstrap();
    expect(await screen.findByText("app")).toBeInTheDocument();
  });

  it.each(["127.0.0.1", "[::1]"])("treats %s as a local host name", async (host) => {
    setHost(host);
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderBootstrap();
    expect(await screen.findByText("app")).toBeInTheDocument();
  });

  it("on a remote host shows the pairing gate when the server cannot be reached", async () => {
    setHost("mac.foo.ts.net");
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderBootstrap();
    expect(await screen.findByText(/scan a fresh QR/i)).toBeInTheDocument();
    expect(screen.queryByText("app")).not.toBeInTheDocument();
  });

  it.each([
    ["localhost", "app"],
    ["mac.foo.ts.net", /scan a fresh QR/i],
  ])("a server error is no verdict, so it counts as unreachable on %s", async (host, shown) => {
    setHost(host);
    vi.mocked(fetch).mockResolvedValueOnce(status(502));
    renderBootstrap();
    expect(await screen.findByText(shown)).toBeInTheDocument();
  });

  it.each([
    [200, "app"],
    [401, /scan a fresh QR/i],
  ])("a pairing exchange that throws leaves the decision to the status (%i)", async (code, shown) => {
    setHost("mac.foo.ts.net");
    window.location.hash = "#mt=ABC";
    vi.mocked(fetch)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(status(code));
    renderBootstrap();
    expect(await screen.findByText(shown)).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
  });

  it("on .ts.net with #mt=token posts login and reloads on success", async () => {
    // Not "renders children": this document was fetched before the cookie
    // existed, so its blocking `/api/preferences.js` 401'd. Mounting the app on
    // it would leave every portable preference stuck on its default and every
    // portable write dropped — see preferences/__tests__/auth-interlock.test.tsx.
    setHost("mac.foo.ts.net");
    window.location.hash = "#mt=ABC";
    (global.fetch as any).mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true }) });
    render(
      <MobileAuthBootstrap>
        <div>app</div>
      </MobileAuthBootstrap>
    );
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("app")).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith(
      "/api/auth/mobile-login",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("on remote host without fragment: probes /api/auth/status; a 200 renders children", async () => {
    setHost("192.168.10.45");
    (global.fetch as any).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ authRequired: true, authenticated: true }),
    });
    render(
      <MobileAuthBootstrap>
        <div>app</div>
      </MobileAuthBootstrap>,
    );
    await waitFor(() => expect(screen.getByText("app")).toBeInTheDocument());
    expect(fetch).toHaveBeenCalledWith(
      "/api/auth/status",
      expect.objectContaining({ credentials: "include" }),
    );
  });

  it("on remote host without cookie and without fragment renders PairingGate", async () => {
    setHost("mac.foo.ts.net");
    (global.fetch as any).mockResolvedValueOnce(status(401));
    render(
      <MobileAuthBootstrap>
        <div>app</div>
      </MobileAuthBootstrap>
    );
    await waitFor(() => expect(screen.getByText(/scan a fresh QR/i)).toBeInTheDocument());
    expect(screen.queryByText("app")).not.toBeInTheDocument();
  });
});
