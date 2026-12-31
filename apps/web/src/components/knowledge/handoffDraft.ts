import { useState, useSyncExternalStore } from "react";

export function createHandoffDraft<T extends object>() {
  const drafts = new Map<string, T>();
  const listeners = new Set<() => void>();
  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }
  return function useHandoffDraft(scope: string, initial: () => T) {
    const [seed, setSeed] = useState(() => ({ scope, empty: initial() }));
    if (scope !== seed.scope) setSeed({ scope, empty: initial() });
    const snapshot = () => drafts.get(scope) ?? seed.empty;
    const value = useSyncExternalStore(subscribe, snapshot);
    function update(change: Partial<T> | null) {
      if (change) drafts.set(scope, { ...snapshot(), ...change });
      else drafts.delete(scope);
      for (const notify of listeners) notify();
    }
    function field<K extends keyof T>(key: K) {
      return [value[key], (next: T[K]) => update({ ...snapshot(), [key]: next })] as const;
    }
    return { value, update, field, clear: () => update(null) };
  };
}
