import { type RefObject, useEffect, useState } from "react";

import { observeIntersection } from "~/lib/observeIntersection";

const REVEAL_TIMEOUT_MS = 5_000;

export function useHtmlRenderReveal(frameRef: RefObject<HTMLIFrameElement | null>, ready: boolean) {
  const [timedOut, setTimedOut] = useState(false);
  const shown = ready || timedOut;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- timer that shows a page which never becomes ready
  useEffect(() => {
    const frame = frameRef.current;
    if (shown || frame === null) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unobserve = observeIntersection(frame, (entry) => {
      clearTimeout(timer);
      if (entry.isIntersecting) timer = setTimeout(() => setTimedOut(true), REVEAL_TIMEOUT_MS);
    });
    return () => {
      unobserve();
      clearTimeout(timer);
    };
  }, [frameRef, shown]);
  return shown ? "transition-opacity delay-50 duration-0" : "opacity-0";
}
