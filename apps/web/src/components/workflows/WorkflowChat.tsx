import type { EnvironmentId, WorkflowStudioEntry } from "@t3tools/contracts";
import type * as Schema from "effect/Schema";
import {
  CircleAlertIcon,
  FileCode2Icon,
  PencilIcon,
  PlayIcon,
  SparklesIcon,
  WorkflowIcon,
  XIcon,
} from "lucide-react";
import { lazy, Suspense, useId, useMemo, useState, type FormEvent } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { useWorkflowStudio } from "./useWorkflowStudio";
import {
  buildWorkflowChatPrompt,
  extractWorkflowPlanContext,
  parseLatestWorkflowProposals,
  parseWorkflowInputJson,
  persistProposalDecisions,
  proposalDecisionsKey,
  readProposalDecisions,
  type WorkflowChatMessage,
  type WorkflowChatProposal,
  type WorkflowPlanContext,
  type WorkflowProposalDecision,
  type WorkflowProposalDecisions,
  type WorkflowRunProposal,
  type WorkflowSourceProposal,
} from "./workflowProposal";
import { WORKFLOW_TRIGGER_CHOICE_LABELS } from "./workflowTemplates";

export interface WorkflowChatProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: string | null;
  readonly messages: ReadonlyArray<WorkflowChatMessage>;
  readonly projectId?: string | null | undefined;
  readonly projectPath?: string | null | undefined;
  readonly canPrompt: boolean;
  readonly embedded?: boolean | undefined;
  readonly onSendPrompt: (prompt: string) => Promise<void> | void;
}

const LazyWorkflowLibrary = lazy(() =>
  import("./WorkflowLibrary").then((module) => ({ default: module.WorkflowLibrary })),
);
const LazyWorkflowAuthor = lazy(() =>
  import("./WorkflowAuthor").then((module) => ({ default: module.WorkflowAuthor })),
);
const LazyWorkflowLauncher = lazy(() =>
  import("./WorkflowLauncher").then((module) => ({ default: module.WorkflowLauncher })),
);
const LazyWorkflowChatRuns = lazy(() =>
  import("./WorkflowChatRuns").then((module) => ({ default: module.WorkflowChatRuns })),
);

interface PromptDraft {
  readonly request: string;
  readonly file: string;
  readonly projectId?: string | undefined;
  readonly projectPath?: string | undefined;
  readonly existingSource?: string | undefined;
  readonly existingWorkflowName?: string | undefined;
}

interface AuthoringState {
  readonly proposalId: string;
  readonly source: string;
  readonly file: string;
  readonly projectId?: string | undefined;
}

interface LaunchingState {
  readonly proposalId: string;
  readonly entry: WorkflowStudioEntry;
  readonly input: Schema.Json;
}

interface ProposalActionError {
  readonly proposalId: string;
  readonly message: string;
}

const EMPTY_PROPOSALS: ReadonlyArray<WorkflowChatProposal> = [];

const messageOf = (cause: unknown): string =>
  cause instanceof Error && cause.message.trim().length > 0
    ? cause.message
    : typeof cause === "string" && cause.trim().length > 0
      ? cause
      : "The workflow request failed.";

const PhaseSummary = ({
  phases,
  stepPhases,
  compact = false,
}: {
  readonly phases: ReadonlyArray<string>;
  readonly stepPhases?: Readonly<Record<string, string>> | undefined;
  readonly compact?: boolean | undefined;
}) => {
  const { t: gt } = useTranslation();
  const steps =
    stepPhases === undefined
      ? []
      : Object.entries(stepPhases).map(([step, phase]) => `${step} → ${phase}`);
  if (phases.length === 0 && steps.length === 0) return null;
  const counts = new Map<string, number>();
  const keyedPhases = phases.map((phase) => {
    const occurrence = counts.get(phase) ?? 0;
    counts.set(phase, occurrence + 1);
    return { key: `${phase}\u0000${occurrence}`, phase };
  });
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
      <span>{gt("Phases:")}</span>
      {keyedPhases.length === 0 ? null : (
        <ol
          aria-label={gt("Workflow phases")}
          className="flex min-w-0 flex-wrap items-center gap-1"
        >
          {keyedPhases.map(({ key, phase }, index) => (
            <li key={key} className="inline-flex items-center gap-1">
              {index === 0 ? null : (
                <span aria-hidden className="text-muted-foreground">
                  →
                </span>
              )}
              <span className="max-w-48 truncate rounded-full border bg-muted/32 px-1.5 py-0.5 text-[11px] text-foreground wrap-anywhere">
                {phase}
              </span>
            </li>
          ))}
        </ol>
      )}
      {!compact && steps.length > 0 ? (
        <span className="min-w-0 break-words">
          {gt("Steps: {steps}", { steps: steps.join(", ") })}
        </span>
      ) : null}
    </div>
  );
};

