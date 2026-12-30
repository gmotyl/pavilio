import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate, type NavigateFunction } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { useContext, useState, type ReactNode } from "react";
import {
  hostStub as stub,
  makePageSpeech,
  setStubRun,
  speechHostStubMock,
  synthMock,
} from "../../speech/__tests__/speech.harness";
import { testQueryClient } from "../../../test-support/queryWrapper";
import type { AnswerWaitingPort } from "../../speech/useSpeechHost";

/**
 * The host is stubbed, NOT `usePageSpeech`: the toolbar must reach the panel's
 * one host, and mocking the hook would delete the provider's throw. So the real
 * `SpeechHostProvider` is mounted and only the host it publishes is swapped —
 * its `speakDocument` / `stopDocument` are the spies asserted on. The stub
 * keeps the run as the host does (`makePageSpeech`): the toolbar reads whether
 * its page has one off the host, so a press that started nothing unfolds nothing.
 */
vi.mock("../../speech/synth", () => synthMock());
vi.mock("../../speech/useSpeechHost", () => speechHostStubMock());
vi.mock("../../speech/useMediaSessionTransport", () => ({
  useMediaSessionTransport: () => {},
}));
vi.mock("../../speech/useSpeechKeys", () => ({ useSpeechKeys: () => {} }));
vi.mock("../../shell/vscode", () => ({ openInVSCode: vi.fn() }));
vi.mock("../../realtime/useWebSocket", () => ({
  useWebSocket: () => ({ lastMessage: null }),
}));
// Passthrough spy: records the path each render asks speech for, so a test can
// see what the very first render after a switch offered — before any
// effect-driven re-render could repair it.
const spoken = vi.hoisted(() => ({ paths: [] as Array<string | null | undefined> }));
vi.mock("../docSpeech", async (importOriginal) => {
  const real = await importOriginal<typeof import("../docSpeech")>();
  return {
    ...real,
    useDocSpeech: (...args: Parameters<typeof real.useDocSpeech>) => {
      spoken.paths.push(args[0]);
      return real.useDocSpeech(...args);
    },
  };
});
vi.mock("../../markdown/MarkdownRenderer", () => ({
  default: ({ content }: { content: string }) => <div data-testid="md">{content}</div>,
}));

import { SpeechHostProvider } from "../../speech/SpeechHostProvider";
import ViewerActions from "../ViewerActions";
import FileViewer from "../FileViewer";
import MockupFrame from "../MockupFrame";
import PlansTab from "../PlansTab";
import WikiTab from "../WikiTab";
import MarkdownViewer from "../../markdown/MarkdownViewer";
import {
  BreadcrumbActionsContext,
  BreadcrumbActionsProvider,
} from "../../shell/Breadcrumbs/BreadcrumbActionsProvider";
import { __resetWorkspaceRootForTests } from "../useWorkspaceRoot";
import { docSpeechKeyFor } from "../docSpeech";
import { useFileViewer } from "../useFileViewer";

const KEY = "doc:pavilio/wiki/page.md";
const OTHER_KEY = "doc:pavilio/wiki/other.md";
const ABSOLUTE = "/h/git/prv/projects/projects/pavilio/wiki/page.md";

const answerWaiting: AnswerWaitingPort = {
  transport: () => {},
  transportBack: (_sessionId, { hasOlderAnswer }) => (hasOlderAnswer ? "moved" : "none"),
  transportForward: () => "moved",
  snapshot: () => ({ waiting: false, pending: false }),
};

function Host({ children }: { children: ReactNode }) {
  // A fresh query cache per rendered host, so no cached file read carries over between renders.
  const [client] = useState(testQueryClient);
  return (
    <QueryClientProvider client={client}>
      <SpeechHostProvider
        sessionOf={() => undefined}
        isSessionOpen={() => false}
        focusedCell={{ read: () => null, readStandalone: () => null, subscribe: () => () => {} }}
        drawerVisible={false}
        onArrival={() => {}}
        answerWaiting={answerWaiting}
        voiceFor={() => "a-voice"}
        languageFor={() => "en"}
      >
        {children}
      </SpeechHostProvider>
    </QueryClientProvider>
  );
}

