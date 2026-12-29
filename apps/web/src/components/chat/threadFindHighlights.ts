import { findThreadSearchOccurrences } from "@t3tools/shared/threadSearch";
import { useEffect, useEffectEvent, useRef } from "react";
import { THREAD_FIND_BLOCK_TAGS } from "@t3tools/shared/threadFindBlockTags";

const THREAD_FIND_HIGHLIGHT_NAME = "t3-thread-find";
const THREAD_FIND_ACTIVE_HIGHLIGHT_NAME = "t3-thread-find-active";

const THREAD_FIND_TEXT_SELECTOR = "[data-thread-find-text]";
const THREAD_FIND_IGNORE_SELECTOR = "[data-thread-find-ignore]";

interface ThreadFindRange {
  readonly rowId: string;
  readonly occurrence: number;
  readonly range: Range;
}

interface FindRunNode {
  readonly node: Node;
  readonly start: number;
  readonly end: number;
  /** The DOM offset of each character of the node's shown text, when the two differ in length. */
  readonly domOffsets: readonly number[] | null;
}

/** A stretch of shown text that a phrase can match inside, with the text nodes that hold it. */
export interface FindRun {
  readonly text: string;
  readonly nodes: readonly FindRunNode[];
}

const COLLAPSIBLE_SPACE = /[ \t\n\r\f]/;

// Spaces collapse unless white-space preserves them; a detached element has no style and collapses.
const collapsesSpaces = (element: Element | null) =>
  element !== null && !/^(pre|pre-wrap|break-spaces)$/.test(getComputedStyle(element).whiteSpace);

// A text node's shown text: line breaks read as spaces, and collapsed space runs as one space.
function shownText(value: string, collapse: boolean, afterSpace: boolean) {
  if (!collapse && !value.includes("\r\n")) {
    return { text: value.replace(/\n/g, " "), domOffsets: null };
  }
  let text = "";
  const domOffsets: number[] = [];
  let space = afterSpace;
  for (let index = 0; index < value.length; index++) {
    const domOffset = index;
    let char = value[index]!;
    if (char === "\r" && value[index + 1] === "\n") {
      index++;
      char = "\n";
    }
    if (collapse && COLLAPSIBLE_SPACE.test(char)) {
      if (space) continue;
      space = true;
      char = " ";
    } else {
      space = false;
      if (char === "\n") char = " ";
    }
    text += char;
    domOffsets.push(domOffset);
  }
  domOffsets.push(value.length);
  return { text, domOffsets: text.length === value.length ? null : domOffsets };
}

/**
 * One element's shown text as runs. A phrase can cross inline elements but not blocks.
 * `collapseSpaces` reads whitespace runs as the one space the browser shows.
 */
export function collectFindRuns(
  scope: Element,
  collapseSpaces = false,
  includeMath = false,
): FindRun[] {
  const runs: FindRun[] = [];
  let text = "";
  let afterSpace = false;
  let nodes: FindRunNode[] = [];
  const flush = () => {
    if (nodes.length > 0) runs.push({ text, nodes });
    text = "";
    afterSpace = false;
    nodes = [];
  };
  const visit = (node: Node, inPre = false) => {
    const element = node.nodeType === 1 ? (node as Element) : null;
    const math = includeMath && element?.hasAttribute("data-markdown-math") === true;
    if (node.nodeType === 3 || math) {
      const standaloneDisplay =
        math &&
        element.getAttribute("data-markdown-math") === "display" &&
        element.parentElement?.tagName.toLowerCase() !== "p";
      if (standaloneDisplay) flush();
      const value = math
        ? (element.getAttribute("data-thread-find-math") ??
          element.querySelector("svg")?.getAttribute("aria-label") ??
          "")
        : (node.nodeValue ?? "");
      const parts = math && value.includes("\u001e") ? value.split("\u001e") : [value];
      for (let index = 0; index < parts.length; index++) {
        if (index > 0) flush();
        const part = parts[index]!;
        if (part.length > 0 || !math) {
          const start = text.length;
          const canCollapse = collapseSpaces && !inPre;
          const collapse =
            canCollapse &&
            (/[\t\r\f]|[ \n]{2}/.test(part) ||
              (afterSpace && COLLAPSIBLE_SPACE.test(part[0] ?? ""))) &&
            collapsesSpaces(node.parentElement);
          const shown = inPre
            ? { text: part, domOffsets: null }
            : shownText(part, collapse, afterSpace);
          // Checking the accumulated text would make V8 flatten the whole run for each token.
          if (canCollapse && shown.text.length > 0) afterSpace = shown.text.endsWith(" ");
          text += shown.text;
          nodes.push({ node, start, end: text.length, domOffsets: math ? null : shown.domOffsets });
        }
      }
      if (standaloneDisplay) flush();
      return;
    }
    if (element?.matches("svg")) return;
    if (element?.matches(`${THREAD_FIND_IGNORE_SELECTOR}, [role="toolbar"], .sr-only`)) {
      flush();
      return;
    }
    const tag = element?.tagName.toLowerCase() ?? "";
    const block = THREAD_FIND_BLOCK_TAGS.has(tag);
    if (block) flush();
    // A highlighted code block can have thousands of short token spans. Walk the
    // sibling chain directly instead of asking every node for a live NodeList.
    for (let child = node.firstChild; child; child = child.nextSibling) {
      visit(child, inPre || tag === "pre");
    }
    if (block) flush();
  };
  visit(scope);
  flush();
  return runs;
}

