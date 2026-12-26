import type { CodeViewItem, File as FileInstance, FileDiff, PostRenderPhase } from "@pierre/diffs";
import type { CodeViewHandle } from "@pierre/diffs/react";
import { type ClipboardEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";

import { StyledDiffCodeView } from "~/components/diffs/StyledDiffCodeView";
import { useClientSettings } from "~/hooks/useSettings";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { useDiffThemeName } from "~/lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";

import { FILE_LINK_REVEAL_UNSAFE_CSS, isScopedSelectAllEvent } from "./fileSurfaceChrome";
import {
  type FileSelectionPlacement,
  FileSelectionToolbar,
  type ResolvedFileSelection,
  resolveMountedLineSelectionPlacement,
  resolveVisibleSelectionPlacement,
} from "./FileSelectionToolbar";
import {
  fileRows,
  isEditableOrSearchTarget,
  isEditableTarget,
  SourceSelection,
} from "./sourceSelection";

export interface ReadOnlySourceQuoteSelection {
  readonly startLine: number;
  readonly endLine: number;
  readonly contents: string;
}

function eventElement(node: EventTarget | null): Element | null {
  return node !== null && typeof node === "object" && "nodeType" in node && node.nodeType === 1
    ? (node as Element)
    : null;
}

// The diff surface fades a file in as it mounts; a preview appears at once, as the editable view does.
const READ_ONLY_SOURCE_UNSAFE_CSS = `${FILE_LINK_REVEAL_UNSAFE_CSS}
[data-file] {
  transition: none;
}
`;

export type ReadOnlySourcePostRender = (
  node: HTMLElement,
  instance: FileInstance<unknown, undefined>,
  phase: PostRenderPhase,
  scrollToLine: (line: number) => boolean,
) => void;

const SOURCE_ITEM_ID = "source";

export default function ReadOnlySourcePreview(props: {
  readonly name: string;
  readonly text: string;
  readonly cacheKey?: string;
  readonly onPostRender?: ReadOnlySourcePostRender;
  /** A preview's own wrap toggle; omitted follows the word wrap setting. */
  readonly wordWrap?: boolean;
  /** Files with more lines than this render without highlighting; omitted keeps Pierre's limit. */
  readonly tokenizeMaxLength?: number;
  readonly onQuoteSelection?: (selection: ReadOnlySourceQuoteSelection) => void;
}) {
  const resolvedTheme = useRenderedAppearance();
  const diffThemeName = useDiffThemeName(resolvedTheme);
  const defaultWordWrap = useClientSettings((settings) => settings.wordWrap);
  const wordWrap = props.wordWrap ?? defaultWordWrap;
  const { text, onPostRender, onQuoteSelection } = props;
  const wrapper = useRef<HTMLDivElement>(null);
  const [scrollContainer, setScrollContainer] = useState<HTMLElement | null>(null);
  const viewer = useRef<CodeViewHandle<unknown, undefined>>(null);
  const [selection] = useState(() => new SourceSelection());
  const rows = fileRows(text);
  // CodeView only re-renders a reused item when its version changes; bump it as streaming or
  // refreshed files update text without remounting and losing scroll position.
  const [sourceRevision, setSourceRevision] = useState({
    text: props.text,
    cacheKey: props.cacheKey,
    version: 0,
  });
  if (sourceRevision.text !== props.text || sourceRevision.cacheKey !== props.cacheKey) {
    setSourceRevision({
      text: props.text,
      cacheKey: props.cacheKey,
      version: sourceRevision.version + 1,
    });
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the document's selection, which only it reports
  useEffect(() => {
    const root = () => wrapper.current?.querySelector("diffs-container")?.shadowRoot;
    const sync = () => {
      const shadowRoot = root();
      if (shadowRoot) selection.sync(shadowRoot, rows);
    };
    // A drag that autoscrolls is usually released outside the preview.
    const release = (event: PointerEvent) => {
      const shadowRoot = root();
      if (shadowRoot) selection.release(event, shadowRoot, rows);
    };
    const doc = wrapper.current?.ownerDocument ?? document;
    const view = doc.defaultView ?? window;
    const element = wrapper.current;
    const allowCopy = (event: Event) => selection.allowCopy(event);
    element?.addEventListener("beforecopy", allowCopy);
    doc.addEventListener("selectionchange", sync);
    view.addEventListener("pointerup", release, true);
    view.addEventListener("pointercancel", release, true);
    return () => {
      element?.removeEventListener("beforecopy", allowCopy);
      doc.removeEventListener("selectionchange", sync);
      view.removeEventListener("pointerup", release, true);
      view.removeEventListener("pointercancel", release, true);
    };
  }, [selection, rows]);
  const copySelection = (event: ClipboardEvent<HTMLDivElement>) => {
    if (isEditableOrSearchTarget(event.nativeEvent)) return;
    const target = eventElement(event.target);
    const root =
      target?.closest("diffs-container")?.shadowRoot ??
      wrapper.current?.querySelector("diffs-container")?.shadowRoot;
    const copied = root ? selection.copy(root, rows) : undefined;
    if (copied === undefined) return;
    event.clipboardData.setData("text/plain", copied);
    event.preventDefault();
  };
  const selectAllSource = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!isScopedSelectAllEvent(event) || isEditableTarget(event.nativeEvent)) return;
    event.preventDefault();
    const root = wrapper.current?.querySelector("diffs-container")?.shadowRoot;
    const pre = root?.querySelector("pre");
    if (!root || !pre || pre.childNodes.length === 0) return;
    selection.selectAll(root, pre, rows);
  };
  const drawSelection = (
    node: HTMLElement,
    instance: FileInstance<unknown, undefined> | FileDiff<unknown, undefined>,
    phase: PostRenderPhase,
  ) => {
    if (phase !== "unmount" && node.shadowRoot) selection.render(node.shadowRoot, rows);
    if (onPostRender && "file" in instance) {
      onPostRender(node, instance, phase, (line) => {
        if (!viewer.current) return false;
        viewer.current.scrollTo({
          type: "line",
          id: SOURCE_ITEM_ID,
          lineNumber: line,
          align: "center",
        });
        return true;
      });
    }
  };
  const items: CodeViewItem<unknown>[] = [
    {
      id: SOURCE_ITEM_ID,
      type: "file",
      version: sourceRevision.version,
      file: {
        name: props.name,
        contents: props.text,
        ...(props.cacheKey ? { cacheKey: props.cacheKey } : {}),
      },
    },
  ];
  const resolveQuoteSelection = (): ResolvedFileSelection | null => {
    if (!scrollContainer) return null;
    const shadowRoot = scrollContainer.querySelector("diffs-container")?.shadowRoot;
    if (!shadowRoot) return null;
    const range = selection.selectedLineRange(shadowRoot, rows);
    if (!range) return null;
    const bounds = scrollContainer.getBoundingClientRect();
    let placement: FileSelectionPlacement | null = null;
    const browserSelection = scrollContainer.ownerDocument.defaultView?.getSelection();
    let composedRange: StaticRange | undefined;
    try {
      composedRange = browserSelection?.getComposedRanges({ shadowRoots: [shadowRoot] })[0];
    } catch {
      composedRange = undefined;
    }
    if (
      composedRange &&
      shadowRoot.contains(composedRange.startContainer) &&
      shadowRoot.contains(composedRange.endContainer)
    ) {
      const domRange = scrollContainer.ownerDocument.createRange();
      try {
        domRange.setStart(composedRange.startContainer, composedRange.startOffset);
        domRange.setEnd(composedRange.endContainer, composedRange.endOffset);
        placement = resolveVisibleSelectionPlacement(bounds, Array.from(domRange.getClientRects()));
      } catch {
        placement = null;
      }
    }
    const resolvedPlacement =
      placement ?? resolveMountedLineSelectionPlacement(shadowRoot, bounds, range);
    return resolvedPlacement ? { range, placement: resolvedPlacement } : null;
  };
  return (
    <div
      ref={wrapper}
      className="contents"
      aria-keyshortcuts="Space Shift+Space"
      onCopy={copySelection}
      onKeyDown={selectAllSource}
      onPointerDown={(event) => {
        if (eventElement(event.target)?.closest("[data-search-panel]")) return;
        const root = event.currentTarget.querySelector("diffs-container")?.shadowRoot;
        selection.press(event.nativeEvent, root ?? undefined, rows);
      }}
      // Scrolling unmounts rows, and a selection made in the same task has not been reported yet.
      onScrollCapture={(event) => {
        const root = event.currentTarget.querySelector("diffs-container")?.shadowRoot;
        if (root) selection.sync(root, rows);
      }}
    >
      <StyledDiffCodeView<unknown>
        // Not keyed on the text: a file that grows or finishes downloading keeps its scroll position.
        key={`${props.name}:${resolvedTheme}`}
        className="file-preview-virtualizer min-h-0 flex-1 overflow-auto"
        items={items}
        viewerRef={viewer}
        containerRef={setScrollContainer}
        unsafeCSSExtra={READ_ONLY_SOURCE_UNSAFE_CSS}
        options={{
          disableFileHeader: true,
          overflow: wordWrap ? "wrap" : "scroll",
          theme: diffThemeName,
          preferredHighlighter: PREFERRED_HIGHLIGHTER,
          ...(props.tokenizeMaxLength === undefined
            ? {}
            : { tokenizeMaxLength: props.tokenizeMaxLength }),
          themeType: resolvedTheme,
          onPostRender: drawSelection,
        }}
      />
      {onQuoteSelection ? (
        <FileSelectionToolbar
          container={scrollContainer}
          resetKey={props.name + ":" + resolvedTheme + ":" + sourceRevision.version}
          resolveSelection={resolveQuoteSelection}
          onQuote={(range) => {
            onQuoteSelection({ ...range, contents: text });
            selection.clear();
            scrollContainer?.ownerDocument.defaultView?.getSelection()?.removeAllRanges();
          }}
        />
      ) : null}
    </div>
  );
}
