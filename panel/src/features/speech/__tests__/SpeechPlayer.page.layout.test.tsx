/**
 * Where a page's player stands inside the real shell, measured in real Chromium
 * against the shipped stylesheet. Boxes are compared with each other.
 */
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Profiler, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryWrapper } from "../../../test-support/queryWrapper";
import { box, isVisible, renderAtWidth } from "../../../test/layoutHarness";
import MarkdownRenderer from "../../markdown/MarkdownRenderer";
import FileListSidebar from "../../projects/FileListSidebar";
import { FloatingActionProvider, Layout, useFloatingAction } from "../../shell/Layout";
import { holdFullscreenLayer } from "../../shell/Layout/fullscreenLayer";
import { SpeechControlBar } from "../../terminal/SpeechControlBar";
import { TerminalDrawerProvider } from "../../terminal/useTerminalDrawer";
import { ROW_PLAYER_MIN_WIDTH } from "../CellPlayer";
import { DocumentSpeechBar } from "../DocumentSpeechBar";
import { PagePlayFromHere } from "../PagePlayFromHere";
import { preparePage } from "../pageText";
import { PlayerSlot } from "../PlayerSlot";
import { emptyUtteranceQueue } from "../utteranceQueue";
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

/** A project file tab: the file list beside the page. */
const FilesTab = () => (
  <div className="p-6">
    <FileListSidebar
      testId="files"
      title="Files"
      sources={[{ id: "acme", label: "acme", count: 1, rows: <p>page.md</p> }]}
      detail={
        <PagePlayFromHere docKey={KEY} text={TEXT}>
          <div data-testid="viewer">
            <MarkdownRenderer content={TEXT} />
          </div>
        </PagePlayFromHere>
      }
    />
  </div>
);

/** The page under its Speech row, in a box the test sizes. */
const RowPage = () => (
  <div className="p-6">
    <div data-testid="row-box">
      <DocumentSpeechBar docKey={KEY} />
    </div>
    <PagePlayFromHere docKey={KEY} text={TEXT}>
      <MarkdownRenderer content={TEXT} />
    </PagePlayFromHere>
  </div>
);

/** Called in every commit of the panel, with the DOM as that commit left it. */
let onCommit = (): void => {};

async function renderPage(viewport = 1280, text = TEXT, page = <Page text={text} />) {
  const { wrapper: Query } = queryWrapper();
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <Profiler id="panel" onRender={() => onCommit()}>
      <Query>{children}</Query>
    </Profiler>
  );
  await renderAtWidth(
    <Wrapper>
      <MemoryRouter initialEntries={["/view/acme/notes/page.md"]}>
        <FloatingActionProvider>
          <TerminalDrawerProvider>
            <PlayerHost>
              <Layout>{page}</Layout>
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
  onCommit = () => {};
  setRun({});
  vi.unstubAllGlobals();
});

const pageRow = () => screen.getByTestId(`document-speech-bar-${KEY}`);
const players = () => [...document.querySelectorAll("[data-speech-player]")];
/** Where the page's player stands. */
const place = () =>
  pageRow().contains(player()) ? "row" : player().closest("[data-player-slot]") ? "foot" : "elsewhere";
