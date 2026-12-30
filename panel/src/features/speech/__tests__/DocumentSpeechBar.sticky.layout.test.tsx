/**
 * The page speech row, unfolded, sticks to the top of the viewer's scroll area,
 * measured in real Chromium against the shipped stylesheet. Assertions compare
 * boxes with each other, never with literal sizes, and query by test id or role
 * — so the CSS can move (class names included) without a test edit.
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { box, isVisible, renderAtWidth } from "../../../test/layoutHarness";
import { hostStub as stub, makePageSpeech, speechHostStubMock, synthMock } from "./speech.harness";
import type { AnswerWaitingPort } from "../useSpeechHost";

// Browser-mode mocks must keep every named export, so each spreads the original.
vi.mock("../synth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../synth")>()),
  ...synthMock(),
}));
vi.mock("../useSpeechHost", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../useSpeechHost")>()),
  ...speechHostStubMock(),
}));
vi.mock("../useMediaSessionTransport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../useMediaSessionTransport")>()),
  useMediaSessionTransport: () => {},
}));
vi.mock("../useSpeechKeys", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../useSpeechKeys")>()),
  useSpeechKeys: () => {},
}));
vi.mock("../../shell/vscode", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shell/vscode")>()),
  openInVSCode: vi.fn(),
}));
vi.mock("../../realtime/useWebSocket", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../realtime/useWebSocket")>()),
  useWebSocket: () => ({ lastMessage: null }),
}));

const { SpeechHostProvider } = await import("../SpeechHostProvider");
const { PageSpeechRowSlot } = await import("../PageSpeechRowHost");
const { default: MarkdownViewer } = await import("../../markdown/MarkdownViewer");
const { Breadcrumbs, BreadcrumbActionsProvider } = await import("../../shell/Breadcrumbs");
const { __resetWorkspaceRootForTests } = await import("../../projects/useWorkspaceRoot");

const ROOT = "/h/git/prv/projects";
const PROJECTS = `${ROOT}/projects`;
const NOTE = `${PROJECTS}/pavilio/wiki/x.md`;
const KEY = "doc:pavilio/wiki/x.md";
const TEXT = `# Note\n\n${Array.from({ length: 80 }, (_, i) => `Sentence ${i}.`).join("\n\n")}`;
/** A wide, unbreakable line: the page is wider than a narrow viewer. */
const WIDE_TEXT = `${TEXT}\n\n\`${"x".repeat(400)}\``;

const answerWaiting: AnswerWaitingPort = {
  transport: () => {},
  transportBack: (_sessionId, { hasOlderAnswer }) => (hasOlderAnswer ? "moved" : "none"),
  transportForward: () => "moved",
  snapshot: () => ({ waiting: false, pending: false }),
};

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

/** The shell around `/view/*`: the real breadcrumb bar and the page share one scroller, as in `Layout`. */
function Shell({ children }: { children: ReactNode }) {
  return (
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
      <BreadcrumbActionsProvider>
        <PageSpeechRowSlot>
          <div data-testid="scroller" style={{ overflow: "auto", height: "60vh" }}>
            <Breadcrumbs />
            {children}
          </div>
        </PageSpeechRowSlot>
      </BreadcrumbActionsProvider>
    </SpeechHostProvider>
  );
}

let content = TEXT;

function renderViewer(viewport: number) {
  return renderAtWidth(
    <MemoryRouter initialEntries={["/view/pavilio/wiki/x.md"]}>
      <Shell>
        <Routes>
          <Route path="/view/*" element={<MarkdownViewer />} />
        </Routes>
      </Shell>
    </MemoryRouter>,
    { viewport },
  );
}

const row = () => screen.queryByTestId(`document-speech-bar-${KEY}`);
const host = () => screen.getByTestId("page-speech-row-host");
const scroller = () => screen.getByTestId("scroller");
const bar = () => screen.getByRole("navigation", { name: "Breadcrumb" });
const play = () => screen.getByTestId("markdown-viewer-play");

/** Width inside `el`'s padding: what a block child fills. */
function contentWidth(el: Element): number {
  const s = getComputedStyle(el);
  return el.clientWidth - Number.parseFloat(s.paddingLeft) - Number.parseFloat(s.paddingRight);
}

async function unfold() {
  const button = await screen.findByTestId("markdown-viewer-play");
  await waitFor(() => expect(button).not.toBeDisabled());
  fireEvent.click(button);
  await waitFor(() => expect(row()).not.toBeNull());
}

