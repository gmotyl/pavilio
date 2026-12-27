import { fireEvent, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useParams } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../terminal/terminalInstances", () => ({
  sendDismiss: () => true,
  destroyTerminal: () => {},
  reconnectOnActivate: () => {},
  reconnectAllDisconnected: () => 0,
}));
// The project's terminals are the real surface; only its cells and chrome are stubs.
vi.mock("../../speech/SpeechHostProvider", () => ({ usePanelSpeech: () => ({}) }));
vi.mock("../../terminal/TerminalLayoutGrid", () => ({
  TerminalLayoutGrid: (props: { sessions: unknown[]; focusedId: string | null }) => (
    <div data-testid="grid" data-count={props.sessions.length} data-focused={props.focusedId} />
  ),
}));
vi.mock("../../terminal/TerminalToolbar", () => ({ TerminalToolbar: () => null }));
vi.mock("../../terminal/TerminalMobileRail", () => ({ TerminalMobileRail: () => null }));
vi.mock("../../terminal/TerminalSpine", () => ({ TerminalSpine: () => null }));
vi.mock("../../terminal/TerminalShortcutBar", () => ({ TerminalShortcutBar: () => null }));
vi.mock("../../terminal/TerminalSpineDrawer", () => ({ TerminalSpineDrawer: () => null }));

import { __resetPreferenceStoreForTests } from "../../../preferences/store";
import { renderWithQuery } from "../../../test-support/queryWrapper";
import { installMatchMedia } from "../../../test-utils";
import { forgetAnswerPane, getAnswerPaneState } from "../../terminal/answerPaneState";
import ProjectTerminalsSurface from "../../terminal/ProjectTerminalsSurface";
import { _resetForTests } from "../../terminal/useTerminalActivityChannel";
import { writeTerminalFocus } from "../../terminal/useTerminalSessions";
import Dashboard from "../Dashboard";
import { project, serve, session } from "./projectTile.fixtures";

const IDS = ["t1", "t2"];

function Terminals() {
  return <ProjectTerminalsSurface projectName={useParams().name!} active={false} />;
}

const nativeMatchMedia = Object.getOwnPropertyDescriptor(window, "matchMedia");

describe("Home tile and the answer pane", () => {
  beforeEach(() => {
    __resetPreferenceStoreForTests();
    serve(
      IDS.map((id) => session(id, "tailspin")),
      [project("tailspin")],
    );
  });
  afterEach(() => {
    if (nativeMatchMedia) Object.defineProperty(window, "matchMedia", nativeMatchMedia);
    else delete (window as { matchMedia?: unknown }).matchMedia;
    _resetForTests();
    __resetPreferenceStoreForTests();
    vi.unstubAllGlobals();
  });

  it("Home asks for the pane on a phone and not on a desktop", async () => {
    for (const mobile of [true, false]) {
      // The last focused session, then the two the real surface adopts one for: never focused,
      // and a focused session that is closed.
      for (const [stored, shown] of [["t2", "t2"], [null, "t1"], ["gone", "t1"]] as const) {
        installMatchMedia({ mobile });
        writeTerminalFocus("tailspin", stored);
        const view = renderWithQuery(
          <MemoryRouter>
            <Routes>
              <Route path="/" element={<Dashboard />} />
              <Route path="/project/:name/iterm" element={<Terminals />} />
            </Routes>
          </MemoryRouter>,
        );
        fireEvent.click(await screen.findByTestId("project-tile-tailspin"));
        const grid = await screen.findByTestId("grid");
        await waitFor(() => {
          expect(grid.dataset.count).toBe("2");
          expect(grid.dataset.focused).toBe(shown);
        });
        expect(IDS.filter((id) => getAnswerPaneState(id).open)).toEqual(mobile ? [shown] : []);
        view.unmount();
        IDS.forEach(forgetAnswerPane);
      }
    }
  });
});
