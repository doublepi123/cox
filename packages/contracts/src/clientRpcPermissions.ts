import * as Schema from "effect/Schema";
import { GitPreparePullRequestThreadInput, GitRunStackedActionInput } from "./git.ts";
import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  AuthTerminalOperateScope,
  type AuthEnvironmentScope,
} from "./auth.ts";
import { ORCHESTRATION_V2_WS_METHODS, OrchestrationV2OmpControlInput } from "./orchestrationV2.ts";
import { WS_METHODS } from "./rpc.ts";
import { WorkflowStudioInput } from "./workflow.ts";

/** Incremental client enforcement; the server still authorizes every request. */
export const CLIENT_GUARDED_RPC_SCOPES = {
  [WS_METHODS.providerAuthRemoveMethod]: AuthProvidersManageScope,
  [WS_METHODS.modelServiceDiscover]: AuthProvidersManageScope,
  [WS_METHODS.modelServicePlugin]: AuthProvidersManageScope,
  [WS_METHODS.modelServiceTest]: AuthProvidersManageScope,
  [WS_METHODS.omoMemoryList]: AuthProvidersManageScope,
  [WS_METHODS.omoMemoryRead]: AuthProvidersManageScope,
  [WS_METHODS.omoMemoryWrite]: AuthProvidersManageScope,
  // An MCP sign-in stores a credential for the agent, as an account sign-in does.
  [WS_METHODS.providerMcpSignInStart]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignInStart]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignInComplete]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignOut]: AuthProvidersManageScope,
  [WS_METHODS.providerMcpSignInComplete]: AuthProvidersManageScope,
  [WS_METHODS.previewClose]: AuthPreviewOperateScope,
  // Stopping a server signals its processes, as closing a terminal does.
  [WS_METHODS.previewStopLocalServer]: AuthTerminalOperateScope,
  [WS_METHODS.serverRunStorageCleanup]: AuthSettingsWriteScope,
  [WS_METHODS.serverReclaimDatabaseSpace]: AuthSettingsWriteScope,
  [WS_METHODS.serverCheckOtlpEndpoint]: AuthSettingsWriteScope,
  [WS_METHODS.serverRefreshProviders]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsRunAction]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsUpdate]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsComment]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsUpdateComment]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSubmitReview]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsReplyToThread]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetThreadResolution]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetReaction]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetFilesViewed]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsRequestReviewers]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetLabels]: AuthSourceControlWriteScope,
  // Writing a guide runs a model on this environment's providers, which reading one does not.
  [WS_METHODS.pullRequestsGenerateReviewGuide]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectsCreateFromThread]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectsKnowledgeWrite]: AuthFilesystemWriteScope,
  [WS_METHODS.projectsAgentDirectoryWrite]: AuthFilesystemWriteScope,
  [WS_METHODS.projectsPrepareTaskAttachments]: AuthFilesystemReadScope,
  [WS_METHODS.projectsMemoryMaintenance]: AuthFilesystemWriteScope,
  [WS_METHODS.threadsMoveWorkspace]: AuthOrchestrationOperateScope,
  [WS_METHODS.sourceControlCloneRepository]: AuthSourceControlWriteScope,
  [WS_METHODS.sourceControlPublishRepository]: AuthSourceControlWriteScope,
  // Signing in replaces the server's GitHub credential, as saving a token in Settings does.
  [WS_METHODS.sourceControlSignInStart]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlSignInWait]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlSignInCancel]: AuthSettingsWriteScope,
  [WS_METHODS.projectCloneStart]: AuthSourceControlWriteScope,
  [WS_METHODS.projectCloneCancel]: AuthSourceControlWriteScope,
  [WS_METHODS.projectCloneRetry]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsPull]: AuthSourceControlWriteScope,
  [WS_METHODS.gitRunStackedAction]: AuthSourceControlWriteScope,
  [WS_METHODS.gitPreparePullRequestThread]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsCreateWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsRemoveWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.workspaceAddTaskFolderRepository]: AuthSourceControlWriteScope,
  // The server runs an approved layout command: approving one is running code there, as a terminal does.
  [WS_METHODS.workspaceApproveLayoutCommands]: AuthTerminalOperateScope,
  [WS_METHODS.vcsCreateRef]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsSwitchRef]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsInit]: AuthSourceControlWriteScope,

  // Starts an agent session on this environment that can read its logs and database.
  [WS_METHODS.serverPrepareTriage]: AuthOrchestrationOperateScope,
  [WS_METHODS.secretsStorePasted]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksUpsert]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksSetEnabled]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksRunNow]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksRotateWebhookToken]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.stopWorkflow]: AuthOrchestrationOperateScope,
  // An answer, a resume and a cancel each decide what a run's agents do next.
  [WS_METHODS.workflowsAnswer]: AuthOrchestrationOperateScope,
  [WS_METHODS.workflowsResume]: AuthOrchestrationOperateScope,
  [WS_METHODS.workflowsCancel]: AuthOrchestrationOperateScope,
  // The server runs this file: saving it is running code there, as a terminal does.
  [WS_METHODS.workflowsSaveDefinition]: AuthTerminalOperateScope,
  [WS_METHODS.workflowsDeleteDefinition]: AuthTerminalOperateScope,
  // The studio reads and writes definitions and project files, as editing them does.
  [WS_METHODS.workflowsStudio]: AuthTerminalOperateScope,
  // Force stop kills agent processes, as Stop on a terminal does.
  [ORCHESTRATION_V2_WS_METHODS.forceStopThread]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.omoSubagentConsole]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.nativeHandoff]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.ompControl]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.nativeSideQuestionAsk]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.nativeSideQuestionCancel]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.omoHistory]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.stopOmoBrowser]: AuthOrchestrationOperateScope,
  // A guest link hands thread access to someone outside, like a pairing link.
} as const;
export type ClientGuardedRpcTag = keyof typeof CLIENT_GUARDED_RPC_SCOPES;

