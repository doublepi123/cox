import { trimAsciiWhitespace } from "@t3tools/contracts";

export function resolveEpubLocation(
  base: string,
  href: string,
  current: number | undefined,
  chapterIndex: ReadonlyMap<string, number>,
  lookup: (path: string) => string | null,
) {
  const [path, fragment] = href.trim().split(/#(.*)/s);
  const samePage = !path || path.startsWith("?");
  const rawPath = href.split("#", 1)[0]!;
  const chapter = (candidate: string) => {
    const target = lookup(candidate);
    return target ? chapterIndex.get(target) : undefined;
  };
  const index = samePage
    ? (current ?? chapterIndex.get(base))
    : (chapter(trimAsciiWhitespace(rawPath)) ?? chapter(rawPath.trim()));
  if (index === undefined) return;
  let anchor = fragment;
  if (anchor) {
    try {
      anchor = decodeURIComponent(anchor);
    } catch {
      // Some books use unescaped percent signs in IDs.
    }
  }
  return { index, ...(anchor ? { anchor } : {}) };
}