function SourceProposalCard({
  proposal,
  onReview,
  onRevise,
  onDecision,
}: {
  readonly proposal: WorkflowSourceProposal;
  readonly onReview: () => void;
  readonly onRevise: (request: string) => void;
  readonly onDecision: (decision: WorkflowProposalDecision) => void;
}) {
  const { t: gt } = useTranslation();
  const id = useId();
  const [editingPlan, setEditingPlan] = useState(false);
  const [planText, setPlanText] = useState(proposal.plan);
  const title = proposal.name ?? gt("New workflow");
  const isProject = proposal.projectId !== undefined || proposal.projectPath !== undefined;
  return (
    <section
      role="group"
      aria-label={gt("Workflow proposal {name}", { name: title })}
      data-workflow-proposal="source"
      className="rounded-xl border bg-popover/95 p-2.5 text-xs shadow-sm"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <FileCode2Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <h3 dir="auto" className="min-w-0 break-words text-xs font-medium text-foreground">
          {title}
        </h3>
        <Badge variant="outline" size="sm" layout="label">
          <span className="min-w-0 truncate">{proposal.file}</span>
        </Badge>
        <Badge variant="secondary" size="sm">
          {isProject ? gt("Project workflow") : gt("Global workflow")}
        </Badge>
        {(proposal.projectPath ?? proposal.projectId) ? (
          <span
            dir="auto"
            className="min-w-0 max-w-full truncate text-[11px] text-muted-foreground"
          >
            {proposal.projectPath ?? proposal.projectId}
          </span>
        ) : null}
      </div>
      {proposal.description === "" ? null : (
        <p dir="auto" className="mt-1 line-clamp-2 text-[11px] text-muted-foreground wrap-anywhere">
          {proposal.description}
        </p>
      )}
      <div className="mt-1.5 space-y-1">
        <PhaseSummary phases={proposal.phases} stepPhases={proposal.stepPhases} />
        <div className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
          <span>{gt("Trigger:")}</span>
          <Badge variant="outline" size="sm">
            {gt(WORKFLOW_TRIGGER_CHOICE_LABELS[proposal.trigger])}
          </Badge>
        </div>
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            {editingPlan ? (
              <label
                htmlFor={`${id}-plan`}
                className="text-[11px] font-medium text-muted-foreground"
              >
                {gt("Plan")}
              </label>
            ) : (
              <span className="text-[11px] font-medium text-muted-foreground">{gt("Plan")}</span>
            )}
            {editingPlan ? null : (
              <Button
                type="button"
                size="micro"
                variant="ghost-muted"
                onClick={() => setEditingPlan(true)}
              >
                <PencilIcon aria-hidden />
                {gt("Edit plan")}
              </Button>
            )}
          </div>
          {editingPlan ? (
            <>
              <Textarea
                id={`${id}-plan`}
                dir="auto"
                size="sm"
                scrollable
                aria-label={gt("Plan")}
                placeholder={gt("Describe the plan or the changes you want to make.")}
                value={planText}
                onChange={(event) => setPlanText(event.currentTarget.value)}
              />
              <div className="flex justify-end">
                <Button
                  type="button"
                  size="micro"
                  variant="outline"
                  onClick={() => setEditingPlan(false)}
                >
                  {gt("Done")}
                </Button>
              </div>
            </>
          ) : (
            <p
              dir="auto"
              className={cn(
                "line-clamp-3 whitespace-pre-wrap wrap-anywhere",
                planText.trim() === "" ? "text-muted-foreground" : "text-foreground",
              )}
            >
              {planText.trim() === ""
                ? gt("No plan summary in the reply. Review the source before saving.")
                : planText}
            </p>
          )}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1">
        <Button type="button" size="xs" variant="default" onClick={onReview}>
          {gt("Review & edit")}
        </Button>
        <Button type="button" size="xs" variant="outline" onClick={() => onRevise(planText.trim())}>
          {gt("Revise in chat")}
        </Button>
        <span className="flex-1" />
        <Button type="button" size="xs" variant="ghost-muted" onClick={() => onDecision("refused")}>
          {gt("Refuse")}
        </Button>
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          onClick={() => onDecision("dismissed")}
        >
          {gt("Dismiss")}
        </Button>
      </div>
    </section>
  );
}

