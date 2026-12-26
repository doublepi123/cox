import { useEffect, useEffectEvent, useRef } from "react";

import { toastManager } from "../components/ui/toast";

/** Says that work running on the environment succeeded, if it was seen running here. */
export function useFinishedToast(
  { running, succeeded }: { readonly running: boolean; readonly succeeded: boolean },
  title: string,
): void {
  const wasRunning = useRef(false);
  const announce = useEffectEvent(() => {
    toastManager.add({ type: "success", title });
  });
  useEffect(() => {
    if (wasRunning.current && !running && succeeded) announce();
    wasRunning.current = running;
  }, [running, succeeded]);
}
