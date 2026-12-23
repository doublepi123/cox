import { RegistryContext } from "@effect/atom-react";
import {
  type EnvironmentId,
  type MemoryMaintenanceAction,
  type MemoryMaintenanceState,
  type ProjectId,
} from "@t3tools/contracts";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { maintenance, projectKnowledgeQuery } from "./useProjectKnowledge";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { formatEnvironmentQueryError } from "~/state/query";

export function useMemoryMaintenance(environmentId: EnvironmentId, projectId: ProjectId) {
  const registry = useContext(RegistryContext);
  const services = useEnvironmentSettings(environmentId, (settings) => settings.modelServices);
  const models = Object.entries(services).flatMap(([serviceId, service]) =>
    service.enabled
      ? service.models
          .filter((m) => m.available !== false)
          .map((m) => ({
            serviceId,
            serviceRevision: service.revision,
            modelId: m.id,
            label: `${m.name || m.id} · ${service.name}`,
          }))
      : [],
  );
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
    async (action: MemoryMaintenanceAction, revision: string | null) => {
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
    models,
    refresh,
    send: (action: MemoryMaintenanceAction) => execute(action, state?.revision ?? null),
  };
}
