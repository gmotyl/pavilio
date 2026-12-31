/**
 * The answer alert: an in-page card for every answer that ARRIVES, unless the
 * user is already looking at the cell it arrived in.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { __resetAlertsForTests, getAlertsSnapshot, userActivateAlert } from "../../alerts/store";

const arrival = vi.hoisted(() => ({ arrive: vi.fn(() => () => {}) }));

vi.mock("../../notifications/notificationClickTarget", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../notifications/notificationClickTarget")>();
  return { ...actual, arriveFromNotification: arrival.arrive };
});

const {
  alertOnAnswer,
  arriveAtCell,
  drawerShowsProject,
  focusedVisibleSessionIdFor,
  isLookedAt,
  raiseAnswerAlert,
  returnPathFor,
  shouldRaiseAnswerAlert,
} = await import("../answerAlert");

const sessions = new Map([
  ["cell-a", { project: "alpha", name: "shell", title: "Build agent" }],
  ["cell-b", { project: "beta", name: "agent two" }],
]);

/** The panel as the provider reads it: `focused` on screen, the tab visible. */
function deps(focused: string | null, documentVisible = true) {
  return {
    sessionOf: (sessionId: string) => sessions.get(sessionId),
    focusedVisibleSessionId: () => focused,
    documentVisible: () => documentVisible,
    navigate: vi.fn(),
  };
}

const answer = (sessionId: string, text: string) => ({ sessionId, text });

beforeEach(() => {
  __resetAlertsForTests();
  arrival.arrive.mockClear();
});

describe("answer alert", () => {
  it("an arriving answer in another cell raises an answer alert", () => {
    expect(
      shouldRaiseAnswerAlert({
        sessionId: "cell-b",
        recovered: false,
        focusedVisibleSessionId: "cell-a",
        documentVisible: true,
      }),
    ).toBe(true);

    alertOnAnswer(answer("cell-b", "# Done\n\nThe **build** passed."), false, deps("cell-a"));

    expect(getAlertsSnapshot()).toEqual([
      expect.objectContaining({
        id: "answer-cell-b",
        kind: "info",
        title: "beta · agent two",
        project: "beta",
        detail: "Done The build passed.",
      }),
    ]);
  });

  it("the focused visible cell raises no answer alert", () => {
    expect(
      shouldRaiseAnswerAlert({
        sessionId: "cell-a",
        recovered: false,
        focusedVisibleSessionId: "cell-a",
        documentVisible: true,
      }),
    ).toBe(false);

    alertOnAnswer(answer("cell-a", "Done."), false, deps("cell-a"));

    expect(getAlertsSnapshot()).toEqual([]);
  });

  it("a hidden document still raises the alert for the focused cell", () => {
    expect(
      shouldRaiseAnswerAlert({
        sessionId: "cell-a",
        recovered: false,
        focusedVisibleSessionId: "cell-a",
        documentVisible: false,
      }),
    ).toBe(true);

    alertOnAnswer(answer("cell-a", "Done."), false, deps("cell-a", false));

    expect(getAlertsSnapshot()).toEqual([
      expect.objectContaining({ id: "answer-cell-a", title: "alpha · Build agent" }),
    ]);
  });

  it("answer alerts are keyed per cell", () => {
    const panel = deps(null);
    alertOnAnswer(answer("cell-b", "First."), false, panel);
    alertOnAnswer(answer("cell-a", "Other cell."), false, panel);
    alertOnAnswer(answer("cell-b", "Second."), false, panel);

    // The second answer in B refreshed B's card in place; A has its own.
    expect(getAlertsSnapshot().map(({ id, detail }) => ({ id, detail }))).toEqual([
      { id: "answer-cell-b", detail: "Second." },
      { id: "answer-cell-a", detail: "Other cell." },
    ]);
  });

  it("catch-up recoveries raise no answer alert", () => {
    expect(
      shouldRaiseAnswerAlert({
        sessionId: "cell-b",
        recovered: true,
        focusedVisibleSessionId: null,
        documentVisible: false,
      }),
    ).toBe(false);

    alertOnAnswer(answer("cell-b", "Recovered."), true, deps(null, false));

    expect(getAlertsSnapshot()).toEqual([]);
  });

  it("clicking the answer alert arrives at the cell", () => {
    const arrive = vi.fn();
    raiseAnswerAlert({
      sessionId: "cell-b",
      project: "beta",
      terminalLabel: "agent two",
      markdown: "Done.",
      arrive,
    });
    userActivateAlert("answer-cell-b");
    expect(arrive).toHaveBeenCalledTimes(1);

    // Through the decision path, with no return path, the click leads to the iTerm tab.
    const panel = deps("cell-a");
    alertOnAnswer(answer("cell-b", "Done."), false, panel);
    userActivateAlert("answer-cell-b");

    expect(arrival.arrive).toHaveBeenCalledTimes(1);
    const [message, arrivalDeps] = arrival.arrive.mock.calls[0] as unknown as [
      { sessionId: string; project: string },
      { projectOf: (id: string) => string | undefined; navigate: (path: string) => void },
    ];
    expect(message).toEqual(expect.objectContaining({ sessionId: "cell-b", project: "beta" }));
    expect(arrivalDeps.projectOf("cell-b")).toBe("beta");
    arrivalDeps.navigate("/project/beta/iterm");
    expect(panel.navigate).toHaveBeenCalledWith("/project/beta/iterm");
  });

  it("an answer for a session the panel does not know raises nothing", () => {
    alertOnAnswer(answer("cell-gone", "Done."), false, deps(null));
    expect(getAlertsSnapshot()).toEqual([]);
  });
});

