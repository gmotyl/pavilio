/**
 * Which lines of a Markdown text sit in a fenced code block (the opening and closing fence lines
 * included), as the renderer reads them: a fence opens with ≥3 backticks or tildes indented by at
 * most 3 spaces and closes with a line of the same character, at least as long, and nothing else.
 * An unclosed fence runs to the end of the text, as in CommonMark.
 */
export function fencedLines(lines: string[]): boolean[] {
  const fenced: boolean[] = [];
  let fence: { char: string; len: number } | null = null;
  for (const content of lines) {
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(content);
    if (fence) {
      fenced.push(true);
      if (open && open[1][0] === fence.char && open[1].length >= fence.len && content.slice(open[0].length).trim() === "") {
        fence = null;
      }
      continue;
    }
    if (open) fence = { char: open[1][0], len: open[1].length };
    fenced.push(open !== null);
  }
  return fenced;
}
