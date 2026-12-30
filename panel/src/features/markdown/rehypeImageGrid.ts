/** One image of an answer, as the image grid shows it. */
export interface GridImage {
  /** Its place among the answer's grid images, from 1. */
  number: number;
  /** The source exactly as the markdown parser gives it (percent-encoded where it encodes). */
  src: string;
  alt: string;
  /** The source as the author wrote it, for display. */
  written: string;
}

/** What a grid element carries: its own images and those of every grid in the document. */
export interface ImageGridData {
  images: GridImage[];
  all: GridImage[];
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
 * Groups consecutive images into image grids. Paragraphs that hold only images
 * and follow each other (blank lines between them are white space) become one
 * `div` that carries the images in `data.imageGrid`; anything else between two
 * of them ends the grid. Numbers run through the whole document.
 *
 * Only such paragraphs are replaced. Every other node — a paragraph with text,
 * a link, a table — stays as it is, so an image inside one stays there, and the
 * blocks the speech feature matches against the answer text are untouched.
 * The mark is in `data`, which raw HTML in the document cannot set.
 */
export function rehypeImageGrid() {
  return (tree: GridHast, file: { value?: unknown }) => {
    const source = String(file.value ?? "");
    const all: GridImage[] = [];
    const walk = (parent: GridHast) => {
      const out: GridHast[] = [];
      let open: ImageGridData | null = null;
      for (const child of parent.children ?? []) {
        if (isImageParagraph(child)) {
          if (!open) {
            open = { images: [], all };
            out.push({ type: "element", tagName: "div", properties: {}, children: [], data: { imageGrid: open } });
          }
          for (const img of (child.children ?? []).filter(isImage)) {
            const src = String(img.properties?.src ?? "");
            const image = { number: all.length + 1, src, alt: String(img.properties?.alt ?? ""), written: writtenSource(img, src, source) };
            all.push(image);
            open.images.push(image);
          }
          continue;
        }
        if (!isBlank(child)) {
          open = null;
          if (child.tagName !== "a" && child.tagName !== "table") walk(child);
        }
        out.push(child);
      }
      if (parent.children) parent.children = out;
    };
    walk(tree);
  };
}