const play = () => screen.getByTestId("file-viewer-play");
const bar = (key = KEY) => screen.queryByTestId(`document-speech-bar-${key}`);
const speak = () => vi.mocked(stub.host!.speakDocument);
const stop = () => vi.mocked(stub.host!.stopDocument);

function toolbar(speech?: { key: string; text: string }) {
  return (
    <Host>
      <ViewerActions absolutePath={ABSOLUTE} relativePath="projects/pavilio/wiki/page.md" content="# Page" speech={speech} />
    </Host>
  );
}

beforeEach(() => {
  stub.host = makePageSpeech();
});

afterEach(() => {
  stub.host = null;
  vi.unstubAllGlobals();
});

describe("ViewerActions Play", () => {
  it("Play renders only when speech is passed", () => {
    // No speech: no Play, and no provider is needed — the toolbar never reaches
    // for the host (the mockup frame and non-markdown files mount it this way).
    const bare = render(<ViewerActions absolutePath={ABSOLUTE} relativePath={null} />);
    expect(screen.queryByTestId("file-viewer-play")).toBeNull();
    expect(screen.getByTestId("file-viewer-vscode")).toBeTruthy();
    bare.unmount();

    render(toolbar({ key: KEY, text: "# Page" }));
    expect(play()).toBeTruthy();
    expect(screen.getByTestId("file-viewer-vscode")).toBeTruthy();
    expect(screen.getByTestId("file-viewer-copy-path")).toBeTruthy();
    expect(screen.getByTestId("file-viewer-copy-absolute")).toBeTruthy();
    expect(screen.getByTestId("file-viewer-copy-content")).toBeTruthy();
    // Folded until pressed.
    expect(bar()).toBeNull();
  });

  it("Play unfolds the bar and speaks the page", () => {
    render(toolbar({ key: KEY, text: "# Page\n\nBody." }));

    fireEvent.click(play());

    expect(bar()).not.toBeNull();
    expect(play()).toHaveAccessibleName("Stop");
    expect(play()).not.toHaveAttribute("aria-pressed");
    expect(speak()).toHaveBeenCalledTimes(1);
    expect(speak()).toHaveBeenCalledWith({ key: KEY, text: "# Page\n\nBody." });
    expect(stop()).not.toHaveBeenCalled();
  });

  it("the toolbar's Stop ends the page's run and leaves the autoplay queue", () => {
    render(toolbar({ key: KEY, text: "# Page" }));

    fireEvent.click(play());
    fireEvent.click(play());

    // The page's run alone is ended, and the page forgotten: `stopDocument`.
    expect(stop()).toHaveBeenCalledTimes(1);
    expect(stop()).toHaveBeenCalledWith(KEY);
    expect(bar()).toBeNull();
    expect(play()).toHaveAccessibleName("Play");
    expect(speak()).toHaveBeenCalledTimes(1);
    // Neither of the player's endings, which reach into the queue: its Stop
    // marks heard and moves on, its Close clears what is queued.
    expect(stub.host!.onStop).not.toHaveBeenCalled();
    expect(stub.host!.onDone).not.toHaveBeenCalled();
    expect(stub.host!.onClose).not.toHaveBeenCalled();
    expect(stub.host!.cycleSpeechMode).not.toHaveBeenCalled();
  });

  it("unmounting the toolbar keeps the page speaking", () => {
    const view = render(toolbar({ key: KEY, text: "# Page" }));
    fireEvent.click(play());

    view.unmount();

    expect(stop()).not.toHaveBeenCalled();
    expect(stub.host!.onStop).not.toHaveBeenCalled();
    expect(stub.host!.speakingSessionId).toBe(KEY);
  });

  it("opening another file keeps the first page speaking", () => {
    const view = render(toolbar({ key: KEY, text: "# Page" }));
    fireEvent.click(play());

    view.rerender(toolbar({ key: OTHER_KEY, text: "# Other" }));

    expect(stop()).not.toHaveBeenCalled();
    expect(stub.host!.onStop).not.toHaveBeenCalled();
    expect(stub.host!.speakingSessionId).toBe(KEY);
    // The new page's row is folded, and it is not spoken until its own Play.
    expect(bar(KEY)).toBeNull();
    expect(bar(OTHER_KEY)).toBeNull();
    expect(play()).toHaveAccessibleName("Play");
    expect(speak()).toHaveBeenCalledTimes(1);

    // Back on the first page: its row is there again, with no press.
    view.rerender(toolbar({ key: KEY, text: "# Page" }));
    expect(bar(KEY)).not.toBeNull();
    expect(play()).toHaveAccessibleName("Stop");
    expect(speak()).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["playing", false],
    ["paused", true],
  ])("a toolbar mounted over a running page shows Stop and the row (%s)", (_name, paused) => {
    stub.host = makePageSpeech({ speakingSessionId: KEY, pausedSessionId: paused ? KEY : null });

    render(toolbar({ key: KEY, text: "# Page" }));

    expect(bar()).not.toBeNull();
    expect(play()).toHaveAccessibleName("Stop");
    expect(play()).toHaveAttribute("title", "Stop reading this page");
    // Without a press: nothing was started again.
    expect(speak()).not.toHaveBeenCalled();
  });

  it("a toolbar mounted over another page's run stays folded", () => {
    stub.host = makePageSpeech({ speakingSessionId: OTHER_KEY });

    render(toolbar({ key: KEY, text: "# Page" }));

    expect(bar()).toBeNull();
    expect(play()).toHaveAccessibleName("Play");
  });

  it("the row folds when the run ends", () => {
    render(toolbar({ key: KEY, text: "# Page" }));
    fireEvent.click(play());
    expect(bar()).not.toBeNull();

    // Held, the run is still the page's.
    act(() => setStubRun(KEY, { paused: true }));
    expect(bar()).not.toBeNull();
    expect(play()).toHaveAccessibleName("Stop");

    // Ended by the host, whatever the cause: the player's Stop or Close, the
    // end of the text, another cell or page taking the voice.
    act(() => setStubRun("cell-a"));
    expect(bar()).toBeNull();
    expect(play()).toHaveAccessibleName("Play");
    expect(stop()).not.toHaveBeenCalled();

    act(() => setStubRun(null));
    expect(bar()).toBeNull();
    expect(play()).toHaveAccessibleName("Play");
  });

  it("text change does not restart the run", () => {
    const view = render(toolbar({ key: KEY, text: "# Old" }));
    fireEvent.click(play());

    view.rerender(toolbar({ key: KEY, text: "# New" }));

    expect(speak()).toHaveBeenCalledTimes(1);
    expect(stop()).not.toHaveBeenCalled();
    expect(bar()).not.toBeNull();

    // Fold, then Play again: the new text is what is spoken.
    fireEvent.click(play());
    fireEvent.click(play());
    expect(speak()).toHaveBeenCalledTimes(2);
    expect(speak()).toHaveBeenLastCalledWith({ key: KEY, text: "# New" });
  });

  it("a page with nothing to speak disables Play", () => {
    const view = render(toolbar({ key: KEY, text: "```ts\nconst x = 1;\n```" }));
    expect(play()).toBeDisabled();
    expect(play()).toHaveAttribute("title", "Nothing to speak yet");
    // The name stays the visible "Play"; the reason is its description.
    expect(play()).toHaveAccessibleName("Play");
    expect(play()).toHaveAccessibleDescription("Nothing to speak yet");
    fireEvent.click(play());
    expect(speak()).not.toHaveBeenCalled();
    expect(bar()).toBeNull();

    // Frontmatter alone is nothing to speak either.
    view.rerender(toolbar({ key: KEY, text: "---\ntitle: X\n---\n" }));
    expect(play()).toBeDisabled();

    // A page with words is playable again.
    view.rerender(toolbar({ key: KEY, text: "# Hello" }));
    expect(play()).not.toBeDisabled();
    expect(play()).toHaveAttribute("title", "Read this page aloud");
  });

  it("an unfolded bar can still be folded when the page empties", () => {
    const view = render(toolbar({ key: KEY, text: "# Hello" }));
    fireEvent.click(play());
    expect(bar()).not.toBeNull();

    view.rerender(toolbar({ key: KEY, text: "```\ncode only\n```" }));

    expect(play()).not.toBeDisabled();
    expect(play()).toHaveAttribute("title", "Stop reading this page");
    fireEvent.click(play());
    expect(bar()).toBeNull();
    expect(stop()).toHaveBeenCalledWith(KEY);
  });
});

