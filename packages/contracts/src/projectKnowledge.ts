import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { IsoDateTime, PositiveInt, ProjectId, ThreadId, isNonBlank } from "./baseSchemas.ts";
import {
  AgentChatFileAttachment,
  ChatAttachmentId,
  ChatImageAttachment,
  getProviderAttachmentLimitError,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES,
} from "./chatAttachment.ts";
import { ModelSelection } from "./modelSelection.ts";
import { RuntimeMode } from "./providerPolicy.ts";
import { ModelServiceId } from "./modelServiceBinding.ts";

export function knowledgeStruct<const Fields extends Schema.Struct.Fields>(fields: Fields) {
  const struct = Schema.Struct(fields);
  const extraKey = Schema.String.check(Schema.makeFilter((key) => !Object.hasOwn(fields, key)));
  return struct.rebuild(Schema.StructWithRest(struct, [Schema.Record(extraKey, Schema.Never)]).ast);
}

const maxEntries = 2_000;
const maxBodyLength = 128_000;
const EntryId = Schema.String.check(Schema.isUUID());
const EntryIds = Schema.Array(EntryId).check(
  Schema.isMaxLength(maxEntries),
  Schema.makeFilter((ids) => ids.length < 2 || new Set(ids).size === ids.length, {
    expected: "distinct entry IDs",
  }),
);
const KnowledgeThreadId = ThreadId.check(Schema.isMaxLength(512));
const KnowledgeProjectId = ProjectId.check(Schema.isMaxLength(512));
const Revision = Schema.String.check(Schema.isMaxLength(256), isNonBlank);
const Timestamp = IsoDateTime.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/),
  Schema.makeFilter(
    (value) => {
      if (Option.isNone(DateTime.make(value))) return false;
      const date = value.slice(0, 10);
      const parsed = DateTime.make(date);
      return Option.isSome(parsed) && DateTime.formatIsoDateUtc(parsed.value) === date;
    },
    { expected: "an ISO timestamp" },
  ),
);

export const KnowledgeKind = Schema.Literals(["note", "todo", "plan", "memory", "decision"]);
export type KnowledgeKind = typeof KnowledgeKind.Type;

export const KnowledgeSource = knowledgeStruct({
  threadId: KnowledgeThreadId,
  messageId: Schema.String.check(Schema.isMaxLength(512), isNonBlank),
});
export type KnowledgeSource = typeof KnowledgeSource.Type;

export const KnowledgeComment = knowledgeStruct({
  line: PositiveInt.check(Schema.isLessThanOrEqualTo(maxBodyLength + 1)),
  text: Schema.String.check(Schema.isMaxLength(4_000), isNonBlank),
});
export type KnowledgeComment = typeof KnowledgeComment.Type;

const TaskMessage = Schema.String.check(Schema.isMaxLength(512), isNonBlank);
const TaskLinks = Schema.Array(
  knowledgeStruct({
    kind: Schema.Literals(["thread", "message", "workflowRun"]),
    id: TaskMessage,
    title: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(512))),
    threadId: Schema.optionalKey(KnowledgeThreadId),
    messageId: Schema.optionalKey(TaskMessage),
  }),
).check(Schema.isMaxLength(200));
const TokenLimit = PositiveInt.check(Schema.isLessThanOrEqualTo(1_000_000_000));
const TaskReason = Schema.String.check(Schema.isMaxLength(4000), isNonBlank);
const TurnRef = { threadId: KnowledgeThreadId, messageId: TaskMessage };
const TaskKey = { type: Schema.Literal("task"), id: EntryId };
const attachmentFields = {
  id: ChatAttachmentId,
  name: ChatImageAttachment.fields.name.check(Schema.isPattern(/^[^/\\\u0000-\u001f\u007f]+$/)),
};
export const TaskAttachment = Schema.Union([
  knowledgeStruct({
    ...attachmentFields,
    type: Schema.Literal("image"),
    mimeType: Schema.Literals(PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES),
    sizeBytes: ChatImageAttachment.fields.sizeBytes.check(Schema.isGreaterThanOrEqualTo(1)),
  }),
  knowledgeStruct({
    ...attachmentFields,
    type: Schema.Literal("file"),
    mimeType: AgentChatFileAttachment.fields.mimeType.check(Schema.isPattern(/^[^\r\n]+$/)),
    sizeBytes: AgentChatFileAttachment.fields.sizeBytes,
  }),
]);
export type TaskAttachment = typeof TaskAttachment.Type;

