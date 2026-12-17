import "@t3tools/client-runtime/assembly-highlighting";
import {
  getSharedHighlighter,
  setCustomExtension,
  type DiffsHighlighter,
  type HighlighterTypes,
  type SupportedLanguages,
} from "@pierre/diffs";
import {
  EXTENSION_TO_FILE_FORMAT,
  getCustomExtensionsMap,
} from "@pierre/diffs/utils/getFiletypeFromFileName";

import { DIFF_THEME_NAMES } from "./diffRendering";

// Highlights has no lexer for these dialects, so they use their base language's.
setCustomExtension("cu", "cuda");
setCustomExtension("cuh", "cuda");
setCustomExtension("luau", "lua");
setCustomExtension("xsl", "xml");
setCustomExtension("xslt", "xml");

// Pierre maps these to no language, though Highlights bundles a lexer for each.
for (const extension of ["hxx", "ipp", "tpp", "inl"]) {
  setCustomExtension(extension, "cpp");
}
setCustomExtension("gradle", "groovy");
setCustomExtension("edn", "clojure");
setCustomExtension("mustache", "handlebars");
setCustomExtension("csx", "csharp");

// XML formats Pierre maps to no language, so their diffs and previews showed as plain text.
for (const extension of [
  "svg",
  "csproj",
  "fsproj",
  "vbproj",
  "props",
  "targets",
  "nuspec",
  "resx",
  "xaml",
  "plist",
  "storyboard",
  "xib",
  "xsd",
  "wsdl",
  "kml",
  "gpx",
]) {
  setCustomExtension(extension, "xml");
}

const knownExtensions = { ...EXTENSION_TO_FILE_FORMAT, ...getCustomExtensionsMap() };
for (const [extension, language] of Object.entries(knownExtensions)) {
  const uppercase = extension.toUpperCase();
  if (language && !Object.hasOwn(knownExtensions, uppercase)) {
    setCustomExtension(uppercase, language);
  }
}

/**
 * Highlights' hand-written WASM lexers tokenize large files 10-40x faster than
 * Shiki and never backtrack like Shiki's JS regex engine. Only one highlighter
 * type can be active per thread, so every creation site must pass this value.
 */
export const PREFERRED_HIGHLIGHTER: HighlighterTypes = "highlights";

const highlighterPromiseCache = new Map<string, Promise<DiffsHighlighter>>();

export function getSyntaxHighlighterPromise(language: string): Promise<DiffsHighlighter> {
  const cached = highlighterPromiseCache.get(language);
  if (cached) return cached;

  const promise = getSharedHighlighter({
    // Both palettes, so switching appearance never needs a new highlighter.
    themes: Object.values(DIFF_THEME_NAMES),
    langs: [language as SupportedLanguages],
    preferredHighlighter: PREFERRED_HIGHLIGHTER,
  }).catch((error) => {
    if (language === "text") {
      highlighterPromiseCache.delete(language);
      throw error;
    }
    return getSyntaxHighlighterPromise("text");
  });
  highlighterPromiseCache.set(language, promise);
  return promise;
}