const ROOT = "/h/git/prv/projects";
const PROJECTS = `${ROOT}/projects`;
const NOTE = `${PROJECTS}/pavilio/wiki/x.md`;
const LINKED_PLAN = "/h/git/contoso/clients/ch/openspec/changes/x/tasks.md";

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

function stubServer(note = "# Note") {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = String(input);
      if (url.startsWith("/api/system")) {
        return json({ wslDistro: null, workspaceRoot: ROOT, projectsDir: PROJECTS });
      }
      if (url.includes("plans-tree")) {
        return json({
          project: "contoso",
          sources: [
            {
              id: "ch",
              label: "ch",
              absoluteRoot: "/h/git/contoso/clients/ch/openspec/changes/x",
              files: [
                {
                  source: "ch",
                  filename: "tasks.md",
                  absolutePath: LINKED_PLAN,
                  modified: 1,
                  relativeToProjectsDir: null,
                },
              ],
            },
          ],
        });
      }
      if (url.includes("plans/read")) return json({ absolutePath: LINKED_PLAN, content: "# Plan" });
      if (url.includes("/wiki") && url.startsWith("/api/projects/")) {
        return json({
          project: "pavilio",
          overview: null,
          entities: { count: 0, kinds: [] },
          concepts: { count: 0, pages: [] },
          repos: { count: 0, repos: [] },
          interaction: { count: 0, openQuestions: null, openQuestionsCount: 0, notes: [], questions: [] },
          sources: { count: 0, kinds: [] },
          other: [],
        });
      }
      if (url.startsWith("/api/files/exists")) return json({ exists: {} });
      if (url.startsWith("/api/files/read/")) return json({ content: note, absolutePath: NOTE });
      return new Response("not found", { status: 404 });
    }),
  );
}