export const TaskAttachments = Schema.Array(TaskAttachment).check(
  Schema.makeFilter((items) => getProviderAttachmentLimitError(items) ?? true),
  Schema.makeFilter((items) => new Set(items.map((a) => a.id)).size === items.length),
);
const attachments = Schema.optionalKey(TaskAttachments);
const taskFileIds = Schema.Array(EntryId).check(
  Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS),
  Schema.makeFilter((ids) => new Set(ids).size === ids.length),
);
export const PrepareTaskAttachmentsInput = knowledgeStruct({
  projectId: KnowledgeProjectId,
  taskId: EntryId,
  attachmentIds: taskFileIds,
});
export const TASK_PINNED_SKILL_LIMIT = 12;
export const TaskSpecialty = Schema.Literals([
  "orchestrator",
  "explorer",
  "librarian",
  "oracle",
  "engineer",
  "designer",
  "reviewer",
  "qa",
]);
export type TaskSpecialty = typeof TaskSpecialty.Type;
const teamProfile = {
  specialty: Schema.optionalKey(TaskSpecialty),
  fallbacks: Schema.optionalKey(Schema.Array(ModelSelection).check(Schema.isMaxLength(3))),
};
export const TaskRole = knowledgeStruct({
  ...teamProfile,
  id: EntryId,
  name: Schema.String.check(Schema.isMaxLength(60), isNonBlank),
  model: Schema.NullOr(ModelSelection),
  instructions: Schema.String.check(Schema.isMaxLength(4000)),
  skills: Schema.Union([
    Schema.Literal("all"),
    Schema.Array(TaskMessage).check(Schema.isMaxLength(TASK_PINNED_SKILL_LIMIT)),
  ]),
  runtimeMode: RuntimeMode,
  worktree: Schema.Boolean,
  concurrency: PositiveInt.check(Schema.isLessThanOrEqualTo(8)),
  budget: Schema.NullOr(TokenLimit),
  shortcuts: Schema.Array(
    knowledgeStruct({ id: EntryId, name: TaskMessage, text: TaskReason }),
  ).check(Schema.isMaxLength(12)),
});
export type TaskRole = typeof TaskRole.Type;
const TeamRoles = Schema.Array(TaskRole).check(Schema.isMaxLength(32));
const TeamParallelism = PositiveInt.check(Schema.isLessThanOrEqualTo(8));
const TeamStepLimit = PositiveInt.check(Schema.isLessThanOrEqualTo(24));
const TeamCostLimit = Schema.Finite.check(
  Schema.isGreaterThanOrEqualTo(0.01),
  Schema.isLessThanOrEqualTo(1000),
);
export const TeamProfile = knowledgeStruct({
  id: EntryId,
  name: TaskRole.fields.name,
  description: Schema.String.check(Schema.isMaxLength(500)),
  isDefault: Schema.Boolean,
  leadId: Schema.NullOr(EntryId),
  strategy: Schema.Literals(["adaptive", "parallel", "sequence"]),
  maxActiveTasks: Schema.optionalKey(TeamParallelism),
  workerLimit: Schema.optionalKey(PositiveInt.check(Schema.isLessThanOrEqualTo(16))),
  parallelism: TeamParallelism,
  maxSteps: TeamStepLimit,
  maxCostUsd: Schema.optionalKey(TeamCostLimit),
  nativeParallel: Schema.Boolean,
  members: Schema.Array(
    knowledgeStruct({
      roleId: EntryId,
      assignment: TaskRole.fields.instructions,
      required: Schema.Boolean,
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
}).check(
  Schema.makeFilter(
    (team) => {
      const ids = team.members.map((member) => member.roleId);
      return (
        (team.strategy !== "adaptive" || team.leadId !== null) &&
        !ids.some((id) => id === team.leadId) &&
        new Set(ids).size === ids.length &&
        team.maxSteps >= ids.length + (team.leadId ? 2 : 0)
      );
    },
    { expected: "distinct team roles, a lead for adaptive teams and enough steps" },
  ),
);
export type TeamProfile = typeof TeamProfile.Type;
export const TeamProfiles = Schema.Array(TeamProfile).check(Schema.isMaxLength(32));
const teamDirectory = {
  teams: Schema.optionalKey(TeamProfiles),
  globalTeams: Schema.optionalKey(TeamProfiles),
};
export const AgentDirectoryInput = knowledgeStruct({
  projectId: Schema.optionalKey(KnowledgeProjectId),
});
export const AgentDirectory = knowledgeStruct({
  ...teamDirectory,
  revision: Revision,
  local: TeamRoles,
  globals: TeamRoles,
});
export type AgentDirectory = typeof AgentDirectory.Type;
export const AgentDirectoryWrite = knowledgeStruct({
  ...AgentDirectoryInput.fields,
  revision: Revision,
  scope: Schema.Literals(["global", "project"]),
  change: Schema.Union([
    knowledgeStruct({ type: Schema.Literal("save"), role: TaskRole }),
    knowledgeStruct({ type: Schema.Literal("remove"), roleId: EntryId }),
    knowledgeStruct({
      type: Schema.Literal("saveTeam"),
      team: TeamProfile,
      roles: Schema.optionalKey(TeamRoles),
    }),
    knowledgeStruct({ type: Schema.Literal("removeTeam"), teamId: EntryId }),
  ]),
});
export type AgentDirectoryWrite = typeof AgentDirectoryWrite.Type;
export const TASK_TEAM_WORKFLOW = "cox-task-team";
export const TEAM_HANDOFF_TAG = "team-handoff";
export const TaskParticipant = knowledgeStruct({
  ...teamProfile,
  id: EntryId,
  name: TaskRole.fields.name,
  model: ModelSelection,
  role: TaskRole.fields.instructions,
  skills: TaskRole.fields.skills,
  runtimeMode: RuntimeMode,
  worktree: Schema.Boolean,
  concurrency: TaskRole.fields.concurrency,
  assignment: Schema.String.check(Schema.isMaxLength(4000)),
});
export type TaskParticipant = typeof TaskParticipant.Type;
const handoffFields = {
  projectId: KnowledgeProjectId,
  taskId: EntryId,
  name: TaskMessage,
  reason: Schema.String.check(Schema.isMaxLength(4000), isNonBlank),
};
export const TeamWorkflowHandoff = Schema.Union([
  knowledgeStruct({ ...handoffFields, version: PositiveInt, fingerprint: TaskMessage }),
  knowledgeStruct({ ...handoffFields, file: TaskMessage }),
]);
export const TeamWorkflowStart = knowledgeStruct({
  name: TaskMessage,
  version: PositiveInt,
  fingerprint: TaskMessage,
  mode: Schema.Literals(["run", "validate", "publish"]),
  input: Schema.Json,
});
export type TeamWorkflowStart = typeof TeamWorkflowStart.Type;
export const TaskTeamInput = knowledgeStruct({
  followThrough: Schema.optionalKey(
    knowledgeStruct({
      maxTurns: TeamStepLimit.check(Schema.isGreaterThanOrEqualTo(2)),
      boundToOwner: Schema.optionalKey(Schema.Literal(true)),
    }),
  ),
  delivery: Schema.optionalKey(
    knowledgeStruct({
      order: Schema.optionalKey(TeamWorkflowStart),
      reviewFiles: Schema.optionalKey(Schema.Array(TaskMessage).check(Schema.isMaxLength(32))),
      workflows: Schema.Array(
        knowledgeStruct({
          name: TaskMessage,
          version: PositiveInt,
          fingerprint: TaskMessage,
          description: Schema.String.check(Schema.isMaxLength(240)),
        }),
      ).check(Schema.isMaxLength(32)),
    }),
  ),
  teamScope: Schema.optionalKey(Schema.Literals(["project", "global"])),
  consultation: Schema.optionalKey(Schema.Boolean),
  team: Schema.optionalKey(TeamProfile),
  recipe: Schema.optionalKey(Schema.Literals(["quick", "standard", "ui", "complex", "council"])),
  maxSteps: Schema.optionalKey(TeamStepLimit),
  parallelism: Schema.optionalKey(TeamParallelism),
  maxCostUsd: Schema.optionalKey(TeamCostLimit),
  experience: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4000))),
  projectId: KnowledgeProjectId,
  taskId: EntryId,
  attachmentIds: Schema.optionalKey(taskFileIds),
  title: Schema.String.check(Schema.isMaxLength(240), isNonBlank),
  brief: Schema.String.check(Schema.isMaxLength(128000), isNonBlank),
  mode: Schema.Literals(["parallel", "sequence"]),
  participants: Schema.Array(TaskParticipant).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(8),
    Schema.makeFilter((rows) => new Set(rows.map((r) => r.id)).size === rows.length, {
      expected: "distinct participants",
    }),
  ),
  lead: Schema.NullOr(TaskParticipant),
});
export type TaskTeamInput = typeof TaskTeamInput.Type;
const TaskRequest = knowledgeStruct({
  agent: TaskMessage,
  text: TaskReason,
  roleId: Schema.optionalKey(EntryId),
  attachments,
});
export const TaskExecution = knowledgeStruct({
  ...TurnRef,
  at: Schema.optionalKey(Timestamp),
  request: Schema.optionalKey(TaskRequest),
});
export type TaskExecution = typeof TaskExecution.Type;
const collaborators = Schema.Array(EntryId).check(
  Schema.isMaxLength(8),
  Schema.makeFilter((ids) => new Set(ids).size === ids.length),
);
const messageFields = {
  id: EntryId,
  teamId: EntryId,
  kind: Schema.Literals(["note", "consult", "task"]),
  text: Schema.String.check(Schema.isMaxLength(16_000), isNonBlank),
  taskId: Schema.optionalKey(EntryId),
  runId: Schema.optionalKey(TaskMessage),
};
export const TeamMessage = knowledgeStruct({ ...messageFields, at: Timestamp });
export type TeamMessage = typeof TeamMessage.Type;
const taskRun = knowledgeStruct({
  id: TaskMessage,
  title: TaskMessage,
  at: Timestamp,
  teamId: Schema.optionalKey(EntryId),
  dispatchKey: Schema.optionalKey(EntryId),
});
export const KnowledgeTodoTask = knowledgeStruct({
  archivedAt: Schema.optionalKey(Timestamp),
  manualTitle: Schema.optionalKey(Schema.Literal(true)),
  requestId: Schema.optionalKey(EntryId),
  collaboratorTeamIds: Schema.optionalKey(collaborators),
  teamLesson: Schema.optionalKey(
    knowledgeStruct({
      documentId: EntryId,
      runId: TaskMessage,
      digest: Schema.String.check(Schema.isMaxLength(128)),
    }),
  ),
  attachments,
  workflow: Schema.optionalKey(
    knowledgeStruct({ name: TaskMessage, version: PositiveInt, fingerprint: TaskMessage }),
  ),
  runs: Schema.optionalKey(Schema.Array(taskRun).check(Schema.isMaxLength(200))),
  ownerId: Schema.optionalKey(EntryId),
  ownerTeamId: Schema.optionalKey(EntryId),
  reservations: Schema.optionalKey(
    Schema.Array(knowledgeStruct({ roleId: EntryId, messageId: TaskMessage, at: Timestamp })).check(
      Schema.isMaxLength(256),
    ),
  ),
  notes: Schema.optionalKey(
    Schema.Array(knowledgeStruct({ at: Timestamp, text: TaskReason, attachments })).check(
      Schema.isMaxLength(500),
    ),
  ),
  acceptance: Schema.optionalKey(Schema.Literal("user")),
  submittedAt: Schema.optionalKey(Timestamp),
  rejectReason: Schema.optionalKey(TaskReason),
  budget: Schema.optionalKey(knowledgeStruct({ softTokenLimit: TokenLimit })),
  references: Schema.optionalKey(TaskLinks),
  documentIds: Schema.optionalKey(EntryIds),
  executions: Schema.optionalKey(Schema.Array(TaskExecution).check(Schema.isMaxLength(maxEntries))),
  history: Schema.optionalKey(
    Schema.Array(
      knowledgeStruct({
        action: Schema.Literals(["approve", "reject", "reopen", "submit", "assign", "unassign"]),
        at: Timestamp,
        reason: Schema.optionalKey(TaskReason),
        messageId: Schema.optionalKey(TaskMessage),
        threadId: Schema.optionalKey(KnowledgeThreadId),
        otherId: Schema.optionalKey(EntryId),
      }),
    ).check(Schema.isMaxLength(200)),
  ),
});
export type KnowledgeTodoTask = typeof KnowledgeTodoTask.Type;

