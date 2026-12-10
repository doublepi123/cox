import {
  formatFilePathPosition,
  parseFileUrlHref,
  resolvePathLinkTarget,
  splitFilePathPosition,
} from "@t3tools/shared/fileLinks";
import { safeDecodeURIComponent, scriptPunctuationAfterAscii } from "@t3tools/shared/markdownLinks";
import { stripSlashPrefixedWindowsDrive } from "@t3tools/shared/path";
import { isMacPlatform } from "./lib/utils";

export type TerminalLinkKind = "url" | "path";

export interface TerminalLinkMatch {
  kind: TerminalLinkKind;
  text: string;
  start: number;
  end: number;
  /**
   * `text` cut after its `:line:col`. Only the filesystem can tell grep's `./a.js:1:function`
   * from a name with colons in it, so this stands in when `text` as a whole is not a file.
   */
  fallback?: { text: string; end: number };
}

export interface TerminalBufferLineLike {
  readonly isWrapped?: boolean;
  translateToString(trimRight?: boolean): string;
}

export interface WrappedTerminalLinkLineSegment {
  bufferLineNumber: number;
  text: string;
  startIndex: number;
  endIndex: number;
}

export interface WrappedTerminalLinkLine {
  text: string;
  segments: ReadonlyArray<WrappedTerminalLinkLineSegment>;
}

