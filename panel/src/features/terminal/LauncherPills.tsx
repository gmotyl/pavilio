import { preferences } from "../../preferences/declarations";
import { usePreference } from "../../preferences/usePreference";
import { readProjectLanguage } from "../projects/useProjectLanguage";
import { alerts } from "../alerts/store";
import { setAnswerPaneOpen } from "./answerPaneState";
import { clearRetryTicket } from "./answerRetry";
import { dispatch } from "./answerWaiting";
import { noteLauncherUsed, useLauncherUsed } from "./launcherUse";
import { submitToPty } from "./ptySubmit";
import { getSessions, refreshSessions } from "./sessionStore";

export interface LauncherPillsProps {
  /** Only for test ids — the pills act on the `send` they are handed. */
  sessionId: string;
  /**
   * The cell's PTY write, straight off its terminal instance. Reports whether
   * the frame reached an OPEN socket — see {@link runCommand} for what a pill
   * does when it did not.
   */
  send: (data: string) => boolean;
}

/*
 * The launchers, which fill the row until the cell has spoken — where the
 * scrubber sits afterwards, and taking its place in the flex line: `1 1 auto`,
 * so the pills occupy the rail rather than huddling beside the arm switch.
 *
 * It SCROLLS rather than wraps. The row is a fixed 56px, spent at mount so a
 * first utterance resizes nothing; a wrapping strip would grow that row on a
 * narrow cell with six launchers configured, which is the one thing the row
 * exists not to do. `scrollbar-width: none` because the strip is 44px tall and
 * a scrollbar inside it would eat the pills — important, because index.css's
 * unlayered `* { scrollbar-width: thin }` outranks any plain utility.
 */
const STRIP = "flex items-center gap-1.5 h-11 flex-auto min-w-0 overflow-x-auto [scrollbar-width:none]!";

/*
 * One pill per configured launcher: the name, over the bar's own ground. Sized
 * from the text rather than the 44px square the transport buttons use — a
 * launcher is read before it is pressed, and a name under a 44px square would
 * be unreadable. `flex: 0 0 auto` keeps a long list scrolling instead of
 * squeezing every pill into an ellipsis.
 *
 * Every pill is live: the launchers on a cell that has not launched, and the
 * single `start` pill that stands in their place once one has. Nothing renders
 * a disabled one, so the hover lift needs no `:not([disabled])` guard.
 */
const PILL =
  'font-[family-name:"JetBrains_Mono",monospace] text-[11px] leading-none py-[7px] px-3 flex-none ' +
  "border border-(--border-subtle) rounded-[999px] bg-(--bg-elevated) text-(--text-secondary) cursor-pointer " +
  "whitespace-nowrap transition-[color,background,border-color] duration-200 ease-[ease] " +
  "[&:hover]:bg-(--bg-hover) [&:hover]:border-(--border-strong) [&:hover]:text-(--text-primary)";

/** The workspace command that loads a project's context into a fresh agent. */
const SESSION_START = "pavilio-session-start";

/**
 * `pavilio-session-start` for this cell, argument included when the tab knows
 * the cell's project, then `--lang <code>`: the Project language, or the
 * workspace default when the project is unknown. The language is read at click
 * time too, so a pick made after the pill rendered still goes out.
 *
 * Built HERE, at click time, rather than read during render: the row does not
 * subscribe to the session store, so a command composed in render would be
 * whatever the store held when the pills last drew. The list is tab-wide and
 * already live — every grid subscribes to it — so the freshest answer is the
 * one taken at the moment the command is sent.
 *
 * An unknown or blank project yields the bare command plus `--lang`, which is
 * a valid invocation: the skill strips `--lang` and then asks which project
 * rather than being handed the word `undefined`.
 *
 * A cell missing from the list is refetched once before settling for the bare
 * command. The store polls every 8s, so a terminal created moments ago — an
 * agent that boots fast enough for `start` to be pressed inside that window —
 * is a real miss, not a projectless session. A cell that IS in the list with a
 * blank project is not refetched: the list has answered, and the answer is
 * "none".
 */
async function sessionStartCommand(sessionId: string): Promise<string> {
  const find = () => getSessions().find((session) => session.id === sessionId);
  let session = find();
  if (!session) {
    await refreshSessions();
    session = find();
  }
  const project = session?.project?.trim();
  const lang = `--lang ${readProjectLanguage(project)}`;
  return project ? `${SESSION_START} ${project} ${lang}` : `${SESSION_START} ${lang}`;
}