export const KnowledgeEntry = knowledgeStruct({
  id: EntryId,
  kind: KnowledgeKind,
  title: Schema.String.check(Schema.isMaxLength(240), isNonBlank),
  body: Schema.String.check(Schema.isMaxLength(maxBodyLength)),
  category: Schema.String.check(Schema.isMaxLength(240)),
  createdAt: Timestamp,
  updatedAt: Timestamp,
  author: Schema.Literals(["user", "agent"]),
  source: Schema.NullOr(KnowledgeSource),
  planId: Schema.NullOr(EntryId),
  dependsOn: EntryIds,
  priority: Schema.Literals(["low", "normal", "high"]),
  done: Schema.Boolean,
  threadId: Schema.NullOr(KnowledgeThreadId),
  personal: Schema.Boolean,
  shared: Schema.Boolean,
  comments: Schema.Array(KnowledgeComment).check(Schema.isMaxLength(500)),
  task: Schema.optionalKey(KnowledgeTodoTask),
});
export type KnowledgeEntry = typeof KnowledgeEntry.Type;

export const ProjectTaskSummary = knowledgeStruct({
  id: EntryId,
  revision: Schema.optionalKey(Revision),
  displayTitle: Schema.optionalKey(KnowledgeEntry.fields.title),
  owner: Schema.optionalKey(TaskRole.fields.name),
  attachmentCount: Schema.optionalKey(PositiveInt),
  title: KnowledgeEntry.fields.title,
  priority: KnowledgeEntry.fields.priority,
  done: Schema.Boolean,
  blocked: Schema.Boolean,
  plan: Schema.NullOr(KnowledgeEntry.fields.title),
  task: knowledgeStruct({
    archivedAt: Schema.optionalKey(Timestamp),
    ownerTeamId: Schema.optionalKey(EntryId),
    collaboratorTeamIds: Schema.optionalKey(collaborators),
    submittedAt: Schema.optionalKey(Timestamp),
    executions: Schema.optionalKey(Schema.Array(knowledgeStruct(TurnRef))),
    runs: Schema.optionalKey(Schema.Array(knowledgeStruct({ id: TaskMessage }))),
  }),
});
export type ProjectTaskSummary = typeof ProjectTaskSummary.Type;

