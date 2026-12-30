import { createContext, useContext, useMemo, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { EnlargedView } from "../enlarged-view/EnlargedView";
import { decodeForDisplay, type GridImage, type ImageGridData } from "./rehypeImageGrid";

interface Scope {
  /** The image's URL, or null when its source is not safe to load. */
  urlOf: (image: GridImage) => string | null;
  /** Resolves the source of an image that keeps its place in a link or a table. */
  resolve: (src: string) => string;
  /** The resolved URLs that failed to load. */
  failed: ReadonlySet<string>;
  fail: (url: string) => void;
  open: (all: GridImage[], image: GridImage) => void;
}

const ScopeContext = createContext<Scope | null>(null);

const NONE: ReadonlySet<string> = new Set();

/** How many image sizes are remembered; the oldest goes first. */
const KNOWN_SIZES_MAX = 100;

/**
 * Sizes of the images that have loaded, by URL. A full-width image that is
 * mounted again (the same answer shown once more) reserves its place at once.
 */
const knownSizes = new Map<string, { width: number; height: number }>();

function rememberSize(url: string, size: { width: number; height: number }) {
  // A `data:` URL is the whole picture: too long for a key, and it needs no request to load again.
  if (url.startsWith("data:")) return;
  knownSizes.delete(url);
  knownSizes.set(url, size);
  if (knownSizes.size > KNOWN_SIZES_MAX) knownSizes.delete(knownSizes.keys().next().value!);
}

const FOCUS_RING = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--accent)";
const FRAME = "overflow-hidden rounded-md border border-(--border-default) bg-(--bg-surface) p-0 cursor-pointer";
/** One height for every cell of a grid, whatever loads into it. */
const CELL_HEIGHT = "h-[104px]";
/**
 * As many thumbnails in a row as fit at 150 px each, and never fewer than two:
 * in a column too narrow for that (a phone, a nested list) each takes half of it.
 */
const GRID = "grid grid-cols-[repeat(auto-fill,minmax(min(150px,calc(50%-8px)),1fr))] gap-3";

const captionOf = (image: GridImage) => image.alt || decodeForDisplay(image.written.split("/").pop() ?? "") || image.written;

/**
 * Words the reader sees. `drawn` ones are drawn by CSS and are no text of the
 * document: inside a block of the answer the block's text must stay what the
 * author wrote, because the speech feature finds the block by it.
 */
function Words({ text, drawn, className = "" }: { text: string | number; drawn: boolean; className?: string }) {
  if (drawn) return <span data-words={text} className={`${className} before:content-[attr(data-words)]`} />;
  return <span className={className}>{text}</span>;
}

function Caption({ image, drawn = false }: { image: GridImage; drawn?: boolean }) {
  return (
    <>
      <Words
        text={image.number}
        drawn={drawn}
        className="min-w-5 shrink-0 rounded-[5px] bg-(--bg-elevated) px-1.5 text-center text-xs font-semibold text-(--text-primary)"
      />
      <Words text={captionOf(image)} drawn={drawn} className="min-w-0 [overflow-wrap:anywhere]" />
    </>
  );
}

/**
 * What the images of one document share: the resolver, which of them failed to
 * load, and the one enlarged view, which steps through the loaded images of
 * the whole document. A new `content` is another document: the view closes and
 * nothing counts as failed.
 */
