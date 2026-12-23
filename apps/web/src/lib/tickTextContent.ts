import { type ClockStore, durationClock, secondTick } from "@t3tools/client-runtime/clock";
import { formatLiveDuration } from "@t3tools/shared/orchestrationTiming";
import { visibleClock } from "./visibleClock";

export function tickLiveDuration(startedAtMs: number, locale?: string | undefined) {
  return tickTextContent(
    (nowMs) => formatLiveDuration(Math.max(0, nowMs - startedAtMs), locale),
    true,
    durationClock(startedAtMs),
  );
}

export function tickTextContent(
  format: (nowMs: number) => string,
  live: boolean,
  clock?: ClockStore<number>,
) {
  return (node: HTMLElement | null) => {
    if (!node) return;
    const write = () => {
      const text = format(clock?.getSnapshot() ?? Date.now());
      if (node.textContent !== text) node.textContent = text;
    };
    write();
    if (!live) return undefined;
    return visibleClock(clock ?? secondTick, node.ownerDocument.defaultView ?? window).subscribe(
      write,
    );
  };
}
