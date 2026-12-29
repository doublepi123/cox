import { markdownProseDirection, textDirection } from "~/textDirection";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { useClientSettings } from "../../hooks/useSettings";
import { translateCurrent, useTranslation } from "../../i18n";
import { Link } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import { connectionStatusTitle } from "@t3tools/client-runtime/connection";
import {
  SCHEDULED_TASK_SEND_MODE_COPY,
  SCHEDULED_TASK_SEND_MODES,
} from "@t3tools/client-runtime/scheduled-task-send-mode";
import { scheduledTaskDefaultModel } from "@t3tools/client-runtime/scheduled-task-model";
import {
  SCHEDULED_TASK_TEMPLATES,
  type ScheduledTaskTemplate,
} from "@t3tools/client-runtime/scheduled-task-templates";
import { scheduleTimeZoneLabel } from "@t3tools/client-runtime/scheduled-task-time-zone";
import { AsyncResult } from "effect/reactivity";
import {
  ChevronDownIcon,
  Clock3Icon,
  CopyIcon,
  InboxIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type {
  EnvironmentId,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
  ProjectId,
  ScheduledTask,
  ScheduledTaskId,
  ScheduledTaskSchedule,
  ScheduledTaskThreadMode,
  ScheduledTaskSendMode,
  ScheduledTaskUpsertInput,
  ScheduledTaskWebhookDeliverySummary,
  ThreadId,
} from "@t3tools/contracts";
import {
  DEFAULT_WEBHOOK_PROMPT,
  emptyWebhookFilterDraft,
  parseWebhookFilterDrafts,
  removeWebhookFilterDraft,
  WEBHOOK_FILTER_OPS,
  webhookFilterDraftsChanged,
  type WebhookFilterDraft,
  cannotInheritWebhookSettings,
} from "@t3tools/client-runtime/scheduled-task-webhook";
import {
  MAX_WEBHOOK_DELIVERY_AGE_MINUTES,
  MAX_WEBHOOK_FILTERS,
  MIN_SCHEDULED_TASK_INTERVAL_MS,
  ProviderInstanceId,
  reportedScheduledRunStatus,
  resolveEnvironmentMachineKind,
  scheduledTaskThreadMode,
  trimAsciiWhitespace,
} from "@t3tools/contracts";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";

import { formatDateTimeTimestamp, formatTimeOfDay } from "../../timestampFormat";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance, selectsPlanAgent } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { requestConfirmDialog } from "../../confirmDialog";
import { ScheduledRelativeLabel } from "./ScheduledRelativeLabel";
import { webhookAddress } from "@t3tools/client-runtime/webhook-address";
import { useNavigate } from "@tanstack/react-router";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import {
  useEnvironment,
  useEnvironmentHttpBaseUrl,
  type EnvironmentPresentation,
} from "../../state/environments";
import {
  useDestinationThreadShells,
  useProjects,
  useQuietThreadShellSelector,
} from "../../state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { buildThreadRouteParams } from "../../threadRoutes";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { useThreadSearch } from "../../state/queries";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "../../state/server";
import { threadFamilies } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { WorktreeBaseBranchPicker } from "../WorktreeBaseBranchPicker";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { ConnectionStatusDot, connectionPhaseDotClassName } from "../ConnectionStatusDot";
import { AuthOrchestrationOperateScope, AuthTerminalOperateScope } from "@t3tools/contracts";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsGroup } from "./SettingsGroup";
import { WorkflowSettings } from "./WorkflowSettings";
import { settingsScopeEnvironmentLabel, settingsScopeEnvironmentLabels } from "./settingsScopeAxis";
import { isServerConfigPending } from "@t3tools/client-runtime/state/shared-settings";
import {
  WEBHOOK_SIGNATURE_DEFAULTS,
  changeDraftProject,
  moveDraftToThread,
  scheduledTaskDestinationThreads,
  unbindDraftFromThread,
  webhookDraftErrors,
  webhookDeliveryLabel,
  defaultScheduledTaskProjectId,
  matchesScheduledTaskScope,
  scheduleFromDraft,
  isFutureRunAt,
  rebaseTaskDraft,
  taskToDraft,
  type DraftState,
  type ScheduleMode,
  type WorkspaceMode,
} from "./scheduledTasksSettings.logic";
import { Label } from "../ui/label";
import { Menu, MenuTrigger, MenuPopup, MenuItem, MenuSeparator } from "../ui/menu";
import { ToggleGroup, Toggle } from "../ui/toggle-group";
import { Skeleton } from "../ui/skeleton";
import { Empty, EmptyHeader, EmptyTitle, EmptyDescription, EmptyMedia } from "../ui/empty";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { createModelSelection } from "@t3tools/shared/model";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { stackedThreadToast, toastManager } from "../ui/toast";

import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
const WEEKDAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const NEW_THREAD_DESTINATION = " new-thread";

const WORKSPACE_MODE_LABELS: Record<WorkspaceMode, string> = {
  worktree: "Create a new worktree",
  root: "Use the project checkout",
  existing_worktree: "Use a specific checkout",
};

const SCHEDULED_TASK_SUMMARY_KEYS: Readonly<Record<string, string>> = {
  "Not connected:": "Not connected: {environments}",
  "Loading scheduled tasks on": "Loading scheduled tasks on {environments}",
  "Could not load scheduled tasks:": "Could not load scheduled tasks: {environments}",
  "No tasks on": "No tasks on {environments}",
};

const EMPTY_DRAFT: DraftState = {
  editingId: null,
  title: "",
  prompt: "",
  enabled: true,
  scheduleMode: "fixed",
  intervalMinutes: "15",
  runAtLocal: "",
  timeOfDay: "09:00",
  weekdays: new Set([1, 2, 3, 4, 5]),
  projectId: "",
  threadId: "",
  threadMode: "new_thread",
  sendMode: "queue",
  workspaceMode: "worktree",
  baseRef: "main",
  startFromOrigin: true,
  existingWorktreePath: "",
  modelSelection: null,
  runtimeMode: "full-access",
  interactionMode: "default",
  gateScript: "",
  signatureEnabled: false,
  ...WEBHOOK_SIGNATURE_DEFAULTS,
  signatureSecret: "",
  maxDeliveryAgeMinutes: "",
  replayKey: "",
  coalesceKey: "",
  coalesceWindowSeconds: "",
  filters: [],
  savedFilters: [],
};

