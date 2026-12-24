let segmenter: Intl.Segmenter | undefined;

const isSinhalaConsonant = (code: number) => code >= 0x0d9a && code <= 0x0dc6;

function continuesCluster(text: string, end: number): boolean {
  if (/^\p{M}/u.test(text.slice(end, end + 2))) return true;

  const prev = text.charCodeAt(end - 1);
  const next = text.charCodeAt(end);
  if ((prev === 0x0e4d && next === 0x0e32) || (prev === 0x0ecd && next === 0x0eb2)) {
    return true;
  }

  return (
    end >= 3 &&
    isSinhalaConsonant(next) &&
    ((prev === 0x200d && text.charCodeAt(end - 2) === 0x0dca) ||
      (prev === 0x0dca && text.charCodeAt(end - 2) === 0x200d)) &&
    isSinhalaConsonant(text.charCodeAt(end - 3))
  );
}

// Built on first use: constructing ICU segmenters at import is a measurable share of server cold boot.
export function graphemeSegmenter(): Intl.Segmenter {
  // oxlint-disable-next-line t3code/no-hermes-unsupported-apis -- server and web only; mobile uses graphemeCutIndex from ./String
  return (segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" }));
}

/** The letter holding `text[index]`; `index` must be inside `text`. */
export function graphemeBounds(text: string, index: number): { start: number; end: number } {
  const segments = graphemeSegmenter().segment(text);
  const cluster = segments.containing(index)!;
  let start = cluster.index;
  let end = start + cluster.segment.length;
  while (start > 0 && continuesCluster(text, start)) {
    start = segments.containing(start - 1)!.index;
  }
  while (end < text.length && continuesCluster(text, end)) {
    end += segments.containing(end)!.segment.length;
  }
  return { start, end };
}

/**
 * Up to `limit` UTF-16 units of `text` without splitting a flag, joined emoji or accented letter.
 * A first cluster longer than `limit` is cut between code points so some text is always kept.
 */
export function graphemePrefix(text: string, limit: number): string {
  if (limit <= 0) return "";
  if (text.length <= limit) return text;

  // Adjacent ASCII units break except for CRLF. Non-ASCII needs the full cluster rules.
  if (
    Number.isInteger(limit) &&
    text.charCodeAt(limit - 1) < 128 &&
    text.charCodeAt(limit) < 128 &&
    !(text[limit - 1] === "\r" && text[limit] === "\n")
  ) {
    return text.slice(0, limit);
  }

  const end = graphemeBounds(text.slice(0, limit + 2), limit).start;
  return end > 0 ? text.slice(0, end) : text.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, "");
}

/** `graphemePrefix` for limits that count code points instead of UTF-16 units. */
export function graphemePrefixByCodePoints(text: string, limit: number): string {
  let units = 0;
  let count = 0;
  for (const character of text) {
    if (count++ === limit) return graphemePrefix(text, units);
    units += character.length;
  }
  return text;
}
