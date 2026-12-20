import { createRef } from "react";
import { expect, it } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { TimelineMinimap } from "./TimelineMinimap";
import type { TimelineMinimapItem } from "./timelineMinimapItems";

it("steps to the previous or next turn like the minimap arrows", async () => {
  const items: ReadonlyArray<TimelineMinimapItem> = [
    { id: "first", rowIndex: 0, userText: "First", assistantText: null },
    { id: "second", rowIndex: 1, userText: "Second", assistantText: null },
  ];
  const selected: string[] = [];
  const ref = createRef<{
    setCurrentIndex(index: number | null): void;
    step(direction: "previous" | "next"): boolean;
  }>();
  await using _screen = await render(
    <TimelineMinimap
      ref={ref}
      scrollNode={document.body}
      hasPersistentGutter
      hitStrip={{ left: 32, width: 40 }}
      items={items}
      stripMap={new Map()}
      onSelect={(item) => selected.push(item.id)}
    />,
    { router: false },
  );
  await act(() => ref.current!.setCurrentIndex(0));
  expect(ref.current!.step("previous")).toBe(false);
  expect(ref.current!.step("next")).toBe(true);
  await act(() => ref.current!.setCurrentIndex(1));
  expect(ref.current!.step("next")).toBe(false);
  expect(ref.current!.step("previous")).toBe(true);
  expect(selected).toEqual(["second", "first"]);
});
