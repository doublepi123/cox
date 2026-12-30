import { useCallback, useEffect, useState } from "react";

const text = new Map<string, string>();
const positions = new Map<string, number>();

export function useTaskText(scope: string) {
  const [value, setValue] = useState(() => text.get(scope) ?? "");
  useEffect(() => {
    if (value) text.set(scope, value);
    else text.delete(scope);
  }, [scope, value]);
  return [value, setValue] as const;
}

export function useTaskScroll(scope: string, ready = true) {
  return useCallback(
    (node: HTMLElement | null) => {
      if (!node || !ready) return;
      node.scrollTop = positions.get(scope) ?? 0;
      const remember = () => {
        if (node.scrollTop) positions.set(scope, node.scrollTop);
        else positions.delete(scope);
      };
      node.addEventListener("scroll", remember);
      return () => node.removeEventListener("scroll", remember);
    },
    [scope, ready],
  );
}