function WebhookFiltersField({
  filters,
  onChange,
}: {
  filters: ReadonlyArray<WebhookFilterDraft>;
  onChange: (filters: ReadonlyArray<WebhookFilterDraft>) => void;
}) {
  const { t } = useTranslation();
  const update = (index: number, patch: Partial<WebhookFilterDraft>) =>
    onChange(filters.map((filter, at) => (at === index ? { ...filter, ...patch } : filter)));
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <Label>{t("Filters")}</Label>
          <p className="text-sm text-muted-foreground">
            {t(
              "Run only when every filter matches. Other requests are logged as filtered. Separate “is one of” values with commas; a value can't contain a comma.",
            )}
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={filters.length >= MAX_WEBHOOK_FILTERS}
          onClick={() => onChange([...filters, emptyWebhookFilterDraft()])}
        >
          <PlusIcon />
          {t("Add filter")}
        </Button>
      </div>
      {filters.map((filter, index) => (
        // Always stacked: the dialog stays narrow on wide windows, so a single line
        // would cut off typical paths and values. The grid wrappers size each control
        // without restyling it; a grid item stretches to its minmax(0, 1fr) track.
        <div key={filter.id} className="space-y-2 pt-1">
          <div className="flex items-center gap-2">
            <div className="grid min-w-0 flex-1 grid-cols-1">
              <Input
                dir="ltr"
                aria-label={t("Filter {index} path", { index: index + 1 })}
                placeholder={t("body.action")}
                value={filter.path}
                onChange={(event) => update(index, { path: event.target.value })}
              />
            </div>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("Remove filter {index}", { index: index + 1 })}
              onClick={() => onChange(removeWebhookFilterDraft(filters, filter.id))}
            >
              <Trash2Icon />
            </Button>
          </div>
          <div className="flex items-center gap-2">
            <Select
              value={filter.op}
              onValueChange={(op) => {
                const known = WEBHOOK_FILTER_OPS.find((option) => option.op === op);
                if (known) update(index, { op: known.op });
              }}
            >
              <div className="grid w-44 shrink-0 grid-cols-1">
                <SelectTrigger
                  size="sm"
                  aria-label={t("Filter {index} test", { index: index + 1 })}
                >
                  <SelectValue>
                    {t(WEBHOOK_FILTER_OPS.find((option) => option.op === filter.op)?.label ?? "")}
                  </SelectValue>
                </SelectTrigger>
              </div>
              <SelectPopup>
                {WEBHOOK_FILTER_OPS.map((option) => (
                  <SelectItem key={option.op} value={option.op}>
                    {t(option.label)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            {filter.op === "exists" ? null : (
              <div className="grid min-w-0 flex-1 grid-cols-1">
                <Input
                  aria-label={t("Filter {index} value", { index: index + 1 })}
                  placeholder={filter.op === "in" ? t("opened, reopened") : t("opened")}
                  value={filter.value}
                  onChange={(event) => update(index, { value: event.target.value })}
                />
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function Field({
  label,
  hint,
  htmlFor,
  children,
}: {
  label: string;
  hint?: string;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label layout="spread" htmlFor={htmlFor}>
        <span>{label}</span>
        {hint ? (
          <span className="font-normal text-2xs text-muted-foreground/80">{hint}</span>
        ) : null}
      </Label>
      {children}
    </div>
  );
}

export function scheduleLabel(
  schedule: ScheduledTaskSchedule,
  timestampFormat: TimestampFormat,
  timeZone?: string,
  nextRunAt?: string | null,
): string {
  if (schedule.type === "webhook") return translateCurrent("On webhook");
  if (schedule.type === "interval") {
    const minutes = schedule.everyMs / 60_000;
    return Number.isInteger(minutes)
      ? translateCurrent("Every {count} min", { count: minutes })
      : translateCurrent("Every {count} sec", { count: Math.round(schedule.everyMs / 1000) });
  }
  if (schedule.type === "once")
    return translateCurrent("Once at {time}", {
      time: formatDateTimeTimestamp(schedule.runAt, timestampFormat),
    });
  const weekdays = [...new Set(schedule.weekdays ?? [])]
    .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)
    .toSorted((a, b) => a - b);
  const days =
    weekdays.length === 0 || weekdays.length === 7
      ? translateCurrent("Daily")
      : weekdays.length === 5 && weekdays.every((day) => day >= 1 && day <= 5)
        ? translateCurrent("Weekdays")
        : weekdays.map((day) => translateCurrent(WEEKDAY_LABELS[day] ?? "")).join(", ");
  const label = translateCurrent("{days} at {time}", {
    days,
    time: formatTimeOfDay(schedule.timeOfDay, timestampFormat),
  });
  const zone = scheduleTimeZoneLabel(timeZone, nextRunAt);
  return zone === undefined ? label : `${label} ${zone}`;
}

function deliveryOutcomeVariant(outcome: string) {
  if (outcome === "accepted") return "success";
  if (
    outcome === "duplicate" ||
    outcome === "coalesced" ||
    outcome === "disabled" ||
    outcome === "rate_limited" ||
    outcome === "expired"
  ) {
    return "warning";
  }
  if (outcome === "dispatch_failed" || outcome === "rejected_signature") return "error";
  return "outline";
}

function statusVariant(status: ScheduledTask["lastRunStatus"]) {
  if (status === "failed") return "error";
  if (status === "succeeded") return "success";
  if (status === "running") return "info";
  return "outline";
}

export function ScheduledTasksSettings(target: {
  readonly environmentId?: EnvironmentId | undefined;
  readonly taskId?: ScheduledTaskId | undefined;
}) {
  const setting = useSearchableSetting();
  const section = setting("scheduled-tasks");
  const { t } = useTranslation();
  const { scope, environments, connectedEnvironments, environment } = useSettingsScope();
  const [editor, setEditor] = useState<{
    environmentId: EnvironmentId;
    task: ScheduledTask | null;
    finalFocus?: () => boolean;
    template?: Partial<DraftState>;
  } | null>(null);
  const openForEdit = (environmentId: EnvironmentId, task: ScheduledTask) => {
    setEditor({ environmentId, task });
  };
  const defaultEnvironment = environment ?? connectedEnvironments[0];
  const linkedEnvironmentId = target.environmentId ?? defaultEnvironment?.environmentId;
  const linkedEnvironmentConnected = environments.some(
    (entry) =>
      entry.environmentId === linkedEnvironmentId &&
      entry.connection.phase === "connected" &&
      entry.serverConfig !== null,
  );
  const linkedTasksQuery = useEnvironmentQuery(
    target.taskId !== undefined && linkedEnvironmentId !== undefined && linkedEnvironmentConnected
      ? serverEnvironment.scheduledTasksLive({ environmentId: linkedEnvironmentId, input: {} })
      : null,
  );
  const linkedTask = linkedTasksQuery.data?.tasks.find(
    (task) =>
      task.id === target.taskId &&
      linkedEnvironmentId !== undefined &&
      matchesScheduledTaskScope(scope, linkedEnvironmentId, task.projectId),
  );
  useEffect(() => {
    if (
      editor !== null &&
      editor.task !== null &&
      linkedTask !== undefined &&
      editor.task.id === linkedTask.id &&
      editor.task !== linkedTask
    ) {
      setEditor({ ...editor, task: linkedTask });
    }
  }, [editor, linkedTask]);
  // A `taskId` link opens its editor once, the first time the task loads. The editor then owns
  // the session until close, so a disconnect that disables the query cannot drop unsaved edits.
  // An editor the user already opened wins: a late-loading link must not replace its draft.
  const [openedLinkTaskId, setOpenedLinkTaskId] = useState<ScheduledTaskId | undefined>();
  if (target.taskId === undefined && openedLinkTaskId !== undefined) {
    setOpenedLinkTaskId(undefined);
  }
  if (linkedTask && linkedEnvironmentId !== undefined && openedLinkTaskId !== target.taskId) {
    setOpenedLinkTaskId(target.taskId);
    if (editor === null) {
      const actionsId = taskActionsId(linkedEnvironmentId, linkedTask.id);
      setEditor({
        environmentId: linkedEnvironmentId,
        task: linkedTask,
        finalFocus: () => {
          // Removing taskId remounts Settings, including on Back. Focus the replacement row
          // after React commits so it scrolls into view.
          queueMicrotask(() => {
            const actions = document.getElementById(actionsId);
            if (actions && !actions.matches(":disabled")) actions.focus();
            else document.getElementById(section.id)?.focus();
          });
          return false;
        },
      });
    }
  }
  const navigate = useNavigate({ from: "/settings/scheduled-tasks" });
  const closeEditor = async () => {
    if (target.taskId !== undefined) {
      await navigate({
        to: "/settings/scheduled-tasks",
        search: ({ taskId: _closed, ...rest }) => rest,
        replace: true,
      });
    }
    setEditor(null);
  };
  const createPermissions = useAtomValue(
    scheduledTaskCreatePermissionsAtom(
      environmentIdsKey(connectedEnvironments.map((entry) => entry.environmentId)),
    ),
  );
  const permittedEnvironments = connectedEnvironments.filter(
    (_entry, index) => createPermissions[index],
  );
  const creationEnvironment =
    permittedEnvironments.find(
      (entry) => entry.environmentId === defaultEnvironment?.environmentId,
    ) ?? permittedEnvironments[0];
  const openCreationTemplate = creationEnvironment
    ? (template: Partial<DraftState>) =>
        setEditor({ environmentId: creationEnvironment.environmentId, task: null, template })
    : undefined;
  return (
    <SettingsPageContainer>
      <SettingsSection
        {...section}
        variant="plain"
        headerAction={
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={!creationEnvironment}
            onClick={() =>
              creationEnvironment &&
              setEditor({ environmentId: creationEnvironment.environmentId, task: null })
            }
          >
            <PlusIcon className="size-3" />
            {t("New task")}
          </Button>
        }
      >
        {scope.kind === "unavailable" ? (
          <SettingsSection title={t("Unavailable selection")}>
            <SettingsRow title={scope.message} />
          </SettingsSection>
        ) : environments.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Clock3Icon />
              </EmptyMedia>
              <EmptyTitle>{t("No environments available")}</EmptyTitle>
              <EmptyDescription>
                {t("Connect an environment to manage scheduled tasks.")}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : environments.length > 1 ? (
          <ScheduledTaskEnvironmentList
            environmentId={linkedEnvironmentId}
            taskId={target.taskId}
            onEdit={openForEdit}
            onUseTemplate={openCreationTemplate}
          />
        ) : (
          <div className="space-y-8">
            {environments.map((entry) => (
              <ScheduledTaskEnvironmentSection
                key={entry.environmentId}
                environment={entry}
                taskId={linkedEnvironmentId === entry.environmentId ? target.taskId : undefined}
                onEdit={openForEdit}
                onUseTemplate={openCreationTemplate}
              />
            ))}
          </div>
        )}
      </SettingsSection>
      <WorkflowSettings />
      {editor ? (
        <ScheduledTaskEditorDialog
          key={`${editor.environmentId}:${editor.task?.id ?? "new"}`}
          initialEnvironmentId={editor.environmentId}
          finalFocus={editor.finalFocus}
          task={editor.task}
          template={editor.template}
          onClose={closeEditor}
        />
      ) : null}
    </SettingsPageContainer>
  );
}

const scheduledTaskCreatePermissionsAtom = environmentAtomList(
  "web-scheduled-task-create-permissions",
  serverEnvironment.upsertScheduledTask.permissionAtom,
);

const scheduledTasksListAtom = environmentAtomList("web-scheduled-tasks-list", (environmentId) =>
  serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
);

function ScheduledTaskEnvironmentList({
  environmentId,
  taskId,
  onEdit,
  onUseTemplate,
}: {
  readonly environmentId: EnvironmentId | undefined;
  readonly taskId: ScheduledTaskId | undefined;
  readonly onEdit: (environmentId: EnvironmentId, task: ScheduledTask) => void;
  readonly onUseTemplate: ((template: Partial<DraftState>) => void) | undefined;
}) {
  const { t } = useTranslation();
  const { scope, environments } = useSettingsScope();
  const connectedIds = environments.flatMap((environment) =>
    environment.connection.phase === "connected" && environment.serverConfig !== null
      ? [environment.environmentId]
      : [],
  );
  const queries = useAtomValue(scheduledTasksListAtom(environmentIdsKey(connectedIds)));
  const states = environments.map((environment) => {
    const index = connectedIds.indexOf(environment.environmentId);
    const query = index < 0 ? null : queries[index]!;
    const data = query === null ? null : AsyncResult.getOrElse(query, () => null);
    return {
      environment,
      connected: index >= 0,
      pending: isServerConfigPending(environment),
      timeZone: data?.timeZone,
      hasAnyTask: (data?.tasks.length ?? 0) > 0,
      tasks: data?.tasks.filter((task) =>
        matchesScheduledTaskScope(scope, environment.environmentId, task.projectId),
      ),
      error: query?._tag === "Failure" ? formatEnvironmentQueryError(query.cause) : null,
    };
  });
  const linkedState = states.find((state) => state.environment.environmentId === environmentId);
  const linkedTask = linkedState?.tasks?.find((task) => task.id === taskId);

  const loaded = states.filter((state) => state.connected && state.error === null && state.tasks);
  const populated = loaded.filter((state) => state.tasks && state.tasks.length > 0);
  const loading = states.some(
    (state) => (state.connected || state.pending) && state.error === null && !state.tasks,
  );
  const placeholder = loading && populated.length === 0;
  const empty = populated.length === 0 && loaded.length > 0 && !loading;
  const hiddenBySelection = loaded.some((state) => state.hasAnyTask);
  const summaries: Record<string, string[]> = {
    "Not connected:": [],
    "Loading scheduled tasks on": [],
    "Could not load scheduled tasks:": [],
    "No tasks on": [],
  };
  for (const { environment, connected, pending, tasks, error } of states) {
    const label = settingsScopeEnvironmentLabel(environment, environments);
    if (!connected && !pending) {
      summaries["Not connected:"]!.push(
        t("{environment} ({status})", {
          environment: label,
          status: t(connectionStatusTitle(environment.connection)),
        }),
      );
    } else if (error !== null) {
      summaries["Could not load scheduled tasks:"]!.push(
        t("{environment}: {error}", { environment: label, error }),
      );
    } else if (!tasks) {
      if (!placeholder) summaries["Loading scheduled tasks on"]!.push(label);
    } else if (tasks.length === 0 && populated.length > 0) {
      summaries["No tasks on"]!.push(label);
    }
  }

  return (
    <SettingsGroup>
      {populated.map(({ environment, tasks, timeZone }) => {
        return (
          <div key={environment.environmentId} className="divide-y divide-border/50">
            <div className="flex items-center justify-between gap-3">
              <ConnectionStatusDot
                dotClassName={connectionPhaseDotClassName(environment.connection.phase)}
                tooltipText={t(connectionStatusTitle(environment.connection))}
              />
              <span className="text-xs text-muted-foreground">
                {t(connectionStatusTitle(environment.connection))}
              </span>
            </div>
            {tasks?.map((task) => (
              <ScheduledTaskRow
                key={task.id}
                environmentId={environment.environmentId}
                task={task}
                timeZone={timeZone}
                onEdit={() => onEdit(environment.environmentId, task)}
              />
            ))}
          </div>
        );
      })}
      {taskId && linkedState?.tasks && linkedState.error === null && !linkedTask ? (
        <SettingsRow
          title={t("Task unavailable")}
          description={t(
            "This task was deleted or belongs to a different project. Check your project filter.",
          )}
          role="status"
        />
      ) : null}
      {placeholder ? <ScheduledTaskRowsSkeleton /> : null}
      {empty ? (
        hiddenBySelection ? (
          <SettingsRow
            title={t("No scheduled tasks")}
            description={t("No tasks match this environment and project selection.")}
          />
        ) : (
          <ScheduledTaskEmptyState onUseTemplate={onUseTemplate} />
        )
      ) : null}
      {Object.entries(summaries).map(([label, entries]) => {
        if (entries.length === 0) return null;
        const summary = t(SCHEDULED_TASK_SUMMARY_KEYS[label]!, {
          environments: entries.join(", "),
        });
        return (
          <SharedTooltipTrigger
            key={label}
            render={
              <p
                className="truncate px-3 py-2.5 text-xs text-muted-foreground sm:px-4"
                role="status"
              />
            }
            label={summary}
          >
            {summary}
          </SharedTooltipTrigger>
        );
      })}
    </SettingsGroup>
  );
}

function ScheduledTaskEnvironmentSection({
  environment,
  taskId,
  onEdit,
  onUseTemplate,
}: {
  readonly environment: EnvironmentPresentation;
  readonly taskId?: ScheduledTaskId | undefined;
  readonly onEdit: (environmentId: EnvironmentId, task: ScheduledTask) => void;
  readonly onUseTemplate: ((template: Partial<DraftState>) => void) | undefined;
}) {
  const { t } = useTranslation();
  const { scope } = useSettingsScope();
  const connected =
    environment.connection.phase === "connected" && environment.serverConfig !== null;
  const tasksQuery = useEnvironmentQuery(
    connected
      ? serverEnvironment.scheduledTasksLive({
          environmentId: environment.environmentId,
          input: {},
        })
      : null,
  );
  const tasks = tasksQuery.data?.tasks.filter((task) =>
    matchesScheduledTaskScope(scope, environment.environmentId, task.projectId),
  );
  const hasAnyTask = (tasksQuery.data?.tasks.length ?? 0) > 0;
  const linkedTask = tasks?.find((task) => task.id === taskId);
  return (
    <SettingsSection
      title={environment.label}
      hideTitle
      icon={
        <EnvironmentMachineIcon
          kind={resolveEnvironmentMachineKind(environment.serverConfig)}
          className="size-3.5"
        />
      }
    >
      {isServerConfigPending(environment) ? (
        <ScheduledTaskRowsSkeleton />
      ) : !connected ? (
        <SettingsRow
          title={t("Environment disconnected")}
          description={t("Reconnect {environment} to view its scheduled tasks.", {
            environment: environment.label,
          })}
        />
      ) : tasksQuery.error ? (
        <SettingsRow title={t("Could not load scheduled tasks")} description={tasksQuery.error} />
      ) : !tasks ? (
        <ScheduledTaskRowsSkeleton />
      ) : (
        <>
          {taskId && !linkedTask ? (
            <SettingsRow
              title={t("Task unavailable")}
              description={t(
                "This task was deleted or belongs to a different project. Check your project filter.",
              )}
              role="status"
            />
          ) : null}
          {tasks.length === 0 ? (
            hasAnyTask ? (
              <SettingsRow
                title={t("No scheduled tasks")}
                description={t("No tasks match this environment and project selection.")}
              />
            ) : (
              <ScheduledTaskEmptyState onUseTemplate={onUseTemplate} />
            )
          ) : (
            tasks.map((task) => (
              <ScheduledTaskRow
                key={task.id}
                environmentId={environment.environmentId}
                task={task}
                timeZone={tasksQuery.data?.timeZone}
                onEdit={() => onEdit(environment.environmentId, task)}
              />
            ))
          )}
        </>
      )}
    </SettingsSection>
  );
}

function templateDraft(template: ScheduledTaskTemplate): Partial<DraftState> {
  return template.schedule.type === "interval"
    ? { scheduleMode: "interval", intervalMinutes: String(template.schedule.everyMs / 60_000) }
    : {
        scheduleMode: "fixed",
        timeOfDay: template.schedule.timeOfDay,
        weekdays: new Set(template.schedule.weekdays ?? []),
      };
}

function ScheduledTaskEmptyState({
  onUseTemplate,
}: {
  readonly onUseTemplate: ((template: Partial<DraftState>) => void) | undefined;
}) {
  const { t } = useTranslation();
  const templates = SCHEDULED_TASK_TEMPLATES.map((template) => {
    const title = t(template.title);
    const badge = t(template.badge);
    const description = t(template.description);
    return {
      id: template.id,
      title,
      badge,
      description,
      draft: { ...templateDraft(template), title, prompt: description },
    };
  });
  return (
    <div className="space-y-4">
      <Empty size="compact">
        <EmptyMedia variant="icon">
          <Clock3Icon />
        </EmptyMedia>
        <EmptyHeader>
          <EmptyTitle>{t("No scheduled tasks")}</EmptyTitle>
          <EmptyDescription>
            {t(
              "Run a prompt automatically on an interval, at a fixed time, once, or when a webhook is called.",
            )}
            <br />
            {t("Each run starts a new thread with the workspace and model below.")}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
      {onUseTemplate ? (
        <div className="space-y-2">
          <p className="px-3 text-sm font-medium">{t("Start from an example")}</p>
          {templates.map((template) => (
            <SettingsRow
              key={template.id}
              title={template.title}
              description={
                <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
                  <span className="shrink-0 font-medium">{template.badge}</span>
                  <span className="min-w-0 text-muted-foreground">{template.description}</span>
                </span>
              }
              control={
                <Button size="sm" variant="outline" onClick={() => onUseTemplate(template.draft)}>
                  {t("Use template")}
                </Button>
              }
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

const SKELETON_ROWS = [0, 1] as const;

function ScheduledTaskRowsSkeleton() {
  const { t } = useTranslation();
  return (
    <div
      role="status"
      aria-label={t("Loading scheduled tasks…")}
      className="divide-y divide-border/50"
    >
      {SKELETON_ROWS.map((row) => (
        <div
          key={row}
          aria-hidden
          className="flex items-center justify-between gap-3 px-3 py-3 sm:px-4"
        >
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton shape="pill" width="10rem" height="1rem" />
            <Skeleton shape="pill" width="min(100%, 24rem)" height="0.75rem" />
            <Skeleton shape="pill" width="12rem" height="0.75rem" />
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Skeleton shape="pill" width="2.25rem" height="1.25rem" />
            <Skeleton width="1.75rem" height="1.75rem" />
          </div>
        </div>
      ))}
    </div>
  );
}

function taskActionsId(environmentId: EnvironmentId, taskId: ScheduledTaskId) {
  return `scheduled-task-actions-${environmentId}:${taskId}`;
}

function ScheduledTaskRow({
  environmentId,
  task,
  timeZone,
  onEdit,
}: {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask;
  readonly timeZone: string | undefined;
  readonly onEdit: () => void;
}) {
  const { t } = useTranslation();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  const [busy, setBusy] = useState(false);
  const [deliveriesOpen, setDeliveriesOpen] = useState(false);
  const isWebhook = task.schedule.type === "webhook";
  const runStatus = reportedScheduledRunStatus(task);
  const toggle = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "scheduled task enabled",
  });
  const run = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "scheduled task run now",
  });
  const remove = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "scheduled task delete",
  });
  const act = async (action: "toggle" | "run" | "delete") => {
    if (busy || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
    setBusy(true);
    const result =
      action === "toggle"
        ? await toggle({ environmentId, input: { id: task.id, enabled: !task.enabled } })
        : action === "run"
          ? await run({ environmentId, input: { id: task.id } })
          : await remove({ environmentId, input: { id: task.id } });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("Could not update scheduled task"),
          description: atomCommandFailureMessage(result),
        }),
      );
    }
  };
  return (
    <SettingsRow
      title={<span dir={textDirection(task.title)}>{task.title}</span>}
      description={
        <span dir="auto" className="line-clamp-2">
          {task.prompt}
        </span>
      }
      status={
        <div className="flex flex-wrap items-center gap-2">
          <span>
            {scheduleLabel(task.schedule, timestampFormat, timeZone, task.nextRunAt)} ·{" "}
            {!task.enabled ? (
              t("Paused")
            ) : isWebhook ? (
              t("Listening")
            ) : task.nextRunAt ? (
              <>
                {t("Next run")} <ScheduledRelativeLabel value={task.nextRunAt} />
              </>
            ) : (
              t("Not scheduled")
            )}
          </span>
          {runStatus === "queued" ? (
            <Badge variant="outline">{t("Queued")}</Badge>
          ) : runStatus !== "never" ? (
            <Badge variant={statusVariant(runStatus)}>{runStatus}</Badge>
          ) : null}
          {task.threadId !== null && scheduledTaskThreadMode(task) !== "new_thread" ? (
            <ScheduledTaskThreadLink environmentId={environmentId} threadId={task.threadId} />
          ) : null}
          {task.createdFrom &&
          (task.createdFrom.threadId !== task.threadId ||
            scheduledTaskThreadMode(task) === "new_thread") ? (
            <span className="inline-flex min-w-0 items-center gap-1">
              {t("Scheduled from")}
              <ScheduledTaskThreadLink
                environmentId={environmentId}
                threadId={task.createdFrom.threadId}
              />
            </span>
          ) : null}
          {task.lastRunError ? <span className="text-destructive">{task.lastRunError}</span> : null}
        </div>
      }
      control={
        <div className="flex items-center gap-2">
          <Switch
            checked={task.enabled}
            disabled={busy || !canOperate}
            aria-label={t("Enable {name}", { name: task.title })}
            onCheckedChange={() => void act("toggle")}
          />
          <Menu>
            <MenuTrigger
              id={taskActionsId(environmentId, task.id)}
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  disabled={busy || !canOperate}
                  aria-label={t("Actions for {name}", { name: task.title })}
                />
              }
            >
              <MoreHorizontalIcon className="size-4" />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={onEdit}>
                <PencilIcon />
                {t("Edit")}
              </MenuItem>
              {isWebhook ? (
                <MenuItem onClick={() => setDeliveriesOpen(true)}>
                  <InboxIcon />
                  {t("Deliveries")}
                </MenuItem>
              ) : (
                <MenuItem onClick={() => void act("run")}>
                  <PlayIcon />
                  {t("Run now")}
                </MenuItem>
              )}
              <MenuSeparator />
              <MenuItem onClick={() => void act("delete")}>
                <Trash2Icon />
                {t("Delete")}
              </MenuItem>
            </MenuPopup>
          </Menu>
          {deliveriesOpen ? (
            <WebhookDeliveriesDialog
              environmentId={environmentId}
              task={task}
              onClose={() => setDeliveriesOpen(false)}
            />
          ) : null}
        </div>
      }
    />
  );
}

const selectShellTitle = (shell: EnvironmentThreadShell | null) =>
  shell === null ? null : shell.title.trim();

function ScheduledTaskThreadLink({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const { t } = useTranslation();
  const ref = scopeThreadRef(environmentId, threadId);
  const title = useQuietThreadShellSelector(ref, selectShellTitle);
  return (
    <Link
      to="/$environmentId/$threadId"
      params={buildThreadRouteParams(ref)}
      className="max-w-64 truncate underline underline-offset-2 hover:text-foreground"
    >
      {title || t("Open thread")}
    </Link>
  );
}

function WebhookDeliveriesDialog({
  environmentId,
  task,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask;
  readonly onClose: () => void;
}) {
  const { t } = useTranslation();
  const deliveriesQuery = useEnvironmentQuery(
    serverEnvironment.scheduledTaskWebhookDeliveries({
      environmentId,
      input: { id: task.id, acceptAnyOutcome: true },
    }),
  );
  const [selectedId, setSelectedId] = useState<ScheduledTaskWebhookDeliverySummary["id"] | null>(
    null,
  );
  const selectedQuery = useEnvironmentQuery(
    selectedId === null
      ? null
      : serverEnvironment.scheduledTaskWebhookDelivery({
          environmentId,
          input: { id: task.id, deliveryId: selectedId, acceptAnyOutcome: true },
        }),
  );
  const deliveries = deliveriesQuery.data?.deliveries ?? null;
  const selected = selectedQuery.data?.delivery ?? null;
  const error = selectedId === null ? deliveriesQuery.error : selectedQuery.error;
  const taskTitle = <bdi dir={textDirection(task.title)}>{task.title}</bdi>;

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPopup width="2xl">
        <DialogHeader>
          <DialogTitle>
            {t("Deliveries ·")} {taskTitle}
          </DialogTitle>
          <DialogDescription>{t("Recent requests to this task's webhook URL.")}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          {selectedId !== null && selected === null && selectedQuery.error === null ? (
            <p className="text-sm text-muted-foreground" role="status">
              {t("Loading delivery…")}
            </p>
          ) : selected ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Badge
                  variant={deliveryOutcomeVariant(
                    selected.pendingWindow ? "coalesced" : selected.outcome,
                  )}
                >
                  {t(webhookDeliveryLabel(selected))}
                </Badge>
                <span>
                  {selected.method} · <ScheduledRelativeLabel value={selected.receivedAt} />
                </span>
                {selected.signatureVerified ? (
                  <span className="text-muted-foreground">{t("Signature verified")}</span>
                ) : null}
              </div>
              {selected.error ? (
                <p
                  className={
                    selected.outcome === "filtered"
                      ? "text-sm text-muted-foreground"
                      : "text-sm text-destructive"
                  }
                >
                  {selected.error}
                </p>
              ) : null}
              <DeliveryBlock
                title={selected.pendingWindow ? t("Scheduled run") : t("Prompt sent to the agent")}
              >
                {selected.renderedPrompt ??
                  (selected.pendingWindow
                    ? t("Run scheduled when the window closes; no run started yet.")
                    : t("No run was started for this request."))}
              </DeliveryBlock>
              {selected.missingFields.length > 0 ? (
                <p className="text-sm text-muted-foreground">
                  {t("Empty placeholders:")} {selected.missingFields.join(", ")}
                </p>
              ) : null}
              <DeliveryBlock title={t("Headers")}>
                {Object.entries(selected.headers)
                  .map(([name, value]) => `${name}: ${value}`)
                  .join("\n")}
              </DeliveryBlock>
              {selected.query ? (
                <DeliveryBlock title={t("Query")}>{selected.query}</DeliveryBlock>
              ) : null}
              <DeliveryBlock title={selected.bodyTruncated ? t("Body (truncated)") : t("Body")}>
                {selected.body || t("(empty)")}
              </DeliveryBlock>
            </div>
          ) : selectedId !== null ? null : deliveries === null ? (
            <p className="text-sm text-muted-foreground" role="status">
              {t("Loading deliveries…")}
            </p>
          ) : deliveries.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("No requests yet.")}</p>
          ) : (
            <ul className="divide-y divide-border">
              {deliveries.map((delivery) => (
                <li key={delivery.id}>
                  <button
                    type="button"
                    className="flex w-full flex-wrap items-center gap-2 py-2 text-left text-sm hover:bg-accent/40"
                    onClick={() => setSelectedId(delivery.id)}
                  >
                    <Badge
                      variant={deliveryOutcomeVariant(
                        delivery.pendingWindow ? "coalesced" : delivery.outcome,
                      )}
                    >
                      {t(webhookDeliveryLabel(delivery))}
                    </Badge>
                    <span>{delivery.method}</span>
                    <span className="text-muted-foreground">
                      <ScheduledRelativeLabel value={delivery.receivedAt} />
                    </span>
                    {delivery.outcome === "filtered" && delivery.error ? (
                      <span className="text-muted-foreground">{delivery.error}</span>
                    ) : null}
                    {delivery.missingFields.length > 0 ? (
                      <span className="text-muted-foreground">
                        {t(
                          delivery.missingFields.length === 1
                            ? "{count} empty placeholder"
                            : "{count} empty placeholders",
                          { count: delivery.missingFields.length },
                        )}
                      </span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </DialogPanel>
        <DialogFooter>
          {selectedId !== null ? (
            <Button variant="outline" size="sm" onClick={() => setSelectedId(null)}>
              {t("Back")}
            </Button>
          ) : (
            <Button
              variant="outline"
              size="sm"
              disabled={deliveriesQuery.isPending}
              onClick={deliveriesQuery.refresh}
            >
              {t("Refresh")}
            </Button>
          )}
          <DialogClose render={<Button size="sm" />}>{t("Done")}</DialogClose>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function DeliveryBlock({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <Label>{title}</Label>
      <pre className="max-h-64 overflow-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap break-all">
        {children}
      </pre>
    </div>
  );
}

function WebhookEndpointField({
  environmentId,
  task,
}: {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask | null;
}) {
  const { t } = useTranslation();
  const canRotate = useAtomValue(
    serverEnvironment.rotateScheduledTaskWebhookToken.permissionAtom(environmentId),
  );
  const httpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const { copyToClipboard, isCopied } = useCopyToClipboard({ target: "webhook URL" });
  const rotate = useAtomCommand(serverEnvironment.rotateScheduledTaskWebhookToken, {
    label: "scheduled task rotate webhook token",
  });
  const [rotating, setRotating] = useState(false);
  const endpoint = task?.webhook;
  if (!task || !endpoint) {
    return <p className="text-sm text-muted-foreground">{t("The URL appears after you save.")}</p>;
  }
  const { address: url, copyable, note } = webhookAddress(endpoint, httpBaseUrl);
  const rotateUrl = async () => {
    const confirmed =
      (await requestConfirmDialog(t("Rotate this webhook URL?\nThe current URL stops working."), {
        variant: "destructive",
      })) ?? window.confirm(t("Rotate this webhook URL? The current URL stops working."));
    if (!confirmed) return;
    setRotating(true);
    const result = await rotate({ environmentId, input: { id: task.id } });
    setRotating(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("Could not rotate webhook URL"),
          description: atomCommandFailureMessage(result),
        }),
      );
    }
  };
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <Input
          readOnly
          aria-label={t("Webhook URL")}
          value={url}
          onFocus={(event) => event.currentTarget.select()}
        />
        <Button
          size="sm"
          variant="outline"
          type="button"
          disabled={!copyable}
          onClick={() => copyToClipboard(url, undefined)}
        >
          <CopyIcon />
          {isCopied ? t("Copied") : t("Copy")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          type="button"
          disabled={rotating || !canRotate}
          onClick={() => void rotateUrl()}
        >
          {t("Rotate")}
        </Button>
      </div>
      {note !== null ? <p className="text-xs text-muted-foreground">{note}</p> : null}
    </div>
  );
}

function ScheduledTaskEditorDialog({
  finalFocus,
  initialEnvironmentId,
  task,
  template,
  onClose,
}: {
  readonly finalFocus: (() => boolean) | undefined;
  readonly initialEnvironmentId: EnvironmentId;
  readonly task: ScheduledTask | null;
  readonly template?: Partial<DraftState> | undefined;
  readonly onClose: () => void;
}) {
  const [saving, setSaving] = useState(false);
  return (
    <Dialog
      open
      // A stray click outside would discard the unsaved draft; Escape and Cancel still close it.
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      {/* The form owns the draft so a keystroke re-renders it, not the dialog chrome. */}
      <DialogPopup width="xl" {...(finalFocus && { finalFocus })}>
        <ScheduledTaskEditorForm
          initialEnvironmentId={initialEnvironmentId}
          task={task}
          template={template}
          saving={saving}
          onSavingChange={setSaving}
          onClose={onClose}
        />
      </DialogPopup>
    </Dialog>
  );
}

const THREAD_MODE_LABELS: Record<ScheduledTaskThreadMode, string> = {
  new_thread: "New thread each run",
  continue: "One thread, continuing the conversation",
  fresh_session: "One thread, fresh session each run",
};

function ScheduledTaskDestination({
  environmentId,
  projectId,
  threadId,
  threadMode,
  disabled,
  onSelect,
  onThreadModeChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: string;
  readonly threadId: ThreadId | null;
  readonly threadMode: ScheduledTaskThreadMode;
  readonly disabled: boolean;
  readonly onSelect: (thread: { id: ThreadId; projectId: ProjectId } | null) => void;
  readonly onThreadModeChange: ((mode: ScheduledTaskThreadMode) => void) | undefined;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const ref = threadId === null ? null : scopeThreadRef(environmentId, threadId);
  const shellTitle = useQuietThreadShellSelector(ref, selectShellTitle);
  const family = useEnvironmentQuery(
    ref !== null && shellTitle === null
      ? threadFamilies.familyAtom(environmentId, ref.threadId)
      : null,
  );
  const threadTitle =
    shellTitle ?? family.data?.threads.find((row) => row.id === threadId)?.title.trim();
  const currentLabel =
    ref !== null
      ? threadTitle || t("Thread {id}", { id: ref.threadId })
      : threadMode === "new_thread"
        ? t("New thread each run")
        : t("Started by the first run");
  const shells = useDestinationThreadShells(open && !disabled);
  useThreadSearch(open && !disabled && projectId ? [environmentId] : [], query, {
    titlesOnly: true,
    ...(projectId
      ? { projectIdsByEnvironment: { [environmentId]: [projectId as ProjectId] } }
      : {}),
  });
  const threads = scheduledTaskDestinationThreads(shells, {
    environmentId,
    projectId,
    currentThreadId: threadId,
    query,
  });
  const search = query.trim().toLocaleLowerCase();
  const items: ReadonlyArray<string> = [
    ...(!search && onThreadModeChange ? [NEW_THREAD_DESTINATION] : []),
    ...(threadId !== null && currentLabel.toLocaleLowerCase().includes(search) ? [threadId] : []),
    ...threads.map((row) => row.id),
  ];
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery("");
  };
  const detail =
    threadMode === "new_thread"
      ? "Each run starts a new thread with the workspace and model below."
      : ref === null
        ? threadMode === "continue"
          ? "The first run starts a thread with the workspace and model below. Later runs continue that conversation."
          : "The first run starts a thread with the workspace and model below. Later runs post there, each in a fresh session without earlier runs' context."
        : threadMode === "continue"
          ? "Each run continues this conversation, in its workspace and with its current model."
          : "Each run starts a fresh session in this thread, without earlier runs' context.";
  return (
    <Field label={t("Destination")} htmlFor="scheduled-task-destination">
      {onThreadModeChange ? (
        <Select
          value={threadMode}
          onValueChange={(value) => onThreadModeChange(value as ScheduledTaskThreadMode)}
        >
          <SelectTrigger size="sm" id="scheduled-task-destination">
            <SelectValue>{t(THREAD_MODE_LABELS[threadMode])}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {(Object.keys(THREAD_MODE_LABELS) as ScheduledTaskThreadMode[]).map((mode) => (
              <SelectItem key={mode} value={mode}>
                {t(THREAD_MODE_LABELS[mode])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}
      {!onThreadModeChange || threadMode !== "new_thread" ? (
        <Combobox
          items={items}
          filteredItems={items}
          filter={null}
          autoHighlight
          open={open && !disabled}
          onOpenChange={handleOpenChange}
          value={threadId ?? (threadMode === "new_thread" ? NEW_THREAD_DESTINATION : null)}
          onValueChange={(value) => {
            if (value === NEW_THREAD_DESTINATION) onSelect(null);
            else {
              const picked = threads.find((row) => row.id === value);
              if (picked) onSelect(picked);
            }
            handleOpenChange(false);
          }}
        >
          <ComboboxTrigger
            id={
              onThreadModeChange
                ? "scheduled-task-destination-thread"
                : "scheduled-task-destination"
            }
            aria-label={onThreadModeChange ? t("Destination thread") : undefined}
            disabled={disabled}
            render={<Button variant="outline" size="sm" fill align="between" />}
          >
            <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate text-left" dir={textDirection(currentLabel)}>
              {currentLabel}
            </span>
            <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
          </ComboboxTrigger>
          <ComboboxPopup align="start" side="bottom" width="lg">
            <ComboboxSearchInput
              aria-label={t("Search threads")}
              placeholder={t("Search all threads...")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <ComboboxEmpty>{t("No threads found.")}</ComboboxEmpty>
            <ComboboxList limit="candidates">
              {items.map((value, index) => {
                const title =
                  value === NEW_THREAD_DESTINATION
                    ? t("New thread each run")
                    : value === threadId
                      ? currentLabel
                      : threads.find((row) => row.id === value)?.title || t("Untitled thread");
                return (
                  <ComboboxItem key={value} index={index} value={value}>
                    <span className="block truncate" dir={textDirection(title)}>
                      {title}
                    </span>
                  </ComboboxItem>
                );
              })}
            </ComboboxList>
          </ComboboxPopup>
        </Combobox>
      ) : null}
      <div className="space-y-1 text-sm">
        <p className="text-muted-foreground">{t(detail)}</p>
        {threadMode !== "new_thread" ? (
          <p className="text-muted-foreground">
            {t("Deleting the thread also deletes this task.")}
          </p>
        ) : null}
      </div>
    </Field>
  );
}

function ScheduledTaskEditorForm({
  initialEnvironmentId,
  task,
  template,
  saving,
  onSavingChange: setSaving,
  onClose,
}: {
  readonly initialEnvironmentId: EnvironmentId;
  readonly task: ScheduledTask | null;
  readonly template?: Partial<DraftState> | undefined;
  readonly saving: boolean;
  readonly onSavingChange: (saving: boolean) => void;
  readonly onClose: () => void;
}) {
  const { t } = useTranslation();
  const { scope, connectedEnvironments } = useSettingsScope();
  const [environmentId, setEnvironmentId] = useState(initialEnvironmentId);
  const environment = useEnvironment(environmentId);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const offersThreadModes =
    environment?.serverConfig?.environment.capabilities?.scheduledTaskThreadModes === true;
  const offersGateScripts =
    environment?.serverConfig?.environment.capabilities?.scheduledTaskGateScripts === true;
  const connected =
    environment?.connection.phase === "connected" && environment.serverConfig !== null;
  const tasksQuery = useEnvironmentQuery(
    connected ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} }) : null,
  );
  const allProjects = useProjects();
  const projectsOn = (id: EnvironmentId) =>
    allProjects.filter(
      (project) => project.environmentId === id && matchesScheduledTaskScope(scope, id, project.id),
    );
  const scopedProjects = projectsOn(environmentId);
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  const canEditGateScript = offersGateScripts && canOperate && canOperateTerminal;
  const upsertTask = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    label: "scheduled task upsert",
  });
  const [session, setSession] = useState(() => {
    const opened: DraftState = task
      ? taskToDraft(task)
      : {
          ...EMPTY_DRAFT,
          ...template,
          projectId: defaultScheduledTaskProjectId(scopedProjects, scope),
        };
    return { task, base: opened, draft: opened };
  });
  const { base, draft } = session;
  const setDraft = (update: (current: DraftState) => DraftState) =>
    setSession((current) => ({ ...current, draft: update(current.draft) }));
  const updatedTask = tasksQuery.data?.tasks.find((entry) => entry.id === draft.editingId);
  useEffect(() => {
    if (updatedTask && updatedTask !== session.task) {
      setSession({ task: updatedTask, ...rebaseTaskDraft(session, updatedTask) });
    }
  }, [updatedTask, session]);
  // Pinned first. The chosen project stays listed after it is archived.
  const projects = scopedProjects
    .filter(
      (project) =>
        project.archivedAt == null ||
        project.id === draft.projectId ||
        project.id === session.task?.projectId,
    )
    .sort((left, right) => Number(right.pinnedAt != null) - Number(left.pinnedAt != null));
  const submissionPending = useRef(false);
  const editingTaskMissing =
    draft.editingId !== null &&
    tasksQuery.data !== null &&
    !tasksQuery.data.tasks.some((entry) => entry.id === draft.editingId);
  const liveTask = tasksQuery.data
    ? (tasksQuery.data.tasks.find((entry) => entry.id === draft.editingId) ?? null)
    : task;
  const fixedTimeZone = scheduleTimeZoneLabel(tasksQuery.data?.timeZone);
  const selectedProjectId = draft.projectId || projects[0]?.id || "";
  const selectedProject = projects.find((project) => project.id === selectedProjectId);
  const instanceEntries = providerInstanceEntriesFor(
    providers,
    settings,
    selectedProject?.id ?? null,
  );

  const firstInstance = instanceEntries[0];
  const draftSelection = draft.modelSelection;
  const activeSelection =
    draftSelection &&
    instanceEntries.some((entry) => entry.instanceId === draftSelection.instanceId && entry.enabled)
      ? draftSelection
      : scheduledTaskDefaultModel({ settings, providers }, selectedProject ?? null);
  const activeInstanceId =
    activeSelection?.instanceId ?? firstInstance?.instanceId ?? ("" as ProviderInstanceId);
  const activeModel = activeSelection?.model ?? "";
  const activeEntry = instanceEntries.find((entry) => entry.instanceId === activeInstanceId);
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    providers,
    activeInstanceId,
    activeModel,
    { keepHiddenSelection: true },
  );

  const reportFailure = (title: string, error: unknown) => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: error instanceof Error ? error.message : String(error),
      }),
    );
  };

  const submit = async () => {
    if (
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope) ||
      submissionPending.current ||
      saving ||
      editingTaskMissing ||
      !connected ||
      tasksQuery.data === null
    )
      return;
    const selection = activeSelection;
    if (
      !draft.title.trim() ||
      !draft.prompt.trim() ||
      !projects.some((project) => project.id === selectedProjectId) ||
      selection === null
    ) {
      reportFailure(
        t("Scheduled task is incomplete"),
        t("Add a title, prompt, project, and model."),
      );
      return;
    }
    const sendWebhookSettings = cannotInheritWebhookSettings(
      task?.schedule.type,
      liveTask?.schedule.type,
    );
    if (
      draft.scheduleMode === "webhook" &&
      (sendWebhookSettings || webhookFilterDraftsChanged(draft.savedFilters, draft.filters))
    ) {
      const parsedFilters = parseWebhookFilterDrafts(draft.filters, (error) =>
        error.kind === "too-many"
          ? t("Use at most {count} filters.", { count: error.maximum })
          : t(
              error.op === "exists"
                ? "Filter {row} needs a path under body, headers or query."
                : error.op === "in"
                  ? "Filter {row} needs a path under body, headers or query, and at least one value."
                  : "Filter {row} needs a path under body, headers or query, and a value.",
              { row: error.row },
            ),
      );
      if ("error" in parsedFilters) {
        reportFailure(t("Invalid filter"), parsedFilters.error);
        return;
      }
    }
    const schedule = scheduleFromDraft(draft, sendWebhookSettings);
    if (
      draft.scheduleMode === "once" &&
      (schedule?.type !== "once" || !isFutureRunAt(schedule.runAt))
    ) {
      reportFailure(t("Invalid run time"), t("Choose a future date and time."));
      return;
    }
    if (schedule === null) {
      for (const error of webhookDraftErrors(draft, t))
        reportFailure(error.title, error.description);
      return;
    }
    if (
      schedule.type === "webhook" &&
      schedule.signature &&
      (!schedule.signature.header ||
        (!schedule.signature.secret &&
          !(liveTask?.schedule.type === "webhook" && liveTask.webhook?.hasSecret)))
    ) {
      reportFailure(t("Signing secret is required"), t("Enter the signature header and secret."));
      return;
    }
    if (
      schedule.type === "interval" &&
      (!Number.isSafeInteger(schedule.everyMs) || schedule.everyMs < MIN_SCHEDULED_TASK_INTERVAL_MS)
    ) {
      reportFailure(t("Invalid interval"), t("Enter an interval of at least one minute."));
      return;
    }
    if (draft.workspaceMode === "existing_worktree" && !draft.existingWorktreePath.trim()) {
      reportFailure(t("Checkout path is required"), t("Enter the path of the checkout to run in."));
      return;
    }
    const workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy =
      draft.workspaceMode === "root"
        ? { type: "root" }
        : draft.workspaceMode === "existing_worktree"
          ? { type: "existing_worktree", worktreePath: draft.existingWorktreePath.trim() }
          : {
              type: "worktree",
              baseRef: trimAsciiWhitespace(draft.baseRef) || "main",
              startFromOrigin: draft.startFromOrigin,
            };
    const gateScriptChanged = draft.gateScript !== (base.gateScript ?? "");
    if (
      gateScriptChanged &&
      (!offersGateScripts ||
        !readEnvironmentScope(environmentId, AuthTerminalOperateScope) ||
        !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
    ) {
      reportFailure(
        t("Could not save scheduled task"),
        t("This connection cannot approve commands. Use a client that can use the terminal."),
      );
      return;
    }
    const input: ScheduledTaskUpsertInput = {
      ...(draft.editingId ? { id: draft.editingId as ScheduledTaskId, requireExisting: true } : {}),
      title: draft.title.trim(),
      prompt: draft.prompt.trim(),
      enabled: draft.enabled,
      schedule,
      projectId: selectedProjectId as ProjectId,
      threadId: draft.threadId ? (draft.threadId as ThreadId) : null,
      ...(draft.threadId === "" && base.threadId !== "" ? { unbindThread: true } : {}),
      ...(offersThreadModes ? { threadMode: draft.threadMode } : {}),
      ...(draft.sendMode === (liveTask?.sendMode ?? "queue") ? {} : { sendMode: draft.sendMode }),
      workspaceStrategy,
      modelSelection: selection,
      runtimeMode: draft.runtimeMode,
      interactionMode: draft.interactionMode,
      ...(gateScriptChanged && offersGateScripts
        ? { gateScript: draft.gateScript.trim() || null }
        : {}),
      creationSource: "web",
    };
    // Lock before React renders, and keep successful creates locked until the form closes.
    submissionPending.current = true;
    setSaving(true);
    const result = await upsertTask({ environmentId, input });
    setSaving(false);
    if (result._tag === "Failure") {
      submissionPending.current = false;
      if (!isAtomCommandInterrupted(result)) {
        reportFailure(t("Could not save scheduled task"), squashAtomCommandFailure(result));
      }
      return;
    }
    onClose();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{draft.editingId ? t("Edit task") : t("New task")}</DialogTitle>
        <DialogDescription>
          {t(
            "Run a prompt automatically on an interval, at a fixed time, once, or when a webhook is called.",
          )}
        </DialogDescription>
      </DialogHeader>

      <DialogPanel>
        {/* Fieldsets default to min-width: min-content, which lets one wide control widen the form past the dialog. */}
        <fieldset disabled={saving} className="min-w-0 space-y-5">
          {!connected ? (
            <p className="text-sm text-destructive">
              {t("Reconnect this environment before saving.")}
            </p>
          ) : null}
          <Field label={t("Runs on")} htmlFor="scheduled-task-environment">
            <Select
              value={environmentId}
              disabled={task !== null || saving}
              onValueChange={(id) => {
                const next = connectedEnvironments.find((entry) => entry.environmentId === id);
                if (!next) return;
                setEnvironmentId(next.environmentId);
                setDraft((current) => ({
                  ...unbindDraftFromThread(current),
                  projectId: defaultScheduledTaskProjectId(projectsOn(next.environmentId), scope),
                  modelSelection: null,
                  baseRef: "main",
                  startFromOrigin: true,
                  existingWorktreePath: "",
                }));
              }}
            >
              <SelectTrigger id="scheduled-task-environment" size="sm">
                <SelectValue>
                  <span className="flex items-center gap-2">
                    <EnvironmentMachineIcon
                      kind={resolveEnvironmentMachineKind(environment?.serverConfig ?? null)}
                      className="size-4"
                    />
                    <span dir={environment ? textDirection(environment.label) : undefined}>
                      {environment?.label ?? t("Unavailable environment")}
                    </span>
                  </span>
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {connectedEnvironments.map((entry) => {
                  const { secondary } = settingsScopeEnvironmentLabels(
                    entry,
                    connectedEnvironments,
                  );
                  return (
                    <SelectItem
                      key={entry.environmentId}
                      value={entry.environmentId}
                      label={entry.label}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <EnvironmentMachineIcon
                          kind={resolveEnvironmentMachineKind(entry.serverConfig)}
                          className="size-4"
                        />
                        <span className="min-w-0">
                          <span className="block truncate" dir={textDirection(entry.label)}>
                            {entry.label}
                          </span>
                          {secondary ? (
                            <span className="block max-w-72 truncate text-xs text-muted-foreground">
                              {secondary}
                            </span>
                          ) : null}
                        </span>
                      </span>
                    </SelectItem>
                  );
                })}
              </SelectPopup>
            </Select>
          </Field>
          {tasksQuery.error ? (
            <p className="text-sm text-destructive" role="status">
              {tasksQuery.error}
            </p>
          ) : null}
          {editingTaskMissing ? (
            <p className="text-xs text-destructive" role="status">
              {t("This scheduled task no longer exists.")}
            </p>
          ) : null}
          <Field label={t("Name")} htmlFor="scheduled-task-title">
            <Input
              id="scheduled-task-title"
              dir={textDirection(draft.title)}
              placeholder={t("e.g. Check for Sentry issues")}
              value={draft.title}
              onChange={(event) =>
                setDraft((current) => ({ ...current, title: event.target.value }))
              }
            />
          </Field>

          <ScheduledTaskDestination
            environmentId={environmentId}
            projectId={selectedProjectId}
            threadId={draft.threadId ? (draft.threadId as ThreadId) : null}
            threadMode={draft.threadMode}
            disabled={saving || !connected}
            onSelect={(thread) =>
              setDraft((current) =>
                thread === null
                  ? { ...unbindDraftFromThread(current), threadMode: "new_thread" }
                  : moveDraftToThread(current, thread),
              )
            }
            onThreadModeChange={
              offersThreadModes
                ? (threadMode) =>
                    setDraft((current) => ({
                      ...(threadMode === "new_thread" ? unbindDraftFromThread(current) : current),
                      threadMode,
                    }))
                : undefined
            }
          />

          {draft.threadMode === "continue" &&
          environment?.serverConfig?.environment.capabilities?.scheduledTaskSendMode === true ? (
            <Field label={t("Delivery")} htmlFor="scheduled-task-send-mode">
              <Select
                value={draft.sendMode}
                onValueChange={(value) =>
                  setDraft((current) => ({ ...current, sendMode: value as ScheduledTaskSendMode }))
                }
              >
                <SelectTrigger size="sm" id="scheduled-task-send-mode">
                  <SelectValue>
                    {t(SCHEDULED_TASK_SEND_MODE_COPY[draft.sendMode].label)}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {SCHEDULED_TASK_SEND_MODES.map((mode) => (
                    <SelectItem
                      key={mode}
                      value={mode}
                      label={t(SCHEDULED_TASK_SEND_MODE_COPY[mode].label)}
                    >
                      {t(SCHEDULED_TASK_SEND_MODE_COPY[mode].label)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <p className="text-xs text-muted-foreground">
                {t(SCHEDULED_TASK_SEND_MODE_COPY[draft.sendMode].description)}
              </p>
            </Field>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("Project")} htmlFor="scheduled-task-project">
              <Select
                value={selectedProjectId}
                onValueChange={(projectId) =>
                  setDraft((current) => changeDraftProject(current, projectId ?? "", liveTask))
                }
              >
                <SelectTrigger size="sm" id="scheduled-task-project">
                  <SelectValue
                    placeholder={t("Select a project")}
                    dir={selectedProject ? textDirection(selectedProject.title) : undefined}
                  >
                    {selectedProject?.title}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {projects.map((project) => (
                    <SelectItem key={project.id} value={project.id} label={project.title}>
                      <span className="block truncate" dir={textDirection(project.title)}>
                        {project.title}
                      </span>
                      {allProjects.some(
                        (other) =>
                          other.title === project.title &&
                          (other.environmentId !== project.environmentId ||
                            other.id !== project.id),
                      ) ? (
                        <span
                          dir="ltr"
                          className="block max-w-72 truncate text-xs text-muted-foreground"
                        >
                          {project.workspaceRoot}
                        </span>
                      ) : null}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </Field>

            <Field label={t("Workspace")} htmlFor="scheduled-task-workspace">
              <Select
                value={draft.workspaceMode}
                onValueChange={(value) =>
                  setDraft((current) => ({ ...current, workspaceMode: value as WorkspaceMode }))
                }
              >
                <SelectTrigger size="sm" id="scheduled-task-workspace">
                  <SelectValue>{t(WORKSPACE_MODE_LABELS[draft.workspaceMode])}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="worktree">{t("Create a new worktree")}</SelectItem>
                  <SelectItem value="root">{t("Use the project checkout")}</SelectItem>
                  <SelectItem value="existing_worktree">{t("Use a specific checkout")}</SelectItem>
                </SelectPopup>
              </Select>
            </Field>
          </div>

          {draft.workspaceMode === "worktree" ? (
            <Field label={t("Base branch")} htmlFor="scheduled-task-base-ref">
              <WorktreeBaseBranchPicker
                key={`${environmentId}:${selectedProjectId}`}
                id="scheduled-task-base-ref"
                environmentId={environmentId}
                cwd={selectedProject?.workspaceRoot ?? null}
                value={draft.baseRef}
                onValueChange={(baseRef) => setDraft((current) => ({ ...current, baseRef }))}
                startFromOrigin={draft.startFromOrigin}
                onStartFromOriginChange={(startFromOrigin) =>
                  setDraft((current) => ({ ...current, startFromOrigin }))
                }
                disabled={saving || !connected}
              />
            </Field>
          ) : null}
          {draft.workspaceMode === "existing_worktree" ? (
            <Field label={t("Checkout path")} htmlFor="scheduled-task-checkout">
              <Input
                id="scheduled-task-checkout"
                dir="ltr"
                value={draft.existingWorktreePath}
                placeholder="/path/to/checkout"
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    existingWorktreePath: event.target.value,
                  }))
                }
              />
            </Field>
          ) : null}

          {canEditGateScript && draft.scheduleMode !== "webhook" ? (
            <Field label={t("Command")} hint={t("Optional")} htmlFor="scheduled-task-gate">
              <Input
                dir="ltr"
                id="scheduled-task-gate"
                placeholder={t('test -n "$(git status --porcelain)"')}
                value={draft.gateScript}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, gateScript: event.target.value }))
                }
              />
            </Field>
          ) : null}

          <Field label={t("Prompt")} htmlFor="scheduled-task-prompt">
            <Textarea
              id="scheduled-task-prompt"
              dir={markdownProseDirection(draft.prompt)}
              scrollable
              placeholder={t("What should the agent do each time this runs?")}
              value={draft.prompt}
              onChange={(event) =>
                setDraft((current) => ({ ...current, prompt: event.target.value }))
              }
            />
          </Field>

          <Field label={t("Model")}>
            <div className="flex flex-wrap items-center gap-1.5">
              <ProviderModelPicker
                environmentId={environmentId}
                disabled={saving || !connected}
                activeInstanceId={activeInstanceId}
                model={activeModel}
                lockedProvider={null}
                instanceEntries={instanceEntries}
                modelOptionsByInstance={modelOptionsByInstance}
                isComposerOwned={false}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                onInstanceModelChange={(instanceId, model) => {
                  if (instanceId === activeSelection?.instanceId && model === activeSelection.model)
                    return;
                  setDraft((current) => ({
                    ...current,
                    modelSelection: createModelSelection(instanceId, model),
                  }));
                }}
              />
              {!draft.threadId && activeSelection && activeEntry ? (
                <TraitsPicker
                  provider={activeEntry.driverKind}
                  instanceId={activeInstanceId}
                  models={activeEntry.models}
                  model={activeModel}
                  modelOptions={activeSelection.options ?? []}
                  allowPromptInjectedEffort={false}
                  planModeEnabled={selectsPlanAgent(activeSelection.options)}
                  disabled={saving || !connected}
                  triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                  onModelOptionsChange={(options) =>
                    setDraft((current) => ({
                      ...current,
                      modelSelection: createModelSelection(activeInstanceId, activeModel, options),
                    }))
                  }
                />
              ) : null}
            </div>
          </Field>

          <div className="space-y-3">
            {task?.schedule.type === "interval" &&
            task.schedule.everyMs < MIN_SCHEDULED_TASK_INTERVAL_MS ? (
              <p className="text-sm text-muted-foreground" role="status">
                {t(
                  "This task uses a legacy interval below one minute. Saving updates it to at least one minute.",
                )}
              </p>
            ) : null}
            {/* Wraps the toggle below the label when both don't fit, as on phones. */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label>{t("Schedule")}</Label>
              <ToggleGroup
                aria-label={t("Schedule type")}
                value={[draft.scheduleMode]}
                onValueChange={(values) => {
                  const mode = values[0] as ScheduleMode | undefined;
                  if (
                    mode === "fixed" ||
                    mode === "interval" ||
                    mode === "once" ||
                    mode === "webhook"
                  )
                    setDraft((current) => ({
                      ...current,
                      scheduleMode: mode,
                      prompt:
                        mode === "webhook" && !current.prompt.trim()
                          ? DEFAULT_WEBHOOK_PROMPT
                          : current.prompt,
                    }));
                }}
              >
                <Toggle value="fixed">{t("At a time")}</Toggle>
                <Toggle value="interval">{t("Every interval")}</Toggle>
                <Toggle value="once">{t("Once")}</Toggle>
                <Toggle value="webhook">{t("On webhook")}</Toggle>
              </ToggleGroup>
            </div>

            {draft.scheduleMode === "webhook" ? (
              <div className="space-y-4">
                <WebhookEndpointField environmentId={environmentId} task={liveTask} />
                <p className="text-xs text-muted-foreground">
                  {t(
                    "Each request runs the prompt. Use {{body.path}}, {{headers.name}}, {{query.name}}, {{body}} or {{request}} in the prompt; only what it names reaches the agent.",
                  )}
                </p>
                <Field
                  label={t("Skip requests older than")}
                  hint={t("minutes, optional")}
                  htmlFor="scheduled-task-max-age"
                >
                  <Input
                    id="scheduled-task-max-age"
                    type="number"
                    nativeInput
                    min={1}
                    max={MAX_WEBHOOK_DELIVERY_AGE_MINUTES}
                    placeholder={t("Run every request")}
                    value={draft.maxDeliveryAgeMinutes}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        maxDeliveryAgeMinutes: event.target.value,
                      }))
                    }
                  />
                </Field>
                <WebhookFiltersField
                  filters={draft.filters}
                  onChange={(filters) => setDraft((current) => ({ ...current, filters }))}
                />
                <Field
                  label={t("Duplicate request key")}
                  hint={t("template, optional")}
                  htmlFor="scheduled-task-replay-key"
                >
                  <Input
                    id="scheduled-task-replay-key"
                    placeholder={t("{{headers.delivery-id}}")}
                    value={draft.replayKey}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, replayKey: event.target.value }))
                    }
                  />
                </Field>
                <Field
                  label={t("Coalesce key")}
                  hint={t("template, optional")}
                  htmlFor="scheduled-task-coalesce-key"
                >
                  <Input
                    id="scheduled-task-coalesce-key"
                    placeholder={t("{{body.id}}")}
                    value={draft.coalesceKey}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, coalesceKey: event.target.value }))
                    }
                  />
                </Field>
                <Field
                  label={t("Coalesce window")}
                  hint={t("seconds, 10–3600")}
                  htmlFor="scheduled-task-coalesce-window"
                >
                  <Input
                    id="scheduled-task-coalesce-window"
                    type="number"
                    nativeInput
                    min={10}
                    max={3600}
                    placeholder="120"
                    value={draft.coalesceWindowSeconds}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        coalesceWindowSeconds: event.target.value,
                      }))
                    }
                  />
                </Field>
                <p className="text-xs text-muted-foreground">
                  {t(
                    "Requests with the same key run only once within 7 days. Coalescing runs the latest payload once when the window from the first delivery closes. Empty keys run normally.",
                  )}
                </p>
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0 space-y-1">
                    <Label htmlFor="scheduled-task-signature">{t("Require signature")}</Label>
                    <p className="text-sm text-muted-foreground">
                      {t("Reject requests without a valid HMAC-SHA256 signature of the body.")}
                    </p>
                  </div>
                  <Switch
                    id="scheduled-task-signature"
                    checked={draft.signatureEnabled}
                    onCheckedChange={(signatureEnabled) =>
                      setDraft((current) => ({ ...current, signatureEnabled }))
                    }
                  />
                </div>
                {draft.signatureEnabled ? (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label={t("Header")} htmlFor="scheduled-task-signature-header">
                      <Input
                        id="scheduled-task-signature-header"
                        value={draft.signatureHeader}
                        onChange={(event) =>
                          setDraft((current) => ({
                            ...current,
                            signatureHeader: event.target.value,
                          }))
                        }
                      />
                    </Field>
                    <Field label={t("Prefix")} htmlFor="scheduled-task-signature-prefix">
                      <Input
                        id="scheduled-task-signature-prefix"
                        value={draft.signaturePrefix}
                        placeholder={t("None")}
                        onChange={(event) =>
                          setDraft((current) => ({
                            ...current,
                            signaturePrefix: event.target.value,
                          }))
                        }
                      />
                    </Field>
                    <Field label={t("Encoding")} htmlFor="scheduled-task-signature-encoding">
                      <Select
                        value={draft.signatureEncoding}
                        onValueChange={(value) =>
                          setDraft((current) => ({
                            ...current,
                            signatureEncoding: value === "base64" ? "base64" : "hex",
                          }))
                        }
                      >
                        <SelectTrigger size="sm" id="scheduled-task-signature-encoding">
                          <SelectValue>{t(draft.signatureEncoding)}</SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value="hex">{t("hex")}</SelectItem>
                          <SelectItem value="base64">{t("base64")}</SelectItem>
                        </SelectPopup>
                      </Select>
                    </Field>
                    <Field label={t("Secret")} htmlFor="scheduled-task-signature-secret">
                      <Input
                        id="scheduled-task-signature-secret"
                        type="password"
                        autoComplete="off"
                        value={draft.signatureSecret}
                        placeholder={
                          liveTask?.schedule.type === "webhook" && liveTask.webhook?.hasSecret
                            ? t("Unchanged")
                            : t("Shared secret")
                        }
                        onChange={(event) =>
                          setDraft((current) => ({
                            ...current,
                            signatureSecret: event.target.value,
                          }))
                        }
                      />
                    </Field>
                  </div>
                ) : null}
              </div>
            ) : draft.scheduleMode === "fixed" ? (
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-2">
                  <Label htmlFor="scheduled-task-time">{t("Run at")}</Label>
                  <div className="min-w-0 w-32">
                    <Input
                      type="time"
                      id="scheduled-task-time"
                      nativeInput
                      value={draft.timeOfDay}
                      onChange={(event) =>
                        setDraft((current) => ({ ...current, timeOfDay: event.target.value }))
                      }
                    />
                  </div>
                  {fixedTimeZone ? (
                    <span className="text-xs text-muted-foreground">{fixedTimeZone}</span>
                  ) : null}
                  <span className="text-xs text-muted-foreground">{t("on")}</span>
                </div>
                <ToggleGroup
                  multiple
                  variant="outline"
                  size="sm"
                  aria-label={t("Days to run")}
                  value={[...draft.weekdays].map(String)}
                  onValueChange={(values) => {
                    if (values.length === 0) return;
                    setDraft((current) => ({
                      ...current,
                      weekdays: new Set(values.map(Number)),
                    }));
                  }}
                >
                  {WEEKDAY_ORDER.map((day) => (
                    <Toggle key={day} value={String(day)} aria-label={t(WEEKDAY_LABELS[day])}>
                      {t(WEEKDAY_LABELS[day])}
                    </Toggle>
                  ))}
                </ToggleGroup>
              </div>
            ) : draft.scheduleMode === "once" ? (
              <div className="flex items-center gap-2">
                <Label htmlFor="scheduled-task-run-at">{t("Run at")}</Label>
                <div className="min-w-0">
                  <Input
                    type="datetime-local"
                    id="scheduled-task-run-at"
                    nativeInput
                    value={draft.runAtLocal}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, runAtLocal: event.target.value }))
                    }
                  />
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <Label htmlFor="scheduled-task-interval">{t("Run every")}</Label>
                <div className="min-w-0 w-24">
                  <Input
                    type="number"
                    id="scheduled-task-interval"
                    nativeInput
                    min={1}
                    step="any"
                    value={draft.intervalMinutes}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, intervalMinutes: event.target.value }))
                    }
                  />
                </div>
                <span className="text-xs text-muted-foreground">
                  {t(Number(draft.intervalMinutes) === 1 ? "minute" : "minutes")}
                </span>
              </div>
            )}
          </div>

          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0 space-y-1">
              <Label htmlFor="scheduled-task-enabled">{t("Enabled")}</Label>
              <p id="scheduled-task-enabled-description" className="text-sm text-muted-foreground">
                {t("Disabled tasks stay saved but do not run.")}
              </p>
            </div>
            <Switch
              id="scheduled-task-enabled"
              aria-describedby="scheduled-task-enabled-description"
              checked={draft.enabled}
              onCheckedChange={(enabled) => setDraft((current) => ({ ...current, enabled }))}
            />
          </div>
        </fieldset>
      </DialogPanel>

      <DialogFooter>
        <DialogClose render={<Button variant="outline" size="sm" disabled={saving} />}>
          {t("Cancel")}
        </DialogClose>
        <Button
          size="sm"
          disabled={!canOperate || saving || editingTaskMissing || !connected || !tasksQuery.data}
          onClick={() => void submit()}
        >
          {draft.editingId ? t("Save task") : t("Create task")}
        </Button>
      </DialogFooter>
    </>
  );
}
