import {
  matchInlineSkills,
  formatProviderSkillDisplayName,
  type InlineSkill,
} from "./inlineSkills.ts";
import {
  artifactTemplateFromHastProperties,
  hasCodexDirectiveMarker,
  renderCodexInlineDirectivesAsMarkdown,
} from "./codexMarkdownDirectives.ts";
import { blankCodexQuestionFences } from "./codexQuestionBlocks.ts";
import { codexArtifactTemplatePresentationLabel } from "./codexArtifactTemplates.ts";
import {
  buildFileLinkParentSuffixByPath,
  splitFilePathPosition,
  fileLinkLabel,
} from "./fileLinks.ts";
import {
  isMarkdownFileLinkLabel,
  encodeMarkdownLinkBoundaryWhitespace,
  extractMarkdownLinkHrefs,
  extractInlineCodeSpans,
  inlineCodeFilePathCandidate,
  resolveMarkdownFileLink,
} from "./markdownLinks.ts";
import { isWindowsDrivePath } from "./path.ts";
import { upgradeLegacyContextMessage } from "./composerContextLegacy.ts";
import {
  isAttachmentOnlyBootstrapPrompt,
  parseComposerContextHref,
} from "./composerContextReferences.ts";
import { assistantCitationLabel, parseAssistantCitationHref } from "./assistantCitations.ts";
import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts";
import { proposedPlanTitle, stripDisplayedPlanMarkdown } from "./proposedPlanText.ts";
import type { Nodes } from "mdast";
import { defaultHandlers } from "mdast-util-to-hast";
import { recoveredListItemBlocks } from "./markdownListIndentation.ts";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import {
  remarkAssistantInsights,
  CHAT_MARKDOWN_REHYPE_PLUGINS,
  CHAT_MARKDOWN_REMARK_PLUGINS,
  CHAT_MARKDOWN_REMARK_PLUGINS_WITH_BREAKS,
  CHAT_USER_MARKDOWN_REMARK_PLUGINS,
} from "./markdownPipeline.ts";
import { shouldPreserveAssistantLineBreaks } from "./assistantInsights.ts";

// Inline wrappers (including Shiki token spans) must not split a search phrase.
export const THREAD_FIND_BLOCK_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "br",
  "dd",
  "details",
  "div",
  "dl",
  "dt",
  "figcaption",
  "figure",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "summary",
  "table",
  "tbody",
  "td",
  "th",
  "thead",
  "tr",
  "ul",
]);

function assistantTextProcessor(lineBreaks = false, renderInsights = false) {
  return unified()
    .use(remarkParse)
    .use(renderInsights ? [remarkAssistantInsights] : [])
    .use(lineBreaks ? CHAT_MARKDOWN_REMARK_PLUGINS_WITH_BREAKS : CHAT_MARKDOWN_REMARK_PLUGINS)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(CHAT_MARKDOWN_REHYPE_PLUGINS);
}
let assistantProcessor: ReturnType<typeof assistantTextProcessor> | undefined;
let assistantBreaksProcessor: ReturnType<typeof assistantTextProcessor> | undefined;
// Tight <li> unwraps child paragraphs; over-indented <li> skips breakLines in wordsHast.ts.
const listItemHtml = new WeakSet<object>();
const recoveredListItems = new WeakSet<object>();
const recoveredMdastHtml = new WeakSet<object>();
const recoveredParagraphHtml = new WeakSet<object>();
const markRecoveredHtml = (node: Nodes): void => {
  if (node.type === "html") recoveredMdastHtml.add(node);
  else if ("children" in node) node.children.forEach(markRecoveredHtml);
};
function createUserProcessor() {
  return unified()
    .use(remarkParse)
    .use(CHAT_MARKDOWN_REMARK_PLUGINS_WITH_BREAKS)
    .use(CHAT_USER_MARKDOWN_REMARK_PLUGINS)
    .use(remarkRehype, {
      allowDangerousHtml: true,
      handlers: {
        listItem(state, node, parent) {
          const blocks = recoveredListItemBlocks.get(node);
          if (blocks) {
            for (const child of node.children)
              if (blocks.has(child) && child.type === "paragraph") markRecoveredHtml(child);
          }
          const out = defaultHandlers.listItem(state, node, parent);
          if (blocks && out) recoveredListItems.add(out);
          return out;
        },
        html(state, node, parent) {
          const out = defaultHandlers.html(state, node);
          if (out && parent?.type === "listItem") listItemHtml.add(out);
          if (out && recoveredMdastHtml.has(node)) recoveredParagraphHtml.add(out);
          return out;
        },
      },
    });
}
let userProcessor: ReturnType<typeof createUserProcessor> | undefined;

