import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { scheduledTaskDefaultModel } from "@t3tools/client-runtime/scheduled-task-model";
import { threadCanSteer } from "@t3tools/client-runtime/state/thread-workflows";
import {
  atomCommandFailureMessage,
  isAtomCommandOutcomeUnknown,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  isProviderNativeSubagentThread,
  type KnowledgeEntry,
  type TaskExecution,
  type ThreadId,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { sanitizeLinkedPrompt } from "@t3tools/shared/promptLinks";
import { useRef, useState } from "react";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useTranslation } from "~/i18n";
import { newMessageId, newThreadId } from "~/lib/utils";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import { providerInstanceEntriesFor, isProviderInstancePickerReady } from "~/providerInstances";
import { useProject, useThreadShell, useThreadProjection } from "~/state/entities";
import {
  useConnectedEnvironmentIds,
  useEnvironmentProvidersIgnoringCheckedAt,
} from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { knowledgeTodoBlocked } from "./knowledgeActions.logic";
import type { KnowledgeSectionProps } from "./KnowledgePanel";
import { linkKnowledgeExecution } from "./useProjectKnowledge";

type Props = {
  section: KnowledgeSectionProps;
  todo: KnowledgeEntry;
  open: (id: ThreadId, messageId?: string) => void;
};
const select =
  "h-9 min-w-0 max-w-full truncate rounded-md border bg-background px-2 text-sm max-sm:h-11";
const statuses = {
  preparing: "Preparing",
  queued: "Queued",
  starting: "Starting",
  running: "Running",
  waiting: "Waiting",
  failed: "Failed",
  completed: "Completed",
  cancelled: "Cancelled",
  interrupted: "Interrupted",
  rolled_back: "Interrupted",
} as const;

function Turn({
  section,
  turn,
  open,
  reply,
}: Pick<Props, "section" | "open"> & { turn: TaskExecution; reply: () => void }) {
  const { t } = useTranslation();
  const { environmentId, projectId } = section;
  const ref = scopeThreadRef(environmentId, turn.threadId);
  const shell = useThreadShell(ref);
  const allowed = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const available = allowed && shell?.projectId === projectId && !shell.deletedAt;
  const detail = useThreadProjection(available ? ref : null)?.projection;
  const run =
    detail?.thread.projectId === projectId
      ? detail.runs.findLast((r) => r.userMessageId === turn.messageId)
      : null;
  const item = run
    ? detail?.visibleTurnItems.findLast(
        (row) =>
          row.sourceThreadId === turn.threadId &&
          row.item.runId === run.id &&
          row.item.type === "assistant_message" &&
          row.item.text.trim(),
      )?.item
    : null;
  const answer =
    item?.type === "assistant_message"
      ? item
      : run
        ? detail?.messages.findLast(
            (m) => m.runId === run.id && m.role === "assistant" && m.text.trim(),
          )
        : null;
  return (
    <article className="grid min-w-0 gap-1 py-3">
      <div className="flex flex-wrap items-baseline gap-2">
        <strong className="min-w-0 truncate font-medium">
          {turn.request?.agent ?? (available ? shell.title : t("This thread is unavailable."))}
        </strong>
        <span className="text-xs text-muted-foreground">
          {run ? t(statuses[run.status]) : t("Unknown")}
        </span>
        {turn.at && (
          <time className="text-xs text-muted-foreground" dateTime={turn.at}>
            {new Date(turn.at).toLocaleString()}
          </time>
        )}
      </div>
      {turn.request && (
        <p className="whitespace-pre-wrap wrap-anywhere text-muted-foreground">
          {turn.request.text}
        </p>
      )}
      {answer && (
        <p className="max-h-60 overflow-auto whitespace-pre-wrap wrap-anywhere">{answer.text}</p>
      )}
      {available && (
        <div className="flex flex-wrap gap-3">
          <Button
            size="sm-touch"
            variant="ghost"
            onClick={() => open(turn.threadId, turn.messageId)}
          >
            {t("Open thread")}
          </Button>
          {section.canWrite && !shell.archivedAt && (
            <Button size="sm-touch" variant="outline" onClick={reply}>
              {t("Reply")}
            </Button>
          )}
        </div>
      )}
    </article>
  );
}

