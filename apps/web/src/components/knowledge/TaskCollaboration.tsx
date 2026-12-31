import { useNavigate } from "@tanstack/react-router";
import {
  AuthOrchestrationOperateScope,
  TASK_TEAM_WORKFLOW,
  TEAM_HANDOFF_TAG,
  TeamWorkflowHandoff,
  type TaskTeamInput,
  type TeamWorkflowStart,
  type WorkflowStudioEntry,
  type WorkflowRunDetail,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { lazy, Suspense, useRef, useState } from "react";
import { useTranslation } from "~/i18n";
import { randomUUID } from "~/lib/utils";
import { useEnvironmentScope } from "~/state/session";
import { Button } from "../ui/button";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";
import { useWorkflowStudio } from "../workflows/useWorkflowStudio";
import { TaskTeamForm, type TaskTeamInputs } from "./TaskTeamForm";
import { TeamInsights, useTeamHistory } from "./TeamInsights";
import { knowledgeTodoBlocked } from "./knowledgeActions.logic";
import { linkTaskRun } from "./useProjectKnowledge";
import { taskDeliveryReceipt } from "./taskDelivery.logic";
import { workflowDefaults } from "./TeamWorkflowInputs";

const Launcher = lazy(() =>
  import("../workflows/WorkflowLauncher").then((m) => ({ default: m.WorkflowLauncher })),
);
const Library = lazy(() =>
  import("../workflows/WorkflowLibrary").then((m) => ({ default: m.WorkflowLibrary })),
);
const isHandoff = Schema.is(TeamWorkflowHandoff);

type Props = TaskTeamInputs & {
  readonly details: ReadonlyMap<string, WorkflowRunDetail>;
  readonly onSent: (runId: string) => void;
};

export function TaskCollaboration({ details, onSent, ...inputs }: Props) {
  const { section, todo } = inputs;
  const { environmentId, projectId, canWrite, mutate, data } = section;
  const { t, language } = useTranslation();
  const navigate = useNavigate();
  const enabled = useWorkflowEnvironmentIds().includes(environmentId);
  const { allowed, call } = useWorkflowStudio(environmentId);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [teamOpen, setTeamOpen] = useState(false);
  const teamHistory = useTeamHistory(details, section, todo.id, canWrite && teamOpen);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [catalog, setCatalog] = useState<readonly WorkflowStudioEntry[] | null>(null);
  const [launch, setLaunch] = useState<WorkflowStudioEntry | null>(null);
  const [reviewFile, setReviewFile] = useState<string | null>(null);
  const latest = details.get(todo.task?.runs?.at(-1)?.id ?? "");
  const suggestion =
    latest?.run.workflow === TASK_TEAM_WORKFLOW && latest.run.status === "stopped"
      ? latest.steps.find(
          (s) => s.kind === "step" && s.name === TEAM_HANDOFF_TAG && s.status === "completed",
        )?.result
      : null;
  const handoff: typeof TeamWorkflowHandoff.Type | null =
    isHandoff(suggestion) && suggestion.projectId === projectId && suggestion.taskId === todo.id
      ? suggestion
      : null;
  const [unlinked, setUnlinked] = useState<{
    id: string;
    name: string;
    message?: { id: string; teamId: string; kind: "task"; text: string };
  } | null>(null);
  const attempt = useRef<{ signature: string; key: string } | null>(null);
  const lock = useRef(false);
  const bound = todo.task?.workflow;
  const canRun =
    enabled &&
    allowed &&
    operate &&
    canWrite &&
    !section.saving &&
    !busy &&
    !unlinked &&
    !todo.done &&
    !todo.task?.archivedAt &&
    !todo.task?.submittedAt &&
    !knowledgeTodoBlocked(todo, data.entries);
  const perform = async (
    work: () => Promise<unknown>,
    fallback = t("Could not start the workflow."),
  ) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    await work()
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : fallback);
      })
      .finally(() => {
        setBusy(false);
        lock.current = false;
      });
  };
  const record = async (
    id: string,
    name: string,
    message?: { id: string; teamId: string; kind: "task"; text: string },
  ) => {
    setUnlinked({ id, name, ...(message ? { message } : {}) });
    const linked = await linkTaskRun(environmentId, projectId, todo.id, id, name);
    if (message && !linked.teamMessages?.some((item) => item.id === message.id)) {
      await mutate(
        {
          type: "teamMessage",
          message: { ...message, taskId: todo.id },
        },
        linked.revision,
      );
    }
    setUnlinked(null);
  };
  const start = (
    team: TaskTeamInput,
    sent: () => void,
    review: boolean,
    workflowStart?: TeamWorkflowStart,
  ) =>
    void perform(async () => {
      const signature = JSON.stringify([team, review, workflowStart]);
      if (attempt.current?.signature !== signature)
        attempt.current = { signature, key: randomUUID() };
      let revision = data.revision;
      const teamId = team.team?.id;
      const ownerTeamId = todo.task?.ownerTeamId;
      const collaboration = teamId && ownerTeamId && teamId !== ownerTeamId;
      if (collaboration && !todo.task?.collaboratorTeamIds?.includes(teamId)) {
        const updated = await mutate(
          {
            type: "task",
            id: todo.id,
            action: "collaborators",
            teamIds: [...(todo.task?.collaboratorTeamIds ?? []), teamId],
          },
          revision,
        );
        revision = updated.revision;
      }
      const { runId } = await call({
        action: "taskTeam",
        key: attempt.current.key,
        team,
        revision,
        ...(workflowStart ? { workflowStart } : {}),
        ...(review ? { intent: "review" as const } : {}),
      });
      if (!runId) throw new Error(t("The server did not return a new run."));
      const messageId = attempt.current.key;
      attempt.current = null;
      sent();
      onSent(runId);
      await record(
        runId,
        team.team ? `${team.team.name} · ${todo.title}` : todo.title,
        collaboration
          ? {
              id: messageId,
              teamId,
              kind: "task",
              text: taskDeliveryReceipt(team, review),
            }
          : undefined,
      );
    });
  const load = async () => {
    const { entries } = await call({ action: "catalog" });
    const available = (entries ?? []).filter((e) => !e.projectId || e.projectId === projectId);
    setCatalog(available);
    return available;
  };
  const openRun = (run?: string) =>
    void navigate({ to: "/workflows", search: { env: environmentId, run } }).then(section.onClose);
  const bind = (entry?: WorkflowStudioEntry) =>
    perform(async () => {
      await mutate(
        {
          type: "task",
          id: todo.id,
          action: "bind",
          workflow: entry
            ? { name: entry.name, version: entry.version, fingerprint: entry.fingerprint }
            : null,
        },
        data.revision,
      );
      setCatalog(null);
    });
  return (
    <div className="grid min-w-0 gap-2">
      {handoff && canWrite && (
        <div className="grid justify-items-start gap-2 rounded-md border p-3 text-sm wrap-anywhere">
          <strong>
            {language === "zh" ? "负责人建议使用项目工作流" : "Project workflow recommended"} ·{" "}
            {handoff.name}
          </strong>
          <p>{handoff.reason}</p>
          <p className="text-xs text-muted-foreground">
            {language === "zh"
              ? "这只是建议，尚未启动。审阅不会自动派发。"
              : "Recommendation only. Nothing has started, and reviewing does not dispatch it."}
          </p>
          <Button
            size="sm-touch"
            variant="outline"
            disabled={!canRun}
            onClick={() =>
              void perform(async () => {
                if ("file" in handoff) {
                  setReviewFile(handoff.file);
                  return;
                }
                const found = (await load()).find(
                  (e) =>
                    e.projectId === projectId &&
                    e.name === handoff.name &&
                    e.fingerprint === handoff.fingerprint &&
                    e.version === handoff.version,
                );
                if (!found)
                  throw new Error(t("Workflow changed. Bind the current version before running."));
                setLaunch(found);
              })
            }
          >
            {language === "zh" ? "审阅工作流" : "Review workflow"}
          </Button>
        </div>
      )}
      {canWrite && (
        <details
          className="min-w-0 border-y py-2"
          onToggle={(e) => setTeamOpen(e.currentTarget.open)}
        >
          <summary className="min-h-11 cursor-pointer py-3 font-medium wrap-anywhere focus-visible:ring-2 focus-visible:ring-ring sm:min-h-7 sm:py-1">
            {t("Team and workflows")}
            {bound ? ` · ${bound.name}` : ""}
          </summary>
          {!enabled || !allowed ? (
            <div className="flex flex-wrap items-center gap-2 py-2">
              <span>
                {enabled
                  ? t("You do not have permission to run workflows on this server.")
                  : t("Workflows are off")}
              </span>
              <Button variant="outline" size="sm-touch" onClick={() => openRun()}>
                {t("Open workflows")}
              </Button>
            </div>
          ) : (
            <div className="grid min-w-0 gap-3 py-2">
              {todo.task?.ownerTeamId && (
                <fieldset disabled={busy || section.saving} className="grid min-w-0 gap-2">
                  <legend className="text-sm font-medium">
                    {language === "zh" ? "主责与协作团队" : "Primary and collaborating teams"}
                  </legend>
                  <p className="text-sm text-muted-foreground">
                    {language === "zh" ? "主责" : "Primary"}:{" "}
                    {[...(data.teams ?? []), ...(data.globalTeams ?? [])].find(
                      (team) => team.id === todo.task?.ownerTeamId,
                    )?.name ?? t("Unavailable")}
                  </p>
                  <div className="flex min-w-0 flex-wrap gap-x-3 gap-y-1">
                    {[...(data.teams ?? []), ...(data.globalTeams ?? [])]
                      .filter((team) => team.id !== todo.task?.ownerTeamId)
                      .map((team) => (
                        <label
                          key={team.id}
                          className="flex min-h-11 items-center gap-2 text-sm sm:min-h-8"
                        >
                          <input
                            type="checkbox"
                            checked={todo.task?.collaboratorTeamIds?.includes(team.id) ?? false}
                            onChange={(e) => {
                              const selected = new Set(todo.task?.collaboratorTeamIds ?? []);
                              if (e.target.checked) selected.add(team.id);
                              else selected.delete(team.id);
                              void perform(
                                () =>
                                  mutate(
                                    {
                                      type: "task",
                                      id: todo.id,
                                      action: "collaborators",
                                      teamIds: [...selected],
                                    },
                                    data.revision,
                                  ),
                                t("Could not update task."),
                              );
                            }}
                          />
                          {team.name}
                        </label>
                      ))}
                  </div>
                </fieldset>
              )}
              <TaskTeamForm
                key={`${todo.id}:${todo.task?.ownerTeamId ?? ""}`}
                {...inputs}
                details={teamHistory}
                busy={busy}
                canRun={canRun}
                start={start}
              />
              <TeamInsights details={teamHistory} />
              <div className="flex flex-wrap items-center gap-2 border-t pt-3">
                <Button
                  variant="outline"
                  size="sm-touch"
                  disabled={busy}
                  onClick={() => void perform(load)}
                >
                  {t("Bind workflow")}
                </Button>
                {bound && (
                  <>
                    <Button
                      size="sm-touch"
                      variant="outline"
                      disabled={!canRun}
                      onClick={() =>
                        void perform(async () => {
                          const found = (await load()).find(
                            (e) =>
                              e.name === bound.name &&
                              e.version === bound.version &&
                              e.fingerprint === bound.fingerprint,
                          );
                          if (!found)
                            throw new Error(
                              t("Workflow changed. Bind the current version before running."),
                            );
                          setLaunch(found);
                        })
                      }
                    >
                      {t("Run workflow")}
                    </Button>
                    <Button
                      size="sm-touch"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void bind()}
                    >
                      {t("Unbind")}
                    </Button>
                  </>
                )}
              </div>
              {catalog && (
                <div className="flex flex-wrap gap-2">
                  {!catalog.length && <span>{t("No matching workflows")}</span>}
                  {catalog.map((e) => (
                    <Button
                      key={`${e.name}:${e.version}`}
                      size="sm-touch"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => void bind(e)}
                    >
                      {e.name} v{e.version}
                    </Button>
                  ))}
                </div>
              )}
            </div>
          )}
        </details>
      )}
      {error && (
        <p role="alert" className="text-destructive-foreground wrap-anywhere">
          {error}
        </p>
      )}
      {unlinked && !busy && (
        <div className="grid min-w-0 gap-2 rounded-lg border border-warning/32 bg-warning-surface p-3">
          <p className="text-sm wrap-anywhere">
            {language === "zh"
              ? "运行已存在，但任务关联尚未确认。只补关联，不重新派发。"
              : "The run exists, but its task link is unconfirmed. Retry linking only; never dispatch again."}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm-touch" onClick={() => openRun(unlinked.id)}>
              {t("Open run")}
            </Button>
            <Button
              size="sm-touch"
              variant="outline"
              onClick={() =>
                void perform(() => record(unlinked.id, unlinked.name, unlinked.message))
              }
            >
              {t("Retry linking only")}
            </Button>
          </div>
        </div>
      )}
      {reviewFile && canRun && (
        <Suspense fallback={null}>
          <Library
            environmentId={environmentId}
            preferredProjectId={projectId}
            fromKnowledge
            initialProjectFile={{ projectId, file: reviewFile }}
            onClose={() => setReviewFile(null)}
            onStarted={(id, entry) => {
              if (entry.projectId === projectId && entry.file === reviewFile)
                void perform(() => record(id, entry.name));
            }}
          />
        </Suspense>
      )}
      {launch && (
        <Suspense fallback={null}>
          <Launcher
            environmentId={environmentId}
            entry={launch}
            initialInput={workflowDefaults(launch, {
              title: todo.title,
              brief: todo.body || todo.title,
              teamId: todo.task?.ownerTeamId ?? "",
            })}
            onClose={() => setLaunch(null)}
            onStarted={(id) => void perform(() => record(id, launch.name))}
          />
        </Suspense>
      )}
    </div>
  );
}