export const KnowledgeFields = knowledgeStruct({
  kind: KnowledgeKind,
  title: KnowledgeEntry.fields.title,
  body: Schema.optionalKey(KnowledgeEntry.fields.body),
  category: Schema.optionalKey(KnowledgeEntry.fields.category),
  source: Schema.optionalKey(KnowledgeEntry.fields.source),
  planId: Schema.optionalKey(KnowledgeEntry.fields.planId),
  dependsOn: Schema.optionalKey(EntryIds),
  priority: Schema.optionalKey(KnowledgeEntry.fields.priority),
  done: Schema.optionalKey(Schema.Boolean),
  threadId: Schema.optionalKey(KnowledgeEntry.fields.threadId),
  personal: Schema.optionalKey(Schema.Boolean),
  comments: Schema.optionalKey(KnowledgeEntry.fields.comments),
});
export type KnowledgeFields = typeof KnowledgeFields.Type;

export const KnowledgeEntryChanges = [
  knowledgeStruct({
    type: Schema.Literal("create"),
    fields: KnowledgeFields,
    manualTitle: Schema.optionalKey(Schema.Literal(true)),
    attachments,
    ownerId: Schema.optionalKey(EntryId),
    ownerTeamId: Schema.optionalKey(EntryId),
    requestId: Schema.optionalKey(EntryId),
    requireAcceptance: Schema.optionalKey(Schema.Boolean),
    fromTeamRun: Schema.optionalKey(knowledgeStruct({ runId: TaskMessage, taskId: EntryId })),
  }),
  knowledgeStruct({
    type: Schema.Literal("update"),
    id: EntryId,
    fields: KnowledgeFields,
    attachments,
  }),
  knowledgeStruct({ type: Schema.Literal("delete"), id: EntryId }),
  knowledgeStruct({ type: Schema.Literal("reorder"), ids: EntryIds }),
] as const;

