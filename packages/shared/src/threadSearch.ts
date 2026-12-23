const foldCharacters = (text: string) =>
  text.replace(/ς/g, "σ").replace(/[‘’]/g, "'").replace(/[“”]/g, '\"');

// Lowercasing İ adds a combining dot, the only case change that alters length. Fold it to i to keep source offsets.
const foldThreadSearchCase = (text: string) =>
  foldCharacters(text.replaceAll("İ", "i").toLowerCase());

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// İ can also be stored as I and a combining dot, which a plain i finds too.
const foldedPattern = (text: string) => escapeRegExp(text).replace(/i(?!\u0307)/g, "i\\u0307?");
// U+0130, U+212A, and curly quotes are the only non-ASCII code points that fold to ASCII under foldThreadSearchCase.
const directAsciiPattern = (text: string) =>
  escapeRegExp(text)
    .replace(/i/g, "(?:i\\u0307?|\\u0130)")
    .replace(/k/g, "[k\\u212a]")
    .replace(/'/g, "['\\u2018\\u2019]")
    .replace(/"/g, '["\\u201c\\u201d]');
// A decomposed match must end on a whole character: ᄒ+ᅡ (하) is also how ᄒ+ᅡ+ᆫ (한) starts.
const WHOLE_CHARACTER_END = "(?![\\p{M}\\u1160-\\u11FF\\uD7B0-\\uD7FF])";
// A mark continues only into marks, a final jamo into marks or finals, a vowel jamo into vowels or finals too.
const wholeCharacterEndFor = (text: string) =>
  /[\u1160-\u11A7\uD7B0-\uD7CA]$/u.test(text)
    ? WHOLE_CHARACTER_END
    : /[\u11A8-\u11FF\uD7CB-\uD7FF]$/u.test(text)
      ? "(?![\\p{M}\\u11A8-\\u11FF\\uD7CB-\\uD7FF])"
      : /\p{M}$/u.test(text)
        ? "(?!\\p{M})"
        : "";
// As in composed text, a match never ends on a letter that the next mark (U+0300 and up) composes with.
// On unfolded text, ASCII and the 6 non-ASCII characters folding to ASCII only compose with U+0300..U+036F.
const splitsCharacter = (text: string, end: number, unfolded = false) => {
  const next = text.charCodeAt(end);
  if (!(next >= 0x300) || (unfolded && next > 0x36f)) return false;
  const pair = text.slice(end - 1, end + 1);
  return (unfolded ? foldThreadSearchCase(pair) : pair).normalize("NFC").length === 1;
};

// A phrase can mix "é" and "e\u0301". Expand each character independently so
// the pattern grows linearly and match offsets still refer to the source text.
function matchMixedForms(pattern: string): string {
  return pattern.replace(/\P{ASCII}/gu, (character: string, offset: number) => {
    const parts = [...character.normalize("NFD")];
    if (parts.length === 1) return character;
    const end = offset + character.length === pattern.length ? WHOLE_CHARACTER_END : "";
    const spellings = [character];
    // A prefix may already be composed, as in ê + acute for ế.
    for (let i = 1; i < parts.length; i++) {
      const prefix = parts.slice(0, i).join("").normalize("NFC");
      spellings.push(escapeRegExp(prefix + parts.slice(i).join("")) + end);
    }
    return `(?:${spellings.join("|")})`;
  });
}