/** The row takes `width`, and the frame that sees it is over. */
async function resizeRow(width: number) {
  screen.getByTestId("row-box").style.width = `${width}px`;
  await act(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}
const pageRun = (run: Parameters<typeof setRun>[0] = {}) =>
  setRun({ speakingSessionId: KEY, unitsFor: () => preparePage(TEXT, "en").units, ...run });

it("a narrow page row leaves the player floating at the page's foot", async () => {
  await renderPage(1280, TEXT, <RowPage />);
  pageRun();
  const [toggle, share, clear] = ["page-cache", "cached", "clear-cache"].map((id) => screen.getByTestId(`speech-bar-${id}-${KEY}`));

  await resizeRow(ROW_PLAYER_MIN_WIDTH);
  expect(place()).toBe("row");
  expect(players()).toHaveLength(1);
  // Between the cached share and the clear-cache icon, all of it inside the row.
  expect(box(share).right).toBeLessThanOrEqual(box(player()).left);
  expect(box(player()).right).toBeLessThanOrEqual(box(clear).left);
  expect(box(clear).right).toBeLessThanOrEqual(box(pageRow()).right);
  for (const button of within(player()).getAllByRole("button")) expect(isVisible(button), button.title).toBe(true);

  await resizeRow(ROW_PLAYER_MIN_WIDTH - 1);
  expect(place()).toBe("foot");
  expect(players()).toHaveLength(1);
  expect(player().closest("[data-player-slot]")).toHaveAttribute("data-player-slot", KEY);
  // Away from its row the player says whose it is.
  expect(isVisible(within(player()).getByText("page.md"))).toBe(true);
  for (const control of [toggle, share, clear]) expect(isVisible(control)).toBe(true);
});

it("under a fullscreen layer the player leaves the page's row for the window, and returns", async () => {
  await renderPage(1280, TEXT, <RowPage />);
  pageRun();
  expect(place()).toBe("row");
  let release = (): void => {};
  act(() => void (release = holdFullscreenLayer()));
  try {
    expect(players()).toHaveLength(1);
    expect(player().closest('[data-testid="player-window-slot"]')).not.toBeNull();
  } finally {
    act(() => release());
  }
  expect(players()).toHaveLength(1);
  expect(place()).toBe("row");
});

it("the page gives no room while the player stands in its row", async () => {
  await renderPage(1280, TEXT, <RowPage />);
  const room = () => document.documentElement.style.getPropertyValue("--player-room");
  pageRun();
  await resizeRow(ROW_PLAYER_MIN_WIDTH - 1);
  expect(place()).toBe("foot");
  expect(room()).not.toBe("");
  await resizeRow(ROW_PLAYER_MIN_WIDTH);
  expect(place()).toBe("row");
  expect(room()).toBe("");
  expect(getComputedStyle(scroller()).paddingBottom).toBe("0px");
});

it("the player is never in the row and floating at once", async () => {
  const ends = { onDone: vi.fn(), onClose: vi.fn(), onPause: vi.fn(), onStop: vi.fn() };
  await renderPage(1280, TEXT, <RowPage />);
  pageRun(ends);
  const seen: string[] = [];
  onCommit = () => seen.push(`${players().length} ${place()}`);
  for (const width of [ROW_PLAYER_MIN_WIDTH - 1, ROW_PLAYER_MIN_WIDTH, ROW_PLAYER_MIN_WIDTH - 1, 900]) await resizeRow(width);
  // One player in every commit, and it changed place each time the row crossed the minimum.
  expect(seen.filter((at, i) => at !== seen[i - 1])).toEqual(["1 foot", "1 row", "1 foot", "1 row"]);
  for (const end of Object.values(ends)) expect(end).not.toHaveBeenCalled();
});

it("below 768px a speaking page's player is the dock, whatever its row's width", async () => {
  await renderPage(767, TEXT, <RowPage />);
  pageRun();
  expect(players()).toHaveLength(1);
  expect(place()).toBe("elsewhere");
  expect(screen.queryByTestId("player-window-slot")).toBeNull();
  // The dock is in flow under the page area.
  expect(box(player()).top).toBeGreaterThanOrEqual(box(scroller()).bottom);
  expect(within(player()).getByRole("button", { name: "Stop — done with this page" })).toBeVisible();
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
  screen.getByText("Files").style.width = "280px";
  await waitFor(() => expect(centre(player())).toBeCloseTo(centre(screen.getByTestId("viewer")), 0));
});

it("the player follows its page when the page area scrolls sideways", async () => {
  await renderPage();
  screen.getByTestId("viewer").style.minWidth = "1200px";
  setRun({ speakingSessionId: KEY });
  await waitFor(() => expect(scroller().scrollWidth).toBeGreaterThan(scroller().clientWidth + 100));
  // In the middle of what is in sight of the column.
  const middle = () => {
    const [column, area] = [box(screen.getByTestId("viewer")), box(main())];
    return (Math.max(column.left, area.left) + Math.min(column.right, area.right)) / 2;
  };
  const before = middle();
  await waitFor(() => expect(centre(player())).toBeCloseTo(before, 0));
  act(() => void (scroller().scrollLeft = 100));
  expect(middle()).toBeLessThan(before - 30);
  await waitFor(() => expect(centre(player())).toBeCloseTo(middle(), 0));
});

it.each([768, 900, 960, 1024])("every control takes the press beside a file list at %ipx", async (viewport) => {
  await renderPage(viewport, TEXT, <FilesTab />);
  setRun({
    speakingSessionId: KEY,
    queueFor: () => ({ ...emptyUtteranceQueue, pending: ["2", "3"].map((id) => ({ id, sessionId: KEY, text: "Later.", at: 2 })) }),
  });
  // Over the page at every width, however little the sidebars leave of it.
  expect(player().closest("[data-player-slot]")).toHaveAttribute("data-player-slot", KEY);
  expect(box(player()).left).toBeGreaterThanOrEqual(box(main()).left);
  expect(box(player()).right).toBeLessThanOrEqual(box(main()).right);
  await waitFor(() => {
    const buttons = within(player()).getAllByRole("button");
    expect(buttons).toHaveLength(6);
    for (const button of buttons) {
      const b = box(button);
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      expect(button.contains(hit), button.title).toBe(true);
    }
    expect(within(player()).getByText("+2").getBoundingClientRect().right).toBeLessThanOrEqual(box(player()).right);
  });
  // The page's end and its action clear the player in either form.
  toEnd();
  const last = [...screen.getByTestId("viewer").querySelectorAll("p")].at(-1)!;
  await waitFor(() => expect(box(last).bottom).toBeLessThanOrEqual(box(player()).top));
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