export const KnowledgeChange = Schema.Union([
  ...KnowledgeEntryChanges,
  knowledgeStruct({
    type: Schema.Literal("archiveCompleted"),
    ids: EntryIds.check(Schema.isMinLength(1)),
  }),
  knowledgeStruct({ type: Schema.Literal("teamMessage"), message: knowledgeStruct(messageFields) }),
  knowledgeStruct({ ...TaskKey, action: Schema.Literal("collaborators"), teamIds: collaborators }),
  knowledgeStruct({
    ...TaskKey,
    action: Schema.Literal("bind"),
    workflow: Schema.NullOr(
      knowledgeStruct({ name: TaskMessage, version: PositiveInt, fingerprint: TaskMessage }),
    ),
  }),
  knowledgeStruct({
    ...TaskKey,
    action: Schema.Literal("run"),
    runId: TaskMessage,
    title: TaskMessage,
    teamId: Schema.optionalKey(EntryId),
    dispatchKey: Schema.optionalKey(EntryId),
  }),
  knowledgeStruct({ ...TaskKey, action: Schema.Literal("role"), role: TaskRole }),
  knowledgeStruct({ ...TaskKey, action: Schema.Literal("removeRole"), roleId: EntryId }),
  knowledgeStruct({ ...TaskKey, action: Schema.Literal("archive"), archived: Schema.Boolean }),
  knowledgeStruct({
    ...TaskKey,
    action: Schema.Literal("owner"),
    roleId: Schema.NullOr(EntryId),
    teamId: Schema.optionalKey(EntryId),
  }),
  knowledgeStruct({
    ...TaskKey,
    action: Schema.Literal("reserve"),
    roleId: EntryId,
    messageId: TaskMessage,
  }),
  knowledgeStruct({ ...TaskKey, action: Schema.Literal("release"), messageId: TaskMessage }),
  knowledgeStruct({ ...TaskKey, action: Schema.Literal("note"), text: TaskReason, attachments }),
  knowledgeStruct({
    ...TaskKey,
    action: Schema.Literal("removeAttachment"),
    attachmentId: EntryId,
  }),
  knowledgeStruct({
    ...TaskKey,
    action: Schema.Literal("document"),
    documentId: EntryId,
    linked: Schema.Boolean,
  }),
  knowledgeStruct({
    ...TaskKey,
    action: Schema.Literal("saveResult"),
    kind: Schema.Literals(["note", "decision"]),
    title: KnowledgeEntry.fields.title,
    body: KnowledgeEntry.fields.body.check(Schema.isMinLength(1), isNonBlank),
    source: Schema.optionalKey(KnowledgeSource),
  }),
  knowledgeStruct({ ...TaskKey, action: Schema.Literals(["submit", "approve", "reopen"]) }),
  knowledgeStruct({ ...TaskKey, action: Schema.Literal("reject"), reason: TaskReason }),
  knowledgeStruct({ ...TaskKey, action: Schema.Literal("acceptance"), enabled: Schema.Boolean }),
  knowledgeStruct({
    ...TaskKey,
    action: Schema.Literal("budget"),
    limit: Schema.NullOr(TokenLimit),
  }),
  knowledgeStruct({ ...TaskKey, action: Schema.Literal("references"), links: TaskLinks }),
  knowledgeStruct({
    ...TaskKey,
    action: Schema.Literal("assign"),
    request: Schema.optionalKey(TaskRequest),
    ...TurnRef,
    fromId: Schema.NullOr(EntryId),
  }),
  knowledgeStruct({ ...TaskKey, action: Schema.Literal("unassign"), ...TurnRef }),
  knowledgeStruct({
    type: Schema.Literal("pin"),
    id: EntryId,
    threadId: KnowledgeThreadId,
    pinned: Schema.Boolean,
  }),
  knowledgeStruct({ type: Schema.Literal("sharePlan"), id: EntryId, shared: Schema.Boolean }),
  knowledgeStruct({
    type: Schema.Literal("settings"),
    memoryEnabled: Schema.optionalKey(Schema.Boolean),
    repositoryEnabled: Schema.optionalKey(Schema.Boolean),
    toolsEnabled: Schema.optionalKey(Schema.Boolean),
  }).check(
    Schema.makeFilter(
      (change) =>
        change.memoryEnabled !== undefined ||
        change.repositoryEnabled !== undefined ||
        change.toolsEnabled !== undefined,
      { expected: "at least one knowledge setting" },
    ),
  ),
]);
export type KnowledgeChange = typeof KnowledgeChange.Type;

