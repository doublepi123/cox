import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  type EnvironmentId,
  type MemoryMaintenanceAction,
  type MemoryMaintenanceState,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { maintenance, projectKnowledgeQuery } from "./useProjectKnowledge";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { formatEnvironmentQueryError } from "~/state/query";
import { providersIgnoringCheckedAtAtom } from "~/state/server";

export function useMemoryMaintenance(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  openThread: (threadId: ThreadId) => void,
) {
  const registry = useContext(RegistryContext);
  const environmentSettings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const [snapshot, setSnapshot] = useState<{
    environmentId: EnvironmentId;
    projectId: ProjectId;
    state: MemoryMaintenanceState;
  } | null>(null);
  const state =
    snapshot?.environmentId === environmentId && snapshot.projectId === projectId
      ? snapshot.state
      : null;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  const active = useRef(false);
  const execute = useCallback(
    async (
      action: MemoryMaintenanceAction,
      revision: string | null,
      onOpenThread?: (threadId: ThreadId) => void,
    ) => {
      if (active.current) return false;
      active.current = true;
      const id = ++request.current;
      setBusy(true);
      setError(null);
      const result = await maintenance.run(registry, {
        environmentId,
        input: { projectId, revision, action },
      });
      if (action.type !== "read" || (result._tag === "Success" && !result.value.running))
        registry.refresh(projectKnowledgeQuery(environmentId, projectId));
      if (request.current !== id) return false;
      active.current = false;
      setBusy(false);
      if (result._tag === "Failure") {
        setError(formatEnvironmentQueryError(result.cause));
        return false;
      }
      setSnapshot({ environmentId, projectId, state: result.value });
      if (action.type === "run" && action.allowAgentThread && result.value.threadId) {
        onOpenThread?.(result.value.threadId);
      }
      return true;
    },
    [environmentId, projectId, registry],
  );
  const refresh = useCallback(() => {
    void execute({ type: "read" }, null);
  }, [execute]);
  useEffect(() => {
    refresh();
    return () => {
      request.current++;
      active.current = false;
    };
  }, [refresh]);
  useEffect(() => {
    if (!state?.running) return;
    const timer = window.setTimeout(refresh, 3000);
    return () => window.clearTimeout(timer);
  }, [state, refresh]);
  return {
    state,
    busy,
    error,
    environmentSettings,
    providers,
    refresh,
    send: (action: MemoryMaintenanceAction) => execute(action, state?.revision ?? null, openThread),
  };
}