// Curly quotes and guillemets wrap a link in prose like straight quotes do.
const URL_PATTERN = /https?:\/\/[^\s"'`<>“”‘’«»„‟‹›]+/giu;
// The default PowerShell prompt delimits its unquoted path with `PS ` and `>`.
const POWERSHELL_PROMPT_PATH_PATTERN = /^PS ((?:[A-Za-z]:[\\/]|\\\\|\/)[^>\r\n]*)>/u;
// Bare paths start only at a segment boundary: hover detection runs this on
// every frame, so separator-free output must not be rescanned at every suffix.
const FILE_PATH_PATTERN =
  /(?:~[\\/]|\.{1,2}[\\/]|\/|[A-Za-z]:[\\/]|\\\\)[^\s"'`<>“”‘’«»„‟‹›]+|(?<![\p{L}\p{M}\p{N}._-])[\p{L}\p{M}\p{N}._-]+(?:[\\/](?:[\p{L}\p{M}\p{N}._$+@-]|\[{1,2}[\p{L}\p{M}\p{N}._-]+\]{1,2}|\([\p{L}\p{M}\p{N}._-]+\)(?=[\\/]))+)+(?:\(\d+,\d+\)(?=:\s+(?:error|warning) CS\d+:)|(?::\d+){0,2})/gu;
const BASH_SCRIPT_DIAGNOSTIC_PATTERN =
  /^[\p{L}\p{M}\p{N}._$+@-]+\.\p{L}[\p{L}\p{M}\p{N}_-]*(?=: line \d+:)/gu;
const QUOTED_PATH_CONTENT_PATTERN =
  /^(?:(?:~[\\/]|\.{1,2}[\\/]|\/|[A-Za-z]:[\\/]|\\\\|[\p{L}\p{M}\p{N}._ -]+[\\/])[^\r\n]*|[\p{L}\p{M}\p{N}._ -]+\.[\p{L}\p{M}\p{N}_-]+(?::\d+){0,2})$/u;
const POSITION_AFTER_QUOTE_PATTERN = /(?::\d+){0,2}/uy;
const LATIN_WORD_CHARACTER_PATTERN = /^[\p{Script=Latin}\p{N}]$/u;
const STRING_PREFIX_PATTERN = /(?<![\p{L}\p{N}_])[bfru]{1,2}$/iu;
const POSITION_BEFORE_TEXT_PATTERN = /^.+?(?::\d+){1,2}(?=:)/u;
const POSITIONS_ONLY_PATTERN = /^(?::\d+)+$/u;
const PARENTHESIZED_POSITION_PATTERN = /(?<![\\/])\((\d+)(?:,(\d+))?\)$/u;
const BRACKETED_POSITION_PATTERN = /(?<![\\/]):\[(\d+)(?:,(\d+))?\]$/u;
const LINE_WORD_PATTERN = /(?<![\\/]):line$/u;
const NUMBER_AFTER_LINE_WORD_PATTERN = /^ (\d+)\b/u;
const LINE_AFTER_QUOTE_PATTERN = /^(?:", line |' line: )(\d+)\b/u;
const LINE_AFTER_PATH_PATTERN = /^(?::| on)? line (\d+)\b/u;
const POSITION_BEFORE_FUNCTION_PATTERN = /^.+[^\\/]\(\d+\)(?=[\p{L}\p{M}\p{N}_]+\(\)-?$)/u;
const TRAILING_PUNCTUATION_PATTERN = /[.,;!?…]+$/;
const TRAILING_PUNCTUATION_WITH_COLON_PATTERN = /(?<![.,;:!?…])[.,;:!?…]+$/;
// A question mark is legal in filenames; only exclude query-bearing request targets.
const REQUEST_ROUTE_PATTERN =
  /(?:^|[\s"'`])(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|CONNECT|TRACE|proxying)\s+["'`]?(?:\/|[A-Za-z0-9_-]+\/)[^\s?]*\?\S*/g;

const SCHEME_URL_PATTERN =
  /(?<![A-Za-z\d+.-])[+-]?[A-Za-z][A-Za-z\d+.-]+:\/\/[^\s"'`<>“”‘’«»„‟‹›]+/gu;

const SCP_REMOTE_PATTERN = /(?<![\w.@-])[\w.-]+@[\w.-]+:[^\s"'`<>“”‘’«»„‟‹›]+/gu;

function trimClosingDelimiters(rawValue: string, punctuation: RegExp, emphasis: string): string {
  const stop = scriptPunctuationAfterAscii(rawValue);
  const value = stop > 0 ? rawValue.slice(0, stop) : rawValue;
  const unpunctuated = value.replace(punctuation, "");
  const closesEmphasis = emphasis.length > 0 && unpunctuated.endsWith(emphasis);
  const output = closesEmphasis
    ? unpunctuated.slice(0, -emphasis.length).replace(punctuation, "")
    : unpunctuated;
  if (output.length === 0) return output;
  const excess = new Map<string, number>(
    (
      [
        ["(", ")"],
        ["[", "]"],
        ["{", "}"],
      ] as const
    ).map(([open, close]) => [close, output.split(close).length - output.split(open).length]),
  );
  let end = output.length;
  for (let close = output.charAt(end - 1); (excess.get(close) ?? 0) > 0;) {
    excess.set(close, (excess.get(close) ?? 0) - 1);
    end -= 1;
    close = output.charAt(end - 1);
  }
  const peeled = output.slice(0, end).replace(punctuation, "");
  return !closesEmphasis && end < output.length && emphasis.length > 0 && peeled.endsWith(emphasis)
    ? trimClosingDelimiters(peeled.slice(0, -emphasis.length), punctuation, "")
    : peeled;
}

function openingEmphasisBefore(line: string, start: number): string {
  const text = line.slice(0, start).replace(/`[^`]*`/gu, (span) => " ".repeat(span.length));
  if (text.includes("`") && line.indexOf("`", start) !== -1) return "";
  const open: string[] = [];
  for (const run of text.matchAll(/\*+/gu)) {
    const before = text.charAt(run.index - 1);
    const after = text.charAt(run.index + run[0].length);
    if (/^[\s([{]?$/u.test(before)) {
      if (after !== "" && !/\s/u.test(after)) open.push(run[0]);
    } else if (open.at(-1) === run[0]) open.pop();
  }
  return open.at(-1) ?? "";
}

function toPosition(_: string, row: string, column?: string): string {
  return column === undefined ? `:${row}` : `:${row}:${column}`;
}

function overlaps(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  return a.start < b.end && b.start < a.end;
}

function isBlank(character: string): boolean {
  return character.trim() === "";
}

type LinkCandidate = Pick<RegExpExecArray, 0 | "index" | "groups">;

// Pairs quotes the way a reader does, so the quote that closes `"done"` cannot open a path. A
// quote with a space only after it closes, one with a space only before it opens, and an
// apostrophe inside a word opens nothing. `\"` pairs with `\"`, as inside a JSON string, and
// also closes a plain quote: the last separator of `"C:\My Folder\"`.
function* quotedPathCandidates(line: string): Generator<LinkCandidate> {
  const openers = new Map<string, { index: number; escaped: boolean }>();
  for (const { 0: quote, index } of line.matchAll(/["'`]/gu)) {
    let runStart = index;
    while (line.charAt(runStart - 1) === "\\") runStart -= 1;
    const escaped = (index - runStart) % 2 === 1;
    const before = line.charAt((escaped ? runStart : index) - 1);
    const after = line.charAt(index + 1);
    const opener = openers.get(quote);
    openers.delete(quote);

    if (opener && (escaped || !opener.escaped) && (!isBlank(before) || isBlank(after))) {
      const path = line.slice(opener.index + 1, escaped && opener.escaped ? index - 1 : index);
      if (!QUOTED_PATH_CONTENT_PATTERN.test(path)) continue;
      POSITION_AFTER_QUOTE_PATTERN.lastIndex = index + 1;
      const position = opener.escaped ? "" : (POSITION_AFTER_QUOTE_PATTERN.exec(line)?.[0] ?? "");
      yield { 0: quote + path + quote + position, index: opener.index, groups: { path, position } };
      continue;
    }

    const isApostrophe =
      quote === "'" &&
      LATIN_WORD_CHARACTER_PATTERN.test(before) &&
      LATIN_WORD_CHARACTER_PATTERN.test(after) &&
      !STRING_PREFIX_PATTERN.test(line.slice(Math.max(0, runStart - 3), runStart));
    if (!isApostrophe && (!isBlank(after) || isBlank(before)))
      openers.set(quote, { index, escaped });
  }
}

// Blanks the `](` that ends a Markdown label so a URL in the label stops there. Same length, so
// match offsets still index `line`; a `[` inside a URL (`?q[0]=1`) does not open a label.
function separateMarkdownLinkDestinations(line: string): string {
  if (!line.includes("](")) return line;
  const labelOpeners: boolean[] = [];
  let inUrl = false;
  return line.replace(
    /\\[\\[\]]|\[|\]\(?|(?:https?|file):\/\/|[\s"'`<>“”‘’«»„‟‹›]+/giu,
    (token) => {
      if (token === "[") {
        labelOpeners.push(!inUrl);
      } else if (token.startsWith("]")) {
        if (labelOpeners.pop() && token === "](") {
          inUrl = false;
          return "  ";
        }
      } else if (!token.startsWith("\\")) {
        inUrl = token.includes("://");
      }
      return token;
    },
  );
}

function collectMatches(
  line: string,
  kind: TerminalLinkKind,
  candidates: Iterable<LinkCandidate>,
  existing: TerminalLinkMatch[],
): TerminalLinkMatch[] {
  const matches: TerminalLinkMatch[] = [];

  for (const rawMatch of candidates) {
    const quotedPath = rawMatch.groups?.path;
    const raw =
      quotedPath === undefined ? rawMatch[0] : quotedPath + (rawMatch.groups?.position ?? "");
    const start = rawMatch.index + (quotedPath === undefined ? 0 : 1);
    if (start < 0 || raw.length === 0) continue;

    let emphasisStart = start;
    while (line.charAt(emphasisStart - 1) === "*") emphasisStart -= 1;
    const emphasis = line.slice(emphasisStart, start);
    const trimmed =
      quotedPath === undefined
        ? trimClosingDelimiters(
            raw,
            kind === "path" || /^\s+\S/.test(line.slice(start + raw.length))
              ? TRAILING_PUNCTUATION_WITH_COLON_PATTERN
              : TRAILING_PUNCTUATION_PATTERN,
            emphasis || (raw.includes("*") ? openingEmphasisBefore(line, start) : ""),
          )
        : raw;
    if (trimmed.length === 0) continue;
    if (kind === "path" && isTerminalUrl(trimmed)) continue;

    const cut =
      kind === "path" && quotedPath === undefined
        ? POSITION_BEFORE_TEXT_PATTERN.exec(trimmed)?.[0]
        : undefined;
    const fallback =
      cut !== undefined && !POSITIONS_ONLY_PATTERN.test(trimmed.slice(cut.length))
        ? cut
        : undefined;
    const located =
      kind === "path" && quotedPath === undefined
        ? trimmed
            .replace(PARENTHESIZED_POSITION_PATTERN, toPosition)
            .replace(BRACKETED_POSITION_PATTERN, toPosition)
            .replace(LINE_WORD_PATTERN, (word) => {
              const row = NUMBER_AFTER_LINE_WORD_PATTERN.exec(line.slice(start + trimmed.length));
              return row ? `:${row[1]}` : word;
            })
        : trimmed;
    const frame =
      kind === "path" && quotedPath === undefined
        ? POSITION_BEFORE_FUNCTION_PATTERN.exec(trimmed)?.[0]
        : undefined;
    const diagnosticRow =
      kind === "path" && located === trimmed && splitFilePathPosition(trimmed).line === undefined
        ? (quotedPath === undefined ? LINE_AFTER_PATH_PATTERN : LINE_AFTER_QUOTE_PATTERN).exec(
            line.slice(start + trimmed.length),
          )?.[1]
        : undefined;
    const candidate: TerminalLinkMatch = {
      kind,
      text: diagnosticRow === undefined ? trimmed : `${trimmed}:${diagnosticRow}`,
      start,
      // A position outside quotes spans the closing quote in the terminal buffer.
      end: start + trimmed.length + (rawMatch.groups?.position ? 1 : 0),
      ...(fallback !== undefined
        ? { fallback: { text: fallback, end: start + fallback.length } }
        : located !== trimmed
          ? { fallback: { text: located, end: start + trimmed.length } }
          : frame !== undefined
            ? {
                fallback: {
                  text: frame.replace(PARENTHESIZED_POSITION_PATTERN, toPosition),
                  end: start + frame.length,
                },
              }
            : {}),
    };

    const collides = [...existing, ...matches].some((other) => overlaps(candidate, other));
    if (collides) continue;

    matches.push(candidate);
  }

  return matches;
}

// A folder whose name has a space would end at it, so an unquoted path under the terminal's own
// folder is read from that folder on. Each match starts where a bare path could and runs to the
// next space, as other paths do.
function* spacedFolderCandidates(line: string, folder: string): Generator<LinkCandidate> {
  // Windows tools may print the folder with either separator, as in `C:/My App` for `C:\My App`.
  const separatorsAsEither = folder
    .replace(/[\\/]+$/u, "")
    .split(/[\\/]/u)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
    .join("[\\\\/]");
  for (const { 0: root, index } of line.matchAll(new RegExp(separatorsAsEither, "gu"))) {
    if (/[^\s"'`<>(=:[{*]/u.test(line.charAt(index - 1))) continue;
    const rest = /^(?:[\\/][^\s"'`<>]*)?/u.exec(line.slice(index + root.length))?.[0] ?? "";
    const after = line.slice(index + root.length + rest.length);
    // `/my app2` and `/my app.bak` are other folders; `/my app.` ends a sentence.
    if (rest === "" && !/^(?:$|[\s"'`<>)\]}*]|[:,.;](?:$|\s))/u.test(after)) continue;
    yield { 0: root + rest, index };
  }
}

export function extractTerminalLinks(line: string, folder?: string): TerminalLinkMatch[] {
  const promptPath = POWERSHELL_PROMPT_PATH_PATTERN.exec(line)?.[1];
  const promptMatches: TerminalLinkMatch[] = promptPath
    ? [{ kind: "path", text: promptPath, start: 3, end: 3 + promptPath.length }]
    : [];
  const separatedLine = separateMarkdownLinkDestinations(line);
  const schemes = [...separatedLine.matchAll(SCHEME_URL_PATTERN)];
  const requestRoutes = Array.from(line.matchAll(REQUEST_ROUTE_PATTERN), (match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
  const nonPathRanges = Array.from(
    [...line.matchAll(REQUEST_ROUTE_PATTERN), ...schemes],
    (match) => ({ start: match.index, end: match.index + match[0].length }),
  );
  const remoteTails = Array.from(line.matchAll(SCP_REMOTE_PATTERN), (match) => ({
    start: match.index + match[0].indexOf(":") + 1,
    end: match.index + match[0].length,
  }));
  const fileMatches = schemes.flatMap(({ 0: raw, index: start }): TerminalLinkMatch[] => {
    if (!/^file:\/\/(?:localhost)?\/(?![\\/])/iu.test(raw)) return [];
    const emphasis = raw.includes("*")
      ? (/(?<!\*)\*+$/u.exec(line.slice(0, start))?.[0] ?? openingEmphasisBefore(line, start))
      : "";
    const text = trimClosingDelimiters(raw, TRAILING_PUNCTUATION_WITH_COLON_PATTERN, emphasis);
    const uri = new URL(text);
    const position = /:(\d+)(?::(\d+))?$/u.exec(uri.pathname + uri.search + uri.hash);
    const filename = uri.pathname.slice(0, position?.index).replace(/^\/([a-z])%3a\//iu, "/$1:/");
    if (filename === "/" || /%00|^\/(?:\/|%2f|%5c)/iu.test(filename)) return [];
    const hash = position ? `#L${position[1]}${position[2] ? `C${position[2]}` : ""}` : uri.hash;
    return [{ kind: "path", text: `file://${filename}${hash}`, start, end: start + text.length }];
  });
  const urlMatches = collectMatches(
    line,
    "url",
    separatedLine.matchAll(URL_PATTERN),
    promptMatches,
  );
  const quotedMatches = collectMatches(line, "path", quotedPathCandidates(line), [
    ...promptMatches,
    ...urlMatches,
  ]);
  const folderMatches =
    folder !== undefined && /\s/u.test(folder)
      ? collectMatches(line, "path", spacedFolderCandidates(line, folder), [
          ...promptMatches,
          ...urlMatches,
          ...quotedMatches,
        ])
      : [];
  const pathMatches = collectMatches(line, "path", separatedLine.matchAll(FILE_PATH_PATTERN), [
    ...promptMatches,
    ...urlMatches,
    ...quotedMatches,
    ...folderMatches,
  ]);
  const scriptMatches = collectMatches(
    line,
    "path",
    line.matchAll(BASH_SCRIPT_DIAGNOSTIC_PATTERN),
    [...promptMatches, ...urlMatches, ...quotedMatches, ...pathMatches],
  );
  return [
    ...promptMatches,
    ...urlMatches,
    ...quotedMatches,
    ...folderMatches,
    ...pathMatches,
    ...scriptMatches,
  ]
    .filter(
      (match) =>
        (match.kind === "url" && !fileMatches.some((file) => overlaps(match, file))) ||
        (!nonPathRanges.some((range) => overlaps(match, range)) &&
          !remoteTails.some((tail) => match.start >= tail.start && match.end <= tail.end)),
    )
    .concat(fileMatches)
    .toSorted((a, b) => a.start - b.start);
}

export function isTerminalUrl(value: string): boolean {
  return /^https?:\/\//iu.test(value);
}

/** Explicit OSC 8 targets may be `file://` URIs; everything else is a path relative to `cwd`. */
export function resolveTerminalLinkTarget(text: string, cwd: string): string {
  const fileUrl = /^file:\/\//iu.test(text) ? parseFileUrlHref(text) : null;
  if (!fileUrl) return resolvePathLinkTarget(text, cwd);
  const uri = new URL(text);
  if (/^#L\d/u.test(uri.hash)) return uri.href;
  return formatFilePathPosition(
    splitFilePathPosition(
      stripSlashPrefixedWindowsDrive(safeDecodeURIComponent(fileUrl.path)),
      fileUrl.hash,
    ),
  );
}

export function collectWrappedTerminalLinkLine(
  bufferLineNumber: number,
  getLine: (bufferLineIndex: number) => TerminalBufferLineLike | null | undefined,
): WrappedTerminalLinkLine | null {
  const anchorLine = getLine(bufferLineNumber - 1);
  if (!anchorLine) return null;

  let startBufferLineNumber = bufferLineNumber;
  let startLine = anchorLine;

  while (startBufferLineNumber > 1 && startLine.isWrapped) {
    const previousLine = getLine(startBufferLineNumber - 2);
    if (!previousLine) return null;
    startBufferLineNumber -= 1;
    startLine = previousLine;
  }

  const segments: WrappedTerminalLinkLineSegment[] = [];
  let nextStartIndex = 0;
  let currentBufferLineNumber = startBufferLineNumber;

  while (true) {
    const currentLine = getLine(currentBufferLineNumber - 1);
    if (!currentLine) break;

    const nextLine = getLine(currentBufferLineNumber);
    const hasWrappedContinuation = nextLine?.isWrapped === true;
    const text = currentLine.translateToString(!hasWrappedContinuation);

    segments.push({
      bufferLineNumber: currentBufferLineNumber,
      text,
      startIndex: nextStartIndex,
      endIndex: nextStartIndex + text.length,
    });
    nextStartIndex += text.length;

    if (!hasWrappedContinuation) break;
    currentBufferLineNumber += 1;
  }

  return {
    text: segments.map((segment) => segment.text).join(""),
    segments,
  };
}

export function isTerminalLinkActivation(
  event: Pick<MouseEvent, "metaKey" | "ctrlKey">,
  platform = typeof navigator === "undefined" ? "" : navigator.platform,
): boolean {
  if (platform.length === 0) return false;
  return isMacPlatform(platform)
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
}