interface TextTree {
  readonly type: string;
  readonly tagName?: string;
  readonly value?: string;
  readonly properties?: {
    readonly id?: unknown;
    readonly className?: unknown;
    readonly href?: unknown;
    readonly src?: unknown;
    readonly alt?: unknown;
    readonly dataInlineCode?: unknown;
    readonly dataBareDrivePath?: unknown;
  };
  readonly children?: ReadonlyArray<TextTree>;
}

// Fall back for Markdown, autolinks, skill mentions and trimmed whitespace.
// Pipes only need a fallback for possible table delimiters. A delimiter row starts with
// whitespace, a colon, a dash or a pipe followed by optional spaces and a colon or dash.
// Inline links need `](` and reference definitions need `]:` in the same message.
const PLAIN_TEXT_DISQUALIFIER =
  /[\u0000-\u0008\u000B-\u001F\u007F\uFEFF*~<\\@★\p{Sc}]|&(?:#|[a-z][a-z0-9]*;)|(?:^|\n)(?:[ \t#>=:]|\|[ \t]*[:-]|[+-](?!\d)|\d{1,9}[.)](?:[ \t\n]|$))|[ \t](?=\n|$)|\]\(|\bwww\.|\b(?:mailto|xmpp):/iu;

// A slash after a letter or digit (src/app.ts, 1/5) cannot start a bare absolute path.
const UNSAFE_SLASH = /(?<![a-z0-9])\//i;

// `_` between ASCII letters or digits cannot open or close emphasis, but GFM still autolinks
// `www.` after it. Tested before code spans are unwrapped: "`a`_b" can open emphasis.
const UNSAFE_UNDERSCORE = /(?<![a-z0-9])_|_(?![a-z0-9])|_www\./i;

function plainTextThreadFindSegments(markdown: string, preserveBreaks: boolean): string[] | null {
  // CommonMark treats CRLF as one line ending; a lone CR stays disqualified.
  if (markdown.includes("\r")) markdown = markdown.replace(/\r\n/g, "\n");
  if (markdown.includes("/") && UNSAFE_SLASH.test(markdown)) return null;
  if (PLAIN_TEXT_DISQUALIFIER.test(markdown)) return null;
  // Reference and footnote definitions start a line with `[`. Indentation is excluded above.
  if (markdown.includes("]:") && /^\[/m.test(markdown)) return null;
  if (hasCodexDirectiveMarker(markdown)) return null;
  if (markdown.includes("_") && UNSAFE_UNDERSCORE.test(markdown)) return null;
  if (markdown.includes("`")) {
    // With only single backticks, `word` spans pair left to right and render as the word.
    if (markdown.includes("``")) return null;
    markdown = markdown.replace(/`(\w+)`/g, "$1");
    if (markdown.includes("`")) return null;
  }
  let start = 0;
  let end = markdown.length;
  while (start < end && markdown[start] === "\n") start++;
  while (end > start && markdown[end - 1] === "\n") end--;
  if (start === end) return [];
  const trimmed = markdown.slice(start, end);
  const segments: string[] = [];
  for (const paragraph of trimmed.split(/\n{2,}/)) {
    if (!preserveBreaks) {
      const normalized = paragraph.replace(/\n/g, " ");
      if (normalized.trim()) segments.push(normalized);
      continue;
    }
    const lines = paragraph.split("\n");
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index]!;
      if (!line.trim()) continue;
      segments.push(index === 0 ? line : ` ${line}`);
    }
  }
  return segments;
}