/**
 * Run a pill's command on the cell, say so when the socket refused it, and
 * tell the caller when it actually went.
 *
 * A pill has no field to keep anything in and nothing to put back: its command
 * is a constant the user can press again. What it must not do is what the
 * whole panel used to do on a dead socket, which is nothing at all — the pill
 * flashed, the command was dropped in silence, and the user waited on an agent
 * that had never been asked.
 *
 * An alert is where it is said because the pills have no surface of their own
 * — they ARE the speech row, one line of buttons — and `AlertHost` is already
 * the panel's way of reporting a background failure, in a live region a screen
 * reader picks up. The answer composer says its own refusals in the pane
 * instead, because there the news is about text the user can still see.
 *
 * `onDelivered` exists because a refusal is only half of what a caller needs.
 * Marking the cell launched is a thing to do on the strength of a command that
 * WENT, and `submitToPty` is the only place that knows whether one did — this
 * function is simply where that report reaches the row. So the fact is handed
 * on rather than left to the pill to ask the socket a second time, which would
 * be the delivery check written twice and answered at the wrong moment. It is a callback and not a returned boolean because
 * `submitToPty` writes a queued submit a gap later (see `SubmitReport` on
 * `ptySubmit`): a value returned from the click would be a guess about a write
 * that had not happened yet.
 *
 * ## Why a delivered press also takes the pane
 *
 * A press is the user asking this cell's agent to start, and until now the
 * cell had no way to show that it had. A cell that has never spoken starts
 * with the pane closed and these very pills where the eye would be, so there
 * is no control that opens the pane and no arriving utterance to open it
 * either — the panel's whole answer to "is anything happening in here?" was
 * the terminal itself. So a press that LANDED hands the body over
 * (the `agentStarting` event) and opens the pane on the wave it produces.
 *
 * Both are hung on delivery rather than on the click, for the reason the row
 * swap already is: a command the socket refused advances nothing, and a pane
 * that opened anyway would be claiming an agent had been asked for when the
 * frame never left the browser.
 *
 * The wait is begun first, agent-starting ahead of the pane opening, so that
 * a render never has to reconcile the two in the other order. `answerPaneState`
 * keeps no memory of WHY the pane is open any more — the pane opened here
 * stays open on its own terms, same as one opened by the eye — so nothing
 * downstream reads this order as a signal; it is kept for the read, not
 * because anything left would misbehave if it were reversed.
 *
 * It is unconditional in one respect that is easy to misread as a bug: it does
 * NOT consult the Settings "open on a new answer" preference. That preference
 * means *open the pane when a new answer arrives*; a press is a different event, and a
 * user pressing a button and being shown the result of pressing it needs no
 * separate opt-in. The bar's visibility does still outrank it, in the most
 * literal way available — these pills are IN the bar, so a hidden bar has no
 * pill to press, and `TerminalView` closes the pane if the bar goes away while
 * the wave is up.
 *
 * The `start` pill goes through here too, deliberately. It only ever shows in
 * the same window — an agent that has launched and not yet spoken — and
 * re-issuing `pavilio-session-start` into it is the same request, so it earns
 * the same wave.
 */
function runCommand(
  sessionId: string,
  send: (data: string) => boolean,
  command: string,
  onDelivered?: () => void,
): void {
  // A standing *Retry Enter* offer belongs to the composer's last send, and
  // this is a new one: the rule `beginRetryTicket` follows for a second reply
  // applies to a pill just as much, because the offer writes a bare `\r`
  // through the cell's own `send` while a pill's body goes through
  // `submitToPty`'s per-session queue. Left up, it could be pressed while this
  // command sits in the reconnect wait and land its Return AHEAD of the body it
  // was meant to run — the ordering `ptySubmit` exists to guarantee.
  //
  // Unconditional, with no generation: a pill knows nothing about which send
  // opened the ticket, and every one of them is superseded by this press.
  clearRetryTicket(sessionId);
  submitToPty(sessionId, send, command, {
    onDelivered: () => {
      dispatch(sessionId, { type: "agentStarting" });
      // A press is the user asking to watch this cell's answer: a user open,
      // which also clears a pane they had hidden by choice.
      setAnswerPaneOpen(sessionId, true, { byUser: true });
      onDelivered?.();
    },
    onFailed: (stage) => {
      alerts.error(
        stage === "body"
          ? `Not sent — the terminal is not connected: ${command}`
          : `Not submitted — the terminal disconnected: ${command}`,
      );
    },
  });
}