function BreadcrumbSlot() {
  const { actions } = useContext(BreadcrumbActionsContext);
  return <div data-testid="breadcrumb-slot">{actions}</div>;
}

describe("markdown surfaces", () => {
  beforeEach(() => {
    __resetWorkspaceRootForTests();
    vi.stubGlobal(
      "WebSocket",
      class {
        onopen = null;
        onmessage = null;
        onclose = null;
        onerror = null;
        close() {}
      },
    );
    stubServer();
  });

  it("keys a page by its path relative to the projects directory", () => {
    expect(docSpeechKeyFor(NOTE, PROJECTS)).toBe("doc:pavilio/wiki/x.md");
    // A file outside the projects directory has no project: a `..` path.
    expect(docSpeechKeyFor(`${ROOT}/AGENTS.md`, PROJECTS)).toBe("doc:../AGENTS.md");
  });

  it("each markdown surface passes speech for .md files", async () => {
    const pressAndExpect = async (testId: string, key: string, text: string) => {
      const button = await screen.findByTestId(testId);
      await waitFor(() => expect(button).not.toBeDisabled());
      speak().mockClear();
      fireEvent.click(button);
      expect(speak()).toHaveBeenCalledWith({ key, text });
      // The run would outlive this surface, and the next one shows the same page.
      act(() => setStubRun(null));
    };

    // Section file viewer: a real viewer path keys by the projects dir.
    const fileViewer = render(
      <Host>
        <FileViewer filePath="pavilio/wiki/x.md" content="# Note" absolutePath={NOTE} loading={false} />
      </Host>,
    );
    await pressAndExpect("file-viewer-play", "doc:pavilio/wiki/x.md", "# Note");
    fileViewer.unmount();

    // ...and a non-markdown file gets no Play.
    const jsonViewer = render(
      <Host>
        <FileViewer
          filePath="pavilio/_index.json"
          content="{}"
          absolutePath={`${PROJECTS}/pavilio/_index.json`}
          loading={false}
        />
      </Host>,
    );
    await screen.findByTestId("file-viewer-copy-path");
    await waitFor(() => expect(screen.getByTestId("file-viewer-copy-path")).not.toBeDisabled());
    expect(screen.queryByTestId("file-viewer-play")).toBeNull();
    jsonViewer.unmount();

    // Standalone /view/* viewer, through the breadcrumb slot.
    const viewer = render(
      <Host>
        <BreadcrumbActionsProvider>
          <MemoryRouter initialEntries={["/view/pavilio/wiki/x.md"]}>
            <BreadcrumbSlot />
            <Routes>
              <Route path="/view/*" element={<MarkdownViewer />} />
            </Routes>
          </MemoryRouter>
        </BreadcrumbActionsProvider>
      </Host>,
    );
    await pressAndExpect("markdown-viewer-play", "doc:pavilio/wiki/x.md", "# Note");
    viewer.unmount();

    // Plans tab: a plan in a linked repo outside the projects dir.
    const plans = render(
      <Host>
        <MemoryRouter initialEntries={[`/?file=${encodeURIComponent(LINKED_PLAN)}`]}>
          <PlansTab projectName="contoso" />
        </MemoryRouter>
      </Host>,
    );
    await pressAndExpect(
      "file-viewer-play",
      "doc:../../../contoso/clients/ch/openspec/changes/x/tasks.md",
      "# Plan",
    );
    plans.unmount();

    // Wiki tab: the page source as loaded, frontmatter and all — the host's
    // `speakDocument` is what leaves the frontmatter unspoken.
    const wikiPage = "---\ntitle: X\ntags: [a]\n---\n# Note";
    stubServer(wikiPage);
    const wiki = render(
      <Host>
        <MemoryRouter
          initialEntries={[`/project/pavilio/wiki?file=${encodeURIComponent("pavilio/wiki/x.md")}`]}
        >
          <WikiTab projectName="pavilio" />
        </MemoryRouter>
      </Host>,
    );
    await pressAndExpect("file-viewer-play", "doc:pavilio/wiki/x.md", wikiPage);
    wiki.unmount();

    // Mockup frame: never.
    const mockup = render(
      <Host>
        <MemoryRouter>
          <MockupFrame
            filePath="pavilio/mockups/boot.html"
            absolutePath={`${PROJECTS}/pavilio/mockups/boot.html`}
          />
        </MemoryRouter>
      </Host>,
    );
    await waitFor(() => expect(screen.getByTestId("mockup-viewer-copy-path")).not.toBeDisabled());
    expect(screen.queryByTestId("mockup-viewer-play")).toBeNull();
    expect(screen.queryByTestId("file-viewer-play")).toBeNull();
    mockup.unmount();
  });

  // Leaving a page leaves its run alone, and its speech is not offered for the
  // next file while that one loads: until then the viewer still holds the
  // previous page's path, and a key built from it would show the old page's
  // row, and its Stop, over a file that is not it.
  it("navigating the /view/* viewer keeps the old page speaking and folds its row before the next one loads", async () => {
    const OTHER = `${PROJECTS}/pavilio/wiki/y.md`;
    const served = vi.mocked(fetch);
    const serve = served.getMockImplementation()!;
    let release: () => void = () => {};
    served.mockImplementation(async (input) => {
      if (!String(input).startsWith("/api/files/read/pavilio/wiki/y.md")) return serve(input);
      await new Promise<void>((r) => (release = r));
      return json({ content: "# Other", absolutePath: OTHER });
    });

    let navigate: NavigateFunction = () => {};
    function Navigator() {
      navigate = useNavigate();
      return null;
    }
    render(
      <Host>
        <BreadcrumbActionsProvider>
          <MemoryRouter initialEntries={["/view/pavilio/wiki/x.md"]}>
            <Navigator />
            <BreadcrumbSlot />
            <Routes>
              <Route path="/view/*" element={<MarkdownViewer />} />
            </Routes>
          </MemoryRouter>
        </BreadcrumbActionsProvider>
      </Host>,
    );
    const button = await screen.findByTestId("markdown-viewer-play");
    await waitFor(() => expect(button).not.toBeDisabled());
    fireEvent.click(button);
    expect(stop()).not.toHaveBeenCalled();

    const mark = spoken.paths.length;
    act(() => navigate("/view/pavilio/wiki/y.md"));

    // Not one render for y.md offered x.md's speech — not even the first one,
    // before the switch effect had run — and x.md's run goes on.
    expect(spoken.paths.length).toBeGreaterThan(mark);
    expect(spoken.paths.slice(mark)).not.toContain(NOTE);
    expect(stop()).not.toHaveBeenCalled();
    expect(stub.host!.speakingSessionId).toBe("doc:pavilio/wiki/x.md");
    expect(bar("doc:pavilio/wiki/x.md")).toBeNull();
    // ...all while the next file's read is still pending; let it land now.
    await act(async () => release());
  });

  it("switching the section file viewer keeps the old page speaking and folds its row before the next one loads", async () => {
    const OTHER = `${PROJECTS}/pavilio/wiki/y.md`;
    const served = vi.mocked(fetch);
    const serve = served.getMockImplementation()!;
    let release: () => void = () => {};
    served.mockImplementation(async (input) => {
      if (!String(input).startsWith("/api/files/read/pavilio/wiki/y.md")) return serve(input);
      await new Promise<void>((r) => (release = r));
      return json({ content: "# Other", absolutePath: OTHER });
    });

    // The section viewer as `ProjectView` wires it: the real `useFileViewer`
    // driving `FileViewer` from the `?file=` param.
    let select: (path: string | null) => void = () => {};
    function Section() {
      const fv = useFileViewer({ project: "pavilio", section: "notes" });
      select = fv.setSelectedFile;
      return fv.selectedFile ? (
        <FileViewer
          filePath={fv.selectedFile}
          content={fv.content}
          absolutePath={fv.absolutePath}
          loading={fv.loading}
        />
      ) : null;
    }
    render(
      <Host>
        <MemoryRouter initialEntries={[`/?file=${encodeURIComponent("pavilio/wiki/x.md")}`]}>
          <Section />
        </MemoryRouter>
      </Host>,
    );
    const button = await screen.findByTestId("file-viewer-play");
    await waitFor(() => expect(button).not.toBeDisabled());
    fireEvent.click(button);
    expect(stop()).not.toHaveBeenCalled();

    const mark = spoken.paths.length;
    act(() => select("pavilio/wiki/y.md"));

    expect(spoken.paths.length).toBeGreaterThan(mark);
    expect(spoken.paths.slice(mark)).not.toContain(NOTE);
    expect(stop()).not.toHaveBeenCalled();
    expect(stub.host!.speakingSessionId).toBe("doc:pavilio/wiki/x.md");
    expect(bar("doc:pavilio/wiki/x.md")).toBeNull();

    // The next file's speech arrives with its content.
    await act(async () => release());
    await waitFor(() => expect(spoken.paths.at(-1)).toBe(OTHER));
  });

  // A read that fails must still end the switch: the viewer leaves Loading...
  // and offers no speech at all — least of all the previous page's.
  const failures: Array<[string, () => Promise<Response>]> = [
    ["the fetch rejects", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["the body is no JSON", async () => new Response("<html>", { status: 200 })],
    ["the read answers non-ok", async () => new Response("nope", { status: 500 })],
  ];
  const failY = (fail: () => Promise<Response>) => {
    const served = vi.mocked(fetch);
    const serve = served.getMockImplementation()!;
    served.mockImplementation(async (input) =>
      String(input).startsWith("/api/files/read/pavilio/wiki/y.md") ? fail() : serve(input),
    );
  };

  it.each(failures)("a failed read ends the /view/* viewer's loading when %s", async (_, fail) => {
    failY(fail);
    let navigate: NavigateFunction = () => {};
    function Navigator() {
      navigate = useNavigate();
      return null;
    }
    render(
      <Host>
        <BreadcrumbActionsProvider>
          <MemoryRouter initialEntries={["/view/pavilio/wiki/x.md"]}>
            <Navigator />
            <BreadcrumbSlot />
            <Routes>
              <Route path="/view/*" element={<MarkdownViewer />} />
            </Routes>
          </MemoryRouter>
        </BreadcrumbActionsProvider>
      </Host>,
    );
    const button = await screen.findByTestId("markdown-viewer-play");
    await waitFor(() => expect(button).not.toBeDisabled());
    fireEvent.click(button);

    const mark = spoken.paths.length;
    act(() => navigate("/view/pavilio/wiki/y.md"));

    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());
    expect(screen.queryByTestId("markdown-viewer-play")).toBeNull();
    expect(spoken.paths.slice(mark)).not.toContain(NOTE);
    expect(stop()).not.toHaveBeenCalled();
    expect(stub.host!.speakingSessionId).toBe("doc:pavilio/wiki/x.md");
    expect(bar("doc:pavilio/wiki/x.md")).toBeNull();
  });

  it.each(failures)("a failed read ends the section file viewer's loading when %s", async (_, fail) => {
    failY(fail);
    let select: (path: string | null) => void = () => {};
    let state = { loading: true, selectedFile: null as string | null };
    function Section() {
      const fv = useFileViewer({ project: "pavilio", section: "notes" });
      select = fv.setSelectedFile;
      state = { loading: fv.loading, selectedFile: fv.selectedFile };
      return fv.selectedFile ? (
        <FileViewer
          filePath={fv.selectedFile}
          content={fv.content}
          absolutePath={fv.absolutePath}
          loading={fv.loading}
        />
      ) : null;
    }
    render(
      <Host>
        <MemoryRouter initialEntries={[`/?file=${encodeURIComponent("pavilio/wiki/x.md")}`]}>
          <Section />
        </MemoryRouter>
      </Host>,
    );
    const button = await screen.findByTestId("file-viewer-play");
    await waitFor(() => expect(button).not.toBeDisabled());
    fireEvent.click(button);

    const mark = spoken.paths.length;
    act(() => select("pavilio/wiki/y.md"));

    await waitFor(() => expect(state.loading).toBe(false));
    expect(screen.queryByText("Loading...")).toBeNull();
    expect(screen.queryByTestId("file-viewer-play")).toBeNull();
    expect(spoken.paths.slice(mark)).not.toContain(NOTE);
    expect(stop()).not.toHaveBeenCalled();
    expect(stub.host!.speakingSessionId).toBe("doc:pavilio/wiki/x.md");
    expect(bar("doc:pavilio/wiki/x.md")).toBeNull();
  });
});
