import { defaultUrlTransform } from "react-markdown";

/** One image of an answer, as the image grid shows it. */
export interface GridImage {
  /** Its place among the answer's numbered images, from 1. */
  number: number;
  /** The source exactly as the markdown parser gives it (percent-encoded where it encodes). */
  src: string;
  alt: string;
  /** The source as the author wrote it, for display. */
  written: string;
  /** Whether the renderer's URL check lets the source through. One it rejects is never resolved: the image is shown as missing. */
  safe: boolean;
}

/** What a grid element carries: its own images and every numbered image of the document. */
export interface ImageGridData {
  images: GridImage[];
  all: GridImage[];
  /**
   * The grid stands inside a heading, a paragraph or a list item — a block the
   * speech feature matches by its text — so it must add no text to it.
   */
  inBlock: boolean;
}

/** A hast node as the grid plugin reads and builds it. */
export interface GridHast {
  type?: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: GridHast[];
  position?: { start?: { offset?: number }; end?: { offset?: number } };
  data?: { imageGrid?: ImageGridData };
}

const isBlank = (node: GridHast) => node.type === "text" && !(node.value ?? "").trim();
/** The blocks the speech feature reads as the answer's text (`speakableBlocks` in `speech/PlayFromHere.tsx`). */
const TEXT_BLOCKS = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "p", "li"]);
/**
 * Elements the plugin does not look into: an image inside one stays where it
 * is and takes no number. A link and a table keep their own layout; a raw-HTML
 * `<picture>` needs its `<img>` as a direct child, or the browser cannot use
 * its `<source>` candidates.
 */
const KEPT_WHOLE = new Set(["a", "table", "picture"]);
const isImage = (node: GridHast) => node.type === "element" && node.tagName === "img";

/** A paragraph that holds images and nothing else but white space and line breaks. */
function isImageParagraph(node: GridHast): boolean {
  if (node.type !== "element" || node.tagName !== "p") return false;
  const children = node.children ?? [];
  return children.some(isImage) && children.every((child) => isImage(child) || isBlank(child) || child.tagName === "br");
}

/** `text` percent-decoded, or as it is when it is not valid percent-encoding. */
export function decodeForDisplay(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * The image's destination as it stands in the markdown source. The parser
 * percent-encodes what a URL cannot hold (a space written in `<…>` becomes
 * `%20`) and leaves a written `%2F` alone, so decoding its `src` cannot tell
 * the two apart; the node's source range can. The cut is trusted only when it
 * names the same path as `src` — an escape, an entity, a reference-style image
 * or a raw `<img>` falls back to `src`.
 */
function writtenSource(img: GridHast, src: string, source: string): string {
  const start = img.position?.start?.offset;
  const end = img.position?.end?.offset;
  const slice = typeof start === "number" && typeof end === "number" ? source.slice(start, end) : "";
  const at = slice.lastIndexOf("](");
  if (!slice.startsWith("![") || !slice.endsWith(")") || at < 0) return src;
  const rest = slice.slice(at + 2, -1).trim();
  // `<…>` holds the whole destination; otherwise it ends at the white space before a title.
  const written = rest.startsWith("<") ? rest.slice(1, Math.max(rest.indexOf(">"), 1)) : rest.split(/\s/)[0];
  return written && decodeForDisplay(written) === decodeForDisplay(src) ? written : src;
}

/**
 * Gives every image of an answer its number and groups consecutive ones into
 * image grids. Numbers run through the whole document, in its order.
 *
 * Paragraphs that hold only images and follow each other (blank lines between
 * them are white space) become one grid element in their place. An image that
 * shares its block with text — a sentence, a list item, a heading — stays in
 * that block: the run of images it belongs to (only white space and line breaks
 * between them) becomes one grid element where the run stood, so the text
 * before it stays before and the text after it after. Text between two images
 * ends the grid.
 *
 * The blocks the speech feature matches against the answer's text keep their
 * text: no paragraph is split, the text nodes stay as they are, and a grid
 * inside such a block is marked `inBlock` so that it renders no text of its
 * own. An image inside a link, a table or a `<picture>` is left alone and takes
 * no number (`KEPT_WHOLE`).
 * The mark is in `data`, which raw HTML in the document cannot set.
 */
export function rehypeImageGrid() {
  return (tree: GridHast, file: { value?: unknown }) => {
    const source = String(file.value ?? "");
    const all: GridImage[] = [];
    const walk = (parent: GridHast, inBlock: boolean) => {
      const out: GridHast[] = [];
      let open = null as ImageGridData | null;
      const add = (img: GridHast) => {
        if (!open) {
          open = { images: [], all, inBlock };
          out.push({ type: "element", tagName: "div", properties: {}, children: [], data: { imageGrid: open } });
        }
        const src = String(img.properties?.src ?? "");
        const image = {
          number: all.length + 1,
          src,
          alt: String(img.properties?.alt ?? ""),
          written: writtenSource(img, src, source),
          safe: defaultUrlTransform(src) === src,
        };
        all.push(image);
        open.images.push(image);
      };
      for (const child of parent.children ?? []) {
        if (isImageParagraph(child)) (child.children ?? []).filter(isImage).forEach(add);
        else if (isImage(child)) add(child);
        // White space keeps a grid going and stays where it is: it is part of its block's text.
        else if (isBlank(child)) out.push(child);
        // A line break after an image would only add an empty line under its grid.
        else if (open && child.tagName === "br") continue;
        else {
          open = null;
          if (!KEPT_WHOLE.has(child.tagName ?? "")) walk(child, inBlock || TEXT_BLOCKS.has(child.tagName ?? ""));
          out.push(child);
        }
      }
      if (parent.children) parent.children = out;
    };
    walk(tree, false);
  };
}
