import { useTranslation } from "../../i18n";
import type { CSSProperties } from "react";
import type { ServerProviderSkill } from "@t3tools/contracts";
import { preloadPatchFile } from "@pierre/diffs/ssr";
import { useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect, useRef, useState } from "react";
import {
  ComposerPromptEditorTiptap as ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "../ComposerPromptEditorTiptap";
import { EMPTY_COMPOSER_CONTEXT_RECORDS } from "../composerContextPresentation";
import { terminalThemeFromApp } from "../ThreadTerminalDrawer";
import { useRenderedAppearance, useTheme } from "../../hooks/useTheme";
import { DEFAULT_COMPOSER_PLACEHOLDER } from "../../composerPlaceholder";
import {
  appearanceFontStack,
  DEFAULT_CODE_FONT_STACK,
  DEFAULT_SANS_FONT_STACK,
} from "../../appearanceFonts";
import { useDiffThemeName, type DiffThemeName } from "../../lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "../../lib/syntaxHighlighting";
import { resolveShortcutCommand } from "~/keybindings";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { GhosttyTerminalSurface } from "~/terminal/ghostty/surface";
import { Skeleton } from "../ui/skeleton";

const PREVIEW_SKILLS: ReadonlyArray<ServerProviderSkill> = [
  { name: "frontend-design", path: ".agents/skills/frontend-design/SKILL.md", enabled: true },
];

const PROMPT_PREVIEW_LINK = "[surface.test.ts](apps/web/src/terminal/ghostty/surface.test.ts)";

type FontPreviewProps = {
  readonly family?: string;
  readonly size?: number;
};

function noop() {}

export function PromptFontPreview({ family, size }: FontPreviewProps = {}) {
  const { t } = useTranslation();
  const editorRef = useRef<ComposerPromptEditorHandle>(null);
  const defaultPrompt = t("Use $frontend-design to fix {link} and align the header.", {
    link: PROMPT_PREVIEW_LINK,
  });
  const [prompt, setPrompt] = useState(defaultPrompt);
  const [cursor, setCursor] = useState(defaultPrompt.length);
  const [promptSource, setPromptSource] = useState(defaultPrompt);
  if (promptSource !== defaultPrompt) {
    setPromptSource(defaultPrompt);
    if (prompt === promptSource) {
      setPrompt(defaultPrompt);
      setCursor(defaultPrompt.length);
    }
  }
  const onChange = (nextValue: string, nextCursor: number) => {
    setPrompt(nextValue);
    setCursor(nextCursor);
  };
  const fontStack =
    family !== undefined ? appearanceFontStack(family, DEFAULT_SANS_FONT_STACK) : undefined;
  const previewStyle = {
    ...(fontStack !== undefined ? { "--font-composer": fontStack, fontFamily: fontStack } : {}),
    ...(size !== undefined
      ? {
          "--font-size-prompt": `${size}px`,
          "--font-size-prompt-touch": `max(${size}px, 16px)`,
          fontSize: `${size}px`,
        }
      : {}),
  } as CSSProperties;
  return (
    <div
      className="min-w-0 max-w-full overflow-hidden rounded-md border border-border/60 bg-background px-2 py-1"
      style={previewStyle}
    >
      <ComposerPromptEditor
        ariaLabel={t("Prompt font preview")}
        editorRef={editorRef}
        value={prompt}
        cursor={cursor}
        contextRecords={EMPTY_COMPOSER_CONTEXT_RECORDS}
        skills={PREVIEW_SKILLS}
        disabled={false}
        placeholder={t(DEFAULT_COMPOSER_PLACEHOLDER)}
        className="max-h-24"
        onChange={onChange}
        onPaste={noop}
      />
    </div>
  );
}

const DIFF_PREVIEW_PATCH = [
  "diff --git a/src/formatUser.ts b/src/formatUser.ts",
  "--- a/src/formatUser.ts",
  "+++ b/src/formatUser.ts",
  "@@ -1,3 +1,3 @@",
  " export function formatUser(user: User) {",
  "-  return user.name.toUpperCase();",
  "+  return `${user.name} <${user.email}>`; // 0O 1lI",
  " }",
  "",
].join("\n");

// FileDiff remounts can retain unhighlighted frames after a race; use static highlighted HTML in shadow DOM.
function loadDiffPreviewHtml(theme: DiffThemeName): Promise<readonly string[]> {
  return preloadPatchFile({
    patch: DIFF_PREVIEW_PATCH,
    options: {
      diffStyle: "unified",
      overflow: "wrap",
      disableFileHeader: true,
      theme,
      preferredHighlighter: PREFERRED_HIGHLIGHTER,
    },
  }).then((results) => results.map((result) => result.prerenderedHTML));
}

// Unlayered shadow-root rules override Pierre surfaces with app code tokens to match the diff panel.
const DIFF_PREVIEW_THEME_BRIDGE = `
  :host {
    color: var(--code-foreground);
    background-color: var(--code-background);
    --diffs-fg: var(--code-foreground);
    --diffs-bg: var(--code-background);
    --diffs-light-bg: var(--code-background);
    --diffs-dark-bg: var(--code-background);
  }
  [data-diffs-header] {
    background-color: var(--code-background);
    color: var(--code-foreground);
  }
`;

// Each host is keyed by its html, so the ref callback runs once per document.
// React detaches a cleanup-less ref callback with null when an appearance switch drops the host.
function StaticDiffHtml({ html }: { html: string }) {
  const attachHtml = (host: HTMLDivElement | null) => {
    if (host === null) return;
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    shadow.innerHTML = html;
    const bridge = document.createElement("style");
    bridge.textContent = DIFF_PREVIEW_THEME_BRIDGE;
    shadow.append(bridge);
  };
  return <div ref={attachHtml} className="block min-w-0 max-w-full overflow-hidden" />;
}

const diffPreviewHtmlAtom = Atom.family((theme: DiffThemeName) =>
  Atom.make(Effect.promise(() => loadDiffPreviewHtml(theme))).pipe(
    Atom.keepAlive,
    Atom.withLabel(`settings-diff-preview:${theme}`),
  ),
);

export function CodeFontPreview({ family, size }: FontPreviewProps = {}) {
  const resolvedTheme = useRenderedAppearance();
  const loadedHtml = AsyncResult.getOrElse(
    useAtomValue(diffPreviewHtmlAtom(useDiffThemeName(resolvedTheme))),
    () => null,
  );
  // An appearance switch keeps the previous theme's preview up while the new one renders.
  const [htmlByFile, setHtmlByFile] = useState(loadedHtml);
  if (loadedHtml !== null && loadedHtml !== htmlByFile) setHtmlByFile(loadedHtml);
  const fontStack =
    family !== undefined ? appearanceFontStack(family, DEFAULT_CODE_FONT_STACK) : undefined;
  const previewStyle = {
    ...(fontStack !== undefined
      ? {
          "--font-mono": fontStack,
          "--diffs-font-family": fontStack,
          fontFamily: fontStack,
        }
      : {}),
    ...(size !== undefined
      ? {
          "--diffs-font-size": `${size}px`,
          "--font-size-code": `${size}px`,
          fontSize: `${size}px`,
        }
      : {}),
  } as CSSProperties;
  if (htmlByFile === null)
    return (
      <div
        className="min-w-0 max-w-full overflow-hidden rounded-md border border-border/60 bg-background p-2"
        style={previewStyle}
      >
        <Skeleton height="4.5rem" />
      </div>
    );
  return (
    <div
      className="min-w-0 max-w-full space-y-2 overflow-hidden rounded-md border border-border/60 bg-background"
      style={previewStyle}
    >
      {htmlByFile.map((html) => (
        <StaticDiffHtml key={html} html={html} />
      ))}
    </div>
  );
}

const TERMINAL_PROMPT =
  "\x1b[1;32m→\x1b[0m \x1b[1;36mt3code\x1b[0m \x1b[1;34mgit:(\x1b[1;31mmain\x1b[1;34m)\x1b[0m \x1b[1;33m✗\x1b[0m ";
const TERMINAL_PREVIEW_TRANSCRIPT =
  `${TERMINAL_PROMPT}vpr dev\r\n` +
  "  \x1b[1;32mVITE\x1b[0m \x1b[32mv7.1.1\x1b[0m  \x1b[2mready in\x1b[0m \x1b[1m1.24s\x1b[0m\r\n" +
  "  \x1b[32m→\x1b[0m  \x1b[2mLocal:\x1b[0m  \x1b[4;36mhttp://127.0.0.1:5173/\x1b[0m\r\n" +
  "  \x1b[32m✓ 85 passed\x1b[0m  \x1b[33m△ 2 warnings\x1b[0m\r\n" +
  "\r\n" +
  TERMINAL_PROMPT;
const TERMINAL_PREVIEW_ROWS = TERMINAL_PREVIEW_TRANSCRIPT.split("\r\n").length;

function previewTerminalFont(family: string, size: number): { family?: string; size: number } {
  const trimmed = family.trim();
  return trimmed.length > 0 ? { family: trimmed, size } : { size };
}

export function TerminalFontPreview({ family, size }: { family: string; size: number }) {
  const { t } = useTranslation();
  const mountRef = useRef<HTMLDivElement>(null);
  const [surface, setSurface] = useState<GhosttyTerminalSurface | null>(null);
  const [initialFont] = useState(() => previewTerminalFont(family, size));
  const { theme, resolvedTheme } = useTheme();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);

  // The box grows with the font so the whole transcript shows without scrolling.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies the font to the Ghostty preview surface and resizes its DOM box to fit the rows
  useEffect(() => {
    if (!surface) return;
    void surface.setFont(previewTerminalFont(family, size)).then(() => {
      const mount = mountRef.current;
      if (!mount) return;
      // The border sits inside the box's height and is not part of the terminal's grid.
      const border = mount.offsetHeight - mount.clientHeight;
      mount.style.height = `${surface.heightForRows(TERMINAL_PREVIEW_ROWS) + border}px`;
      surface.fit();
    });
  }, [surface, family, size]);

  // Palette changes may preserve light/dark mode; re-read terminal tokens for every theme change.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes theme tokens read from the DOM's computed styles into the Ghostty preview surface
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount || !surface) return;
    surface.setTheme(terminalThemeFromApp(mount));
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The tokens come from the DOM's computed styles, which a theme change rewrites.
  }, [surface, theme, resolvedTheme]);

  const mountSurface = (mount: HTMLDivElement) => {
    mountRef.current = mount;
    let cancelled = false;
    let created: GhosttyTerminalSurface | null = null;
    let lineLength = 0;

    const echo = (data: string) => {
      if (!created) return;
      if (data === "\r") {
        created.write(`\r\n${TERMINAL_PROMPT}`);
        lineLength = 0;
        return;
      }
      if (data === "\x7f" || data === "\b") {
        if (lineLength > 0) {
          created.write("\b \b");
          lineLength -= 1;
        }
        return;
      }
      if (data.startsWith("\x1b")) return;
      const printable = [...data]
        .filter((character) => character >= " " && character !== "\x7f")
        .join("");
      if (printable.length === 0) return;
      created.write(printable);
      lineLength += printable.length;
    };

    void GhosttyTerminalSurface.create(mount, {
      theme: terminalThemeFromApp(mount),
      font: initialFont,
      onData: echo,
      onResize: noop,
      onSelectionChange: noop,
      beforeKey: (event) =>
        event.key !== "Tab" &&
        event.key !== "Escape" &&
        resolveShortcutCommand(event, keybindings, {
          context: { terminalFocus: true, terminalOpen: true },
        }) === null,
      onLinkActivate: noop,
    }).then((next) => {
      if (cancelled) {
        next.dispose();
        return;
      }
      created = next;
      next.write(TERMINAL_PREVIEW_TRANSCRIPT);
      setSurface(next);
    });

    return () => {
      cancelled = true;
      created?.dispose();
      mountRef.current = null;
      setSurface(null);
    };
  };

  return (
    <div
      ref={mountSurface}
      // The preview fits its transcript; wheel input belongs to the Settings page.
      onWheelCapture={(event) => event.stopPropagation()}
      className="relative h-24 w-full min-w-0 max-w-full overflow-hidden rounded-md border border-border/60 bg-background"
      aria-label={t("Terminal font preview")}
    />
  );
}
