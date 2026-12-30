/**
 * Page speech: an open markdown page spoken through the host's one player.
 *
 * A page holds one utterance, landed locally by its Play and never warmed on
 * arrival. What the machine keeps of it goes by its id; the id each page last
 * landed is kept here, because a page is edited and played again under the same
 * key, and the old text's work has to be called off by name.
 *
 * A page's run belongs to the host, not to the viewer that started it: the page
 * is forgotten when its run ends, whatever ended it, and not before.
 */
import { useCallback, useEffect, useRef } from "react";
import { isDocSpeechKey } from "./docKey";
import { loadPageList, prunePage } from "./pageCache";
import { pageSpeechText } from "./pageText";
import type { Preparations } from "./preparations";
import type { SpeakUtterance } from "./runPart";
import type { SpeechHostStore } from "./speechHostStore";
import type { PageSpeech, SpeechRunEvent } from "./speechHostTypes";
import type { Utterance } from "./types";
import type { SpeechPlayer } from "./useSpeechPlayer";
import type { Channel } from "./useUtteranceChannel";
import type { VoiceLanguage } from "./voiceLanguage";

interface PageSpeechInput {
  channel: Channel;
  store: SpeechHostStore;
  preparations: Preparations;
  languageOf: (utterance: Utterance) => VoiceLanguage | undefined;
  /** Plays one part of a named utterance in a cell or page. */
  speakUtterance: SpeakUtterance;
  unlock: SpeechPlayer["unlock"];
  /** Told of every page forgotten; see `SpeechHostOptions.onPageForgotten`. */
  onPageForgotten?: (key: string) => void;
}

/** Page speech, and the host's end of it: the run events a page's life hangs on. */
interface HostPageSpeech extends PageSpeech {
  /**
   * Told of every run event, before the host's caller is. The run of a page
   * ends when the voice falls silent or starts in another cell or page; a pause
   * is no end. The page it belonged to is forgotten then.
   */
  runChanged(event: SpeechRunEvent): void;
}

/**
 * A page utterance's id: the FNV-1a hash of its key and its text, so pressing
 * Play on an unchanged page lands the same utterance — and finds its
 * preparation and its synthesis — while an edited page lands a new one, and
 * two pages that happen to hold the same text never share an id (nor the
 * abort, warm and heard state keyed on it).
 */