export function TaskActivity({ section, todo, open }: Props) {
  const { environmentId, projectId, canWrite, data, mutate } = section;
  const { t } = useTranslation();
  const project = useProject(scopeProjectRef(environmentId, projectId));
  const settings = useEnvironmentSettings(environmentId);
  const providers = useEnvironmentProvidersIgnoringCheckedAt().get(environmentId) ?? [];
  const agents = providerInstanceEntriesFor(providers, settings, projectId).filter(
    isProviderInstancePickerReady,
  );
  const preferred = scheduledTaskDefaultModel({ settings, providers }, project);
  const online = useConnectedEnvironmentIds().includes(environmentId);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const start = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [text, setText] = useState("");
  const [target, setTarget] = useState("");
  const [model, setModel] = useState("");
  const [reply, setReply] = useState<ThreadId | null>(null);
  const [preview, setPreview] = useState("");
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const thread = useThreadShell(reply && canRead ? scopeThreadRef(environmentId, reply) : null);
  const agent = agents.find((a) => a.instanceId === target);
  const models = agent
    ? (
        getCustomModelOptionsByInstance(settings, providers, agent.instanceId, null).get(
          agent.instanceId,
        ) ?? []
      ).filter((m) => !m.isUnavailable)
    : [];
  const slug =
    model ||
    models.find(
      (m) => preferred && preferred.instanceId === agent?.instanceId && m.slug === preferred.model,
    )?.slug ||
    models.find((m) => m.isDefault)?.slug ||
    models[0]?.slug;
  const selection = reply
    ? thread?.modelSelection
    : agent && slug && models.some((m) => m.slug === slug)
      ? createModelSelection(agent.instanceId, slug)
      : null;
  const label = reply ? thread?.title : agent?.displayName;
  const note = !target && !reply;
  const queued = Boolean(reply && thread?.runtime?.activeRunId);
  const live = useThreadProjection(queued && reply ? scopeThreadRef(environmentId, reply) : null);
  const steer = live && threadCanSteer(live.projection, false);
  const [delivery, setDelivery] = useState<"queue" | "steer" | "restart">("queue");
  const unavailable =
    reply &&
    (!thread ||
      thread.projectId !== projectId ||
      thread.archivedAt ||
      thread.deletedAt ||
      isProviderNativeSubagentThread(thread.source) ||
      thread.hasPendingUserInput ||
      thread.hasPendingApprovals);
  const blocked = todo.done || todo.task?.submittedAt || knowledgeTodoBlocked(todo, data.entries);
  const disabled =
    busy ||
    section.saving ||
    !canWrite ||
    !online ||
    !text.trim() ||
    (!note &&
      (!project ||
        project.archivedAt ||
        !canOperate ||
        !selection ||
        unavailable ||
        blocked ||
        uncertain ||
        (queued && delivery === "steer" && !steer)));
  const brief = sanitizeLinkedPrompt(
    [
      t("Handle only this request. Do not close or reassign the task."),
      text.trim(),
      `${t("Task details")}: ${todo.title}`,
      todo.body,
    ]
      .filter(Boolean)
      .join("\n\n"),
  ).text;
  const signature = JSON.stringify([
    target,
    selection,
    reply,
    thread?.runtime?.activeRunId,
    thread?.runtimeMode,
    delivery,
    brief,
    data.revision,
  ]);
  const choose = (id: string, threadId: ThreadId | null = null) => {
    setTarget(id);
    setReply(threadId);
    setModel("");
    setPreview("");
    setError("");
    setDelivery("queue");
  };
  async function post() {
    if (disabled || lock.current) return;
    if (!note && preview !== signature) {
      setPreview(signature);
      return;
    }
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      if (note)
        await mutate(
          { type: "task", id: todo.id, action: "note", text: text.trim() },
          data.revision,
        );
      else if (selection && label) {
        const threadId = reply ?? newThreadId(),
          messageId = newMessageId(),
          createdAt = new Date().toISOString();
        const runtimeMode = thread?.runtimeMode ?? "approval-required";
        const interactionMode = thread?.interactionMode ?? "default";
        const title = `${label} · ${todo.title}`.slice(0, 80);
        const result = await start({
          environmentId,
          input: {
            threadId,
            createdAt,
            modelSelection: selection,
            runtimeMode,
            interactionMode,
            dispatchMode: queued ? delivery : "start",
            resendAfterSocketLoss: false,
            message: { messageId, role: "user", text: brief, attachments: [] },
            ...(!reply
              ? {
                  bootstrap: {
                    createThread: {
                      projectId,
                      title,
                      modelSelection: selection,
                      runtimeMode,
                      interactionMode,
                      branch: null,
                      worktreePath: null,
                      createdAt,
                    },
                  },
                }
              : {}),
          },
        });
        if (result._tag === "Failure") {
          if (isAtomCommandOutcomeUnknown(result)) {
            setUncertain(true);
            setError(t("Check the thread before trying again."));
          } else setError(atomCommandFailureMessage(result));
          return;
        }
        await linkKnowledgeExecution(
          { environmentId, projectId, threadId, entries: [], taskId: todo.id },
          messageId,
          { agent: label.slice(0, 512), text: text.trim() },
        );
      } else return;
      setText("");
      choose("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("Could not update todo."));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const items = [
    ...(todo.task?.notes ?? []).map((n) => ({ at: n.at, note: n.text })),
    ...(todo.task?.executions ?? []).map((turn) => ({ at: turn.at ?? "", turn })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  return (
    <div className="mx-auto grid w-full max-w-3xl min-w-0 gap-3">
      {canWrite && (
        <div className="grid min-w-0 gap-2 rounded-xl border p-3">
          <Textarea
            ref={editor}
            aria-label={t("Task message")}
            placeholder={t("Leave a note or pick @Agent for a request")}
            value={text}
            maxLength={4000}
            rows={3}
            disabled={busy}
            onChange={(e) => {
              setText(e.target.value);
              setPreview("");
            }}
          />
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <select
              aria-label={t("Agent")}
              className={select}
              disabled={busy}
              value={reply ? "reply" : target}
              onChange={(e) => choose(e.target.value)}
            >
              <option value="">{t("Note only")}</option>
              {reply && (
                <option value="reply">
                  {t("Reply")} · {label}
                </option>
              )}
              {agents.map((a) => (
                <option key={a.instanceId} value={a.instanceId}>
                  @{a.displayName}
                </option>
              ))}
            </select>
            {agent && (
              <select
                aria-label={t("Model")}
                className={select}
                value={slug ?? ""}
                disabled={busy}
                onChange={(e) => setModel(e.target.value)}
              >
                {!models.length && <option>{t("No models available")}</option>}
                {models.map((m) => (
                  <option key={m.slug} value={m.slug}>
                    {m.name}
                  </option>
                ))}
              </select>
            )}
            {queued && (
              <select
                className={select}
                value={delivery}
                disabled={busy}
                aria-label={t("Execution mode")}
                onChange={(e) => {
                  const next = e.target.value;
                  if (next === "queue" || next === "steer" || next === "restart") setDelivery(next);
                }}
              >
                <option value="queue">{t("Run after this turn")}</option>
                {steer && <option value="steer">{t("Add to current turn")}</option>}
                <option value="restart">{t("Stop and restart")}</option>
              </select>
            )}
            <div className="ms-auto">
              <Button size="sm-touch" disabled={Boolean(disabled)} onClick={() => void post()}>
                {note ? t("Post note") : preview === signature ? t("Send request") : t("Preview")}
              </Button>
            </div>
          </div>
          {!agents.length && (
            <p className="text-xs text-muted-foreground">{t("No providers available")}</p>
          )}
          {!note && (
            <p className="text-xs text-muted-foreground">
              {unavailable
                ? t("Continue in the original conversation.")
                : blocked
                  ? t("Only unfinished todos with completed dependencies can be started.")
                  : !canOperate
                    ? t("You cannot start work in this project.")
                    : t("One request only. The primary conversation stays unchanged.")}
            </p>
          )}
          {!note && preview === signature && (
            <div className="space-y-2 border-t pt-2">
              <p className="wrap-anywhere">
                @{label} · {selection?.model} ·{" "}
                {queued
                  ? delivery === "queue"
                    ? t("Run after this turn")
                    : delivery === "steer"
                      ? t("Add to current turn")
                      : t("Stop and restart")
                  : reply
                    ? t("Reply")
                    : t("New thread")}{" "}
                · {thread?.runtimeMode ?? t("Supervised")}
              </p>
              <p className="max-h-56 overflow-auto whitespace-pre-wrap wrap-anywhere text-muted-foreground">
                {brief}
              </p>
              <Button size="sm-touch" variant="ghost" onClick={() => setPreview("")}>
                {t("Cancel")}
              </Button>
            </div>
          )}
          {error && (
            <p role="alert" className="wrap-anywhere text-destructive">
              {error}
            </p>
          )}
        </div>
      )}
      <div className="divide-y">
        {items.map((item) =>
          "turn" in item ? (
            <Turn
              key={JSON.stringify([item.turn.threadId, item.turn.messageId])}
              section={section}
              turn={item.turn}
              open={open}
              reply={() => {
                choose("", item.turn.threadId);
                editor.current?.focus();
              }}
            />
          ) : (
            <article key={`${item.at}:${item.note}`} className="py-3">
              <p className="mb-1 text-xs text-muted-foreground">
                {t("Note")} · {new Date(item.at).toLocaleString()}
              </p>
              <p className="whitespace-pre-wrap wrap-anywhere">{item.note}</p>
            </article>
          ),
        )}
      </div>
    </div>
  );
}
