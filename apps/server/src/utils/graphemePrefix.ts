const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function graphemePrefix(text: string, limit: number): string {
  if (limit <= 0) return "";
  if (text.length <= limit) return text;

  const segments = graphemes.segment(text.slice(0, limit + 2));
  let end = segments.containing(limit)!.index;
  while (end > 0 && /^\p{M}/u.test(text.slice(end, end + 2))) {
    end = segments.containing(end - 1)!.index;
  }
  return text.slice(0, end);
}