function pageUtteranceId(key: string, text: string): string {
  const input = `${key}\u0000${text}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `doc-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

export function usePageSpeech({
  channel,
  languageOf,
  onPageForgotten,
  preparations,
  speakUtterance,
  store,
  unlock,
}: PageSpeechInput): HostPageSpeech {
  const { arriveLocal, drop: dropKey } = channel;
  /** Each spoken page's key → the id of the utterance it landed. */
  const pageUtterancesRef = useRef<Map<string, string>>(new Map());
  /** The page whose run is the voice, playing or paused; null for a cell's run and for silence. */
  const pageRunRef = useRef<string | null>(null);
  // Mirrored, so forgetting a page keeps one identity whatever the caller hands in.
  const onPageForgottenRef = useRef(onPageForgotten);
  useEffect(() => {
    onPageForgottenRef.current = onPageForgotten;
  }, [onPageForgotten]);

  /**
   * Calls a page utterance's work off, and drops what is kept of it: its warm
   * mark and its preparation. Only ever called with a page id (`pageUtteranceId`),
   * which no cell utterance shares, so answers keep their caches.
   */
  const forgetPageUtterance = useCallback(
    (id: string): void => {
      store.dispatch({ type: "utteranceForgotten", utteranceId: id });
      preparations.forget(id);
    },
    [preparations, store],
  );

  /**
   * Forgets a page whose run is over, or that never had one: what `stopDocument`
   * does after its stop.
   */
  const forgetPage = useCallback(
    (key: string): void => {
      // Forgotten here, so the end of a run this very call stopped finds nothing left to forget.
      if (pageRunRef.current === key) pageRunRef.current = null;
      const id = pageUtterancesRef.current.get(key);
      pageUtterancesRef.current.delete(key);
      // Its work is called off and its warm mark forgotten, so the next Play warms
      // (and shows red) afresh rather than trusting a warm this end called off.
      store.dispatch({ type: "pageStopped", sessionId: key, utteranceId: id ?? null });
      if (id !== undefined) preparations.forget(id);
      dropKey(key);
      onPageForgottenRef.current?.(key);
    },
    [dropKey, preparations, store],
  );

  const stopDocument = useCallback(
    (key: string): void => {
      store.dispatch({ type: "stopRequested", sessionId: key, onlyOwnRun: true });
      forgetPage(key);
    },
    [forgetPage, store],
  );

  const speakDocument = useCallback(
    ({ key, text: source, startUnit = 0 }: { key: string; text: string; startUnit?: number }): void => {
      // The page's source as its surface loaded it; what is spoken — and
      // hashed into the id — is that source without its frontmatter.
      const text = pageSpeechText(source);
      const utterance: Utterance = {
        id: pageUtteranceId(key, text),
        sessionId: key,
        text,
        at: Date.now(),
      };
      // A page holds one utterance: an edited page's new text replaces the
      // old one rather than queueing behind it.
      const previousId = pageUtterancesRef.current.get(key);
      if (previousId !== undefined && previousId !== utterance.id) {
        // Everything kept per page utterance goes with it, as `stopDocument`
        // forgets it: the old text coming back must warm (and show red) afresh,
        // and an edited page must not leave its old preparation behind.
        forgetPageUtterance(previousId);
        dropKey(key);
      }
      // The same text keeps its id, so a page prepared before a voice change
      // would otherwise play on in the old voice's language. Its preparation
      // and warm go, and it is prepared afresh in the language the port gives
      // now: a page's language follows its voice from Play to Play.
      const language = languageOf(utterance);
      const held = preparations.held(utterance.id);
      if (held && held.language !== language) {
        forgetPageUtterance(utterance.id);
      }
      pageUtterancesRef.current.set(key, utterance.id);
      arriveLocal(utterance);

      // What `onSpeak` does, on the utterance named here: the channel's
      // `utteranceFor` of this render has not seen the arrival yet.
      unlock();
      const { units } = preparations.prepare(utterance, language);
      if (units.length === 0) {
        // Nothing to say: the key stays `empty`, as the channel left it — and
        // the page's previous text, if it is still playing, stops with it
        // rather than speaking on under a key that no longer holds it. No run
        // starts, so none will end: the page is forgotten here, or whoever
        // follows `onPageForgotten` would hold it for ever.
        stopDocument(key);
        return;
      }
      // The page's cached units, then its orphans dropped: listed first, so
      // the prune mirrors what the list loaded, and the prune hashes every
      // unit, which is what lets the bar read their state synchronously. In
      // the background, never awaited: unit 0 must not wait on two round trips,
      // and `pageAudio` asks the server per unit anyway. Both swallow their own
      // failures — an unreachable cache plays the page as if there were none,
      // and raises nothing.
      //
      // The prune runs only while this revision is still the page's
      // utterance: a delayed list of an older revision, landing after the
      // page was edited and replayed, would otherwise keep only the old units
      // and delete the newer revision's audio. Checked before the prune starts
      // and handed to it, which checks again before its POST and before it
      // deletes anything locally.
      const isCurrent = (): boolean => pageUtterancesRef.current.get(key) === utterance.id;
      void loadPageList(key)
        .then(() => {
          if (!isCurrent()) return;
          return prunePage(key, units, { isCurrent });
        })
        .catch(() => {});
      // A non-number has no unit to clamp to, so it is 0; otherwise clamped
      // into the units, as `speakUtterance` clamps a segment click's.
      const start = Math.min(
        Math.max(Number.isFinite(startUnit) ? Math.trunc(startUnit) : 0, 0),
        units.length - 1,
      );
      // A local utterance is never warmed on arrival, so the unit the run
      // starts at is warmed here — the same warm the click then finds in
      // flight, and the same red until it lands.
      store.dispatch({
        type: "pageWarmRequested",
        utteranceId: utterance.id,
        sessionId: key,
        unit: start,
        unitCount: units.length,
      });
      // A page has no parts.
      speakUtterance(key, utterance, "whole", start);
    },
    [
      arriveLocal,
      dropKey,
      forgetPageUtterance,
      languageOf,
      preparations,
      speakUtterance,
      stopDocument,
      store,
      unlock,
    ],
  );

  const runChanged = useCallback(
    (event: SpeechRunEvent): void => {
      // Held and continued, the run is still the page's.
      if (event.type !== "start" && event.type !== "end") return;
      const ended = pageRunRef.current;
      // A start in the page's own key is a jump or a replay: the same page goes on.
      pageRunRef.current =
        event.type === "start" && isDocSpeechKey(event.sessionId) ? event.sessionId : null;
      if (ended !== null && ended !== pageRunRef.current) forgetPage(ended);
    },
    [forgetPage],
  );

  return { speakDocument, stopDocument, runChanged };
}