const mathByRange = new WeakMap<Range, readonly HTMLElement[]>();

// Formulas take a wrapper tint instead of ::highlight, which paints over SVG glyphs.
function splitMathRange(range: Range) {
  const math = mathByRange.get(range);
  if (!math) return { text: [range], math: [] as readonly HTMLElement[] };
  if (range.startContainer === range.endContainer && range.endOffset - range.startOffset === 1) {
    return { text: [] as Range[], math };
  }
  const text: Range[] = [];
  let rest = range.cloneRange();
  for (const element of math) {
    rest.setEndBefore(element);
    if (!rest.collapsed) text.push(rest);
    rest = range.cloneRange();
    rest.setStartAfter(element);
  }
  if (!rest.collapsed) text.push(rest);
  return { text, math };
}

/** The DOM range of `length` characters at `offset` of a run's text. */
export function findRunRange(run: FindRun, offset: number, length: number): Range | null {
  const { nodes } = run;
  // The first node from `from` whose end is past `position`, or at it when `inclusive`.
  const nodeAt = (position: number, from: number, inclusive: boolean) => {
    let low = from;
    let high = nodes.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      const { end } = nodes[mid]!;
      if (inclusive ? end >= position : end > position) high = mid;
      else low = mid + 1;
    }
    return low;
  };
  const startIndex = nodeAt(offset, 0, false);
  const endIndex = nodeAt(offset + length, startIndex, true);
  const start = nodes[startIndex];
  const end = nodes[endIndex];
  if (!start || !end) return null;
  const domOffset = (entry: FindRunNode, position: number) =>
    entry.domOffsets?.[position - entry.start] ?? position - entry.start;
  const range = new Range();
  if (start.node.nodeType === 1) range.setStartBefore(start.node);
  else range.setStart(start.node, domOffset(start, offset));
  if (end.node.nodeType === 1) range.setEndAfter(end.node);
  else range.setEnd(end.node, domOffset(end, offset + length));
  let math: HTMLElement[] | null = null;
  for (let index = startIndex; index <= endIndex; index++) {
    const node = nodes[index]!.node;
    if (node.nodeType === 1) (math ??= []).push(node as HTMLElement);
  }
  if (math) mathByRange.set(range, math);
  return range;
}

export function collectThreadFindRanges(container: HTMLElement, query: string): ThreadFindRange[] {
  if (query.length === 0) return [];

  const ranges: ThreadFindRange[] = [];
  const occurrenceByRowId = new Map<string, number>();

  for (const scope of container.querySelectorAll(THREAD_FIND_TEXT_SELECTOR)) {
    if (scope.parentElement?.closest(THREAD_FIND_TEXT_SELECTOR)) continue;
    const rowId = scope.closest("[data-timeline-row-id]")?.getAttribute("data-timeline-row-id");
    if (!rowId) continue;
    for (const run of collectFindRuns(scope, false, true)) {
      const lengths: number[] = [];
      const offsets = findThreadSearchOccurrences(run.text, query, lengths);
      for (const [index, offset] of offsets.entries()) {
        const range = findRunRange(run, offset, lengths[index]!);
        if (!range) continue;
        const occurrence = occurrenceByRowId.get(rowId) ?? 0;
        ranges.push({ rowId, occurrence, range });
        occurrenceByRowId.set(rowId, occurrence + 1);
      }
    }
  }
  return ranges;
}

const FOLD_SELECTOR = "[hidden], [data-thread-find-fold]";

const rangeElement = (node: Node): Element | null =>
  node.nodeType === 1 ? (node as Element) : node.parentElement;

function foldsHiding(range: Range, container: HTMLElement): Element[] {
  const folds: Element[] = [];
  for (
    let fold = rangeElement(range.startContainer)?.closest(FOLD_SELECTOR);
    fold && container.contains(fold);
    fold = fold.parentElement?.closest(FOLD_SELECTOR)
  ) {
    if (
      fold.hasAttribute("hidden") ||
      range.getBoundingClientRect().bottom > fold.getBoundingClientRect().bottom
    )
      folds.push(fold);
  }
  return folds;
}

