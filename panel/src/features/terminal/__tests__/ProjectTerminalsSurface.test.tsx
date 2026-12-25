import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const surfaceProps = vi.fn();
const projectFilter = vi.fn();
const allFilter = vi.fn();
vi.mock("../TerminalsSurface", () => ({
  __esModule: true,
  default: (props: Record<string, unknown>) => {
    surfaceProps(props);
    return <div data-testid="surface">{String(props.currentProject)}</div>;
  },
  TerminalsSurface: (props: Record<string, unknown>) => {
    surfaceProps(props);
    return <div data-testid="surface">{String(props.currentProject)}</div>;
  },
}));
vi.mock("../useTerminalSessions", async (orig) => ({
  ...(await orig<typeof import("../useTerminalSessions")>()),
  useTerminalSessions: () => ({
    sessions: [{ id: "s1", project: "tailspin", name: "dev" }],
    focusedId: "s1",
    setFocusedId: () => {},
    minimisedIds: ["s2"],
    createSession: async () => {},
    deleteSession: () => {},
    updateSession: () => {},
    reorder: () => {},
    tiles: [{ sessionId: "s1", x: 0, y: 0, w: 12, h: 12 }],
    placeTiles: () => {},
    applyPreset: () => {},
    filter: projectFilter,
  }),
}));
vi.mock("../useAllTerminalSessions", () => ({
  useAllTerminalSessions: () => ({
    sessions: [{ id: "n1", project: "northwind", name: "other" }],
    minimisedIds: ["n1"],
    refresh: () => {}, filter: allFilter,
  }),
}));
vi.mock("../useTerminalMaximized", () => ({
  useTerminalMaximized: () => [false, () => {}, () => {}],
}));
vi.mock("../../projects/useProjects", () => ({
  useProjects: () => [{ name: "tailspin", repos: [] }],
}));
vi.mock("../../projects/useITermShortcuts", () => ({
  useITermShortcuts: vi.fn(),
}));

import ProjectTerminalsSurface from "../ProjectTerminalsSurface";
import { TerminalsPage } from "../TerminalsPage";
// The surface reads the panel's one speech host from context, so every mount
// needs the provider above it — see SpeechHostProvider.
import { TerminalSpeechHost } from "../TerminalSpeechHost";
import { useITermShortcuts } from "../../projects/useITermShortcuts";

describe("ProjectTerminalsSurface", () => {
  it("passes the project's sessions to TerminalsSurface", () => {
    render(
      <MemoryRouter>
        <TerminalSpeechHost>
          <ProjectTerminalsSurface projectName="tailspin" active />
        </TerminalSpeechHost>
      </MemoryRouter>,
    );
    expect(screen.getByTestId("surface")).toHaveTextContent("tailspin");
    const props = surfaceProps.mock.calls.at(-1)?.[0];
    expect(props.currentProject).toBe("tailspin");
    expect(props.sessions).toHaveLength(1);
  });

  it("wires useTerminalSessions's tiling and callbacks into TerminalsSurface", () => {
    render(
      <MemoryRouter>
        <TerminalSpeechHost>
          <ProjectTerminalsSurface projectName="tailspin" active />
        </TerminalSpeechHost>
      </MemoryRouter>,
    );
    const props = surfaceProps.mock.calls.at(-1)?.[0];
    expect(props.tiles).toEqual([{ sessionId: "s1", x: 0, y: 0, w: 12, h: 12 }]);
    expect(typeof props.onPlace).toBe("function");
    expect(typeof props.onApplyPreset).toBe("function");
  });

  it("swipes through the project's own sessions, minus those minimised in it", () => {
    render(
      <MemoryRouter>
        <TerminalSpeechHost>
          <ProjectTerminalsSurface projectName="tailspin" active />
        </TerminalSpeechHost>
      </MemoryRouter>,
    );
    const props = surfaceProps.mock.calls.at(-1)?.[0];
    expect(props.swipe).toEqual({
      order: "session",
      sessions: props.sessions,
      minimisedIds: ["s2"],
    });
  });

  it("enables iterm shortcuts only when active", () => {
    render(
      <MemoryRouter>
        <TerminalSpeechHost>
          <ProjectTerminalsSurface projectName="tailspin" active={false} />
        </TerminalSpeechHost>
      </MemoryRouter>,
    );
    const call = (useITermShortcuts as unknown as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0];
    expect(call.active).toBe(false);
  });

  // Each host hands the surface its own ordering's filter, so a press on a
  // project tab never touches the global scope's minimised set, nor the reverse.
  it("Attention filter acts on the surface's own scope", () => {
    const pressed = () =>
      surfaceProps.mock.calls.at(-1)![0].onFilter as (keep: string[]) => void;

    render(
      <MemoryRouter>
        <TerminalSpeechHost>
          <ProjectTerminalsSurface projectName="tailspin" active />
        </TerminalSpeechHost>
      </MemoryRouter>,
    );
    pressed()(["s1"]);
    expect(projectFilter).toHaveBeenCalledWith(["s1"]);
    expect(allFilter).not.toHaveBeenCalled();

    projectFilter.mockClear();
    render(
      <MemoryRouter>
        <TerminalSpeechHost>
          <TerminalsPage />
        </TerminalSpeechHost>
      </MemoryRouter>,
    );
    pressed()(["s1"]);
    expect(allFilter).toHaveBeenCalledWith(["s1"]);
    expect(projectFilter).not.toHaveBeenCalled();
  });
});