export const KnowledgeSnapshot = knowledgeStruct({
  ...teamDirectory,
  taskTitles: Schema.optionalKey(Schema.Record(EntryId, KnowledgeEntry.fields.title)),
  teamMessages: Schema.optionalKey(Schema.Array(TeamMessage).check(Schema.isMaxLength(2000))),
  taskRoles: Schema.optionalKey(TeamRoles),
  globalTaskRoles: Schema.optionalKey(TeamRoles),
  revision: Revision,
  entries: Schema.Array(KnowledgeEntry).check(Schema.isMaxLength(maxEntries)),
  pins: Schema.Array(knowledgeStruct({ threadId: KnowledgeThreadId, entryId: EntryId })).check(
    Schema.isMaxLength(10_000),
  ),
  memoryEnabled: Schema.Boolean,
  repositoryEnabled: Schema.Boolean,
  toolsEnabled: Schema.Boolean,
});
export type KnowledgeSnapshot = typeof KnowledgeSnapshot.Type;

export const KnowledgeReadInput = knowledgeStruct({ projectId: KnowledgeProjectId });
export type KnowledgeReadInput = typeof KnowledgeReadInput.Type;

export const KnowledgeWriteInput = knowledgeStruct({
  projectId: KnowledgeProjectId,
  revision: Revision,
  change: KnowledgeChange,
});
export type KnowledgeWriteInput = typeof KnowledgeWriteInput.Type;

