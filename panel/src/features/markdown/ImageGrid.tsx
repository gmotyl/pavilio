import { createContext, useContext, useMemo, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { EnlargedView } from "../enlarged-view/EnlargedView";
import { decodeForDisplay, type GridImage, type ImageGridData } from "./rehypeImageGrid";

interface Scope {
  resolve: (src: string) => string;
  /** The resolved URLs that failed to load. */
  failed: ReadonlySet<string>;
  fail: (url: string) => void;
  open: (all: GridImage[], image: GridImage) => void;
}

const ScopeContext = createContext<Scope | null>(null);

const NONE: ReadonlySet<string> = new Set();

/**
 * Sizes of the images that have loaded, by URL. A full-width image that is
 * mounted again (the same answer shown once more) reserves its place at once.
 */
const knownSizes = new Map<string, { width: number; height: number }>();

const FOCUS_RING = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--accent)";
const FRAME = "overflow-hidden rounded-md border border-(--border-default) bg-(--bg-surface) p-0 cursor-pointer";
/** One height for every cell of a grid, whatever loads into it. */
const CELL_HEIGHT = "h-[104px]";

const captionOf = (image: GridImage) => image.alt || decodeForDisplay(image.written.split("/").pop() ?? "") || image.written;

function Caption({ image }: { image: GridImage }) {
  return (
    <>
      <span className="min-w-5 shrink-0 rounded-[5px] bg-(--bg-elevated) px-1.5 text-center text-xs font-semibold text-(--text-primary)">
        {image.number}
      </span>
      <span className="min-w-0 [overflow-wrap:anywhere]">{captionOf(image)}</span>
    </>
  );
}

/**
 * What the images of one document share: the resolver, which of them failed to
 * load, and the one enlarged view, which steps through the loaded images of
 * every grid in the document.
 */
export function ImageGridScope({ resolveImage, children }: { resolveImage: (src: string) => string; children: ReactNode }) {
  const [failed, setFailed] = useState(NONE);
  const [opened, setOpened] = useState<{ all: GridImage[]; image: GridImage } | null>(null);
  const scope = useMemo<Scope>(
    () => ({
      resolve: resolveImage,
      failed,
      fail: (url) => setFailed((before) => (before.has(url) ? before : new Set(before).add(url))),
      open: (all, image) => setOpened({ all, image }),
    }),
    [resolveImage, failed],
  );
  const loaded = opened ? opened.all.filter((image) => !failed.has(resolveImage(image.src))) : [];
  return (
    <ScopeContext.Provider value={scope}>
      {children}
      {opened && (
        <EnlargedView
          items={loaded.map((image) => ({
            key: `${image.number}:${image.src}`,
            caption: (
              <span className="flex items-baseline gap-2">
                <Caption image={image} />
              </span>
            ),
            content: <img src={resolveImage(image.src)} alt={image.alt} />,
          }))}
          startIndex={loaded.indexOf(opened.image)}
          onClose={() => setOpened(null)}
        />
      )}
    </ScopeContext.Provider>
  );
}

/** An image that stays where the document has it (in a sentence, a link, a table cell): resolved, nothing more. */
export function ResolvedImage({ src, alt, ...props }: ComponentPropsWithoutRef<"img">) {
  const scope = useContext(ScopeContext);
  return <img src={src && scope ? scope.resolve(src) : src} alt={alt} {...props} />;
}

function Picture({ image, all, lone }: { image: GridImage; all: GridImage[]; lone: boolean }) {
  const scope = useContext(ScopeContext)!;
  const url = scope.resolve(image.src);
  const [size, setSize] = useState(() => knownSizes.get(url));
  return (
    <figure className="m-0 min-w-0">
      {scope.failed.has(url) ? (
        <span className="block min-h-[104px] rounded-md border border-dashed border-red-500/70 p-3.5 text-[13px] text-(--text-primary) [overflow-wrap:anywhere]">
          Screenshot not found
          <code className="mt-1 block font-mono text-xs text-(--text-secondary)">{image.written}</code>
        </span>
      ) : (
        <button
          type="button"
          aria-label={`Enlarge ${image.number}: ${captionOf(image)}`}
          onClick={() => scope.open(all, image)}
          className={`${FRAME} ${FOCUS_RING} ${lone ? "block w-full" : `flex w-full items-center justify-center ${CELL_HEIGHT}`}`}
        >
          <img
            src={url}
            alt={image.alt}
            onError={() => scope.fail(url)}
            // A lone image takes the column's width; its height is unknown until it loads once.
            {...(lone ? { width: size?.width, height: size?.height } : {})}
            onLoad={(e) => {
              const loadedSize = { width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight };
              knownSizes.set(url, loadedSize);
              setSize(loadedSize);
            }}
            className={lone ? `block h-auto w-full ${size ? "" : "min-h-[104px]"}` : "max-h-full max-w-full"}
          />
        </button>
      )}
      <figcaption className="mt-1.5 flex items-baseline gap-2 text-[13px] text-(--text-secondary)">
        <Caption image={image} />
      </figcaption>
    </figure>
  );
}

/**
 * The image grid: consecutive images of one answer as numbered thumbnails, as
 * many in a row as fit. A grid of one shows its image at full width instead.
 * Built from `figure`s and `span`s only — no paragraph, heading or list item,
 * which the speech feature would take for a block of the answer's text.
 */
export function ImageGrid({ data }: { data: ImageGridData }) {
  const lone = data.images.length === 1;
  return (
    <div
      {...(lone ? {} : { "data-image-grid": "" })}
      className={`not-prose my-4 ${lone ? "" : "grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3"}`}
    >
      {data.images.map((image) => (
        <Picture key={image.number} image={image} all={data.all} lone={lone} />
      ))}
    </div>
  );
}
