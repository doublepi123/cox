import type { CodeViewScrollTarget, SelectionSide } from "@pierre/diffs";
import { describe, expect, it } from "vite-plus/test";

import { createCodeViewFileReveal } from "./useCodeViewFileReveal";

function viewer(initialItems: ReadonlyArray<string>) {
  const items = new Set(initialItems);
  const scrolls: CodeViewScrollTarget[] = [];
  return {
    items,
    scrolls,
    getInstance: () => ({}),
    getItem: (id: string) => (items.has(id) ? {} : undefined),
    scrollTo: (target: CodeViewScrollTarget) => scrolls.push(target),
  };
}

describe("createCodeViewFileReveal", () => {
  it("positions a removed line without expanding the unchanged lines below its hunk", () => {
    const reveal = createCodeViewFileReveal();
    const view = viewer(["a"]);
    const expanded: number[] = [];
    const hunk = { additionStart: 10, additionCount: 2, deletionStart: 10, deletionCount: 6 };
    const instance = {
      getDiffForSearch: () => ({ isPartial: false, hunks: [hunk] }) as never,
      // Like the viewer, a line outside the hunk on its side expands the collapsed gap.
      revealLine: (line: number, side: SelectionSide = "additions") => {
        const [start, count] =
          side === "deletions"
            ? [hunk.deletionStart, hunk.deletionCount]
            : [hunk.additionStart, hunk.additionCount];
        if ((line >= start && line < start + count) || expanded.includes(line)) return false;
        expanded.push(line);
        return true;
      },
      getLinePosition: () => ({ top: 100, height: 20 }),
    };
    reveal.attach({
      ...view,
      getInstance: () => ({ getRenderedItems: () => [{ id: "a", instance }] }),
    });

    const removed = { start: 14, end: 15, side: "deletions" } as const;
    reveal.request("a", removed);
    expect(expanded).toEqual([]);
    expect(view.scrolls).toEqual([{ type: "range", id: "a", range: removed, align: "center" }]);

    const mixed = { start: 15, side: "deletions", end: 30, endSide: "additions" } as const;
    reveal.request("a", mixed);
    expect(expanded).toEqual([30]);
    reveal.flush();
    expect(view.scrolls.at(-1)).toEqual({ type: "range", id: "a", range: mixed, align: "center" });
  });

  it("scrolls at once to a file the viewer holds", () => {
    const reveal = createCodeViewFileReveal();
    const view = viewer(["a"]);
    reveal.attach(view);

    reveal.request("a");

    expect(view.scrolls).toEqual([{ type: "item", id: "a", align: "start" }]);
  });

  it("keeps a missing file pending until a flush finds it, then drops it", () => {
    const reveal = createCodeViewFileReveal();
    const view = viewer([]);
    reveal.attach(view);

    reveal.request("a");
    reveal.flush();
    expect(view.scrolls).toEqual([]);

    view.items.add("a");
    reveal.flush();
    reveal.flush();
    expect(view.scrolls).toHaveLength(1);
  });

  it("applies a reveal asked before the viewer mounted once it holds the file", () => {
    const reveal = createCodeViewFileReveal();
    const view = viewer([]);

    reveal.request("a");
    reveal.attach(view);
    expect(view.scrolls).toEqual([]);

    view.items.add("a");
    reveal.flush();
    expect(view.scrolls).toEqual([{ type: "item", id: "a", align: "start" }]);
  });

  it("drops a pending reveal when its viewer detaches, and positions the next viewer on request", () => {
    const reveal = createCodeViewFileReveal();
    const first = viewer([]);
    const second = viewer(["a"]);
    reveal.attach(first);

    reveal.request("a");
    reveal.attach(null);
    reveal.attach(second);
    reveal.flush();
    expect(second.scrolls).toEqual([]);

    reveal.request("a");
    expect(second.scrolls).toHaveLength(1);

    // The first diff load remounts the viewer right after a range scroll, so it is repeated once.
    const range = { start: 3, end: 4, side: "additions" } as const;
    const remounted = viewer(["a"]);
    reveal.request("a", range);
    reveal.attach(null);
    reveal.attach(remounted);
    reveal.flush();
    expect(remounted.scrolls).toEqual([{ type: "range", id: "a", range, align: "center" }]);

    // A remounted viewer starts at the top, so an off-screen file must be scrolled into view again.
    const virtualized = () => {
      const view = viewer(["a"]);
      let rendered = false;
      const file = { getLinePosition: () => ({ top: 100, height: 20 }) };
      const instance = { getRenderedItems: () => (rendered ? [{ id: "a", instance: file }] : []) };
      return {
        ...view,
        show: () => {
          rendered = true;
        },
        getInstance: () => instance,
      };
    };
    const beforeRemount = virtualized();
    const afterRemount = virtualized();
    reveal.attach(beforeRemount);
    reveal.request("a", range);
    beforeRemount.show();
    reveal.flush();
    reveal.attach(null);
    reveal.attach(afterRemount);
    expect(afterRemount.scrolls).toEqual([{ type: "item", id: "a", align: "start" }]);
    afterRemount.show();
    reveal.flush();
    expect(afterRemount.scrolls).toEqual([
      { type: "item", id: "a", align: "start" },
      { type: "range", id: "a", range, align: "center" },
    ]);

    // Scrolling away before that second pass keeps the user where they went.
    const scrolledAway = viewer(["a"]);
    reveal.request("a", range);
    reveal.cancel();
    reveal.attach(null);
    reveal.attach(scrolledAway);
    reveal.flush();
    expect(scrolledAway.scrolls).toEqual([]);
  });
});
