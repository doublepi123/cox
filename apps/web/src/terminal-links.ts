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

const URL_PATTERN = /https?:\/\/[^\s"'`<>]+/giu;
// The default PowerShell prompt delimits its unquoted path with `PS ` and `>`.
const POWERSHELL_PROMPT_PATH_PATTERN = /^PS ((?:[A-Za-z]:[\\/]|\\\\|\/)[^>\r\n]*)>/u;
// Bare paths start only at a segment boundary: hover detection runs this on
// every frame, so separator-free output must not be rescanned at every suffix.
const FILE_PATH_PATTERN =
  /(?:~[\\/]|\.{1,2}[\\/]|\/|[A-Za-z]:[\\/]|\\\\)[^\s"'`<>]+|(?<![\p{L}\p{M}\p{N}._-])[\p{L}\p{M}\p{N}._-]+(?:[\\/](?:[\p{L}\p{M}\p{N}._$+@-]|\[{1,2}[\p{L}\p{M}\p{N}._-]+\]{1,2}|\([\p{L}\p{M}\p{N}._-]+\)(?=[\\/]))+)+(?:\(\d+,\d+\)(?=:\s+(?:error|warning) CS\d+:)|(?::\d+){0,2})/gu;
const BASH_SCRIPT_DIAGNOSTIC_PATTERN =
  /^[\p{L}\p{M}\p{N}._$+@-]+\.\p{L}[\p{L}\p{M}\p{N}_-]*(?=: line \d+:)/gu;
const QUOTED_FILE_PATH_PATTERN =
  /(["'`])(?<path>(?:~[\\/]|\.{1,2}[\\/]|\/|[A-Za-z]:[\\/]|\\\\|[\p{L}\p{M}\p{N}._ -]+[\\/])[^\r\n]*?|[\p{L}\p{M}\p{N}._ -]+\.[\p{L}\p{M}\p{N}_-]+(?::\d+){0,2})\1(?<position>(?::\d+){0,2})/gu;
const POSITION_BEFORE_TEXT_PATTERN = /^.+?(?::\d+){1,2}(?=:)/u;
const POSITIONS_ONLY_PATTERN = /^(?::\d+)+$/u;
const PARENTHESIZED_POSITION_PATTERN = /(?<![\\/])\((\d+)(?:,(\d+))?\)$/u;
const BRACKETED_POSITION_PATTERN = /(?<![\\/]):\[(\d+)(?:,(\d+))?\]$/u;
const LINE_WORD_PATTERN = /(?<![\\/]):line$/u;
const NUMBER_AFTER_LINE_WORD_PATTERN = /^ (\d+)\b/u;
const LINE_AFTER_QUOTE_PATTERN = /^(?:", line |' line: )(\d+)\b/u;
const LINE_AFTER_PATH_PATTERN = /^(?::| on)? line (\d+)\b/u;
const POSITION_BEFORE_FUNCTION_PATTERN = /^.+[^\\/]\(\d+\)(?=[\p{L}\p{M}\p{N}_]+\(\)-?$)/u;
const TRAILING_PUNCTUATION_PATTERN = /[.,;!?]+$/;
// Paths also drop a trailing colon: compilers end `file:line:col:` with one.
const TRAILING_PATH_PUNCTUATION_PATTERN = /[.,;:!?]+$/;
// A question mark is legal in filenames; only exclude query-bearing request targets.
const REQUEST_ROUTE_PATTERN =
  /(?:^|[\s"'`])(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|CONNECT|TRACE|proxying)\s+["'`]?(?:\/|[A-Za-z0-9_-]+\/)[^\s?]*\?\S*/g;

const SCP_REMOTE_PATTERN = /(?<![\w.@-])[\w.-]+@[\w.-]+:[^\s"'`<>]+/gu;

function trimClosingDelimiters(rawValue: string, kind: TerminalLinkKind, emphasis: string): string {
  const stop = scriptPunctuationAfterAscii(rawValue);
  const value = stop > 0 ? rawValue.slice(0, stop) : rawValue;
  const trailingPunctuation =
    kind === "path" ? TRAILING_PATH_PUNCTUATION_PATTERN : TRAILING_PUNCTUATION_PATTERN;
  const unpunctuated = value.replace(trailingPunctuation, "");
  const closesEmphasis = emphasis.length > 0 && unpunctuated.endsWith(emphasis);
  const output = closesEmphasis
    ? unpunctuated.slice(0, -emphasis.length).replace(trailingPunctuation, "")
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
  const peeled = output.slice(0, end).replace(trailingPunctuation, "");
  return !closesEmphasis && end < output.length && emphasis.length > 0 && peeled.endsWith(emphasis)
    ? trimClosingDelimiters(peeled.slice(0, -emphasis.length), kind, "")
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

function collectMatches(
  line: string,
  kind: TerminalLinkKind,
  pattern: RegExp,
  existing: TerminalLinkMatch[],
): TerminalLinkMatch[] {
  const matches: TerminalLinkMatch[] = [];
  pattern.lastIndex = 0;

  for (const rawMatch of line.matchAll(pattern)) {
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
            kind,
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

export function extractTerminalLinks(line: string): TerminalLinkMatch[] {
  const promptPath = POWERSHELL_PROMPT_PATH_PATTERN.exec(line)?.[1];
  const promptMatches: TerminalLinkMatch[] = promptPath
    ? [{ kind: "path", text: promptPath, start: 3, end: 3 + promptPath.length }]
    : [];
  const requestRoutes = Array.from(line.matchAll(REQUEST_ROUTE_PATTERN), (match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
  const remoteTails = Array.from(line.matchAll(SCP_REMOTE_PATTERN), (match) => ({
    start: match.index + match[0].indexOf(":") + 1,
    end: match.index + match[0].length,
  }));
  const urlMatches = collectMatches(line, "url", URL_PATTERN, promptMatches);
  const quotedMatches = collectMatches(line, "path", QUOTED_FILE_PATH_PATTERN, [
    ...promptMatches,
    ...urlMatches,
  ]);
  const pathMatches = collectMatches(line, "path", FILE_PATH_PATTERN, [
    ...promptMatches,
    ...urlMatches,
    ...quotedMatches,
  ]);
  const scriptMatches = collectMatches(line, "path", BASH_SCRIPT_DIAGNOSTIC_PATTERN, [
    ...promptMatches,
    ...urlMatches,
    ...quotedMatches,
    ...pathMatches,
  ]);
  return [...promptMatches, ...urlMatches, ...quotedMatches, ...pathMatches, ...scriptMatches]
    .filter(
      (match) =>
        match.kind === "url" ||
        (!requestRoutes.some((route) => overlaps(match, route)) &&
          !remoteTails.some((tail) => match.start >= tail.start && match.end <= tail.end)),
    )
    .toSorted((a, b) => a.start - b.start);
}

export function isTerminalUrl(value: string): boolean {
  return /^https?:\/\//iu.test(value);
}

/** Explicit OSC 8 targets may be `file://` URIs; everything else is a path relative to `cwd`. */
export function resolveTerminalLinkTarget(text: string, cwd: string): string {
  const fileUrl = /^file:\/\//iu.test(text) ? parseFileUrlHref(text) : null;
  if (!fileUrl) return resolvePathLinkTarget(text, cwd);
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
