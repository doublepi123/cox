import { expect, it, vi } from "vite-plus/test";

import { forwardWheelToTimeline } from "./timelineMinimapWheel";

it.each([
  ["Shift-wheel", { deltaY: -80, shiftKey: true }],
  ["horizontal trackpad input", { deltaX: 120, deltaY: -8 }],
])("keeps %s off the vertical timeline", (_label, input) => {
  using timeline = mountTimeline();
  const listener = vi.fn();
  timeline.element.addEventListener("wheel", listener);
  const wheel = new WheelEvent("wheel", { cancelable: true, ...input });

  forwardWheelToTimeline(wheel, timeline.element);

  expect(wheel.defaultPrevented).toBe(false);
  expect(listener).not.toHaveBeenCalled();
  expect(timeline.element.scrollTop).toBe(200);
});

it("forwards a vertical wheel and scrolls the timeline", () => {
  using timeline = mountTimeline();
  const listener = vi.fn();
  timeline.element.addEventListener("wheel", listener);
  const wheel = new WheelEvent("wheel", { cancelable: true, deltaY: -32 });

  forwardWheelToTimeline(wheel, timeline.element);

  expect(wheel.defaultPrevented).toBe(true);
  expect(listener).toHaveBeenCalledOnce();
  expect(timeline.element.scrollTop).toBe(168);
});

function mountTimeline() {
  const element = document.createElement("div");
  const content = document.createElement("div");
  Object.assign(element.style, { height: "100px", overflowY: "auto" });
  content.style.height = "1000px";
  element.append(content);
  document.body.append(element);
  element.scrollTop = 200;
  return { element, [Symbol.dispose]: () => element.remove() };
}