/**
 * Where a match is in its row, for choosing the first one in view. A match without a box, or in a
 * `[hidden]` fold, is where the nearest rendered element around it is. The fold comes first:
 * Chromium gives text in `hidden="until-found"` the box it would have if the fold were open.
 */
export function findMatchRect(range: Range, row: Element): DOMRect {
  const start = rangeElement(range.startContainer);
  let fold: Element | null = null;
  for (let element = start; element && element !== row; element = element.parentElement) {
    if (element.hasAttribute("hidden")) fold = element;
  }
  if (!fold && range.getClientRects().length > 0) return range.getBoundingClientRect();
  let box = fold ? fold.parentElement : start;
  while (box && box !== row && box.getClientRects().length === 0) box = box.parentElement;
  return (box ?? row).getBoundingClientRect();
}

/** Asks the folds hiding a match to open; true when the match was hidden. */
export function revealFolded(range: Range, container: HTMLElement): boolean {
  const folds = foldsHiding(range, container);
  for (const fold of folds) fold.dispatchEvent(new Event("beforematch"));
  return folds.length > 0;
}

function affectsSearchableText(record: MutationRecord): boolean {
  if (record.type === "attributes") return true;
  const target =
    record.target.nodeType === 1 ? (record.target as Element) : record.target.parentElement;
  if (target?.closest(THREAD_FIND_TEXT_SELECTOR)) return true;
  const touchesScope = (node: Node) =>
    node.nodeType === 1 &&
    ((node as Element).matches(THREAD_FIND_TEXT_SELECTOR) ||
      (node as Element).querySelector(THREAD_FIND_TEXT_SELECTOR) !== null);
  return [...record.addedNodes, ...record.removedNodes].some(touchesScope);
}

export function useThreadFindHighlights(input: {
  readonly container: HTMLElement | null;
  readonly query: string;
  readonly activeRowId: string | null;
  readonly activeOccurrence: number;
  readonly navigationId: number;
  readonly onActiveRange: (range: Range | null) => void;
}): void {
  const { container, query, activeRowId, activeOccurrence, navigationId, onActiveRange } = input;

  const rangesRef = useRef<readonly ThreadFindRange[]>([]);
  const paintRef = useRef<ReturnType<typeof makeThreadFindHighlightPainter> | null>(null);
  // The observer repaints with whichever match is selected when text changes.
  const readSelection = useEffectEvent(() => ({
    activeRowId,
    activeOccurrence,
    navigationId,
    onActiveRange,
  }));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- paints CSS Highlight ranges for the query, repainting on DOM mutations, and clears them on cleanup
  useEffect(() => {
    if (typeof CSS === "undefined" || !CSS.highlights || typeof Highlight === "undefined") {
      readSelection().onActiveRange(null);
      return;
    }
    const clearHighlights = () => {
      CSS.highlights.delete(THREAD_FIND_HIGHLIGHT_NAME);
      CSS.highlights.delete(THREAD_FIND_ACTIVE_HIGHLIGHT_NAME);
    };
    rangesRef.current = [];
    if (!container || query.length === 0) {
      readSelection().onActiveRange(null);
      clearHighlights();
      return;
    }

    const cache = new Map<Element, readonly ThreadFindRange[]>();
    const paint = makeThreadFindHighlightPainter(container);
    paintRef.current = paint;
    const repaint = () => {
      const rows = new Set(container.querySelectorAll("[data-timeline-row-id]"));
      const ranges: ThreadFindRange[] = [];
      for (const row of rows) {
        let matches = cache.get(row);
        if (
          !matches ||
          matches.some(
            ({ range }) => !row.contains(range.startContainer) || !row.contains(range.endContainer),
          )
        ) {
          matches = collectThreadFindRanges(row as HTMLElement, query);
          cache.set(row, matches);
        }
        for (const match of matches) ranges.push(match);
      }
      for (const row of cache.keys()) if (!rows.has(row)) cache.delete(row);
      rangesRef.current = ranges;
      paint(ranges, readSelection());
    };
    let frame: number | null = null;
    const observer = new MutationObserver((mutations) => {
      // Ignore timer and status mutations outside searchable text and folds.
      const relevant = mutations.filter(affectsSearchableText);
      if (relevant.length === 0) return;
      for (const mutation of relevant) {
        const target =
          mutation.target.nodeType === 1
            ? (mutation.target as Element)
            : mutation.target.parentElement;
        const row = target?.closest("[data-timeline-row-id]");
        if (row) cache.delete(row);
      }
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        repaint();
      });
    });
    observer.observe(container, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: [
        "data-wrap",
        "hidden",
        "data-thread-find-fold",
        "data-timeline-row-id",
        "data-thread-find-text",
        "data-thread-find-ignore",
        "data-thread-find-math",
      ],
    });
    // Revealing the first match can synchronously mount or recycle list rows.
    repaint();
    return () => {
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
      cache.clear();
      paintRef.current?.clear?.();
      paintRef.current = null;
      rangesRef.current = [];
      clearHighlights();
    };
  }, [container, query]);

  // onActiveRange is read at paint time: its identity follows the caller's
  // layout inputs, and repainting the active highlight for those is wasted work.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- repaints the active CSS Highlight range when the selected match changes
  useEffect(() => {
    paintRef.current?.(rangesRef.current, {
      activeRowId,
      activeOccurrence,
      navigationId,
      onActiveRange: readSelection().onActiveRange,
    });
  }, [activeOccurrence, activeRowId, navigationId]);
}

