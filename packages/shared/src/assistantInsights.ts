import { visitMarkdownLines } from "./markdownLinks.ts";

export function shouldPreserveAssistantLineBreaks(text: string): boolean {
  if (!text.includes("★ Insight")) return false;
  let prose = "";
  const source = text.replace(/^\uFEFF/u, "").replace(/\r(?!\n)/gu, "\n");
  visitMarkdownLines(source, (line, start, code) => {
    if (!code) prose += line + (source[start + line.length] === "\n" ? "\n" : "");
  });
  return /^★ Insight(?:\s|─)|(?<![^\r\n])`★ Insight[ \t]+─{3,}`[ \t]*(?![^\r\n])/mu.test(prose);
}