function markdownThreadFindText(
  markdown: string,
  userMessage = false,
  cwd?: string,
  skills: readonly InlineSkill[] = [],
  lineBreaks = false,
  windowsDrivePaths?: boolean,
  homeDirectory?: string,
): string[] {
  const fast = plainTextThreadFindSegments(markdown, userMessage || lineBreaks);
  if (fast !== null) return fast;
  const processor = userMessage
    ? (userProcessor ??= createUserProcessor())
    : lineBreaks
      ? (assistantBreaksProcessor ??= assistantTextProcessor(true, true))
      : (assistantProcessor ??= assistantTextProcessor(false, true));
  const tree = processor.runSync(processor.parse(markdown), { value: markdown });
  const paths = [
    ...extractMarkdownLinkHrefs(renderCodexInlineDirectivesAsMarkdown(markdown, { gfm: true })).map(
      (href) => encodeMarkdownLinkBoundaryWhitespace(href, true),
    ),
    ...extractInlineCodeSpans(markdown).flatMap((span) =>
      windowsDrivePaths === false && isWindowsDrivePath(span)
        ? []
        : (inlineCodeFilePathCandidate(span) ?? []),
    ),
  ].flatMap((href) => {
    const target = resolveMarkdownFileLink(href, cwd, cwd, homeDirectory)?.targetPath;
    return target ? [splitFilePathPosition(target).path] : [];
  });
  const parentSuffixes = buildFileLinkParentSuffixByPath(paths);
  const segments: string[] = [];
  let text = "";
  let trimFloor = 0;
  const flush = () => {
    if (text.trim()) segments.push(text);
    text = "";
    trimFloor = 0;
  };
  const breakLine = (next = "") => {
    let end = text.length;
    while (end > trimFloor && (text[end - 1] === " " || text[end - 1] === "\t")) end--;
    text = text.slice(0, end);
    flush();
    text = ` ${next}`;
  };
  const isInline = (n?: TextTree): n is TextTree =>
    Boolean(n && !THREAD_FIND_BLOCK_TAGS.has(n.tagName ?? ""));
  const labelText = (node: TextTree): string =>
    node.value ?? (node.children ?? []).map(labelText).join("");
  const visit = (
    node: TextTree,
    inPre = false,
    inlineSkills = false,
    inAnchor = false,
    rawBreak: "p" | "li" | false = false,
  ) => {
    if (inAnchor && node.tagName === "img" && typeof node.properties?.alt === "string") {
      text += node.properties.alt;
      return;
    }
    const href = node.properties?.href ?? node.properties?.src;
    if (userMessage && typeof href === "string" && parseComposerContextHref(href)) {
      flush();
      return;
    }
    const citation =
      node.tagName === "a" && typeof href === "string" ? parseAssistantCitationHref(href) : null;
    if (citation) {
      text += assistantCitationLabel(citation);
      return;
    }
    {
      let candidate: string | null = null;
      if (node.tagName === "a" && typeof href === "string") {
        candidate = href;
      } else if (
        node.tagName === "code" &&
        !inPre &&
        !inAnchor &&
        (!userMessage || node.properties?.dataInlineCode !== undefined)
      ) {
        candidate = inlineCodeFilePathCandidate(labelText(node));
      }
      const target = candidate
        ? resolveMarkdownFileLink(candidate, cwd, cwd, homeDirectory)?.targetPath
        : null;
      if (
        target &&
        !(
          windowsDrivePaths === false &&
          isWindowsDrivePath(target) &&
          (node.tagName === "code" || node.properties?.dataBareDrivePath !== undefined)
        )
      ) {
        const label = labelText(node);
        if (node.tagName === "a" && candidate && !isMarkdownFileLinkLabel(label, candidate)) {
          node.children?.forEach((child) => visit(child, inPre, false, true, rawBreak));
          if (!/\s$|%20$/iu.test(target)) return;
          text += " ";
        }
        text += fileLinkLabel(splitFilePathPosition(target), parentSuffixes);
        return;
      }
    }
    // Text only screen readers get, such as the footnotes heading, is not shown, so find skips it.
    const { className } = node.properties ?? {};
    if (Array.isArray(className) && className.includes("sr-only")) return;
    const template = artifactTemplateFromHastProperties(node.properties);
    if (template) {
      flush();
      segments.push(
        template.displayName,
        codexArtifactTemplatePresentationLabel(template.artifactKind),
      );
      return;
    }
    const block = THREAD_FIND_BLOCK_TAGS.has(node.tagName ?? "");
    if (block) flush();
    if (node.type === "text" || (userMessage && node.type === "raw")) {
      let value = node.value ?? "";
      if (inlineSkills) {
        let cursor = 0;
        let rendered = "";
        for (const { start, end, skill } of matchInlineSkills(value, skills)) {
          rendered += value.slice(cursor, start) + formatProviderSkillDisplayName(skill);
          cursor = end;
        }
        value = rendered + value.slice(cursor);
      }
      const mode = rawBreak || (recoveredParagraphHtml.has(node) ? "p" : false);
      if (mode && node.type === "raw") {
        const [first, ...rest] = value.split(/\r\n|\r|\n/);
        text += first!;
        for (const line of rest) breakLine(mode === "p" ? line.replace(/^[ \t]+/, "") : line);
      } else text += inPre ? value : value.replace(/\r\n|\r|\n/g, " ");
    }
    const renderSkills =
      node.tagName === "code" || node.tagName === "a"
        ? false
        : inlineSkills ||
          node.tagName === "p" ||
          node.tagName === "li" ||
          node.tagName === "th" ||
          node.tagName === "td";
    // Footnote and recovered over-indented <li> nodes skip direct-child breakLines in wordsHast.ts.
    const isLi =
      userMessage &&
      node.tagName === "li" &&
      !recoveredListItems.has(node) &&
      !String(node.properties?.id ?? "").startsWith("user-content-fn-");
    const childBreak =
      (userMessage && (node.tagName === "p" || node.tagName === "h1" || node.tagName === "h2")) ||
      (rawBreak && !block)
        ? "p"
        : false;
    node.children?.forEach((child, i, children) => {
      const [prev, next] = [children[i - 1], children[i + 1]];
      if (isLi && child.type === "text" && child.value === "\n" && isInline(prev) && isInline(next))
        if (listItemHtml.has(prev) || listItemHtml.has(next)) return breakLine();
      visit(
        child,
        inPre || node.tagName === "pre",
        renderSkills,
        inAnchor || node.tagName === "a",
        isLi ? (listItemHtml.has(child) ? "li" : "p") : childBreak,
      );
      if (child.type === "element") trimFloor = text.length;
    });
    if (block) flush();
  };
  visit(tree);
  flush();
  return segments;
}