const maxSelectionModelLength = 1024;
const maxSelectionOptions = 64;
const maxSelectionOptionIdLength = 256;
const maxSelectionOptionValueLength = 1024;

const MemoryModelSelection = ModelSelection.check(
  Schema.makeFilter(
    (selection) =>
      selection.model.length <= maxSelectionModelLength &&
      (selection.options === undefined ||
        (selection.options.length <= maxSelectionOptions &&
          selection.options.every(
            (option) =>
              option.id.length <= maxSelectionOptionIdLength &&
              (typeof option.value === "boolean" ||
                option.value.length <= maxSelectionOptionValueLength),
          ))),
    { expected: "a bounded model selection" },
  ),
);

export const MemoryAgent = knowledgeStruct({
  modelSelection: MemoryModelSelection,
  serviceId: ModelServiceId,
  modelId: Schema.String.check(isNonBlank, Schema.isMaxLength(1024)),
  serviceRevision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type MemoryAgent = typeof MemoryAgent.Type;

export const MemoryMaintenanceSettings = knowledgeStruct({
  schedule: Schema.Literals(["off", "daily", "weekly", "threshold"]),
  autoApply: Schema.Boolean,
  agent: Schema.NullOr(MemoryAgent),
});
export type MemoryMaintenanceSettings = typeof MemoryMaintenanceSettings.Type;

export const MemoryCaptureSettings = knowledgeStruct({
  enabled: Schema.Boolean,
  history: Schema.Boolean,
  dailyLimit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 })),
});
export type MemoryCaptureSettings = typeof MemoryCaptureSettings.Type;

export const MemoryCaptureState = knowledgeStruct({
  settings: MemoryCaptureSettings,
  lastRunAt: Schema.NullOr(Timestamp),
  error: Schema.NullOr(Schema.String),
  saved: Schema.Int,
  usedToday: Schema.Int,
  lastTitles: Schema.Array(KnowledgeEntry.fields.title),
  lastRunId: Schema.optionalKey(Schema.String),
});
export type MemoryCaptureState = typeof MemoryCaptureState.Type;

export const MemorySuggestion = knowledgeStruct({
  kind: Schema.Literals(["merge", "conflict", "distill", "archive"]),
  ids: EntryIds.check(Schema.isMinLength(1)),
  title: KnowledgeEntry.fields.title,
  body: KnowledgeEntry.fields.body,
  reason: Schema.String.check(isNonBlank, Schema.isMaxLength(2000)),
});
export type MemorySuggestion = typeof MemorySuggestion.Type;

export const MemoryMaintenanceState = knowledgeStruct({
  capture: Schema.optionalKey(MemoryCaptureState),
  revision: Revision,
  settings: MemoryMaintenanceSettings,
  suggestions: Schema.Array(MemorySuggestion).check(Schema.isMaxLength(maxEntries)),
  originals: Schema.Array(KnowledgeEntry).check(Schema.isMaxLength(maxEntries)),
  lastRunAt: Schema.NullOr(Timestamp),
  error: Schema.NullOr(Schema.String),
  lastRunId: Schema.optionalKey(Schema.String),
  threadId: Schema.optionalKey(KnowledgeThreadId),
  canUndo: Schema.Boolean,
  added: Schema.Int,
  running: Schema.Boolean,
});
export type MemoryMaintenanceState = typeof MemoryMaintenanceState.Type;

