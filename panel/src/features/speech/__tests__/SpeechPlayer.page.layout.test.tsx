/**
 * Where a page's player stands inside the real shell, measured in real Chromium
 * against the shipped stylesheet. Boxes are compared with each other.
 */
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryWrapper } from "../../../test-support/queryWrapper";
import { box, isVisible, renderAtWidth } from "../../../test/layoutHarness";
import MarkdownRenderer from "../../markdown/MarkdownRenderer";
import { FloatingActionProvider, Layout, useFloatingAction } from "../../shell/Layout";
import { SpeechControlBar } from "../../terminal/SpeechControlBar";
import { TerminalDrawerProvider } from "../../terminal/useTerminalDrawer";
import { DocumentSpeechBar } from "../DocumentSpeechBar";
import { PagePlayFromHere } from "../PagePlayFromHere";
import { PlayerSlot } from "../PlayerSlot";
import { PlayerHost, setRun } from "./playerHost.harness";
import { makeSpeech } from "./speech.harness";

// Browser-mode mocks must keep every named export, so each spreads the original.
vi.mock("../useSpeechHost", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../useSpeechHost")>()),
  ...(await import("./playerHost.stub")).stubHostModule(),
}));
vi.mock("../useMediaSessionTransport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../useMediaSessionTransport")>()),
  useMediaSessionTransport: () => {},
}));
vi.mock("../../shell/LeftSidebar", () => ({ default: () => null }));
vi.mock("../../shell/RightSidebar", () => ({ default: () => null }));

const KEY = "doc:acme/notes/page.md";
const TEXT = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1}.`).join("\n\n");

function Page({ text }: { text: string }) {
  useFloatingAction(<button type="button">Page action</button>, []);
  return (
    <div className="flex p-6">
      <aside className="w-60 shrink-0">Files</aside>
      <div data-testid="viewer" className="flex-1 min-w-0">
        <PagePlayFromHere docKey={KEY} text={text}>
          <MarkdownRenderer content={text} />
        </PagePlayFromHere>
        <p data-testid="footer">After the page</p>
      </div>
    </div>
  );
}

async function renderPage(viewport = 1280, text = TEXT) {
  const { wrapper: Wrapper } = queryWrapper();
  await renderAtWidth(
    <Wrapper>
      <MemoryRouter initialEntries={["/view/acme/notes/page.md"]}>
        <FloatingActionProvider>
          <TerminalDrawerProvider>
            <PlayerHost>
              <Layout>
                <Page text={text} />
              </Layout>
            </PlayerHost>
          </TerminalDrawerProvider>
        </FloatingActionProvider>
      </MemoryRouter>
    </Wrapper>,
    { viewport },
  );
}

const player = () => screen.getByRole("group", { name: "Speech player" });
const main = () => screen.getByTestId("layout-main");
const scroller = () => main().querySelector<HTMLElement>("[data-page-scroller]")!;
const centre = (el: Element) => box(el).left + box(el).width / 2;
const overlaps = (a: Element, b: Element) =>
  box(a).left < box(b).right && box(b).left < box(a).right && box(a).top < box(b).bottom && box(b).top < box(a).bottom;
const toEnd = () => act(() => void (scroller().scrollTop = scroller().scrollHeight));

beforeEach(() => vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { status: 200 }))));
afterEach(() => {
  setRun({});
  vi.unstubAllGlobals();
});

it("the player sits at the bottom-centre of the page", async () => {
  for (const text of [TEXT, "One short line."]) {
    cleanup();
    await renderPage(1280, text);
    setRun({ speakingSessionId: KEY });
    expect(centre(player())).toBeCloseTo(centre(screen.getByTestId("viewer")), 0);
    expect(Math.abs(centre(player()) - centre(main()))).toBeGreaterThan(50);
    const below = box(main()).bottom - box(player()).bottom;
    expect(below).toBeGreaterThan(0);
    expect(below).toBeLessThan(box(player()).height);
    // It stays there while the page scrolls under it.
    const before = box(player()).top;
    toEnd();
    expect(box(player()).top).toBe(before);
  }
});

it.each([
  ["its own", KEY],
  ["the window's", "elsewhere"],
])("in %s place the player lets the last line and the page's floating action clear", async (_, source) => {
  await renderPage();
  const idle = scroller().scrollHeight;
  setRun({ speakingSessionId: source });
  toEnd();
  expect(box(screen.getByTestId("footer")).bottom).toBeLessThanOrEqual(box(player()).top);
  const action = screen.getByRole("button", { name: "Page action" });
  expect(isVisible(action)).toBe(true);
  expect(overlaps(action, player())).toBe(false);
  // The room goes with the player.
  setRun({});
  expect(scroller().scrollHeight).toBe(idle);
});

it("the floating action clears the player on a page barely wider than it", async () => {
  await renderPage(768);
  setRun({ speakingSessionId: KEY });
  expect(overlaps(screen.getByRole("button", { name: "Page action" }), player())).toBe(false);
});

it("the player follows its page when the page's column moves", async () => {
  await renderPage();
  setRun({ speakingSessionId: KEY });
  screen.getByText("Files").style.width = "500px";
  await waitFor(() => expect(centre(player())).toBeCloseTo(centre(screen.getByTestId("viewer")), 0));
});

it("the page gives no room while the player stands in a terminal cell", async () => {
  await renderAtWidth(
    <MemoryRouter>
      <FloatingActionProvider>
        <TerminalDrawerProvider>
          <PlayerHost>
            <Layout>
              <div data-terminal-area="" className="relative h-40">
                <PlayerSlot sourceKey="cell-a" />
              </div>
            </Layout>
          </PlayerHost>
        </TerminalDrawerProvider>
      </FloatingActionProvider>
    </MemoryRouter>,
    { viewport: 1280 },
  );
  // Its own cell, or another project's over the cells: neither may make the shell scroll.
  for (const source of ["cell-a", "elsewhere"]) {
    setRun({ speakingSessionId: source });
    expect(getComputedStyle(scroller()).paddingBottom).toBe("0px");
  }
});

it("a cell's row and a page's row look the same side by side", async () => {
  await renderAtWidth(
    <PlayerHost>
      <div className="grid grid-cols-2">
        <SpeechControlBar sessionId="cell-a" speech={makeSpeech()} answerOpen={false} onToggleAnswer={() => {}} send={() => true} />
        <DocumentSpeechBar docKey={KEY} />
      </div>
    </PlayerHost>,
    { viewport: 1280 },
  );
  const rows = [screen.getByTestId("speech-bar-cell-a"), screen.getByTestId(`document-speech-bar-${KEY}`)];
  const [cell, page] = rows.map((row) => {
    const button = box(row.querySelector("button")!);
    return [box(row).height, getComputedStyle(row).backgroundColor, button.width, button.height];
  });
  expect(page).toEqual(cell);
});
