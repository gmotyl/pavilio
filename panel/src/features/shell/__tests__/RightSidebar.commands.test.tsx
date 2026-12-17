import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import RightSidebar from "../RightSidebar";
import { queryWrapper } from "../../../test-support/queryWrapper";

beforeEach(() => {
  // Mock fetch so FileTree's useFileIndex calls don't error in jsdom
  global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => [] }) as unknown as typeof fetch;
});

describe("RightSidebar Commands section", () => {
  it("renders a Commands section with Claude and OpenCode sub-tree labels", () => {
    render(
      <MemoryRouter>
        <RightSidebar />
      </MemoryRouter>,
      // FileTree reads its listings from the query cache.
      { wrapper: queryWrapper().wrapper },
    );
    expect(screen.getByRole("button", { name: /commands/i })).toBeInTheDocument();
    expect(screen.getByText(/\.claude\/commands/i)).toBeInTheDocument();
    expect(screen.getByText(/\.opencode\/commands/i)).toBeInTheDocument();
  });
});
