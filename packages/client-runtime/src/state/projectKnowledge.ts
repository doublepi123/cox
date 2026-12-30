import {
  type EnvironmentId,
  type KnowledgeChange,
  type KnowledgeSnapshot,
  type ProjectId,
  type ThreadId,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { Atom, type AtomRegistry } from "effect/reactivity";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  executeAtomQuery,
} from "./runtime.ts";

interface KnowledgeMutation {
  readonly saving: boolean;
  readonly error: Cause.Cause<unknown> | null;
  readonly saved: KnowledgeSnapshot | null;
}

export function knowledgePins(snapshot: KnowledgeSnapshot, threadId: ThreadId) {
  const ids = new Set<string>();
  for (const pin of snapshot.pins) {
    if (pin.threadId === threadId) ids.add(pin.entryId);
  }
  return snapshot.entries
    .filter((entry) => ids.has(entry.id))
    .map(({ id, title }) => ({ id, title }));
}

export function createProjectKnowledgeAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const mutations = Atom.family((_key: string) =>
    Atom.make<KnowledgeMutation>({ saving: false, error: null, saved: null }),
  );
  const mutation = (environmentId: EnvironmentId, projectId: ProjectId) =>
    mutations(JSON.stringify([environmentId, projectId]));
  const read = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:projects:knowledge",
    tag: WS_METHODS.projectsKnowledgeRead,
    staleTimeMs: 5_000,
    idleTtlMs: 60_000,
    onAnswer: ({ environmentId, input }, _snapshot, registry) =>
      Effect.sync(() => {
        const atom = mutation(environmentId, input.projectId);
        const state = registry.get(atom);
        if (state.saved) registry.set(atom, { ...state, saved: null });
      }),
  });
  const query = (environmentId: EnvironmentId, projectId: ProjectId) =>
    read({ environmentId, input: { projectId } });
  const taskList = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:projects:task-list",
    tag: WS_METHODS.projectsTaskList,
    staleTimeMs: 5_000,
    idleTtlMs: 15_000,
    refreshIntervalMs: 30_000,
  });
  const write = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:projects:knowledge-write",
    tag: WS_METHODS.projectsKnowledgeWrite,
  });
  const prepareAttachments = createEnvironmentRpcCommand(runtime, {
    label: "environment-command:projects:prepare-task-attachments",
    tag: WS_METHODS.projectsPrepareTaskAttachments,
  });
  const agentDirectory = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:projects:agent-directory",
    tag: WS_METHODS.projectsAgentDirectory,
    staleTimeMs: 0,
    idleTtlMs: 10_000,
    refreshIntervalMs: 30_000,
  });
  const editAgent = createEnvironmentRpcCommand(runtime, {
    label: "environment-command:projects:edit-agent",
    tag: WS_METHODS.projectsAgentDirectoryWrite,
  });
  const maintenance = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:projects:memory-maintenance",
    tag: WS_METHODS.projectsMemoryMaintenance,
  });
  return {
    maintenance,
    prepareAttachments,
    agentDirectory,
    editAgent,
    query,
    taskList,
    mutation,
    writePermission: write.permissionAtom,
    async refresh(
      registry: AtomRegistry.AtomRegistry,
      environmentId: EnvironmentId,
      projectId: ProjectId,
    ) {
      const result = await executeAtomQuery(registry, query(environmentId, projectId), {
        refresh: true,
        reportFailure: false,
      });
      if (result._tag === "Failure") throw Cause.squash(result.cause);
      return result.value;
    },
    async mutate(
      registry: AtomRegistry.AtomRegistry,
      environmentId: EnvironmentId,
      projectId: ProjectId,
      change: KnowledgeChange,
      revision: string,
    ): Promise<KnowledgeSnapshot> {
      const atom = mutation(environmentId, projectId);
      const state = registry.get(atom);
      if (state.saving) throw new Error("A project knowledge change is already being saved.");
      const release = registry.mount(atom);
      registry.set(atom, { ...state, saving: true, error: null });
      try {
        const result = await write.run(registry, {
          environmentId,
          input: { projectId, change, revision },
        });
        if (result._tag === "Failure") {
          registry.set(atom, { ...registry.get(atom), saving: false, error: result.cause });
          throw Cause.squash(result.cause);
        }
        registry.set(atom, { saving: false, error: null, saved: result.value });
        registry.refresh(taskList({ environmentId, input: { projectId } }));
        return result.value;
      } finally {
        registry.refresh(query(environmentId, projectId));
        release();
      }
    },
  };
}