/**
 * The launcher row: one pill per configured launcher, filling the reserved
 * speech row until the cell has something to play.
 *
 * ## Why it reads the preference itself
 *
 * The bar's other props are per-cell state the grid already holds; the launcher
 * list is one global choice shared by every silent cell in the panel. Threading
 * it down through the surface, the grid and the cell would make every one of
 * them a passer-through of a value none of them uses, and `usePreference`
 * subscribes — so an entry added on the Settings page appears on every silent
 * cell at once, with no surface having to know it happened.
 *
 * ## Why it reads the session store for the project, too
 *
 * The same argument, for the same reason. The project is per-cell, but no cell
 * holds it: `TerminalView` is handed a `sessionId` and nothing else, and it is
 * rendered by the grid, the mobile rail, the maximized stack and the quick
 * modal — so threading `project` down to this row would add a prop to four
 * hosts and a view that none of them would read. `sessionStore` is the tab's
 * one list, keyed by exactly the id this row already has, and it is what the
 * grids themselves resolve a session through.
 *
 * ## Why the label and the command are separate
 *
 * The name is the pill's text and the command is what the PTY receives. They
 * are the same word in all three defaults, which is exactly why they are read
 * from different fields here: an entry named `resume` running `claude --resume`
 * must show the short name and run the long command, and code that showed
 * `entry.command` would pass every default and fail the first real edit.
 *
 * ## Why a used row offers to start the session
 *
 * The bar swaps the pills for the transport when the cell has SPOKEN, and that
 * is a later moment than launching: an agent loads, prints a banner and works
 * before its first hook fires. For the whole of that window the row showed
 * launcher pills, and pressing one does not start a second agent — it types
 * `claude` into the prompt of the one already running.
 *
 * The first version answered that by greying the pills out, and a row of three
 * dead buttons is not worth the width it sits in. What Greg actually does in
 * that window is type `pavilio-session-start <project>` by hand the moment the
 * agent finishes booting, so that is what the row now carries: one live pill,
 * in place of the launchers, sending exactly that.
 *
 * It stays live on purpose. Re-issuing it is legitimate — unlike launching a
 * second agent into a running one — and its effect is visible in the prompt,
 * so nothing has to be guessed from a pill's state.
 *
 * The row does not shrink when it swaps: the pills and the start pill share the
 * launcher strip, whose height is fixed, inside a row of a fixed
 * 56px spent at mount so that no box moves under a running TUI.
 *
 * Commands go out through `submitToPty`, which writes the command and then the
 * return that runs it as a SEPARATE write. A pill used to send
 * `` `${command}\r` `` in one go and that is the burst the answer composer's
 * stuck sends came from — see the note on `ptySubmit`. A launcher command is
 * short enough that it never hit the bug, but the split lives in one place so
 * that every caller has it, and the `start` pill's command grows with the
 * project name it carries. Never mutate `launchers` or its members: `readPreference` hands
 * the declared `DEFAULT_TERMINAL_LAUNCHERS` back BY REFERENCE when nothing is
 * stored, so an in-place edit here would rewrite the defaults for the session.
 */
export function LauncherPills({ sessionId, send }: LauncherPillsProps) {
  const [launchers] = usePreference(preferences.terminalLaunchers);
  const launched = useLauncherUsed(sessionId);

  return (
    <div className={STRIP} data-testid={`speech-bar-launchers-${sessionId}`}>
      {launched ? (
        <button
          type="button"
          // No command tooltip, deliberately. A launcher pill needs one because
          // its label is a nickname for a command it hides; this label is the
          // command's own word, and the argument is the cell's own project. A
          // tooltip would also have to be composed in render, which is the one
          // place this row has no live answer to compose it from.
          data-testid={`speech-bar-start-${sessionId}`}
          className={PILL}
          onClick={() =>
            void sessionStartCommand(sessionId).then((command) =>
              runCommand(sessionId, send, command),
            )
          }
        >
          start
        </button>
      ) : (
        launchers.map((entry, index) => (
          <button
            // Index keys, as in the editor: two entries may legally carry the
            // same name, and the list's order is the user's, so position is the
            // only stable identity.
            key={index}
            type="button"
            // The accessible name is the pill's label — the name, not the
            // command. The command is a hover tooltip, so a pointer user can see
            // what a pill will run before running it.
            title={entry.command}
            data-testid={`speech-bar-launch-${sessionId}-${index}`}
            className={PILL}
            // The row is marked launched by the command LANDING, not by the
            // click. A refused pill leaves a cell with no agent in it, and a
            // row that swapped anyway would claim one had started, take the
            // other launchers away, and leave the user with a `start` pill for
            // a session that does not exist.
            onClick={() =>
              runCommand(sessionId, send, entry.command, () => noteLauncherUsed(sessionId))
            }
          >
            {entry.name}
          </button>
        ))
      )}
    </div>
  );
}

export default LauncherPills;
