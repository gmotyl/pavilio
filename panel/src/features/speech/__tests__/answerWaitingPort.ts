/**
 * The terminal's real answer-waiting store, as the port `useSpeechHost` takes.
 *
 * The host no longer imports the store; whoever mounts it hands it in. Suites
 * that pin the host's behaviour against the real store — the hold, the wave
 * step, the send wait — mount it with this, so they keep exercising exactly
 * what production wires. One module-level object, so its identity is stable
 * across renders the way the provider's is.
 */
import { dispatch, getAnswerWaiting } from "../../terminal/answerWaiting";
import type { AnswerWaitingPort } from "../useSpeechHost";

// Built from `dispatch` exactly as `TerminalSpeechHost` builds it, including
// what a session with no entry answers.
export const storeAnswerWaiting: AnswerWaitingPort = {
  transport: (sessionId) => void dispatch(sessionId, { type: "transport" }),
  transportBack(sessionId, press) {
    const outcome = dispatch(sessionId, { type: "transportBack", ...press });
    return outcome && "step" in outcome ? outcome.step : "none";
  },
  transportForward(sessionId, press) {
    const outcome = dispatch(sessionId, { type: "transportForward", ...press });
    return outcome && "step" in outcome ? outcome.step : "moved";
  },
  snapshot: getAnswerWaiting,
};