beforeEach(() => {
  content = TEXT;
  stub.host = makePageSpeech();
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
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = String(input);
      if (url.startsWith("/api/system")) {
        return json({ wslDistro: null, workspaceRoot: ROOT, projectsDir: PROJECTS });
      }
      if (url.startsWith("/api/files/exists")) return json({ exists: {} });
      if (url.startsWith("/api/files/read/")) return json({ content, absolutePath: NOTE });
      return new Response("not found", { status: 404 });
    }),
  );
});

afterEach(() => {
  stub.host = null;
  vi.unstubAllGlobals();
});

describe("sticky page speech row", () => {
  it("page speech row stays at the top of the scrolled viewer", async () => {
    await renderViewer(1024);
    await unfold();
    const el = row()!;
    const before = box(el).top;

    // Scroll by far more than the row's height: a non-sticky row would leave.
    act(() => {
      scroller().scrollTop = box(el).height * 10;
    });
    await waitFor(() => expect(scroller().scrollTop).toBeGreaterThan(box(el).height));

    // Stuck: right under the sticky breadcrumb bar, at the scroller's top.
    expect(box(bar()).top).toBeCloseTo(box(scroller()).top, 0);
    expect(box(el).top).toBeCloseTo(box(bar()).bottom, 0);
    expect(box(el).top).toBeLessThanOrEqual(before);

    // Painted above the page text scrolling under it.
    const r = box(el);
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    expect(hit && host().contains(hit)).toBe(true);
  });

  it("folding removes the sticky row", async () => {
    await renderViewer(1024);
    // Not playing: the host takes no room on the page.
    await screen.findByTestId("markdown-viewer-play");
    expect(box(host()).height).toBe(0);

    await unfold();
    expect(isVisible(row()!)).toBe(true);
    expect(box(host()).height).toBeGreaterThanOrEqual(box(row()!).height);

    fireEvent.click(play());
    await waitFor(() => expect(row()).toBeNull());
    expect(box(host()).height).toBe(0);
    expect(vi.mocked(stub.host!.stopDocument)).toHaveBeenCalledWith(KEY);
  });

  it("a page row with the player keeps the mockup's order", async () => {
    const units = ["One.", "Two.", "Three."].map((text) => ({ text, chars: 4, source: text }));
    stub.host = makePageSpeech({ unitsFor: () => units });
    await renderViewer(1280);
    await unfold();
    const el = row()!;
    const player = await within(el).findByRole("group", { name: "Speech player" });
    // Check 9: page cache toggle, the cached share, the player, the clear-cache icon.
    const [toggle, share, clear] = ["page-cache", "cached", "clear-cache"].map((id) => screen.getByTestId(`speech-bar-${id}-${KEY}`));
    expect(share.textContent).toBe("0 of 3 cached");
    const order = [toggle, share, player, clear];
    order.slice(1).forEach((item, i) => expect(box(item).left).toBeGreaterThanOrEqual(box(order[i]).right));
    expect(within(el).getAllByRole("button")).toEqual([toggle, ...within(player).getAllByRole("button"), clear]);
    // Centred in the free space between the share and the trail.
    const before = box(player).left - box(share).right;
    expect(before).toBeGreaterThan(40);
    expect(box(clear).left - box(player).right).toBeCloseTo(before, 0);
    // The underline is the row's bottom edge, in the hairline's place.
    const [line, edge] = [box(el.querySelector("[data-segment]")!.parentElement!), box(el)];
    expect([line.height, line.left, line.right, line.bottom]).toEqual([4, edge.left, edge.right, edge.bottom]);
    expect(getComputedStyle(el).borderBottomColor).toBe("rgba(0, 0, 0, 0)");
    expect([box(el.firstElementChild!).height, edge.height]).toEqual([56, 57]);
  });

  it("page speech row spans the full viewer width", async () => {
    content = WIDE_TEXT;
    await renderViewer(390);
    await unfold();
    const el = row()!;

    // The viewer is narrower than the page.
    expect(scroller().scrollWidth).toBeGreaterThan(scroller().clientWidth);

    // The row fills its host, the host fills the page's content box, and
    // neither grows past the viewer.
    expect(box(el).width).toBeCloseTo(box(host()).width, 0);
    expect(box(el).left).toBeCloseTo(box(host()).left, 0);
    expect(box(host()).width).toBeCloseTo(contentWidth(host().parentElement!), 0);
    expect(box(host()).width).toBeLessThanOrEqual(scroller().clientWidth);
  });
});
