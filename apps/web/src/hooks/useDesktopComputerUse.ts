import type { DesktopComputerPermission, DesktopComputerUseState } from "@t3tools/contracts";
import { createDesktopUpdateStore } from "@t3tools/client-runtime/state/desktop-updates";
import { useCallback, useState, useSyncExternalStore } from "react";

const store = createDesktopUpdateStore<DesktopComputerUseState>((receive) => {
  const bridge = window.coxDesktop;
  if (!bridge?.getComputerUse) return;
  let active = true;
  let received = false;
  let refreshing = false;
  let revision = 0;
  const unsubscribe = bridge.onComputerUse?.((state) => {
    revision++;
    received = true;
    receive(state);
  });
  const refresh = async () => {
    if (refreshing || !bridge.recheckComputerUse || !store.getSnapshot()?.supported) return;
    refreshing = true;
    const before = revision;
    try {
      const next = await bridge.recheckComputerUse();
      if (active && before === revision && next) receive(next);
    } catch {
      return;
    } finally {
      refreshing = false;
    }
  };
  const onFocus = () => void refresh();
  const onVisibilityChange = () => {
    if (document.visibilityState === "visible") onFocus();
  };
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onVisibilityChange);
  void bridge.getComputerUse().then(
    (state) => {
      if (active && !received) receive(state);
    },
    () => {},
  );
  return () => {
    active = false;
    window.removeEventListener("focus", onFocus);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    unsubscribe?.();
  };
});

export function useDesktopComputerUse() {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, () => null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const execute = useCallback(
    async (
      action: (() => Promise<DesktopComputerUseState | void>) | undefined,
    ): Promise<DesktopComputerUseState | null> => {
      if (!action) return null;
      setError(null);
      try {
        const next = await action();
        if (next) store.receive(next);
        return next ?? store.getSnapshot();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
        return null;
      }
    },
    [],
  );
  const recheck = useCallback(async () => {
    const action = window.coxDesktop?.recheckComputerUse;
    if (!action) return null;
    setChecking(true);
    const result = await execute(() => action());
    setChecking(false);
    return result;
  }, [execute]);
  return {
    state,
    checking,
    error,
    recheck,
    setEnabled: (enabled: boolean) => {
      const action = window.coxDesktop?.setComputerUseEnabled;
      return execute(action ? () => action(enabled) : undefined);
    },
    openSettings: (permission: DesktopComputerPermission) => {
      const action = window.coxDesktop?.openComputerUseSettings;
      return execute(action ? () => action(permission) : undefined);
    },
    restart: () => execute(window.coxDesktop?.restartForComputerUse),
    resume: () => execute(window.coxDesktop?.resumeComputerUse),
  };
}