// Whitespace in the query matches any run of whitespace, as search snippets collapse it.
function scanThreadSearchOccurrences(
  text: string,
  query: string,
  offsets?: number[],
  lengths?: number[],
): number {
  if (text.length === 0 || query.length === 0) return 0;

  // An accent stored as its own mark after the letter (NFD) looks the same, so match both forms.
  const foldedQuery = foldThreadSearchCase(query);
  const composed = foldThreadSearchCase(query.normalize("NFC"));
  const decomposed = foldThreadSearchCase(query.normalize("NFD"));
  const forms = [...new Set([decomposed, foldedQuery, composed])];
  const words = foldedQuery.split(/\s+/);
  // 1-2 char queries hit densely in plain ASCII text, where folding it and calling indexOf beats the regex.
  const unfolded = forms.length === 1 && /^[\x00-\x7f]{3,}$/.test(foldedQuery);
  const foldedText = unfolded ? text : foldThreadSearchCase(text);
  if (unfolded) {
    const anchor = words[0] === "" ? "(?<!\\s)" : "";
    const pattern = new RegExp(`${anchor}${words.map(directAsciiPattern).join("\\s+")}`, "gi");
    let count = 0;
    for (let match = pattern.exec(foldedText); match !== null; match = pattern.exec(foldedText)) {
      if (match[0].length === 0) {
        pattern.lastIndex += 1;
        continue;
      }
      if (splitsCharacter(foldedText, pattern.lastIndex, true)) {
        // Resume inside the rejected hit: a valid match can overlap it.
        pattern.lastIndex = match.index + (foldedText.codePointAt(match.index)! > 0xffff ? 2 : 1);
        continue;
      }
      offsets?.push(match.index);
      lengths?.push(match[0].length);
      count += 1;
    }
    return count;
  }
  if (words.length > 1 || forms.length > 1) {
    let count = 0;
    // A leading run starts only where whitespace starts, so a miss scans each run once, not from every offset in it.
    const anchor = words[0] === "" ? "(?<!\\s)" : "";
    const alternatives = forms.map((form) => form.split(/\s+/).map(foldedPattern).join("\\s+"));
    if (forms.length > 1) {
      alternatives[forms.indexOf(decomposed)] += WHOLE_CHARACTER_END;
      if (forms.length > 2)
        alternatives[forms.indexOf(foldedQuery)] += wholeCharacterEndFor(foldedQuery);
      const literal = alternatives[forms.indexOf(composed)]!;
      const mixed = matchMixedForms(literal);
      if (mixed !== literal) alternatives.push(mixed);
    }
    const pattern = new RegExp(`${anchor}(?:${alternatives.join("|")})`, "gu");
    for (let match = pattern.exec(foldedText); match !== null; match = pattern.exec(foldedText)) {
      if (match[0].length === 0) {
        pattern.lastIndex += 1;
        continue;
      }
      if (splitsCharacter(foldedText, pattern.lastIndex)) {
        // Resume inside the rejected hit: a valid match can overlap it.
        pattern.lastIndex = match.index + (foldedText.codePointAt(match.index)! > 0xffff ? 2 : 1);
        continue;
      }
      offsets?.push(match.index);
      lengths?.push(match[0].length);
      count += 1;
    }
    return count;
  }

  const dotted =
    foldedQuery.includes("i") && foldedText.includes("\u0307")
      ? new RegExp(foldedPattern(foldedQuery), "gu")
      : null;
  if (dotted !== null) {
    let count = 0;
    for (let match = dotted.exec(foldedText); match !== null; match = dotted.exec(foldedText)) {
      if (match[0].length === 0) {
        dotted.lastIndex += 1;
        continue;
      }
      if (splitsCharacter(foldedText, dotted.lastIndex)) {
        dotted.lastIndex = match.index + (foldedText.codePointAt(match.index)! > 0xffff ? 2 : 1);
        continue;
      }
      offsets?.push(match.index);
      lengths?.push(match[0].length);
      count += 1;
    }
    return count;
  }

  let count = 0;
  let cursor = 0;
  while (cursor <= foldedText.length - foldedQuery.length) {
    const offset = foldedText.indexOf(foldedQuery, cursor);
    if (offset === -1) break;
    if (!splitsCharacter(foldedText, offset + foldedQuery.length)) {
      offsets?.push(offset);
      lengths?.push(foldedQuery.length);
      count += 1;
    }
    cursor = offset + foldedQuery.length;
  }
  return count;
}

export function countThreadSearchOccurrences(text: string, query: string): number {
  return scanThreadSearchOccurrences(text, query);
}

/** Each match's offset in `text`; `lengths` receives each match's length alongside. */
export function findThreadSearchOccurrences(
  text: string,
  query: string,
  lengths?: number[],
): number[] {
  const offsets: number[] = [];
  scanThreadSearchOccurrences(text, query, offsets, lengths);
  return offsets;
}
