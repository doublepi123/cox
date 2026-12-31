import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationReadScope,
  type KnowledgeChange,
  type KnowledgeEntry,
  ThreadId,
  type WorkflowRunDetail,
  type TaskExecution,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useState, useMemo, useRef, type ReactNode } from "react";
import { useTranslation } from "~/i18n";
import { EllipsisIcon, PaperclipIcon } from "lucide-react";
import { useQuietThreadProjection, useQuietThreadShells } from "~/state/entities";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Textarea } from "../ui/textarea";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";
import { knowledgeTodoBlocked } from "./knowledgeActions.logic";
import type { KnowledgeSectionProps } from "./KnowledgePanel";
import { TaskUsage } from "./TaskUsage";
import { TaskActivity } from "./TaskActivity";
import { TaskDeliverySummary } from "./TaskDeliverySummary";
import { TaskReviewEvidence, useTaskReviewEvidence } from "./TaskReviewEvidence";
import { TaskDispatchDialog } from "./TaskDispatchDialog";
import { HandoffRepair } from "./HandoffControls";
import { TaskRunControls } from "./TaskTeamRuns";
import { taskOwner } from "./TaskMeta";
import { TaskPlan } from "./TaskPlan";
import { TaskDocuments } from "./TaskDocuments";
import { TaskFilesSection } from "./useTaskFiles";
import { useTaskScroll } from "./taskViewState";
import { taskWorkflowTurns } from "./taskUsage.logic";
import type { KnowledgeActions } from "./useKnowledgeActions";
import { executionKeys, useTaskActivity } from "./useTaskActivity";
import { useTaskDelivery } from "./useTaskDelivery";

type Props = {
  section: KnowledgeSectionProps;
  todo: KnowledgeEntry;
  actions: KnowledgeActions;
  onBack: () => void;
  editor: ReactNode;
  editorError: string | null;
  tab: number;
  setTab: (index: number) => void;
};

const field =
  "min-h-9 min-w-0 max-w-full rounded-md border bg-background px-2 text-sm max-sm:min-h-11";
const row = "flex flex-wrap items-center gap-2";