describe("arriveAtCell", () => {
  type ArrivalDeps = { projectOf: (id: string) => string | undefined; navigate: (path: string) => void };
  const arrivalDepsOfLastCall = () =>
    (arrival.arrive.mock.calls.at(-1) as unknown as [unknown, ArrivalDeps])[1];

  it("stays on the page when the drawer shows the cell's project: no route change", () => {
    const navigate = vi.fn();
    arriveAtCell("cell-a", "alpha", {
      sessionOf: (id) => sessions.get(id),
      navigate,
      drawerShows: (project) => project === "alpha",
    });
    expect(arrival.arrive).toHaveBeenCalledTimes(1);
    arrivalDepsOfLastCall().navigate("/project/alpha/iterm");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("goes to the project's terminals when the drawer does not show its project", () => {
    const navigate = vi.fn();
    arriveAtCell("cell-b", "beta", {
      sessionOf: (id) => sessions.get(id),
      navigate,
      drawerShows: (project) => project === "alpha",
    });
    arrivalDepsOfLastCall().navigate("/project/beta/iterm");
    expect(navigate).toHaveBeenCalledWith("/project/beta/iterm");
  });

  /** Where an arrival at cell-a leads, once the arrival asks for the iTerm tab. */
  function navigationsOf(extra: Partial<Parameters<typeof arriveAtCell>[2]>): string[] {
    const navigate = vi.fn();
    arriveAtCell("cell-a", "alpha", { sessionOf: (id) => sessions.get(id), navigate, ...extra });
    arrivalDepsOfLastCall().navigate("/project/alpha/iterm");
    return navigate.mock.calls.map(([path]) => path as string);
  }

  it("arrives at the return path instead of the iTerm tab", () => {
    const returnPath = (project: string) => `/project/${project}/plans?file=x.md`;
    expect(navigationsOf({ returnPath })).toEqual(["/project/alpha/plans?file=x.md"]);
  });

  it("arrives at the iTerm tab when there is no return path", () => {
    expect(navigationsOf({ returnPath: () => null })).toEqual(["/project/alpha/iterm"]);
    expect(navigationsOf({})).toEqual(["/project/alpha/iterm"]);
  });

  it("stays on the page when the drawer is on screen, whatever the return path", () => {
    const drawerShows = () => true;
    expect(navigationsOf({ drawerShows, returnPath: () => "/project/alpha/plans" })).toEqual([]);
    expect(navigationsOf({ drawerShows, returnPath: () => null })).toEqual([]);
  });
});

describe("returnPathFor", () => {
  it("the return path is the project's last tab with its query", () => {
    const last = "/project/acme/plans?file=x.md";
    expect(returnPathFor("acme", last, true)).toBe(last);
    // A query that names iTerm does not make the tab iTerm.
    expect(returnPathFor("acme", "/project/acme/notes?file=/iterm", true)).toBe(
      "/project/acme/notes?file=/iterm",
    );
    // An encoded project name is the same project.
    expect(returnPathFor("acme two", "/project/acme%20two/repos", true)).toBe(
      "/project/acme%20two/repos",
    );
  });

  it("there is no return path with the drawer closed, on iTerm, in another project or with nothing remembered", () => {
    expect(returnPathFor("acme", "/project/acme/plans?file=x.md", false)).toBeNull();
    expect(returnPathFor("acme", "/project/acme/iterm", true)).toBeNull();
    expect(returnPathFor("acme", "/project/acme/iterm?notification=cell-a", true)).toBeNull();
    expect(returnPathFor("acme", "/project/demo/plans", true)).toBeNull();
    expect(returnPathFor("acme", "/settings", true)).toBeNull();
    expect(returnPathFor("acme", null, true)).toBeNull();
  });
});

describe("drawerShowsProject", () => {
  it("is true on another tab of the same project with the drawer open", () => {
    expect(drawerShowsProject("/project/alpha/notes", true, "alpha")).toBe(true);
  });

  it("is false with the drawer closed", () => {
    expect(drawerShowsProject("/project/alpha/notes", false, "alpha")).toBe(false);
  });

  it("is false over another project's page", () => {
    expect(drawerShowsProject("/project/beta/notes", true, "alpha")).toBe(false);
  });

  it("is false on the terminals tab and outside any project", () => {
    expect(drawerShowsProject("/project/alpha/iterm", true, "alpha")).toBe(false);
    expect(drawerShowsProject("/terminals", true, "alpha")).toBe(false);
  });
});

describe("focusedVisibleSessionIdFor", () => {
  const focus = (project: string) => (project === "alpha" ? "cell-a" : null);

  it("is the project's focused cell while its terminals tab is showing", () => {
    expect(focusedVisibleSessionIdFor("/project/alpha/iterm", false, focus)).toBe("cell-a");
  });

  it("is the project's focused cell while the drawer shows its terminals", () => {
    expect(focusedVisibleSessionIdFor("/project/alpha/notes", true, focus)).toBe("cell-a");
  });

  it("standalone terminals page counts as looking for the answer alert", () => {
    expect(focusedVisibleSessionIdFor("/terminals", false, focus, () => "cell-b")).toBe("cell-b");
    expect(focusedVisibleSessionIdFor("/terminals", false, focus, () => null)).toBeNull();
    // The route also matches with a trailing slash.
    expect(focusedVisibleSessionIdFor("/terminals/", false, focus, () => "cell-b")).toBe("cell-b");
    expect(focusedVisibleSessionIdFor("/project/alpha/iterm/", false, focus)).toBe("cell-a");
    // Without the standalone reader (older callers) nothing is looked at there.
    expect(focusedVisibleSessionIdFor("/terminals", false, focus)).toBeNull();
  });

  it("a hidden tab looks at nothing", () => {
    expect(isLookedAt("cell-a", "cell-a", true)).toBe(true);
    expect(isLookedAt("cell-a", "cell-a", false)).toBe(false);
    expect(isLookedAt("cell-b", "cell-a", true)).toBe(false);
    expect(isLookedAt("cell-a", null, true)).toBe(false);
  });

  it("is nothing where no terminals are on screen", () => {
    expect(focusedVisibleSessionIdFor("/project/alpha/notes", false, focus)).toBeNull();
    expect(focusedVisibleSessionIdFor("/settings", true, focus)).toBeNull();
  });
});
