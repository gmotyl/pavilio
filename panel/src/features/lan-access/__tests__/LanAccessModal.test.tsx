import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { LanAccessModal } from "../LanAccessModal";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("LanAccessModal", () => {
  it("the LAN access modal says that access is managed on the host", async () => {
    // The real hook, so this covers the way from the 403 to the text.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "loopback only" }), { status: 403 })),
    );
    const { container } = render(<LanAccessModal onClose={() => {}} />);

    expect(
      await screen.findByText(
        "Access is managed on the computer that runs the panel. Open the panel there on localhost (port 3010 by default) to change it.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Loading…")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(container.querySelector("svg")).toBeNull();
  });
});