export function ImageGridScope({ resolveImage, content, children }: { resolveImage: (src: string) => string; content: string; children: ReactNode }) {
  const [failed, setFailed] = useState(NONE);
  const [opened, setOpened] = useState<{ all: GridImage[]; image: GridImage } | null>(null);
  const [shown, setShown] = useState(content);
  if (shown !== content) {
    setShown(content);
    setFailed(NONE);
    setOpened(null);
  }
  const scope = useMemo<Scope>(
    () => ({
      urlOf: (image) => (image.safe ? resolveImage(image.src) : null),
      resolve: resolveImage,
      failed,
      fail: (url) => setFailed((before) => (before.has(url) ? before : new Set(before).add(url))),
      open: (all, image) => setOpened({ all, image }),
    }),
    [resolveImage, failed],
  );
  const loaded = opened ? opened.all.filter((image) => image.safe && !failed.has(resolveImage(image.src))) : [];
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

/** An image that stays where the document has it (in a link, in a table cell): resolved, nothing more. */
export function ResolvedImage({ src, alt, ...props }: ComponentPropsWithoutRef<"img">) {
  const scope = useContext(ScopeContext);
  return <img src={src && scope ? scope.resolve(src) : src} alt={alt} {...props} />;
}

interface PictureProps {
  image: GridImage;
  /** Its URL; null when the source is not safe to load. */
  url: string | null;
  all: GridImage[];
  lone: boolean;
  inBlock: boolean;
}

function Picture({ image, url, all, lone, inBlock }: PictureProps) {
  const scope = useContext(ScopeContext)!;
  const [size, setSize] = useState(() => (url ? knownSizes.get(url) : undefined));
  // Inside a paragraph only phrasing elements are valid, so the figure is built from spans there.
  const Figure = inBlock ? "span" : "figure";
  const FigCaption = inBlock ? "span" : "figcaption";
  const missing = "block min-h-[104px] rounded-md border border-dashed border-red-500/70 p-3.5 text-[13px] text-(--text-primary) [overflow-wrap:anywhere]";
  const path = "mt-1 block font-mono text-xs text-(--text-secondary)";
  return (
    <Figure
      className={`m-0 min-w-0 ${inBlock ? "block font-normal" : ""}`}
      {...(inBlock ? { role: "figure", "aria-label": `${image.number}: ${captionOf(image)}` } : {})}
    >
      {url !== null && !scope.failed.has(url) ? (
        <button
          type="button"
          data-testid={`image-grid-enlarge-${image.number}`}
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
              rememberSize(url, loadedSize);
              setSize(loadedSize);
            }}
            className={lone ? `block h-auto w-full ${size ? "" : "min-h-[104px]"}` : "max-h-full max-w-full"}
          />
        </button>
      ) : inBlock ? (
        <span role="img" aria-label={`Screenshot not found: ${image.written}`} className={missing}>
          <Words text="Screenshot not found" drawn />
          <Words text={image.written} drawn className={path} />
        </span>
      ) : (
        <span className={missing}>
          Screenshot not found
          <code className={path}>{image.written}</code>
        </span>
      )}
      <FigCaption className="mt-1.5 flex items-baseline gap-2 text-[13px] text-(--text-secondary)">
        <Caption image={image} drawn={inBlock} />
      </FigCaption>
    </Figure>
  );
}

/**
 * The image grid: consecutive images of one answer as numbered thumbnails, as
 * many in a row as fit. A grid of one shows its image at full width instead.
 *
 * It never adds text to a block the speech feature matches (a heading, a
 * paragraph, a list item). Between such blocks it is built from `figure`s and
 * `span`s. Inside one (`inBlock`) it is `span`s only, and the number, the
 * caption and the missing-image notice are drawn by CSS, so the block's text
 * is the same with and without its images.
 */
export function ImageGrid({ data }: { data: ImageGridData }) {
  const scope = useContext(ScopeContext)!;
  const lone = data.images.length === 1;
  const Box = data.inBlock ? "span" : "div";
  return (
    <Box {...(lone ? {} : { "data-image-grid": "" })} className={`not-prose my-4 ${lone ? (data.inBlock ? "block" : "") : GRID}`}>
      {data.images.map((image) => {
        const url = scope.urlOf(image);
        // Keyed by the URL too: another answer's image with the same number is another picture.
        return <Picture key={`${image.number}:${url}`} image={image} url={url} all={data.all} lone={lone} inBlock={data.inBlock} />;
      })}
    </Box>
  );
}