function makeThreadFindHighlightPainter(container: HTMLElement) {
  let previousRanges: readonly ThreadFindRange[] | null = null;
  const rangesByRow = new Map<string, Range[]>();
  const inactive = new Highlight();
  const active = new Highlight();
  const opened = new WeakSet<Element>();
  let shownKey: string | null = null;
  let previousActive: Range | null = null;
  const mathCounts = new Map<HTMLElement, number>();
  const activeMath = new Set<HTMLElement>();
  const syncMath = (element: HTMLElement) => {
    if (activeMath.has(element)) element.dataset.threadFindMatch = "active";
    else if (mathCounts.get(element)) element.dataset.threadFindMatch = "match";
    else delete element.dataset.threadFindMatch;
  };
  const changeInactive = (range: Range, on: boolean) => {
    const parts = splitMathRange(range);
    for (const part of parts.text) {
      if (on) inactive.add(part);
      else inactive.delete(part);
    }
    for (const element of parts.math) {
      const next = (mathCounts.get(element) ?? 0) + (on ? 1 : -1);
      if (next > 0) mathCounts.set(element, next);
      else mathCounts.delete(element);
      syncMath(element);
    }
  };
  const clearActiveMath = () => {
    for (const element of activeMath) {
      activeMath.delete(element);
      syncMath(element);
    }
  };
  const setActive = (range: Range | null) => {
    active.clear();
    clearActiveMath();
    if (!range) return;
    const parts = splitMathRange(range);
    for (const part of parts.text) active.add(part);
    for (const element of parts.math) {
      activeMath.add(element);
      syncMath(element);
    }
  };
  CSS.highlights.set(THREAD_FIND_HIGHLIGHT_NAME, inactive);
  CSS.highlights.set(THREAD_FIND_ACTIVE_HIGHLIGHT_NAME, active);
  const paint = (
    ranges: readonly ThreadFindRange[],
    selection: Pick<
      Parameters<typeof useThreadFindHighlights>[0],
      "activeRowId" | "activeOccurrence" | "navigationId" | "onActiveRange"
    >,
  ) => {
    if (previousRanges !== ranges) {
      previousRanges = ranges;
      previousActive = null;
      rangesByRow.clear();
      inactive.clear();
      setActive(null);
      for (const element of mathCounts.keys()) delete element.dataset.threadFindMatch;
      mathCounts.clear();
      for (const match of ranges) {
        const row = rangesByRow.get(match.rowId) ?? [];
        row[match.occurrence] = match.range;
        rangesByRow.set(match.rowId, row);
        if (foldsHiding(match.range, container).length === 0) changeInactive(match.range, true);
      }
    }
    if (previousActive && foldsHiding(previousActive, container).length === 0)
      changeInactive(previousActive, true);
    let selected =
      selection.activeRowId === null
        ? null
        : (rangesByRow.get(selection.activeRowId)?.[selection.activeOccurrence] ?? null);
    if (!selected && selection.activeRowId !== null) {
      const visual = container.querySelector(
        `[data-timeline-row-id="${CSS.escape(selection.activeRowId)}"] [data-thread-find-visual]`,
      );
      if (visual) {
        selected = container.ownerDocument.createRange();
        selected.selectNode(visual);
      }
    }
    active.clear();
    clearActiveMath();
    if (selected) changeInactive(selected, false);
    previousActive = selected;
    const key = `${selection.navigationId}:${selection.activeRowId}:${selection.activeOccurrence}`;
    const folds = selected ? foldsHiding(selected, container) : [];
    for (const fold of folds) {
      if (shownKey === key && opened.has(fold)) continue;
      opened.add(fold);
      fold.dispatchEvent(new Event("beforematch"));
    }
    if (folds.length > 0) {
      selection.onActiveRange(null);
    } else {
      if (selected) {
        setActive(selected);
        shownKey = key;
      }
      selection.onActiveRange(selected);
    }
  };
  const clear = () => {
    inactive.clear();
    active.clear();
    clearActiveMath();
    for (const element of mathCounts.keys()) delete element.dataset.threadFindMatch;
    mathCounts.clear();
    previousRanges = null;
    previousActive = null;
    rangesByRow.clear();
  };
  return Object.assign(paint, { clear });
}