/** Plans render `$skill` tokens literally (no skill chips), so they are indexed as written. */
export function searchablePlanSegments(
  markdown: string,
  cwd?: string,
  windowsDrivePaths?: boolean,
  homeDirectory?: string,
): readonly string[] {
  return [
    proposedPlanTitle(markdown) ?? "Proposed plan",
    ...markdownThreadFindText(
      stripDisplayedPlanMarkdown(markdown),
      false,
      cwd,
      [],
      false,
      windowsDrivePaths,
      homeDirectory,
    ),
  ];
}

export function searchableMessageSegments(
  message: Pick<OrchestrationV2ConversationMessage, "role" | "text" | "streaming" | "context">,
  cwd?: string,
  skills: readonly InlineSkill[] = [],
  windowsDrivePaths?: boolean,
  homeDirectory?: string,
): readonly string[] | null {
  if (message.role === "user") {
    // Clients hide this prompt, so find must not match text nobody can see.
    if (isAttachmentOnlyBootstrapPrompt(message.text)) return [];
    const text = message.context ? message.text : upgradeLegacyContextMessage(message.text).text;
    return markdownThreadFindText(text, true, cwd, skills, false, windowsDrivePaths, homeDirectory);
  }
  if (message.role !== "assistant") return null;
  const text =
    !message.streaming && message.text.trim().length === 0 ? "(empty response)" : message.text;
  return markdownThreadFindText(
    blankCodexQuestionFences(text),
    false,
    cwd,
    skills,
    shouldPreserveAssistantLineBreaks(message.text),
    windowsDrivePaths,
    homeDirectory,
  );
}