export function TodoTaskDetails({
  section,
  todo,
  actions,
  onBack,
  editor,
  editorError,
  tab,
  setTab,
}: Props) {
  const { t, language } = useTranslation();
  const zh = language === "zh";
  const navigate = useNavigate();
  const { environmentId, projectId, canWrite, data, mutate } = section;
  const title = data.taskTitles?.[todo.id] ?? todo.title;
  const task = todo.task;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const available = useQuietThreadShells().filter(
    (thread) =>
      canRead &&
      thread.environmentId === environmentId &&
      thread.projectId === projectId &&
      !thread.deletedAt &&
      !thread.archivedAt,
  );
  const workflowIds = useWorkflowEnvironmentIds();
  const enabled = canRead && workflowIds.includes(environmentId);
  const live = useAtomValue(
    serverEnvironment.workflowsLiveAcross(JSON.stringify(enabled ? [environmentId] : [])),
  );
  const workflows = live.flatMap(
    ({ result }) => AsyncResult.getOrElse(result, () => null)?.runs ?? [],
  );
  const [reason, setReason] = useState("");
  const [returning, setReturning] = useState(false);
  const [reviewedAt, setReviewedAt] = useState(task?.submittedAt);
  const submitting = Boolean(task?.submittedAt);
  if (Boolean(reviewedAt) !== submitting) {
    setReviewedAt(task?.submittedAt);
    setReturning(false);
    setReason("");
  }
  const replaced = submitting && reviewedAt !== task?.submittedAt;
  const [starting, setStarting] = useState(false);
  const reworkRef = useRef<((reason: string) => void) | null>(null);
  const [limit, setLimit] = useState(String(task?.budget?.softTokenLimit ?? ""));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [correction, setCorrection] = useState<{ threadId: ThreadId; messageId: string } | null>(
    null,
  );
  const [destination, setDestination] = useState("");
  const [candidate, setCandidate] = useState("");
  const [historical, setHistorical] = useState("");
  const scroll = useTaskScroll(JSON.stringify(["task", environmentId, projectId, todo.id, tab]));
  const links = task?.references ?? [];
  const details = useAtomValue(
    useMemo(
      () =>
        Atom.make((get) => {
          const found = new Map<string, WorkflowRunDetail>();
          if (enabled)
            for (const run of task?.runs ?? []) {
              const result = get(
                serverEnvironment.workflowRun({ environmentId, input: { runId: run.id } }),
              );
              if (result._tag === "Success" && result.value.run.runId === run.id)
                found.set(run.id, result.value);
            }
          return found;
        }),
      [enabled, environmentId, task?.runs],
    ),
  );
  const executions: TaskExecution[] = [
    ...(task?.executions ?? []),
    ...taskWorkflowTurns(
      [...details.values()].flatMap((detail) => detail.steps),
      environmentId,
      new Set(available.map((th) => th.id)),
      data.entries.flatMap((e) => e.task?.executions ?? []),
    ),
  ];
  const blocked = knowledgeTodoBlocked(todo, data.entries);
  const busy = !canWrite || pending || section.saving;
  const saving = useRef(false);
  const main = available.find((thread) => thread.id === todo.threadId);
  const sourceThread = available.find((thread) => thread.id === historical);
  const source = useQuietThreadProjection(
    sourceThread ? scopeThreadRef(environmentId, sourceThread.id) : null,
  );
  const save = async (change: KnowledgeChange) => {
    if (busy || saving.current) return false;
    saving.current = true;
    setPending(true);
    setError("");
    const perform = async () => {
      await mutate(change, data.revision);
      if (change.type === "task" && change.action === "archive") onBack();
      setReturning(false);
      setReason("");
      setCorrection(null);
      setCandidate("");
      return true;
    };
    return perform()
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : t("Could not update task."));
        return false;
      })
      .finally(() => {
        saving.current = false;
        setPending(false);
      });
  };
  const setMain = (threadId: ThreadId | null) =>
    save({
      type: "update",
      id: todo.id,
      fields: { kind: "todo", title: todo.title, threadId },
    });
  const base = { type: "task", id: todo.id } as const;
  const options = available.map((thread) => (
    <option key={thread.id} value={thread.id}>
      {thread.title}
    </option>
  ));
  const choices = [
    ...available.map(({ id, title }) => ({ kind: "thread" as const, id, threadId: id, title })),
    ...workflows.map(({ runId, title, workflow }) => ({
      kind: "workflowRun" as const,
      id: runId,
      title: title || workflow,
    })),
  ].filter((item) => !links.some((link) => link.kind === item.kind && link.id === item.id));
  const selected = choices.find((item) => `${item.kind}:${item.id}` === candidate);
  const needsReview = task?.acceptance === "user";
  const activity = useTaskActivity(environmentId, projectId, data.entries);
  const inFlight = executionKeys(todo).some((key) => {
    const thread = activity.get(key);
    return thread && thread.runtime?.status !== "failed";
  });
  const open = (threadId: ThreadId, messageId?: string) => actions.openThread(threadId, messageId);
  const openRun = (id: string) =>
    void navigate({
      to: "/workflows",
      search: { env: environmentId, run: id },
    }).then(section.onClose);
  const latestDetail = details.get(task?.runs?.at(-1)?.id ?? "");
  const deliveryFor = useTaskDelivery(environmentId, projectId, data);
  const dependencies = todo.dependsOn.flatMap((id) => {
    const dependency = data.entries.find((entry) => entry.id === id);
    if (dependency?.done && dependency.planId === todo.planId) return [];
    return [data.taskTitles?.[id] ?? dependency?.title ?? t("This entry is no longer available.")];
  });
  const delivery = deliveryFor(
    todo,
    executionKeys(todo).map((key) => activity.get(key) ?? null),
    dependencies,
    latestDetail,
  );
  const question = latestDetail?.questions?.[0];
  const latestRecord = task?.runs?.at(-1);
  const latestRun =
    latestDetail?.run ?? workflows.find((workflow) => workflow.runId === latestRecord?.id);
  const latestTurn = task?.executions?.at(-1);
  const deliveryAction = question
    ? {
        label: zh ? "回答首个问题" : "Answer first question",
        onClick: () => {
          if (question.thread?.threadId)
            open(
              ThreadId.make(question.thread.threadId),
              latestDetail?.steps.find((step) => step.threadId === question.thread?.threadId)
                ?.messageId,
            );
          else openRun(question.runId);
        },
      }
    : latestRecord
      ? {
          label: zh ? "查看交付记录" : "Open delivery record",
          onClick: () => openRun(latestRecord.id),
        }
      : latestTurn
        ? {
            label: zh ? "打开执行会话" : "Open execution conversation",
            onClick: () => open(latestTurn.threadId, latestTurn.messageId),
          }
        : undefined;
  const round = Math.max(1, task?.history?.filter((item) => item.action === "submit").length ?? 0);
  const evidence = useTaskReviewEvidence(
    environmentId,
    projectId,
    data,
    submitting ? todo : undefined,
    latestDetail,
  );
  const canStart = !delivery.issue && ["saved", "returned"].includes(delivery.phase);
  const repair =
    delivery.issue === t("Workflows are off")
      ? "workflows"
      : delivery.issue === t("No providers available")
        ? "provider"
        : null;
  const deliveryActions = (
    <>
      {task?.archivedAt ? null : todo.done && canWrite ? (
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => void save({ ...base, action: "reopen" })}
        >
          {t("Reopen")}
        </Button>
      ) : replaced ? (
        <div className="grid basis-full gap-2" role="status">
          {zh
            ? "已有新一轮交付，请重新核对证据。"
            : "The submission changed. Review the new evidence first."}
          <Button
            size="sm-touch"
            onClick={() => {
              setReason("");
              setReturning(false);
              setReviewedAt(task?.submittedAt);
            }}
          >
            {zh ? "查看新一轮交付" : "Review new submission"}
          </Button>
        </div>
      ) : submitting ? (
        <>
          <TaskReviewEvidence evidence={evidence} />
          {!canWrite ? (
            <p className="text-muted-foreground">{t("Project knowledge is read-only")}</p>
          ) : !returning ? (
            <>
              {evidence.available && (
                <Button
                  size="sm-touch"
                  disabled={busy || blocked || inFlight}
                  onClick={() => void save({ ...base, action: "approve" })}
                >
                  {t("Accept result")}
                </Button>
              )}
              <Button
                size="sm-touch"
                disabled={busy}
                variant="outline"
                onClick={() => setReturning(true)}
              >
                {t("Return for changes")}
              </Button>
            </>
          ) : null}
        </>
      ) : (
        canWrite &&
        canStart && (
          <Button
            disabled={busy || blocked || Boolean(task?.archivedAt)}
            onClick={() => setStarting(true)}
          >
            {delivery.phase === "returned" ? t("Continue task") : t("Start task")}
          </Button>
        )
      )}
    </>
  );
  return (
    <div
      ref={scroll}
      className="@container/task-details min-h-0 overflow-y-auto overscroll-contain px-4 py-3 text-sm"
    >
      <div className={row}>
        <Button variant="ghost" size="sm-touch" onClick={onBack}>
          {t("Back")}
        </Button>
        <h2 className="min-w-0 flex-1 text-base font-semibold wrap-anywhere">{title}</h2>
        {task?.archivedAt && <span className="text-xs text-muted-foreground">{t("Archived")}</span>}
        {canWrite && !editor && (
          <Button
            size="sm-touch"
            variant="outline"
            disabled={busy}
            onClick={() => section.select(todo.id)}
          >
            {t("Edit")}
          </Button>
        )}
        {main && (
          <Button size="sm" onClick={() => open(main.id)}>
            {t("Continue")}
          </Button>
        )}
        {canWrite && !editor && (
          <Menu>
            <MenuTrigger
              render={<Button size="icon-xl" variant="ghost-muted" />}
              aria-label={t("Task actions: {title}", { title })}
              disabled={busy}
            >
              <EllipsisIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem
                density="touch"
                onClick={() =>
                  void save({ ...base, action: "archive", archived: !task?.archivedAt })
                }
              >
                {task?.archivedAt ? t("Unarchive") : t("Archive")}
              </MenuItem>
              <MenuItem
                density="touch"
                variant="destructive"
                onClick={() => {
                  section.remove(todo);
                  onBack();
                }}
              >
                {t("Delete")}
              </MenuItem>
            </MenuPopup>
          </Menu>
        )}
      </div>
      {editor && <div className="mt-3">{editor}</div>}
      {editor && editorError && (
        <p role="alert" className="mt-2 text-sm wrap-anywhere text-destructive-foreground">
          {editorError}
        </p>
      )}
      {!editor && (
        <>
          <div className="mt-3">
            <TaskDeliverySummary
              delivery={delivery}
              owner={taskOwner(data, todo)}
              cause={latestRun?.detail}
              round={round}
              dependencies={dependencies}
              action={deliveryAction}
              actions={
                <>
                  {repair && !todo.done && !submitting && (
                    <HandoffRepair
                      environmentId={environmentId}
                      workflowsOff={repair === "workflows"}
                    />
                  )}
                  {latestDetail && !todo.done && !task?.archivedAt && !task?.submittedAt && (
                    <TaskRunControls
                      key={`${latestDetail.run.runId}:${latestDetail.run.status}:${latestDetail.run.pauses}`}
                      section={section}
                      detail={latestDetail}
                    />
                  )}
                  {deliveryActions}
                </>
              }
            />
          </div>
          {blocked && (
            <p className="mt-2 text-xs text-muted-foreground">
              {t("Only unfinished tasks with completed dependencies can be started.")}
            </p>
          )}
          {inFlight && (
            <p className="mt-2 text-xs text-muted-foreground">
              {t("Wait for active work before accepting.")}
            </p>
          )}
          {returning && !replaced && canWrite && submitting && !task?.archivedAt && (
            <div className="mt-3 grid gap-2 rounded-xl border bg-card p-3">
              <Textarea
                aria-label={t("Reason for returning")}
                placeholder={t("Reason for returning")}
                value={reason}
                maxLength={4000}
                onChange={(e) => setReason(e.currentTarget.value)}
              />
              <p className="text-xs text-muted-foreground">
                {t("Returning keeps the previous result and never starts rework automatically.")}
              </p>
              <div className={row}>
                <Button variant="outline" onClick={() => setReturning(false)}>
                  {t("Cancel")}
                </Button>
                <Button
                  disabled={busy || !reason.trim()}
                  onClick={() => void save({ ...base, action: "reject", reason: reason.trim() })}
                >
                  {t("Return without sending")}
                </Button>
                <Button
                  disabled={busy || !reason.trim()}
                  onClick={async () => {
                    const text = reason.trim();
                    if (text && (await save({ ...base, action: "reject", reason: text }))) {
                      setTab(3);
                      reworkRef.current?.(text);
                    }
                  }}
                >
                  {t("Prepare targeted rework")}
                </Button>
              </div>
            </div>
          )}
        </>
      )}
      <div className="my-3 grid grid-cols-2 gap-1 border-b pb-2 @md/task-details:flex @md/task-details:flex-wrap">
        {[t("Task details"), t("Linked conversations"), t("Usage"), t("Activity")].map(
          (label, index) => (
            <Button
              key={label}
              size="sm-touch"
              variant={tab === index ? "secondary" : "ghost"}
              aria-pressed={tab === index}
              onClick={() => setTab(index)}
            >
              {label}
              {index === 0 && task?.attachments?.length ? (
                <span aria-hidden className="inline-flex items-center gap-0.5 text-xs tabular-nums">
                  <PaperclipIcon className="size-3" />
                  {task.attachments.length}
                </span>
              ) : null}
            </Button>
          ),
        )}
      </div>
      {error && (
        <p role="alert" className="py-2 text-destructive wrap-anywhere">
          {error}
        </p>
      )}
      <div hidden={tab !== 3}>
        <TaskActivity
          todo={todo}
          section={section}
          open={open}
          openRun={openRun}
          details={details}
          executions={executions}
          activity={activity}
          reworkRef={reworkRef}
        />
      </div>
      {tab === 0 && (
        <div className="grid gap-4">
          {todo.body && <p className="whitespace-pre-wrap wrap-anywhere">{todo.body}</p>}
          {!editor && <TaskFilesSection section={section} todo={todo} disabled={busy} />}
          <TaskPlan
            task={todo}
            section={section}
            disabled={busy}
            save={(planId) =>
              void save({
                type: "update",
                id: todo.id,
                fields: { kind: "todo", title: todo.title, planId },
              })
            }
          />
          {todo.source && (
            <Button
              size="sm-touch"
              variant="outline"
              onClick={() => todo.source && open(todo.source.threadId, todo.source.messageId)}
            >
              {t("Source thread")}
            </Button>
          )}
          {task?.rejectReason && (
            <p className="wrap-anywhere">
              {t("Returned for changes")}: {task.rejectReason}
            </p>
          )}
          {!todo.done && (
            <label className={`${row} min-h-11`}>
              <input
                type="checkbox"
                checked={needsReview}
                disabled={busy || submitting}
                onChange={(e) =>
                  void save({ ...base, action: "acceptance", enabled: e.target.checked })
                }
              />
              {t("Require my acceptance")}
            </label>
          )}
          {!todo.done && !submitting && (
            <div className={row}>
              {needsReview && (
                <Button
                  disabled={busy || blocked || inFlight}
                  onClick={() => void save({ ...base, action: "submit" })}
                >
                  {t("Submit for acceptance")}
                </Button>
              )}
              <Button
                variant="outline"
                disabled={busy || blocked || Boolean(task?.archivedAt)}
                onClick={() =>
                  void actions.launch(todo, section.threadId || section.draftId ? "current" : "new")
                }
              >
                {section.threadId || section.draftId
                  ? t("Add to current draft")
                  : t("Draft in a new thread")}
              </Button>
            </div>
          )}
          <TaskDocuments
            task={todo}
            section={section}
            disabled={busy}
            save={(documentId, linked) =>
              void save({ ...base, action: "document", documentId, linked })
            }
          />
          <h3 className="border-t pt-3 font-medium">{t("Execution evidence")}</h3>
          {!executions.length && <p className="text-muted-foreground">{t("No recorded turns")}</p>}
          {executions.map(({ threadId, messageId }) => (
            <button
              key={JSON.stringify([threadId, messageId])}
              className="min-w-0 text-start wrap-anywhere hover:underline"
              onClick={() => open(threadId, messageId)}
            >
              {available.find((a) => a.id === threadId)?.title ?? t("This thread is unavailable.")}{" "}
              <span className="font-mono text-xs text-muted-foreground">
                {messageId.slice(-10)}
              </span>
            </button>
          ))}
          {task?.history?.length ? (
            <details>
              <summary className="cursor-pointer text-muted-foreground">{t("History")}</summary>
              <ol className="mt-2 divide-y">
                {task.history.toReversed().map((item) => (
                  <li key={JSON.stringify(item)} className="flex flex-wrap gap-2 py-2 text-xs">
                    <time dateTime={item.at}>{new Date(item.at).toLocaleString()}</time>
                    {
                      {
                        approve: t("Accept result"),
                        reject: t("Returned for changes"),
                        reopen: t("Reopen"),
                        submit: t("Submit for acceptance"),
                        assign: t("Assign turn"),
                        unassign: t("Unassigned"),
                      }[item.action]
                    }
                    {item.messageId?.slice(-10)}
                    {item.otherId && data.entries.find((e) => e.id === item.otherId)?.title}
                    {item.reason && <span className="wrap-anywhere">{item.reason}</span>}
                  </li>
                ))}
              </ol>
            </details>
          ) : null}
        </div>
      )}
      {tab === 1 && (
        <div className="grid min-w-0 gap-3">
          <label className="grid min-w-0 gap-1">
            {t("Primary conversation")}
            <select
              className={field}
              disabled={busy}
              value={main?.id ?? ""}
              onChange={(e) =>
                void setMain(available.find((item) => item.id === e.target.value)?.id ?? null)
              }
            >
              <option value="">
                {todo.threadId && !main ? t("This thread is unavailable.") : t("Unassigned")}
              </option>
              {options}
            </select>
          </label>
          <p className="text-xs text-muted-foreground">
            {t("Links do not move usage or send messages.")}
          </p>
          {links.map((link) => (
            <div className={row} key={`${link.kind}:${link.id}`}>
              <button
                className="min-w-0 flex-1 text-start wrap-anywhere hover:underline"
                onClick={() => {
                  if (link.kind === "workflowRun")
                    void navigate({
                      to: "/workflows",
                      search: { env: environmentId, run: link.id },
                    }).then(section.onClose);
                  else if (link.threadId) open(link.threadId, link.messageId);
                }}
              >
                {link.title || link.id}
              </button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() =>
                  void save({
                    ...base,
                    action: "references",
                    links: links.filter((l) => l !== link),
                  })
                }
              >
                {t("Remove")}
              </Button>
            </div>
          ))}
          <div className={row}>
            <select
              aria-label={t("Link conversation or workflow")}
              className={`${field} flex-1`}
              value={candidate}
              onChange={(e) => setCandidate(e.currentTarget.value)}
            >
              <option value="">{t("Link conversation or workflow")}</option>
              {choices.map((c) => (
                <option key={`${c.kind}:${c.id}`} value={`${c.kind}:${c.id}`}>
                  {c.kind === "workflowRun" ? t("Workflow") + ": " : ""}
                  {c.title}
                </option>
              ))}
            </select>
            <Button
              variant="outline"
              disabled={busy || !selected}
              onClick={() =>
                selected &&
                void save({ ...base, action: "references", links: [...links, selected] })
              }
            >
              {t("Add")}
            </Button>
          </div>
        </div>
      )}
      {tab === 2 && (
        <div className="grid min-w-0 gap-4">
          <TaskUsage
            environmentId={environmentId}
            projectId={projectId}
            executions={executions}
            canCorrect={(turn) =>
              Boolean(
                task?.executions?.some(
                  (e) => e.threadId === turn.threadId && e.messageId === turn.messageId,
                ),
              )
            }
            budget={task?.budget?.softTokenLimit ?? null}
            onCorrect={(threadId, messageId) => {
              setCorrection({ threadId, messageId });
              setDestination("");
            }}
            onOpen={open}
          />
          {correction && (
            <div className="grid gap-2 rounded-lg border p-3">
              <label className="grid gap-1">
                {t("Move this turn to")} · {correction.messageId.slice(-10)}
                <select
                  className={field}
                  value={destination}
                  onChange={(e) => setDestination(e.target.value)}
                >
                  <option value="">{t("Unassigned")}</option>
                  {data.entries
                    .filter((e) => e.kind === "todo" && e.id !== todo.id)
                    .map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.title}
                      </option>
                    ))}
                </select>
              </label>
              <div className={row}>
                <Button variant="outline" onClick={() => setCorrection(null)}>
                  {t("Cancel")}
                </Button>
                <Button
                  disabled={busy}
                  onClick={() =>
                    void save(
                      destination
                        ? {
                            type: "task",
                            id: destination,
                            action: "assign",
                            fromId: todo.id,
                            ...correction,
                          }
                        : { ...base, action: "unassign", ...correction },
                    )
                  }
                >
                  {t("Confirm transfer")}
                </Button>
              </div>
            </div>
          )}
          <div className={row}>
            <label htmlFor="todo-limit">{t("Token reminder")}</label>
            <div className="w-36">
              <Input
                id="todo-limit"
                type="number"
                min={1}
                max={1000000000}
                placeholder={t("Off")}
                value={limit}
                onChange={(e) => setLimit(e.target.value)}
              />
            </div>
            <Button
              variant="outline"
              disabled={
                busy ||
                Boolean(
                  limit &&
                  (!Number.isSafeInteger(Number(limit)) ||
                    Number(limit) < 1 ||
                    Number(limit) > 1e9),
                )
              }
              onClick={() =>
                void save({ ...base, action: "budget", limit: limit ? Number(limit) : null })
              }
            >
              {t("Save")}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            {t("Clear to disable. Reminders never stop a run.")}
          </p>
          <select
            className={field}
            value={historical}
            aria-label={t("Assign past turns")}
            onChange={(e) => setHistorical(e.target.value)}
          >
            <option value="">{t("Assign past turns")}</option>
            {options}
          </select>
          {historical && !source && <p>{t("Open the conversation to load its history.")}</p>}
          {sourceThread &&
            source?.projection.runs.map((run) => {
              const owner = data.entries.find((e) =>
                e.task?.executions?.some(
                  (x) => x.threadId === sourceThread.id && x.messageId === run.userMessageId,
                ),
              );
              return (
                <div className={row} key={run.id}>
                  <span className="min-w-0 flex-1 truncate">
                    #{run.ordinal} · {run.modelSelection.model} · {owner?.title ?? t("Unassigned")}
                  </span>
                  {!owner && (
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        void save({
                          ...base,
                          action: "assign",
                          threadId: sourceThread.id,
                          messageId: run.userMessageId,
                          fromId: null,
                        })
                      }
                    >
                      {t("Assign turn")}
                    </Button>
                  )}
                </div>
              );
            })}
        </div>
      )}
      {starting && (
        <TaskDispatchDialog
          entry={todo}
          section={section}
          canWorktree={actions.canWorktree}
          close={() => setStarting(false)}
        />
      )}
    </div>
  );
}
