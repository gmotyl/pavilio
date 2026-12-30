import { HardDrive, Trash2 } from "lucide-react";
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { alerts } from "../alerts/store";
import { preferences } from "../../preferences/declarations";
import { usePreference } from "../../preferences/usePreference";
import { RowPlayer, RowUnderline, usePageRow, usePlayerOnPageRow } from "./CellPlayer";
import { formatBytes } from "./formatBytes";
import { clearPage, loadPageList, pageCachedShare, subscribePageCache } from "./pageCache";
import { PlayerContext, playerSourceKey } from "./playerParts";
import { PAGE_LEAD_BUTTON, PAGE_TRAIL_BUTTON } from "./rowClasses";
import { SpeechRow } from "./SpeechRow";
import { usePageSpeech, usePanelSpeech } from "./SpeechHostProvider";

/**
 * The page cache toggle's label per state: it names the state AND what a click
 * does, the way the cell's speech-mode control reads.
 */
const PAGE_CACHE_LABEL = {
  on: "Page cache on — click to turn off",
  off: "Page cache off — click to turn on",
} as const;

export interface DocumentSpeechBarProps {
  /** The page's speech key, from `docSpeechKey` — `doc:` plus its projects-relative path. */
  docKey: string;
}

/**
 * The page's speech row: a slot-filling adapter over `SpeechRow`. Lead is the
 * page cache toggle (`speech.pageCacheEnabled`), then the page audio cache's
 * share of the page — "N of M cached · size" — and last the clear-cache icon.
 * The toolbar's Play starts the page and the speech player carries its
 * transport: between the share and the clear-cache icon while the page speaks
 * and the row is wide enough for it (`usePlayerOnPageRow`). A page is not a terminal cell — it is never armed, has no answer
 * queue and no answer pane to open — so the cell row's mode switch, answer
 * steps, eye button and launchers have no counterpart here.
 *
 * The cache controls are the page's alone: a cell's answers are never cached
 * on disk, so the cell row has neither.
 * The clear-cache icon is always on the row — a control that comes and goes
 * moves the row — and is disabled while nothing is cached, unless a clear
 * failed: that clear emptied the listing, which then no longer says what is on
 * disk. The share is read through `subscribePageCache`, so it moves as uploads
 * land. The toggle reads the preference through `usePreference`, so every
 * mounted page row follows a flip.
 */
export function DocumentSpeechBar({ docKey }: DocumentSpeechBarProps) {
  const speech = usePanelSpeech();
  const pageSpeech = usePageSpeech();
  const units = speech.unitsFor(docKey);
  const [cacheEnabled, setCacheEnabled] = usePreference(preferences.speechPageCacheEnabled);

  // One string snapshot, so `useSyncExternalStore` sees an unchanged share as
  // equal — `pageCachedShare` answers a fresh object on every call.
  const shareKey = useSyncExternalStore(subscribePageCache, () => {
    const { cached, bytes } = pageCachedShare(docKey, units);
    return `${cached}:${bytes}`;
  });
  const [cached, bytes] = shareKey.split(":").map(Number);
  const [clearing, setClearing] = useState(false);
  // The page whose last clear failed: its listing was emptied locally, and if
  // the re-read failed as well, 0 cached would hide the retry while the audio
  // may still be on disk. Held until a clear succeeds, a listing shows data,
  // or the re-read succeeds — then its count, even 0, is the server's word.
  const [clearFailedKey, setClearFailedKey] = useState<string | null>(null);
  const clearFailed = clearFailedKey === docKey;
  useEffect(() => {
    if (cached > 0) setClearFailedKey((key) => (key === docKey ? null : key));
  }, [cached, docKey]);

  const clearCache = async (): Promise<void> => {
    // The run goes first, so nothing it plays or warms lands after the clear.
    // Its end forgets the page, as every end of a page's run does, and the
    // row folds with it. Only when the page's run owns the player: an answer
    // playing while the page merely warms keeps speaking.
    pageSpeech.stopPageRun(docKey);
    setClearing(true);
    try {
      await clearPage(docKey);
      setClearFailedKey(null);
    } catch (err) {
      setClearFailedKey(docKey);
      const reason = err instanceof Error ? err.message : String(err);
      alerts.error(`Couldn't clear the cache: ${reason}`);
      // A failed clear still empties the local listing, so the row would read
      // 0 cached and disable the icon while the audio may still be on disk.
      // Re-read it: whatever the server still holds brings the retry back,
      // and a listing actually read settles the state, whatever its count.
      void loadPageList(docKey)
        .then((read) => {
          if (read) setClearFailedKey((key) => (key === docKey ? null : key));
        })
        .catch(() => {});
    } finally {
      setClearing(false);
    }
  };

  const row = useRef<HTMLDivElement>(null);
  usePageRow(docKey, row);
  const player = useContext(PlayerContext);
  const playerHere = usePlayerOnPageRow(docKey) && player !== null && playerSourceKey(player) === docKey;

  const cacheState = cacheEnabled ? "on" : "off";
  const nothingToClear = cached === 0 && !clearFailed;

  return (
    <SpeechRow
      rowRef={row}
      speechKey={docKey}
      testIdPrefix="document-speech-bar"
      underline={playerHere && <RowUnderline sourceKey={docKey} />}
      lead={
        <button
          type="button"
          title={PAGE_CACHE_LABEL[cacheState]}
          aria-label={PAGE_CACHE_LABEL[cacheState]}
          aria-pressed={cacheEnabled}
          data-testid={`speech-bar-page-cache-${docKey}`}
          // Styled with the cell's speech-mode looks: on is green, off dimmed.
          data-page-cache={cacheState}
          className={PAGE_LEAD_BUTTON}
          onClick={() => setCacheEnabled((enabled) => !enabled)}
        >
          <HardDrive size={17} />
        </button>
      }
      middleExtra={
        <>
          {units.length > 0 ? (
            <span data-testid={`speech-bar-cached-${docKey}`} className="text-[12px] text-(--text-muted) whitespace-nowrap flex-none">
              {cached > 0
                ? `${cached} of ${units.length} cached · ${formatBytes(bytes)}`
                : clearFailed
                  ? "cache state unknown"
                  : `0 of ${units.length} cached`}
            </span>
          ) : null}
          {playerHere && <RowPlayer sourceKey={docKey} />}
        </>
      }
      trail={
        <button
          type="button"
          title="Clear this page's cached audio"
          aria-label="Clear this page's cached audio"
          data-testid={`speech-bar-clear-cache-${docKey}`}
          className={PAGE_TRAIL_BUTTON}
          disabled={clearing || nothingToClear}
          onClick={() => void clearCache()}
        >
          <Trash2 size={17} />
        </button>
      }
    />
  );
}

export default DocumentSpeechBar;
