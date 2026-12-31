import {
  TASK_TEAM_WORKFLOW,
  type OrchestrationV2AppThread,
  type ProviderDriverKind,
} from "@t3tools/contracts";
import type {
  ProviderAdapterV2RuntimePolicy,
  ProviderAdapterV2TurnMessage,
} from "@t3tools/provider-core/server/ProviderAdapter";

type Origin = Pick<ProviderAdapterV2TurnMessage, "createdBy" | "creationSource">;

export function isTeamExecution(thread: OrchestrationV2AppThread, message: Origin) {
  return (
    (thread.workflowRun?.workflow === TASK_TEAM_WORKFLOW ||
      thread.workflowRun?.managedTeam === true) &&
    thread.createdBy === "system" &&
    thread.creationSource === "server" &&
    message.createdBy === "system" &&
    message.creationSource === "server"
  );
}

export function teamTurnPolicy(
  thread: OrchestrationV2AppThread,
  message: Origin,
  driver: ProviderDriverKind,
  policy: ProviderAdapterV2RuntimePolicy,
): ProviderAdapterV2RuntimePolicy {
  if (
    driver !== "codex" ||
    !isTeamExecution(thread, message) ||
    policy.approvalPolicy !== undefined ||
    policy.sandboxPolicy !== undefined
  )
    return policy;
  return { ...policy, approvalPolicy: "never" };
}
