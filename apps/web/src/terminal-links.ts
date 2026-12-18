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
  /** A shorter file path when the full match may include prose or diagnostic text. */
  fallback?: { text: string; end: number };
  inner?: TerminalLinkMatch[];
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

const APOSTROPHE = /(?<=[\p{L}\p{N}])’(?=[\p{L}\p{N}])/u.source;
const LINK_CHAR = /(?:[^\s"'`<>“”‘’«»„‟‹›]|(?<=[\p{L}\p{N}])’(?=[\p{L}\p{N}]))/u.source;
const URL_PATTERN = new RegExp(String.raw`https?://${LINK_CHAR}+`, "giu");
const POWERSHELL_PROMPT_PATH_PATTERN = /^PS ((?:[A-Za-z]:[\\/]|\\\\|\/)[^>\r\n]*)>/u;
const NODE_LOCATION = String.raw`(?:\/(?!\/)|[A-Za-z]:[\\/]|file:\/\/\/(?:[A-Za-z]:)?)[^:]+:\d+:\d+`;
const NODE_FRAME_PATTERN = new RegExp(
  String.raw`^\s*at (?:[^(]+ \((${NODE_LOCATION})\)|(?:async )?(${NODE_LOCATION}))$`,
  "du",
);
const GO_FRAME_PATTERN = /^\s+((?:\/(?!\/)|[A-Za-z]:\/)[^:]+\.go:\d+)(?: \+0x[0-9a-f]+)?$/du;
const JOINER = /(?<=[\p{L}\p{M}])[\u200C\u200D](?=[\p{L}\p{M}])/u.source;
const BARE_CHAR = String.raw`(?:[\p{L}\p{M}\p{N}._$+@-]|${APOSTROPHE}|${JOINER})`;
const MAKE_FILE = String.raw`(?:GNUmakefile|[Mm]akefile|${BARE_CHAR}+\.mk):\d+`;
const MAKE_LOCATION = String.raw`(?:^${MAKE_FILE}(?=: \*{3} )|(?<=^g?make: (?:\*{3} )?\[)${MAKE_FILE}(?=: ))`;
const PERL_LOCATION = String.raw`(?<=\bat )${BARE_CHAR}+\.(?:p[lm]|t)(?= line \d+[.,])`;
const SED_LOCATION = String.raw`(?<=^sed: file )${BARE_CHAR}+\.\p{L}[\p{L}\p{M}\p{N}_-]*(?= line \d+:)`;
const AWK_LOCATION = String.raw`(?<=^[gm]?awk: )${BARE_CHAR}+\.\p{L}[\p{L}\p{M}\p{N}_-]*(?::\d+(?=: )|(?=: line \d+:))`;
const PRETTIER_FILE = String.raw`(?<=^\[error\] )${BARE_CHAR}+\.\p{L}[\p{L}\p{M}\p{N}_-]*(?=: SyntaxError: )`;
const GLIBC_ASSERT_LOCATION = String.raw`(?<=^[^\s:]+: )${BARE_CHAR}+\.\p{L}[\p{L}\p{M}\p{N}_-]*:\d+(?=: (?:[^\x60]+: )?Assertion \x60.+' failed\.$)`;
const INCLUDE_LOCATION_PATTERN = new RegExp(
  String.raw`(?<=^(?:In file included | {17})from )${BARE_CHAR}+\.\p{L}[\p{L}\p{M}\p{N}_-]*:\d+(?=[:,]$)`,
  "u",
);
const GDB_FRAME_LOCATION_PATTERN = new RegExp(
  String.raw`(?<=\) at )${BARE_CHAR}+\.\p{L}[\p{L}\p{M}\p{N}_-]*:\d+$`,
  "u",
);
const PSQL_LOCATION_PATTERN = new RegExp(
  String.raw`(?<=^psql:)${BARE_CHAR}+\.\p{L}[\p{L}\p{M}\p{N}_-]*:\d+(?=: )`,
  "u",
);
const XMLLINT_LOCATION_PATTERN = new RegExp(
  String.raw`^${BARE_CHAR}+\.\p{L}[\p{L}\p{M}\p{N}_-]*:\d+(?=: (?:element [^:]+: )?(?:parser|namespace|(?:Schemas )?validity) error : )`,
  "u",
);
const HADOLINT_LOCATION_PATTERN = new RegExp(
  String.raw`^(?!-:)${BARE_CHAR}+:\d+(?= (?:DL|SC)\d{4} )`,
  "u",
);
const CODESPELL_LOCATION_PATTERN = new RegExp(
  String.raw`^(?!-:)${BARE_CHAR}+:\d+(?=: [^\s:]+ ==> )`,
  "u",
);
const ROFF_LOCATION_PATTERN = new RegExp(
  String.raw`(?<=^(?:(?:troff|tbl): ?|mandoc: ))${BARE_CHAR}+:\d+(?::\d+)?(?=: )`,
  "u",
);
const CHKTEX_FILE_PATTERN = new RegExp(
  String.raw`(?<=^(?:Warning|Error|Message) \d+ in )${BARE_CHAR}+\.\p{L}[\p{L}\p{M}\p{N}_-]*(?= line \d+: )`,
  "u",
);
const CPPLINT_LOCATION_PATTERN = new RegExp(
  String.raw`^(?!-:)${BARE_CHAR}+:\d+(?=: .*  \[[a-z]+\/[\w+]+\] \[[1-5]\]$)`,
  "u",
);
const PYDOCSTYLE_LOCATION_PATTERN = new RegExp(
  String.raw`^${BARE_CHAR}+\.pyi?:\d+(?= (?:at module level|in (?:public|private) [a-z ]+ \x60[^\x60]+\x60(?: \(skipping [^)]+\))?):$)`,
  "u",
);
const DOCUTILS_LOCATION_PATTERN = new RegExp(
  String.raw`^(?!-:)${BARE_CHAR}+:\d+(?=: (?:\((?:DEBUG|INFO|WARNING|ERROR|SEVERE)\/[0-4]\)|D00[0-5]) )`,
  "u",
);
const CHECKBASHISMS_FILE_PATTERN = new RegExp(
  String.raw`(?<=^possible bashism in )${BARE_CHAR}+(?= line \d+ \()`,
  "u",
);
const FLAWFINDER_LOCATION_PATTERN = new RegExp(
  String.raw`^(?!-:)${BARE_CHAR}+:\d+(?=:  \[[0-5]\] \([a-z]+\) )`,
  "u",
);
const RUNTIME_ERROR_FILE = String.raw`(?<=[,:] file )${BARE_CHAR}+\.\p{L}[\p{L}\p{M}\p{N}_-]*`;
const MACOS_ASSERT_LOCATION = String.raw`${RUNTIME_ERROR_FILE}(?=, line \d+\.)`;
const SWIFT_ERROR_FILE_PATTERN = new RegExp(String.raw`${RUNTIME_ERROR_FILE}(?=, line \d+$)`, "u");
const PHP_ERROR_PATTERN = new RegExp(
  String.raw`^(?:PHP )?(?:Parse error|Fatal error|Warning|Notice|Deprecated): .* in (${BARE_CHAR}+\.\p{L}[\p{L}\p{M}\p{N}_-]*) on line \d+$`,
  "du",
);
const D_PASCAL_SEVERITY = String.raw`:? (?:Error|Warning|Deprecation|Fatal|Hint|Note): `;
const GO_CONFIG_LOCATION_PATTERN = /^go\.(?:mod|work):\d+(?=: )/u;
const TSC_SPACED_LOCATION_PATTERN =
  /^(?:[A-Za-z]:)?[^\s:"`<>]+ [^:"`<>]*\.\w+(?::\d+:\d+(?= - (?:error|warning) TS\d+:)|\(\d+,\d+\)(?=: (?:error|warning) TS\d+:))/u;
const TSC_SUMMARY_LOCATION_PATTERN =
  /(?<=^Found 1 error in |^Found \d+ errors in the same file, starting at: |^ *\d+  )(?:[A-Za-z]:)?[^\s:"`<>]+ [^:"`<>]*\.\w+:\d+$/u;
const ROUTE_GROUP = String.raw`\([\p{L}\p{M}\p{N}.,_-]+\)(?=[\\/])`;
const PATH_SEGMENTS = String.raw`(?:[\\/](?:\(\.{1,3}\))*(?:${BARE_CHAR}|\[{1,2}[\p{L}\p{M}\p{N}._-]+(?:=[\p{L}\p{N}_]+)?\]{1,2}|(?<!\$)\{-?\$[\p{L}\p{M}\p{N}_]*\}|${ROUTE_GROUP})+)+`;
const PATH_LOCATION = String.raw`(?:(?::\d+){1,2}|\(\d+(?:, ?\d+)?\)(?=:\s+(?:(?:fatal )?error|warning) (?:TS|CS|FS|BC|CA|IDE|SA|C)\d+:|${D_PASCAL_SEVERITY}))`;
const FILE_PATH_PATTERN = new RegExp(
  String.raw`${MAKE_LOCATION}|${PERL_LOCATION}|${SED_LOCATION}|${AWK_LOCATION}|${PRETTIER_FILE}|${GLIBC_ASSERT_LOCATION}|${MACOS_ASSERT_LOCATION}|(?:~[\\/]|\.{1,2}[\\/]|\/|[A-Za-z]:[\\/]|\\\\)(?:(?!\(\d+, \d+\)${D_PASCAL_SEVERITY})${LINK_CHAR})+(?:\(\d+, \d+\)(?=${D_PASCAL_SEVERITY}))?|(?<![\p{L}\p{M}\p{N}._$+@-]|[\p{L}\p{N}]’|${JOINER})(?:${ROUTE_GROUP}${PATH_SEGMENTS}${PATH_LOCATION}|${BARE_CHAR}+(?:${PATH_SEGMENTS}|\.\p{L}[\p{L}\p{M}\p{N}_-]*(?=:\d+:\d|:\(\d+,\d+\)-\(\d|\(\d+(?:,\d+)?\):\s+(?:(?:fatal )?error|warning) (?:TS|CS|FS|BC|CA|IDE|SA|C)\d+:|\(\d+(?:, ?\d+)?\)${D_PASCAL_SEVERITY}|(?<=\.s[ac]ss) \d+:\d+ {2}|(?<=\.(?:ac|am|asm|(?:ba|z)?sh|[cC][bB][lL]|[cC][oO][bB]|go|hx|java|ll?|lua|m4|pot?|pyi?|rake|e?rb|[sS])):\d+: |(?<=\.(?:rake|e?rb)):\d+:in |(?<=CMakeLists\.txt|\.cmake):\d+ \(|(?<=\.(?:md|markdown)):\d+(?: (?:(?:error|warning) )?MD\d+\/|: MD\d{3} )))${PATH_LOCATION}?)|^${BARE_CHAR}+\.\p{L}[\p{L}\p{M}\p{N}_-]*(?=: line \d+[:,])|(?<=^[│ ]*on )${BARE_CHAR}+\.\p{L}[\p{L}\p{M}\p{N}_-]*(?= line \d+[,:])|(?<=^In )${BARE_CHAR}+\.\p{L}[\p{L}\p{M}\p{N}_-]*(?= line \d+:)`,
  "gu",
);
const QUOTED_CHAR = String.raw`(?:[\p{L}\p{M}\p{N}._ ,&!-]|(?<=[\p{L}\p{N}])['’](?=[\p{L}\p{N}])|${JOINER})`;
const QUOTED_SUFFIX = /(?:\([\p{L}\p{M}\p{N} _-]*\)|\[[\p{L}\p{M}\p{N} _-]*\])/u.source;
const QUOTED_PATH_CONTENT_PATTERN = new RegExp(
  String.raw`^(?:(?:~[\\/]|\.{1,2}[\\/]|\/|[A-Za-z]:[\\/]|\\\\|${QUOTED_CHAR}+${QUOTED_SUFFIX}?[\\/])[^\r\n]*|${QUOTED_CHAR}+(?:${QUOTED_SUFFIX}(?:\.[\p{L}\p{M}\p{N}_-]+)*)?\.[\p{L}\p{M}\p{N}_-]+(?::\d+){0,2})$`,
  "u",
);
const QUOTED_PROSE_PATTERN = /^[^\\/]*[,&!]/u;
const POSITION_AFTER_QUOTE_PATTERN = /(?::\d+){0,2}/uy;
const LATIN_WORD_CHARACTER_PATTERN = /^[\p{Script=Latin}\p{N}]$/u;
const STRING_PREFIX_PATTERN = /(?<![\p{L}\p{N}_])[bfru]{1,2}$/iu;
const POSITION_BEFORE_TEXT_PATTERN = /^.+?(?::\d+){1,2}(?=:)/u;
const POSITIONS_ONLY_PATTERN = /^(?::\d+)+$/u;
const NAME_BEFORE_TEXT_PATTERN = /^(?:[A-Za-z]:)?[^:]+?\.[\p{L}\p{N}_-]+(?=:(?:[^\d\\/]|\/[/*]))/u;
const PARENTHESIZED_POSITION_PATTERN = /(?<![\\/])\((\d+)(?:[,:] ?(\d+))?\)$/u;
const CONTEXT_LINE_POSITION_PATTERN = /^(.*?\.[\p{L}\p{N}_]+)-(\d+)-/u;
const SPAN_POSITION_PATTERN = /(?<![\\/]):\((\d+),(\d+)\)-\(\d+,\d+\)$/u;
const SPAN_AFTER_PATH_PATTERN = /^:\((\d+),\d+\)-\(\d+,\d+\)/u;
const BRACKETED_POSITION_PATTERN = /(?<![\\/]):\[(\d+)(?:,(\d+))?\]$/u;
const LINE_WORD_PATTERN = /(?<![\\/]):line$/u;
const NUMBER_AFTER_LINE_WORD_PATTERN = /^ (\d+)\b/u;
const LINE_AFTER_QUOTE_PATTERN = /^(?:",? line |' line: |': line )(\d+)\b/u;
const LINE_AFTER_PATH_PATTERN = /^(?:(?::| on|,)? | \((?=line \d+\)))line (\d+)\b/u;
const DASH_ERROR = String.raw`: (\d+): (?:(?:Syntax error: |arithmetic expression: |set: Illegal option -|exit: Illegal number: |cd: can't cd to ).*\S|Bad substitution|(?:\.: )?cannot (?:open|create) [^:]+: (?:No such file|Directory nonexistent|Permission denied)|shift: can't shift that many|local: not in a function|read: arg count|[^:]+: (?:not found|Permission denied|parameter not set(?: or null)?|is read only))\s*$`;
const DASH_LINE_AFTER_PATH_PATTERN = new RegExp(`^${DASH_ERROR}`, "u");
const DASH_SCRIPT_NAME_PATTERN = new RegExp(
  String.raw`^${BARE_CHAR}+\.\p{L}[\p{L}\p{M}\p{N}_-]*(?=${DASH_ERROR})`,
  "u",
);
const POSITION_BEFORE_FUNCTION_PATTERN = /^.+[^\\/]\(\d+\)(?=[\p{L}\p{M}\p{N}_]+\(\)-?$)/u;
const BABEL_POSITION_AFTER_PATH_PATTERN = /^: .*\((\d+):\d+\)\s*$/u;
const BABEL_PREFIX_BEFORE_PATH_PATTERN = /(?:SyntaxError:|\[plugin:[\w:-]+\]) $/u;
const PRETTIER_POSITION_AFTER_PATH_PATTERN = /^: .*\((\d+:\d+)\)\s*$/u;
const WEBPACK_POSITION_AFTER_PATH_PATTERN = /^ (\d+):\d+(?:-\d+(?::\d+)?)?\s*$/u;
const ROLLUP_POSITION_AFTER_PATH_PATTERN = /^ \((\d+):\d+\)(?=: |\s*$)/u;
const POSITION_BEFORE_MEMBER_PATTERN = /^ (\d+:\d+)(?= {2})/u;
const FILE_BEFORE_DASH_PATTERN = /^(.+?(?:\.[\p{L}\p{N}_-]+|:\d+(?::\d+)?))[\u2013\u2014][^\\/]*$/u;
const TRAILING_PUNCTUATION_PATTERN = /[.,;!?…]+$/;
const TRAILING_PUNCTUATION_WITH_COLON_PATTERN = /(?<![.,;:!?…])[.,;:!?…]+$/;
// A question mark is legal in filenames; only exclude query-bearing request targets.
const REQUEST_ROUTE_PATTERN =
  /(?:^|[\s"'`])(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|CONNECT|TRACE|proxying)\s+["'`]?(?:\/|[A-Za-z0-9_-]+\/)[^\s?]*\?\S*/g;

const SCHEME_URL_PATTERN = new RegExp(
  String.raw`(?<![A-Za-z\d_+.\\/-])[+-]?[A-Za-z][A-Za-z\d+.-]+:\/\/${LINK_CHAR}+`,
  "gu",
);
const SCP_REMOTE_PATTERN = new RegExp(String.raw`(?<![\w.@-])[\w.-]+@[\w.-]+:${LINK_CHAR}+`, "gu");

const OPENER_BY_CLOSER = new Map([
  [")", "("],
  ["]", "["],
  ["}", "{"],
]);
const OPENERS = new Set(OPENER_BY_CLOSER.values());

function trimClosingDelimiters(rawValue: string, punctuation: RegExp, emphasis: string): string {
  const stop = scriptPunctuationAfterAscii(rawValue);
  const value = stop > 0 ? rawValue.slice(0, stop) : rawValue;
  const unpunctuated = value.replace(punctuation, "");
  const closesEmphasis = emphasis.length > 0 && unpunctuated.endsWith(emphasis);
  const output = closesEmphasis
    ? unpunctuated.slice(0, -emphasis.length).replace(punctuation, "")
    : unpunctuated;
  if (!OPENER_BY_CLOSER.has(output.charAt(output.length - 1))) return output;
  const depth = new Map<string, number>();
  const unmatched = new Set<number>();
  for (let index = 0; index < output.length; index += 1) {
    const char = output.charAt(index);
    const open = OPENER_BY_CLOSER.get(char);
    if (open === undefined) {
      if (OPENERS.has(char)) depth.set(char, (depth.get(char) ?? 0) + 1);
    } else if ((depth.get(open) ?? 0) > 0) depth.set(open, (depth.get(open) ?? 0) - 1);
    else unmatched.add(index);
  }
  let end = output.length;
  while (end > 0 && (unmatched.has(end - 1) || punctuation.test(output.charAt(end - 1)))) {
    end -= 1;
  }
  const peeled = output.slice(0, end);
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
    /\\[\\[\]]|\[|\]\(?|(?:https?|file):\/\/|[\s"'`<>“”‘«»„‟‹›]+|(?<![\p{L}\p{N}])’|’(?![\p{L}\p{N}])/giu,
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

function toContextLineLocation(text: string): string {
  const drive = /^[A-Za-z]:/u.test(text) ? 2 : 0;
  if (text.includes(":", drive)) return text;
  const comment = text.search(/\/[/*]/u);
  let end = comment === -1 ? text.length : comment;
  while (end > 0 && (text[end - 1] === "/" || text[end - 1] === "\\")) end -= 1;
  const head = text.slice(0, end);
  const segment = Math.max(head.lastIndexOf("/"), head.lastIndexOf("\\")) + 1;
  const match = CONTEXT_LINE_POSITION_PATTERN.exec(head.slice(segment));
  return match ? `${head.slice(0, segment)}${match[1]}:${match[2]}` : text;
}

function collectMatches(
  line: string,
  kind: TerminalLinkKind,
  candidates: Iterable<LinkCandidate>,
  existing: TerminalLinkMatch[],
  continues = false,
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
      (kind === "path" && quotedPath === undefined
        ? FILE_BEFORE_DASH_PATTERN.exec(trimmed)?.[1]
        : undefined) ??
      (cut !== undefined && !POSITIONS_ONLY_PATTERN.test(trimmed.slice(cut.length))
        ? cut
        : undefined);
    const located =
      kind === "path" && quotedPath === undefined
        ? toContextLineLocation(
            trimmed
              .replace(SPAN_POSITION_PATTERN, ":$1:$2")
              .replace(PARENTHESIZED_POSITION_PATTERN, toPosition)
              .replace(BRACKETED_POSITION_PATTERN, toPosition),
          ).replace(LINE_WORD_PATTERN, (word) => {
            const row = NUMBER_AFTER_LINE_WORD_PATTERN.exec(line.slice(start + trimmed.length));
            return row ? `:${row[1]}` : word;
          })
        : trimmed;
    const frame =
      kind === "path" && quotedPath === undefined
        ? POSITION_BEFORE_FUNCTION_PATTERN.exec(trimmed)?.[0]
        : undefined;
    const name =
      kind === "path" && quotedPath === undefined
        ? NAME_BEFORE_TEXT_PATTERN.exec(trimmed)?.[0]
        : undefined;
    const afterPath = line.slice(start + trimmed.length);
    const diagnosticRow =
      kind === "path" && located === trimmed && splitFilePathPosition(trimmed).line === undefined
        ? (quotedPath === undefined
            ? (LINE_AFTER_PATH_PATTERN.exec(afterPath) ??
              (continues ? null : DASH_LINE_AFTER_PATH_PATTERN.exec(afterPath)) ??
              (!continues && BABEL_PREFIX_BEFORE_PATH_PATTERN.test(line.slice(0, start))
                ? BABEL_POSITION_AFTER_PATH_PATTERN.exec(afterPath)
                : null) ??
              (!continues && /^\[error\] $/u.test(line.slice(0, start))
                ? PRETTIER_POSITION_AFTER_PATH_PATTERN.exec(afterPath)
                : null) ??
              (!continues && /^(?:ERROR|WARNING) in $/u.test(line.slice(0, start))
                ? WEBPACK_POSITION_AFTER_PATH_PATTERN.exec(afterPath)
                : null) ??
              (continues ? null : ROLLUP_POSITION_AFTER_PATH_PATTERN.exec(afterPath)) ??
              SPAN_AFTER_PATH_PATTERN.exec(afterPath) ??
              POSITION_BEFORE_MEMBER_PATTERN.exec(afterPath))
            : LINE_AFTER_QUOTE_PATTERN.exec(afterPath)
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
            : name !== undefined
              ? { fallback: { text: name, end: start + name.length } }
              : {}),
    };

    const collides = [...existing, ...matches].some((other) => overlaps(candidate, other));
    if (collides) continue;

    matches.push(candidate);
  }

  return matches;
}

function endAtMarkdownLabel(path: string, separated: string): string {
  let depth = 0;
  for (const { 0: bracket, index } of path.matchAll(/[[\]]/gu)) {
    depth += bracket === "[" ? 1 : -1;
    if (depth < 0 && separated.startsWith("  ", index)) return path.slice(0, index);
  }
  return path;
}

// A folder whose name has a space would end at it, so an unquoted path under the terminal's own
// folder is read from that folder on. Each match starts where a bare path could and runs to the
// next space, as other paths do.
function* spacedFolderCandidates(
  line: string,
  separatedLine: string,
  folder: string,
): Generator<LinkCandidate> {
  // Windows tools may print the folder with either separator, as in `C:/My App` for `C:\My App`.
  const separatorsAsEither = folder
    .replace(/[\\/]+$/u, "")
    .split(/[\\/]/u)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
    .join("[\\\\/]");
  for (const { 0: root, index } of line.matchAll(new RegExp(separatorsAsEither, "gu"))) {
    if (/[^\s"'`<>(=:[{*]/u.test(line.charAt(index - 1))) continue;
    const start = index + root.length;
    const tail = /^(?:[\\/][^\s"'`<>]*)?/u.exec(line.slice(start))?.[0] ?? "";
    const unlabelled = endAtMarkdownLabel(tail, separatedLine.slice(start, start + tail.length));
    const stop = scriptPunctuationAfterAscii((root + unlabelled).replaceAll(" ", "_"));
    const rest = stop > root.length ? unlabelled.slice(0, stop - root.length) : unlabelled;
    const after = line.slice(start + rest.length);
    // `/my app2` and `/my app.bak` are other folders; `/my app.` ends a sentence.
    if (rest === "" && !/^(?:$|[\s"'`<>)\]}*]|[:,.;](?:$|\s))/u.test(after)) continue;
    yield { 0: root + rest, index };
  }
}

export function extractTerminalLinks(
  line: string,
  folder?: string,
  continues = false,
): TerminalLinkMatch[] {
  const frame = continues ? undefined : NODE_FRAME_PATTERN.exec(line)?.indices;
  const location = frame?.[1] ?? frame?.[2];
  if (location && !line.startsWith("file:", location[0])) {
    const [start, end] = location;
    return [{ kind: "path", text: line.slice(start, end), start, end }];
  }
  const promptPath = POWERSHELL_PROMPT_PATH_PATTERN.exec(line)?.[1];
  const promptMatches: TerminalLinkMatch[] = promptPath
    ? [{ kind: "path", text: promptPath, start: 3, end: 3 + promptPath.length }]
    : [];
  const separatedLine = separateMarkdownLinkDestinations(line);
  const schemes = location
    ? [{ 0: line.slice(...location), index: location[0] }]
    : [...separatedLine.matchAll(SCHEME_URL_PATTERN)];
  const nonPathRanges = Array.from(
    [...line.matchAll(REQUEST_ROUTE_PATTERN), ...schemes],
    (match) => ({ start: match.index, end: match.index + match[0].length }),
  );
  const remoteTails = Array.from(line.matchAll(SCP_REMOTE_PATTERN), (match) => ({
    start: match.index + match[0].indexOf(":") + 1,
    end: match.index + match[0].length,
  }));
  const fileMatches = schemes.flatMap(({ 0: scheme, index }): TerminalLinkMatch[] => {
    const raw = scheme.replace(/^[+-]/u, "");
    const start = index + scheme.length - raw.length;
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
  const isPath = (match: TerminalLinkMatch) =>
    !nonPathRanges.some((range) => overlaps(match, range)) &&
    !remoteTails.some((tail) => match.start >= tail.start && match.end <= tail.end);
  const quoted = [...quotedPathCandidates(line)];
  const goFrame = continues || quoted.length > 0 ? undefined : GO_FRAME_PATTERN.exec(line)?.indices;
  const spaced =
    TSC_SPACED_LOCATION_PATTERN.exec(line) ??
    TSC_SUMMARY_LOCATION_PATTERN.exec(line) ??
    (goFrame?.[1] ? { 0: line.slice(...goFrame[1]), index: goFrame[1][0] } : null);
  const mayIncludeProse = (match: TerminalLinkMatch) =>
    match.start === spaced?.index || QUOTED_PROSE_PATTERN.test(match.text);
  const delimitedMatches = collectMatches(line, "path", spaced ? [spaced, ...quoted] : quoted, [
    ...promptMatches,
    ...urlMatches,
  ]).filter((match) => !mayIncludeProse(match) || isPath(match));
  const folderMatches =
    folder !== undefined && /\s/u.test(folder)
      ? collectMatches(
          line,
          "path",
          spacedFolderCandidates(line, separatedLine, folder),
          [...promptMatches, ...urlMatches],
          continues,
        )
      : [];
  const goConfigFile = GO_CONFIG_LOCATION_PATTERN.exec(separatedLine);
  const dashScript = continues ? null : DASH_SCRIPT_NAME_PATTERN.exec(separatedLine);
  const swiftFile = continues ? null : SWIFT_ERROR_FILE_PATTERN.exec(separatedLine);
  const phpError = continues ? null : PHP_ERROR_PATTERN.exec(separatedLine);
  const phpFile = phpError?.indices?.[1]
    ? { 0: phpError[1] ?? "", index: phpError.indices[1][0] }
    : null;
  const includeFile = continues ? null : INCLUDE_LOCATION_PATTERN.exec(separatedLine);
  const gdbFrameFile = continues ? null : GDB_FRAME_LOCATION_PATTERN.exec(separatedLine);
  const psqlFile = continues ? null : PSQL_LOCATION_PATTERN.exec(separatedLine);
  const xmllintFile = continues ? null : XMLLINT_LOCATION_PATTERN.exec(separatedLine);
  const hadolintFile = HADOLINT_LOCATION_PATTERN.exec(separatedLine);
  const codespellFile = CODESPELL_LOCATION_PATTERN.exec(separatedLine);
  const roffFile = ROFF_LOCATION_PATTERN.exec(separatedLine);
  const chktexFile = CHKTEX_FILE_PATTERN.exec(separatedLine);
  const cpplintFile = continues ? null : CPPLINT_LOCATION_PATTERN.exec(separatedLine);
  const pydocstyleFile = continues ? null : PYDOCSTYLE_LOCATION_PATTERN.exec(separatedLine);
  const docutilsFile = DOCUTILS_LOCATION_PATTERN.exec(separatedLine);
  const checkbashismsFile = CHECKBASHISMS_FILE_PATTERN.exec(separatedLine);
  const flawfinderFile = FLAWFINDER_LOCATION_PATTERN.exec(separatedLine);
  const bareMatches = collectMatches(
    line,
    "path",
    [
      ...(goConfigFile ? [goConfigFile] : []),
      ...(dashScript ? [dashScript] : []),
      ...(swiftFile ? [swiftFile] : []),
      ...(phpFile ? [phpFile] : []),
      ...(includeFile ? [includeFile] : []),
      ...(gdbFrameFile ? [gdbFrameFile] : []),
      ...(psqlFile ? [psqlFile] : []),
      ...(xmllintFile ? [xmllintFile] : []),
      ...(hadolintFile ? [hadolintFile] : []),
      ...(codespellFile ? [codespellFile] : []),
      ...(roffFile ? [roffFile] : []),
      ...(chktexFile ? [chktexFile] : []),
      ...(cpplintFile ? [cpplintFile] : []),
      ...(pydocstyleFile ? [pydocstyleFile] : []),
      ...(docutilsFile ? [docutilsFile] : []),
      ...(checkbashismsFile ? [checkbashismsFile] : []),
      ...(flawfinderFile ? [flawfinderFile] : []),
      ...separatedLine.matchAll(FILE_PATH_PATTERN),
    ],
    [...promptMatches, ...urlMatches, ...folderMatches],
    continues,
  );
  const unquotedMatches: TerminalLinkMatch[] = [];
  for (const match of [...folderMatches, ...bareMatches]) {
    const delimited = delimitedMatches.find((other) => overlaps(match, other));
    if (!delimited) unquotedMatches.push(match);
    else if (mayIncludeProse(delimited) && isPath(match)) (delimited.inner ??= []).push(match);
  }
  return [...promptMatches, ...urlMatches, ...delimitedMatches, ...unquotedMatches]
    .filter(
      (match) =>
        (match.kind === "url" && !fileMatches.some((file) => overlaps(match, file))) ||
        isPath(match),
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
