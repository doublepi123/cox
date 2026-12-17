import { useSyncExternalStore } from "react";

import { createSoftwareKeyboardStore } from "../lib/softwareKeyboard";
import { useMediaQuery } from "./useMediaQuery";

const store = createSoftwareKeyboardStore(typeof window === "undefined" ? undefined : window);
function getServerSnapshot() {
  return false;
}
export function useSoftwareKeyboardOpen() {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, getServerSnapshot);
}

/**
 * Whether this client types on a software keyboard: a touch-first browser. A desktop browser's
 * primary pointer stays fine on a touchscreen laptop, and Android's stays coarse in desktop-site mode.
 */
export function useHasSoftwareKeyboard() {
  return useMediaQuery({ pointer: "coarse" });
}
