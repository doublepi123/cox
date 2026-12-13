import { githubHeadingSlug } from "./markdownFragments";

// Footnotes, raw HTML, container directives and display math can tie blocks together.
const DOCUMENT_WIDE_SYNTAX = /^ {0,3}(?:<[A-Za-z!?/]|:::|\$\$|\\\[)|\[\^/m;
// Link definitions apply document-wide, even inside quotes or list items and with multiline labels.
const REFERENCE_DEFINITION_PATTERN =
  /^[ \t]*(?:(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t]))[ \t]*)*\[(?:\\[\s\S]|[^[\]\\])+\]:/m;
// A backtick fence's info string cannot contain a backtick, so "```a``` is inline" is a code span.
const FENCE_PATTERN = /^ {0,3}(`{3,}(?![^`\n]*`)|~{3,})/;
const INSIGHT_OPEN_PATTERN = /^( {0,3})★ Insight[ \t]+─{3,}/;
// Raw HTML that closes or scopes a paragraph in wordsHast can stay open past the next blank line.
const UNCLOSED_HTML_PATTERN =
  /<(?:address|applet|article|aside|blockquote|button|caption|center|d[dlt]|details|dialog|dir|div|fieldset|fig(?:caption|ure)|footer|form|h[1-6]|header|hgroup|hr|li|listing|main|marquee|menu|nav|object|ol|p|plaintext|pre|search|section|summary|t[dh]|table|template|ul|xmp)(?![\w:-])/i;
const BLANK_LINE_PATTERN = /^[ \t]*$/;
// After a blank line these still continue the previous block: a list item or indented content.
const CONTINUATION_PATTERN = /^(?:[ \t]|(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$))/;

const ATX_HEADING_PATTERN =
  /^(?:[ \t]*(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t])))*[ \t]*#{1,6}(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;

const SETEXT_UNDERLINE_PATTERN =
  /^(?:[ \t]*(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t])))*[ \t]*(?:=+|-+)[ \t]*$/;

// An odd run of backslashes escapes one backtick of an opening run; a closing run is never escaped.
function stripCodeSpans(line: string): string {
  const runEndByLength = new Map<number, number>();
  const spanEndByOpen = new Map<number, number>();
  for (const { 0: ticks, index } of Array.from(line.matchAll(/`+/g)).reverse()) {
    let slashes = 0;
    while (line[index - slashes - 1] === "\\") slashes++;
    const open = index + (slashes % 2);
    const spanEnd = runEndByLength.get(index + ticks.length - open);
    if (spanEnd !== undefined) spanEndByOpen.set(open, spanEnd);
    runEndByLength.set(ticks.length, index + ticks.length);
  }
  let kept = "";
  let from = 0;
  for (const [open, spanEnd] of Array.from(spanEndByOpen).reverse()) {
    if (open < from) continue;
    kept += line.slice(from, open);
    from = spanEnd;
  }
  return kept + line.slice(from);
}

/**
 * Cuts Markdown at blank lines that close every open block, so each piece renders exactly as it
 * would inside the whole text. Returns null when the text uses syntax that spans blocks, such as
 * headings with the same slug, whose ids are numbered across the whole text.
 */
export function splitMarkdownBlocks(text: string): string[] | null {
  if (
    text.startsWith("\ufeff") ||
    text.includes("\r") ||
    DOCUMENT_WIDE_SYNTAX.test(text) ||
    REFERENCE_DEFINITION_PATTERN.test(text) ||
    /^ {0,3}`?★ Insight[ \t]+─{3,}/m.test(text)
  )
    return null;
  const blocks: string[] = [];
  let blockStart = 0;
  let lineStart = 0;
  let fence: string | null = null;
  let fenceIndent = 0;
  let insightIndent: string | null = null;
  let afterBlankLine = false;
  const headingKeys = new Set<string>();
  const needsWholeHeading = (headingText: string | undefined) => {
    if (headingText === undefined) return false;
    if (/[`*_~[\]<&\\!$]|:(?!\s|$)/.test(headingText)) return true;
    const key = githubHeadingSlug(headingText);
    if (!key) return false;
    if (headingKeys.has(key)) return true;
    headingKeys.add(key);
    return false;
  };
  const headingNeedsWholeDocument = (line: string, mayUnderline = true) =>
    (mayUnderline && SETEXT_UNDERLINE_PATTERN.test(line)) ||
    needsWholeHeading(ATX_HEADING_PATTERN.exec(line)?.[1]);

  let afterContentLine = false;
  // A code span can wrap lines, so raw HTML a line's spans seem to hide is rechecked per paragraph.
  let paragraphStart = 0;
  let paragraphHasHtml = false;
  for (const line of text.split("\n")) {
    const fenceMatch = FENCE_PATTERN.exec(line);
    const marker = fenceMatch?.[1];
    const opener =
      marker?.[0] === "`" && line.slice(fenceMatch![0].length).includes("`") ? undefined : marker;
    const mayUnderline = afterContentLine;
    afterContentLine = false;
    if (fence !== null) {
      // A line left of an indented fence may end the list item holding it, which isn't tracked.
      if (/\S/.test(line.slice(0, fenceIndent))) {
        const rest = text.slice(lineStart).split("\n");
        for (const restLine of rest) {
          if (headingNeedsWholeDocument(restLine)) return null;
        }
        break;
      }
      if (
        opener &&
        opener[0] === fence[0] &&
        opener.length >= fence.length &&
        BLANK_LINE_PATTERN.test(line.slice(line.indexOf(opener) + opener.length))
      ) {
        fence = null;
      }
    } else if (BLANK_LINE_PATTERN.test(line)) {
      afterBlankLine = true;
    } else {
      if (headingNeedsWholeDocument(line, mayUnderline)) return null;
      if (UNCLOSED_HTML_PATTERN.test(line)) {
        if (UNCLOSED_HTML_PATTERN.test(stripCodeSpans(line))) return null;
        paragraphHasHtml = true;
      }
      afterContentLine = opener === undefined;
      if (
        afterBlankLine &&
        lineStart > blockStart &&
        !CONTINUATION_PATTERN.test(line) &&
        !line.startsWith("\ufeff")
      ) {
        blocks.push(text.slice(blockStart, lineStart));
        blockStart = lineStart;
      }
      afterBlankLine = false;
      const insightOpener = INSIGHT_OPEN_PATTERN.exec(line)?.[1];
      if (insightIndent === null) insightIndent = insightOpener ?? null;
      // The renderer skips an opener that isn't a quote's first line and may open this one instead.
      else if (insightOpener !== undefined && insightOpener !== insightIndent) return null;
      fence = opener ?? null;
      if (opener) fenceIndent = line.indexOf(opener);
    }
    if (!afterContentLine) {
      if (
        paragraphHasHtml &&
        UNCLOSED_HTML_PATTERN.test(stripCodeSpans(text.slice(paragraphStart, lineStart)))
      )
        return null;
      paragraphHasHtml = false;
      paragraphStart = lineStart + line.length + 1;
    }
    lineStart += line.length + 1;
  }
  blocks.push(text.slice(blockStart));
  return blocks;
}
