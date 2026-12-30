import { useNavigate } from "@tanstack/react-router";
import {
  AuthOrchestrationOperateScope,
  type KnowledgeEntry,
  type TaskParticipant,
  type TaskTeamInput,
  type WorkflowStudioEntry,
  type WorkflowRunDetail,
} from "@t3tools/contracts";
import { taskSkillPrompt } from "@t3tools/shared/inlineSkills";
import { sanitizeLinkedPrompt } from "@t3tools/shared/promptLinks";
import { lazy, Suspense, useRef, useState } from "react";
import { useTranslation } from "~/i18n";
import { SaveTaskResult } from "./SaveTaskResult";
import { randomUUID } from "~/lib/utils";
import { useEnvironmentScope } from "~/state/session";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { runtimeModeConfig } from "../chat/runtimeModeConfig";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";
import { useWorkflowStudio } from "../workflows/useWorkflowStudio";
import type { KnowledgeSectionProps } from "./KnowledgePanel";
import { taskSelect, type TaskRoster } from "./TaskRoles";
import { knowledgeTodoBlocked } from "./knowledgeActions.logic";
import { linkTaskRun } from "./useProjectKnowledge";

const Launcher = lazy(() =>
  import("../workflows/WorkflowLauncher").then((m) => ({ default: m.WorkflowLauncher })),
);
const statusLabels = {
  running: "Running",
  waiting: "Waiting",
  paused: "Paused",
  completed: "Completed",
  stopped: "Failed",
  cancelled: "Cancelled",
  skipped: "Skipped",
  failed: "Failed",
} as const;
type Props = {
  section: KnowledgeSectionProps;
  todo: KnowledgeEntry;
  roster: TaskRoster;
  message: string;
  hasMessageFiles: boolean;
  history: string;
  details: ReadonlyMap<string, WorkflowRunDetail>;
  onSent: () => void;
};

