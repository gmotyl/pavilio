import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

import AgentSettings from "../AgentSettings";
import { stubFetch } from "../../../test-utils";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AgentSettings speech section", () => {
  it("Settings → Speech has no Speech usage card", async () => {
    stubFetch({}, []);
    const { container } = render(<AgentSettings />);
    await screen.findByRole("heading", { level: 2, name: "Speech" });

    expect(screen.queryByText("Speech usage")).toBeNull();
    expect(container.querySelector('[data-testid="speech-usage"]')).toBeNull();
  });
});