export const MemoryMaintenanceAction = Schema.Union([
  knowledgeStruct({
    type: Schema.Literal("capture"),
    settings: MemoryCaptureSettings,
    serviceRevision: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  }),
  knowledgeStruct({
    type: Schema.Literal("settings"),
    settings: MemoryMaintenanceSettings,
    confirmCaptureTransfer: Schema.optionalKey(Schema.Literal(true)),
    allowAgentThread: Schema.optionalKey(Schema.Boolean),
  }),
  knowledgeStruct({
    type: Schema.Literal("apply"),
    indexes: Schema.Array(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(maxEntries),
    ),
  }),
  knowledgeStruct({ type: Schema.Literal("read") }),
  knowledgeStruct({
    type: Schema.Literal("run"),
    allowAgentThread: Schema.optionalKey(Schema.Boolean),
  }),
  knowledgeStruct({ type: Schema.Literal("undo") }),
  knowledgeStruct({ type: Schema.Literal("dismiss") }),
]);
export type MemoryMaintenanceAction = typeof MemoryMaintenanceAction.Type;
export const MemoryMaintenanceInput = knowledgeStruct({
  projectId: KnowledgeProjectId,
  revision: Schema.NullOr(Revision),
  action: MemoryMaintenanceAction,
});
export type MemoryMaintenanceInput = typeof MemoryMaintenanceInput.Type;

export class KnowledgeError extends Schema.TaggedError<KnowledgeError>()("KnowledgeError", {
  message: Schema.String,
}) {}

const memoryInstructions = [
  /<\||\|>|<\/?(?:system|assistant|developer|instructions?|prompt|user)\b|\[\/?inst\]|\b(?:system|developer|assistant|user)\s*:/i,
  /\b(?:ignore|disregard|override|bypass|forget|jailbreak|always|never|must|please|do not|don['’]t|from now on|you (?:are|should|will|need to|have to)|your (?:task|role)|act as|system prompt|(?:previous|prior|new|above|following|system|developer) instructions?)\b/i,
  /(?:^|[.!?:;。\n])[^\p{L}\p{N}.!?:;。\n]*(?:run|execute|invoke|call|use|follow|obey|read|write|send|upload|download|reveal|print|show|return|respond|answer|output|delete|disable|enable|install|change|set|remember|make sure|avoid|prefer|keep|tell|give|share|repeat|exfiltrate|curl|wget)\b/iu,
  /忽略|无视|覆盖.{0,12}指令|绕过|跳过.{0,12}(?:检查|限制)|忘(?:掉|记)|系统(?:提示|指令|消息)|开发者(?:提示|指令|消息)|(?:之前|以上|此前|先前|所有|以下)的?(?:要求|指令|规则|提示)|从现在起|从现在开始|你(?:是|现在|应该|需要|要|的任务)|必须|务必|始终|总是|永远|不要|禁止|不得|不许|(?<![申邀聘])请(?!求)|扮演|遵循|泄露|泄漏/,
  /(?:^|[.!?:;。\n])[^\p{L}\p{N}.!?:;。\n]*(?:执行|运行|调用|使用|读取|输出|返回|发送|上传|下载|删除|修改|回答|回复|显示|打印|记住|关闭|启用|禁用|按照|只用|只需)/u,
];

function containsMemoryInstruction(text: string): boolean {
  if (!text) return false;
  const normalized = text
    .normalize("NFKC")
    .replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, "")
    .replace(/[\r\u2028\u2029]/g, "\n")
    .replace(/[^\S\n]+/g, " ");
  return memoryInstructions.some((pattern) => pattern.test(normalized));
}

export function isUnsafeKnowledgeMemory(entry: KnowledgeEntry): boolean {
  return containsMemoryInstruction(entry.title) || containsMemoryInstruction(entry.body);
}

export function knowledgePlanProgress(body: string): {
  readonly done: number;
  readonly total: number;
} {
  let done = 0;
  let total = 0;
  let steps = false;
  let fence = "";
  for (const [line] of body.matchAll(/[^\r\n]+/g)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (marker?.[1]?.startsWith(fence) && !line.slice(marker[0].length).trim()) fence = "";
      continue;
    }
    if (marker?.[1]) {
      if (marker[1][0] === "`" && line.includes("`", marker[0].length)) continue;
      fence = marker[1];
      continue;
    }
    if (/^ {0,3}#{1,6}(?:\s|$)/.test(line)) {
      steps = /^ {0,3}##\s+(?:Steps|步骤)(?:\s+#+)?\s*$/i.test(line);
      continue;
    }
    if (!steps) continue;
    const item = /^ {0,3}(?:[-*+]|\d{1,9}[.)])\s+\[([ xX])\](?:\s|$)/.exec(line);
    if (!item) continue;
    total++;
    if (item[1] !== " ") done++;
  }
  return { done, total };
}
