import { type ClockStore, durationClock, secondTick } from "@t3tools/client-runtime/clock";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";

export function tickLiveDuration(startedAtMs: number) {
  return tickTextContent(
    (nowMs) => formatDuration(Math.max(0, nowMs - startedAtMs)),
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
    return live ? (clock ?? secondTick).subscribe(write) : undefined;
  };
}