function RunProposalCard({
  proposal,
  launching,
  error,
  onLaunch,
  onDecision,
}: {
  readonly proposal: WorkflowRunProposal;
  readonly launching: boolean;
  readonly error: string | null;
  readonly onLaunch: (input: Schema.Json) => void;
  readonly onDecision: (decision: WorkflowProposalDecision) => void;
}) {
  const { t: gt } = useTranslation();
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [planText, setPlanText] = useState(proposal.plan);
  const [inputText, setInputText] = useState(() => JSON.stringify(proposal.input, null, 2));
  const parsedInput = useMemo(() => parseWorkflowInputJson(inputText), [inputText]);
  const inputError = parsedInput === null;
  const canLaunch = parsedInput !== null && !launching;
  const isProject = proposal.projectId !== undefined || proposal.projectPath !== undefined;
  return (
    <section
      role="group"
      aria-label={gt("Workflow run proposal {name}", { name: proposal.workflow })}
      data-workflow-proposal="run"
      className="rounded-xl border bg-popover/95 p-2.5 text-xs shadow-sm"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <PlayIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <h3 dir="auto" className="min-w-0 break-words text-xs font-medium text-foreground">
          {gt("Run {name}", { name: proposal.workflow })}
        </h3>
        <Badge variant="secondary" size="sm">
          {isProject ? gt("Project workflow") : gt("Global workflow")}
        </Badge>
      </div>
      <div className="mt-1.5 space-y-1">
        <PhaseSummary phases={proposal.phases} compact />
        <div className="flex min-w-0 flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
          <span>{gt("Models:")}</span>
          {proposal.models.length === 0 ? (
            <Badge variant="outline" size="sm">
              {gt("Default model")}
            </Badge>
          ) : (
            proposal.models.map((model) => (
              <Badge key={model} variant="outline" size="sm" layout="label">
                <span className="min-w-0 truncate">{model}</span>
              </Badge>
            ))
          )}
        </div>
        {editing ? (
          <div className="grid gap-1.5 sm:grid-cols-2">
            <div className="space-y-1">
              <label
                htmlFor={`${id}-plan`}
                className="text-[11px] font-medium text-muted-foreground"
              >
                {gt("Plan")}
              </label>
              <Textarea
                id={`${id}-plan`}
                dir="auto"
                size="sm"
                scrollable
                aria-label={gt("Plan")}
                value={planText}
                onChange={(event) => setPlanText(event.currentTarget.value)}
              />
            </div>
            <div className="space-y-1">
              <label
                htmlFor={`${id}-input`}
                className="text-[11px] font-medium text-muted-foreground"
              >
                {gt("Input JSON")}
              </label>
              <Textarea
                id={`${id}-input`}
                dir="ltr"
                size="sm"
                scrollable
                spellCheck={false}
                aria-label={gt("Workflow input JSON")}
                aria-invalid={inputError ? true : undefined}
                value={inputText}
                onChange={(event) => setInputText(event.currentTarget.value)}
              />
            </div>
          </div>
        ) : (
          <>
            <div>
              <p className="text-[11px] font-medium text-muted-foreground">{gt("Plan")}</p>
              <p
                dir="auto"
                className={cn(
                  "line-clamp-3 whitespace-pre-wrap wrap-anywhere",
                  planText.trim() === "" ? "text-muted-foreground" : "text-foreground",
                )}
              >
                {planText.trim() === "" ? gt("No plan summary in the proposal.") : planText}
              </p>
            </div>
            <details className="text-[11px]">
              <summary className="cursor-pointer text-muted-foreground select-none">
                {gt("Parameters")}
              </summary>
              <pre className="mt-1 max-h-32 overflow-auto rounded-md border bg-muted/24 p-2 font-mono text-[11px] leading-4 whitespace-pre-wrap">
                {JSON.stringify(proposal.input, null, 2)}
              </pre>
            </details>
          </>
        )}
        {inputError ? (
          <p role="alert" className="text-[11px] text-destructive-foreground">
            {gt("Enter valid JSON for the workflow input.")}
          </p>
        ) : null}
        {error === null ? null : (
          <p role="alert" className="text-[11px] text-destructive-foreground wrap-anywhere">
            {error}
          </p>
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1">
        <Button
          type="button"
          size="xs"
          variant="default"
          disabled={!canLaunch}
          onClick={() => {
            if (parsedInput === null) return;
            onLaunch(parsedInput.value);
          }}
        >
          {launching ? <Spinner size="sm" /> : <PlayIcon aria-hidden />}
          {gt("Review & launch")}
        </Button>
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => setEditing((current) => !current)}
        >
          {editing ? gt("Done") : gt("Edit")}
        </Button>
        <span className="flex-1" />
        <Button type="button" size="xs" variant="ghost-muted" onClick={() => onDecision("refused")}>
          {gt("Refuse")}
        </Button>
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          onClick={() => onDecision("dismissed")}
        >
          {gt("Dismiss")}
        </Button>
      </div>
    </section>
  );
}

export function WorkflowChat(props: WorkflowChatProps) {
  const key = `${props.environmentId}\u0000${props.threadId ?? ""}`;
  return <WorkflowChatContent key={key} {...props} />;
}

function WorkflowChatContent({
  environmentId,
  threadId,
  messages,
  projectId,
  projectPath,
  canPrompt,
  embedded = false,
  onSendPrompt,
}: WorkflowChatProps) {
  const { t: gt } = useTranslation();
  const { allowed, call } = useWorkflowStudio(environmentId);
  const workflowsEnabled = useEnvironmentSettings(
    environmentId,
    (settings) => settings.workflowsEnabled === true,
  );
  const enabled = allowed && workflowsEnabled;
  const storageKey = proposalDecisionsKey(String(environmentId), threadId);
  const [decisions, setDecisions] = useState<WorkflowProposalDecisions>(() =>
    readProposalDecisions(storageKey),
  );
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [authoring, setAuthoring] = useState<AuthoringState | null>(null);
  const [launchingState, setLaunchingState] = useState<LaunchingState | null>(null);
  const [launchingId, setLaunchingId] = useState<string | null>(null);
  const [launchError, setLaunchError] = useState<ProposalActionError | null>(null);
  const [promptDraft, setPromptDraft] = useState<PromptDraft | null>(null);
  const [sending, setSending] = useState(false);
  const [promptError, setPromptError] = useState<string | null>(null);
  const [runsRevision, setRunsRevision] = useState(0);
  const promptErrorsId = useId();

  const fallbackContext = useMemo<WorkflowPlanContext>(
    () => ({
      ...(projectId ? { projectId } : {}),
      ...(projectPath ? { projectPath } : {}),
    }),
    [projectId, projectPath],
  );
  const context = useMemo(
    () => (enabled ? extractWorkflowPlanContext(messages, fallbackContext) : fallbackContext),
    [enabled, fallbackContext, messages],
  );
  const proposals = useMemo(
    () => (enabled ? parseLatestWorkflowProposals(messages, fallbackContext) : EMPTY_PROPOSALS),
    [enabled, fallbackContext, messages],
  );
  const visibleProposals = enabled
    ? proposals.filter((proposal) => decisions[proposal.id] === undefined)
    : EMPTY_PROPOSALS;

  const decide = (proposalId: string, decision: WorkflowProposalDecision) => {
    setDecisions((current) => {
      const next = { ...current, [proposalId]: decision };
      persistProposalDecisions(storageKey, next);
      return next;
    });
  };

  const openPrompt = (draft: PromptDraft) => {
    setPromptError(null);
    setPromptDraft(draft);
  };

  const proposalProjectId = (proposal: {
    readonly projectId?: string | undefined;
    readonly projectPath?: string | undefined;
  }): string | undefined =>
    proposal.projectId ??
    (proposal.projectPath !== undefined &&
    proposal.projectPath === projectPath &&
    typeof projectId === "string" &&
    projectId !== ""
      ? projectId
      : undefined);

  const openRevision = (proposal: WorkflowSourceProposal, request: string) => {
    const revisionProjectId = proposalProjectId(proposal);
    openPrompt({
      request,
      file: proposal.file,
      ...(revisionProjectId === undefined ? {} : { projectId: revisionProjectId }),
      ...(proposal.projectPath === undefined ? {} : { projectPath: proposal.projectPath }),
      existingSource: proposal.source,
      ...(proposal.name === null ? {} : { existingWorkflowName: proposal.name }),
    });
  };

  const openRunProposal = async (proposal: WorkflowRunProposal, input: Schema.Json) => {
    if (!enabled || launchingId !== null) return;
    setLaunchError(null);
    setLaunchingId(proposal.id);
    await (async () => {
      const result = await call({ action: "catalog" });
      const entries = (result.entries ?? []).filter((entry) => entry.name === proposal.workflow);
      if (entries.length === 0) {
        setLaunchError({
          proposalId: proposal.id,
          message: gt(
            "No saved workflow named {name} is available on this server. Save or register it first, then try again.",
            { name: proposal.workflow },
          ),
        });
        return;
      }
      const entry = entries.toSorted((left, right) => right.version - left.version)[0]!;
      setLaunchingState({ proposalId: proposal.id, entry, input });
    })()
      .catch((cause: unknown) => {
        setLaunchError({ proposalId: proposal.id, message: messageOf(cause) });
      })
      .finally(() => {
        setLaunchingId(null);
      });
  };

  const submitPrompt = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (promptDraft === null || sending || !canPrompt) return;
    const request = promptDraft.request.trim();
    if (request === "") {
      setPromptError(gt("Describe what the workflow should do."));
      return;
    }
    const file = promptDraft.file.trim();
    const prompt = buildWorkflowChatPrompt({
      request,
      projectId: promptDraft.projectId ?? null,
      projectPath: promptDraft.projectPath ?? null,
      file: file === "" ? null : file,
      existingSource: promptDraft.existingSource ?? null,
      existingWorkflowName: promptDraft.existingWorkflowName ?? null,
    });
    setSending(true);
    setPromptError(null);
    await (async () => {
      await onSendPrompt(prompt);
      setPromptDraft(null);
    })()
      .catch((cause: unknown) => {
        setPromptError(messageOf(cause));
      })
      .finally(() => {
        setSending(false);
      });
  };

  if (!enabled) return null;

  const renderProposal = (proposal: WorkflowChatProposal) => {
    if (proposal.kind === "source") {
      return (
        <SourceProposalCard
          key={proposal.id}
          proposal={proposal}
          onReview={() => {
            const reviewProjectId = proposalProjectId(proposal);
            setAuthoring({
              proposalId: proposal.id,
              source: proposal.source,
              file: proposal.file,
              ...(reviewProjectId === undefined ? {} : { projectId: reviewProjectId }),
            });
          }}
          onRevise={(request) => openRevision(proposal, request)}
          onDecision={(decision) => decide(proposal.id, decision)}
        />
      );
    }
    return (
      <RunProposalCard
        key={proposal.id}
        proposal={proposal}
        launching={launchingId === proposal.id}
        error={launchError?.proposalId === proposal.id ? launchError.message : null}
        onLaunch={(input) => void openRunProposal(proposal, input)}
        onDecision={(decision) => decide(proposal.id, decision)}
      />
    );
  };

  return (
    <>
      <div
        className={cn("mb-1.5 flex min-w-0 flex-col gap-1.5", embedded && "mb-1")}
        data-workflow-chat=""
      >
        {promptDraft === null ? null : (
          <form
            aria-label={gt("Workflow proposal request")}
            onSubmit={(event) => void submitPrompt(event)}
            className="rounded-xl border bg-popover/95 p-2.5 text-xs shadow-sm"
          >
            <div className="space-y-2">
              <div className="space-y-1">
                <label
                  htmlFor={`${promptErrorsId}-request`}
                  className="font-medium text-foreground"
                >
                  {gt("Describe the workflow")}
                </label>
                <Textarea
                  id={`${promptErrorsId}-request`}
                  dir="auto"
                  size="sm"
                  scrollable
                  autoFocus
                  aria-label={gt("Describe the workflow you need")}
                  aria-invalid={promptError !== null ? true : undefined}
                  placeholder={gt(
                    "For example: every weekday morning, review the open pull requests and draft a risk report for me to approve.",
                  )}
                  value={promptDraft.request}
                  disabled={sending}
                  onChange={(event) => {
                    setPromptDraft({ ...promptDraft, request: event.currentTarget.value });
                    if (promptError !== null) setPromptError(null);
                  }}
                />
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <label
                  htmlFor={`${promptErrorsId}-file`}
                  className="shrink-0 text-muted-foreground"
                >
                  {gt("Target file")}
                </label>
                <div className="min-w-32 flex-1">
                  <Input
                    id={`${promptErrorsId}-file`}
                    dir="ltr"
                    size="sm"
                    aria-label={gt("Workflow file")}
                    placeholder={gt("suggested automatically")}
                    value={promptDraft.file}
                    disabled={sending}
                    onChange={(event) =>
                      setPromptDraft({ ...promptDraft, file: event.currentTarget.value })
                    }
                  />
                </div>
              </div>
              <p className="text-[11px] text-muted-foreground wrap-anywhere">
                {gt("Project context: {project}", {
                  project:
                    promptDraft.projectPath ??
                    (promptDraft.projectId
                      ? gt("Project {id}", { id: promptDraft.projectId })
                      : gt("Global workflows")),
                })}
                {promptDraft.existingSource === undefined
                  ? ""
                  : ` · ${gt("Revising the existing workflow source")}`}
              </p>
              <p className="text-[11px] text-muted-foreground">
                {gt(
                  "The agent only proposes code or a run plan. Nothing runs or saves until you review it here.",
                )}
              </p>
              {promptError === null ? null : (
                <p role="alert" className="text-[11px] text-destructive-foreground wrap-anywhere">
                  {promptError}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-1">
                <Button type="submit" size="xs" disabled={sending || !canPrompt}>
                  {sending ? <Spinner size="sm" /> : <SparklesIcon aria-hidden />}
                  {gt("Send request")}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={sending}
                  onClick={() => {
                    setPromptDraft(null);
                    setPromptError(null);
                  }}
                >
                  {gt("Cancel")}
                </Button>
                {!canPrompt ? (
                  <span className="text-[11px] text-muted-foreground">
                    {gt("Open a saved chat to ask the agent for a workflow.")}
                  </span>
                ) : null}
              </div>
            </div>
          </form>
        )}

        {visibleProposals.length === 0 ? null : (
          <div
            aria-live="polite"
            className="flex max-h-64 min-w-0 flex-col gap-1.5 overflow-y-auto overscroll-contain pe-0.5"
          >
            {visibleProposals.map(renderProposal)}
          </div>
        )}

        <div className="flex min-w-0 flex-wrap items-center gap-1">
          <Button type="button" size="xs" variant="glass" onClick={() => setLibraryOpen(true)}>
            <WorkflowIcon aria-hidden />
            <span>{gt("Workflows")}</span>
          </Button>
          <Button
            type="button"
            size="xs"
            variant="glass"
            aria-expanded={promptDraft !== null}
            onClick={() => {
              if (promptDraft !== null) {
                setPromptDraft(null);
                setPromptError(null);
                return;
              }
              openPrompt({
                request: "",
                file: context.file ?? "",
                ...(context.projectId === undefined ? {} : { projectId: context.projectId }),
                ...(context.projectPath === undefined ? {} : { projectPath: context.projectPath }),
              });
            }}
          >
            <SparklesIcon aria-hidden />
            <span>{gt("Propose workflow")}</span>
          </Button>
        </div>
        {threadId === null ? null : (
          <Suspense fallback={null}>
            <LazyWorkflowChatRuns
              environmentId={environmentId}
              threadId={threadId}
              revision={runsRevision}
            />
          </Suspense>
        )}
        {launchError !== null && !visibleProposals.some((p) => p.id === launchError.proposalId) ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/4 px-2 py-1.5 text-xs text-destructive-foreground"
          >
            <CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 wrap-anywhere">{launchError.message}</span>
            <Button
              type="button"
              size="icon-micro"
              variant="ghost-muted"
              aria-label={gt("Dismiss error")}
              onClick={() => setLaunchError(null)}
            >
              <XIcon aria-hidden />
            </Button>
          </div>
        ) : null}
      </div>

      {libraryOpen ? (
        <Suspense fallback={null}>
          <LazyWorkflowLibrary
            environmentId={environmentId}
            {...(threadId === null ? {} : { threadId })}
            onClose={() => setLibraryOpen(false)}
            onStarted={() => setRunsRevision((current) => current + 1)}
          />
        </Suspense>
      ) : null}

      {authoring === null ? null : (
        <Suspense fallback={null}>
          <LazyWorkflowAuthor
            environmentId={environmentId}
            source={authoring.source}
            file={authoring.file}
            {...(authoring.projectId === undefined ? {} : { projectId: authoring.projectId })}
            onClose={() => setAuthoring(null)}
            onSaved={() => {
              decide(authoring.proposalId, "accepted");
              setAuthoring(null);
            }}
          />
        </Suspense>
      )}

      {launchingState === null ? null : (
        <Suspense fallback={null}>
          <LazyWorkflowLauncher
            environmentId={environmentId}
            entry={launchingState.entry}
            {...(threadId === null ? {} : { threadId })}
            initialInput={launchingState.input}
            onStarted={() => {
              setRunsRevision((current) => current + 1);
              decide(launchingState.proposalId, "accepted");
            }}
            onClose={() => setLaunchingState(null)}
          />
        </Suspense>
      )}
    </>
  );
}