const decodePrepareThread = Schema.decodeUnknownSync(GitPreparePullRequestThreadInput);
const decodeStackedAction = Schema.decodeUnknownSync(GitRunStackedActionInput);
const decodeOmpControlInput = Schema.decodeUnknownSync(OrchestrationV2OmpControlInput);
const decodeWorkflowStudioInput = Schema.decodeUnknownSync(WorkflowStudioInput);

export function clientRpcRequiredScopes(
  method: string,
  input: unknown,
): readonly AuthEnvironmentScope[] {
  if (
    method === WS_METHODS.secretsStorePasted &&
    typeof input === "object" &&
    input !== null &&
    "reference" in input
  ) {
    return [AuthOrchestrationOperateScope, AuthProvidersManageScope];
  }
  if (method === WS_METHODS.projectsPrepareTaskAttachments)
    return [AuthFilesystemReadScope, AuthOrchestrationOperateScope];
  if (
    method === WS_METHODS.projectsKnowledgeWrite &&
    typeof input === "object" &&
    input !== null &&
    "change" in input &&
    typeof input.change === "object" &&
    input.change !== null &&
    "fromTeamRun" in input.change
  )
    return [
      AuthFilesystemReadScope,
      AuthFilesystemWriteScope,
      AuthTerminalOperateScope,
      AuthOrchestrationReadScope,
    ];
  if (method === WS_METHODS.projectsAgentDirectoryWrite) {
    const global =
      typeof input === "object" && input !== null && "scope" in input && input.scope === "global";
    return [
      AuthFilesystemReadScope,
      AuthFilesystemWriteScope,
      ...(global ? [AuthSettingsWriteScope] : []),
    ];
  }
  if (method === WS_METHODS.projectsMemoryMaintenance)
    return [
      AuthFilesystemReadScope,
      AuthFilesystemWriteScope,
      AuthProvidersManageScope,
      AuthOrchestrationOperateScope,
    ];
  if (
    method === WS_METHODS.scheduledTasksUpsert &&
    typeof input === "object" &&
    input !== null &&
    "gateScript" in input &&
    input.gateScript !== undefined
  ) {
    return [AuthOrchestrationOperateScope, AuthTerminalOperateScope];
  }
  if (method === WS_METHODS.gitPreparePullRequestThread && input !== undefined) {
    const payload = decodePrepareThread(input);
    if (payload.mode === "worktree" && payload.threadId !== undefined)
      return [AuthSourceControlWriteScope, AuthOrchestrationOperateScope];
  }
  if (method === WS_METHODS.gitRunStackedAction && input !== undefined) {
    const payload = decodeStackedAction(input);
    if (
      payload.threadId !== undefined &&
      (payload.action === "create_pr" || payload.action === "commit_push_pr")
    )
      return [AuthSourceControlWriteScope, AuthOrchestrationReadScope];
  }
  if (method === WS_METHODS.workflowsStudio && input !== undefined) {
    const payload = decodeWorkflowStudioInput(input);
    const { action } = payload;
    if (action === "taskTeam" || action === "chatTeam" || action === "spaceTeam") {
      const members = [...payload.team.participants, payload.team.lead];
      return [
        AuthTerminalOperateScope,
        AuthOrchestrationOperateScope,
        AuthFilesystemReadScope,
        AuthFilesystemWriteScope,
        ...((action === "taskTeam" && payload.workflowStart) ||
        members.some((member) => member?.worktree)
          ? [AuthSourceControlWriteScope]
          : []),
      ];
    }
    if (action === "start" || action === "pause" || action === "recover" || action === "archive") {
      return [AuthTerminalOperateScope, AuthOrchestrationOperateScope];
    }
  }
  if (method === ORCHESTRATION_V2_WS_METHODS.ompControl && input !== undefined) {
    const { action } = decodeOmpControlInput(input);
    switch (action.type) {
      case "inspect":
        return [AuthOrchestrationReadScope];
      case "goal":
        return [action.op === "get" ? AuthOrchestrationReadScope : AuthOrchestrationOperateScope];
      case "memoryStatus":
      case "memorySearch":
      case "localMemoryRead":
        return [AuthOrchestrationReadScope, AuthProvidersManageScope];
      case "memorySave":
      case "localMemoryEdit":
        return [AuthOrchestrationOperateScope, AuthProvidersManageScope];
      case "textTools":
        return action.op === "status"
          ? [AuthOrchestrationReadScope, AuthProvidersManageScope]
          : [AuthOrchestrationOperateScope, AuthProvidersManageScope];
      case "goalBudget":
      case "loopOff":
      case "loopPause":
        return [AuthOrchestrationOperateScope];
      case "loopStart":
        return action.condition === undefined
          ? [AuthOrchestrationOperateScope]
          : [AuthOrchestrationOperateScope, AuthTerminalOperateScope];
      default:
        return [AuthOrchestrationOperateScope];
    }
  }
  return Object.hasOwn(CLIENT_GUARDED_RPC_SCOPES, method)
    ? [CLIENT_GUARDED_RPC_SCOPES[method as ClientGuardedRpcTag]]
    : [];
}