export function TaskCollaboration({
  section,
  todo,
  roster,
  message,
  hasMessageFiles,
  history,
  details,
  onSent,
}: Props) {
  const { environmentId, projectId, canWrite, mutate, data } = section;
  const { t } = useTranslation();
  const navigate = useNavigate();
  const enabled = useWorkflowEnvironmentIds().includes(environmentId);
  const { allowed, call } = useWorkflowStudio(environmentId);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [mode, setMode] = useState<"parallel" | "sequence">("parallel");
  const [members, setMembers] = useState<ReadonlyMap<string, string>>(new Map());
  const [leadId, setLeadId] = useState("");
  const [preview, setPreview] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [catalog, setCatalog] = useState<readonly WorkflowStudioEntry[] | null>(null);
  const [launch, setLaunch] = useState<WorkflowStudioEntry | null>(null);
  const [unlinked, setUnlinked] = useState<{ id: string; name: string } | null>(null);
  const attempt = useRef<{ signature: string; key: string } | null>(null);
  const lock = useRef(false);
  const bound = todo.task?.workflow;
  const records = todo.task?.runs ?? [];
  const canRun =
    enabled &&
    allowed &&
    operate &&
    canWrite &&
    !section.saving &&
    !busy &&
    !unlinked &&
    !todo.done &&
    !todo.task?.submittedAt &&
    !knowledgeTodoBlocked(todo, data.entries);
  const person = (id: string, assignment: string): TaskParticipant | null => {
    const role = roster.roles.find((r) => r.id === id);
    const model = role && roster.resolve(role);
    if (!role || !model) return null;
    return {
      id,
      name: role.name,
      role: sanitizeLinkedPrompt(role.instructions).text,
      skills: role.skills,
      model,
      runtimeMode: role.runtimeMode,
      worktree: role.worktree,
      concurrency: role.concurrency,
      assignment: sanitizeLinkedPrompt(assignment).text,
    };
  };
  const participants = [...members].flatMap(([id, assignment]) => {
    const row = person(id, assignment);
    return row ? [row] : [];
  });
  const lead = leadId ? person(leadId, "") : null;
  const brief = sanitizeLinkedPrompt(
    [
      message,
      todo.body,
      todo.task?.rejectReason,
      history ? `${t("Selected history (reference only)")}\n${history}` : null,
    ]
      .filter(Boolean)
      .join("\n\n") || todo.title,
  ).text;
  const team: TaskTeamInput = {
    projectId,
    taskId: todo.id,
    ...(todo.task?.attachments?.length
      ? { attachmentIds: todo.task.attachments.map((file) => file.id) }
      : {}),
    title: todo.title,
    brief,
    mode,
    participants,
    lead,
  };
  const signature = JSON.stringify([team, data.revision]);
  const ready =
    canRun &&
    !hasMessageFiles &&
    members.size > 0 &&
    members.size === participants.length &&
    (!leadId || lead) &&
    brief.length <= 128000;
  const change = (id: string, value: string | null) => {
    const next = new Map(members);
    if (value === null) next.delete(id);
    else next.set(id, value);
    setMembers(next);
    setPreview("");
  };
  const perform = async (work: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    const run = async () => {
      await work();
    };
    await run()
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : t("Could not start the workflow."));
      })
      .finally(() => {
        setBusy(false);
        lock.current = false;
      });
  };
  const record = async (id: string, name: string) => {
    setUnlinked({ id, name });
    await linkTaskRun(environmentId, projectId, todo.id, id, name);
    setUnlinked(null);
  };
  const send = async () => {
    if (!ready) return;
    if (preview !== signature) {
      setPreview(signature);
      return;
    }
    await perform(async () => {
      if (attempt.current?.signature !== signature)
        attempt.current = { signature, key: randomUUID() };
      const { runId } = await call({
        action: "taskTeam",
        key: attempt.current.key,
        team,
        revision: data.revision,
      });
      if (!runId) throw new Error(t("The server did not return a new run."));
      attempt.current = null;
      setPreview("");
      setMembers(new Map());
      setLeadId("");
      onSent();
      await record(runId, todo.title);
    });
  };
  const load = async () => {
    const { entries } = await call({ action: "catalog" });
    const available = (entries ?? []).filter((e) => !e.projectId || e.projectId === projectId);
    setCatalog(available);
    return available;
  };
  const openRun = (run: string) =>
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
      {canWrite && (
        <details className="min-w-0 border-y py-2">
          <summary className="cursor-pointer py-1 font-medium">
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
              <Button
                variant="outline"
                size="sm-touch"
                onClick={() =>
                  void navigate({ to: "/workflows", search: { env: environmentId } }).then(
                    section.onClose,
                  )
                }
              >
                {t("Open workflows")}
              </Button>
            </div>
          ) : (
            <div className="grid min-w-0 gap-3 py-2">
              <div className="flex flex-wrap gap-2">
                <select
                  className={taskSelect}
                  aria-label={t("Execution mode")}
                  disabled={busy}
                  value={mode}
                  onChange={(e) => setMode(e.target.value === "parallel" ? "parallel" : "sequence")}
                >
                  <option value="parallel">{t("Run in parallel")}</option>
                  <option value="sequence">{t("Hand off in order")}</option>
                </select>
                <select
                  className={taskSelect}
                  aria-label={t("Lead agent")}
                  disabled={busy}
                  value={leadId}
                  onChange={(e) => setLeadId(e.target.value)}
                >
                  <option value="">{t("No lead agent")}</option>
                  {roster.roles.map((r) => (
                    <option
                      key={r.id}
                      value={r.id}
                      disabled={!roster.resolve(r) || members.has(r.id)}
                    >
                      Lead · {r.name}
                    </option>
                  ))}
                </select>
              </div>
              <p className="text-xs text-muted-foreground">
                {t("Select roles in order. A lead adds a planning turn and a final review.")}
              </p>
              {!roster.roles.length && <p>{t("Add a team member in Manage agents first.")}</p>}
              <fieldset className="grid min-w-0 gap-2" disabled={busy}>
                {roster.roles.map((r) => {
                  const resolved = roster.resolve(r);
                  const selected = members.has(r.id);
                  return (
                    <div className="grid min-w-0 gap-1" key={r.id}>
                      <label className="flex min-h-9 items-center gap-2 wrap-anywhere">
                        <input
                          type="checkbox"
                          checked={selected}
                          disabled={
                            !selected && (!resolved || r.id === leadId || members.size >= 8)
                          }
                          onChange={() => change(r.id, selected ? null : "")}
                        />
                        {selected && `${[...members.keys()].indexOf(r.id) + 1}. `}
                        {r.name}
                        <span className="text-xs text-muted-foreground">
                          {resolved?.model ?? t("No models available")}
                        </span>
                      </label>
                      {selected && (
                        <Textarea
                          aria-label={r.name}
                          rows={2}
                          maxLength={4000}
                          placeholder={t("Assignment for this role")}
                          value={members.get(r.id) ?? ""}
                          onChange={(e) => change(r.id, e.target.value)}
                        />
                      )}
                    </div>
                  );
                })}
              </fieldset>
              {preview === signature && (
                <div className="grid min-w-0 gap-2 border-s-2 ps-3 text-sm">
                  <strong>
                    {t("Planned agent turns: {count}", {
                      count: participants.length + (lead ? 2 : 0),
                    })}
                  </strong>
                  <p className="max-h-40 overflow-auto whitespace-pre-wrap wrap-anywhere">
                    {brief}
                  </p>
                  {[...(lead ? [lead] : []), ...participants].map((r) => (
                    <div className="wrap-anywhere" key={r.id}>
                      <p>
                        {r === lead ? "Lead · " : ""}
                        {r.name} · {r.model.instanceId} / {r.model.model} ·{" "}
                        {t(runtimeModeConfig[r.runtimeMode].label)} ·{" "}
                        {r.worktree ? t("New worktree") : t("Current checkout")}
                      </p>
                      <p className="whitespace-pre-wrap text-muted-foreground">
                        {[
                          r.skills === "all" ? t("All skills") : taskSkillPrompt(r.skills),
                          r.role,
                          r.assignment,
                        ]
                          .filter(Boolean)
                          .join("\n")}
                      </p>
                    </div>
                  ))}
                  <p className="text-xs text-muted-foreground">
                    {t(
                      "Runs continue after closing. Retries can cost extra. Shared checkouts may conflict.",
                    )}
                  </p>
                </div>
              )}
              {brief.length > 128000 && (
                <p role="alert">{t("Shorten the request or selected history.")}</p>
              )}
              {hasMessageFiles && (
                <p role="status" className="text-sm text-muted-foreground">
                  {t("For the whole team, save these files on the task first.")}
                </p>
              )}
              {team.attachmentIds?.length ? (
                <p className="text-xs wrap-anywhere text-muted-foreground">
                  {t("Attachments")}: {todo.task?.attachments?.map((file) => file.name).join(", ")}
                </p>
              ) : null}
              <div>
                <Button size="sm-touch" disabled={!ready} onClick={() => void send()}>
                  {preview === signature ? t("Start team") : t("Preview team")}
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-2 border-t pt-3">
                <Button
                  variant="outline"
                  size="sm-touch"
                  disabled={busy}
                  onClick={() =>
                    void perform(async () => {
                      await load();
                    })
                  }
                >
                  {t("Bind workflow")}
                </Button>
                {bound && (
                  <>
                    <Button
                      size="sm-touch"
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
        <p role="alert" className="text-destructive wrap-anywhere">
          {error}
        </p>
      )}
      {unlinked && !busy && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm-touch" onClick={() => openRun(unlinked.id)}>
            {t("Open run")}
          </Button>
          <Button
            size="sm-touch"
            variant="outline"
            onClick={() => void perform(() => record(unlinked.id, unlinked.name))}
          >
            {t("Retry linking only")}
          </Button>
        </div>
      )}
      {launch && (
        <Suspense fallback={null}>
          <Launcher
            environmentId={environmentId}
            entry={launch}
            onClose={() => setLaunch(null)}
            onStarted={(id) => void perform(() => record(id, launch.name))}
          />
        </Suspense>
      )}
      {records.toReversed().map((record) => {
        const detail = details.get(record.id);
        const output = detail?.run.result;
        const text =
          output == null
            ? ""
            : typeof output === "string"
              ? output
              : JSON.stringify(output, null, 2);
        return (
          <article key={record.id} className="grid min-w-0 gap-1 border-b py-2">
            <button
              type="button"
              className="min-h-10 text-start font-medium wrap-anywhere hover:underline"
              onClick={() => openRun(record.id)}
            >
              {record.title} · {detail ? t(statusLabels[detail.run.status]) : t("Open run")} ↗
            </button>
            {detail?.steps
              .filter((s) => s.kind === "agent")
              .map((s) => (
                <details key={s.name}>
                  <summary className="cursor-pointer py-1 text-sm">
                    {s.name} · {t(statusLabels[s.status])}
                  </summary>
                  <p className="max-h-56 overflow-auto whitespace-pre-wrap wrap-anywhere">
                    {s.said ??
                      (typeof s.result === "string"
                        ? s.result
                        : (s.detail ?? JSON.stringify(s.result)))}
                  </p>
                </details>
              ))}
            {text && (
              <>
                <p className="max-h-64 overflow-auto whitespace-pre-wrap wrap-anywhere">{text}</p>
                <div>
                  <SaveTaskResult section={section} task={todo} text={text} />
                </div>
              </>
            )}
          </article>
        );
      })}
    </div>
  );
}
