import {
  TASK_TEAM_WORKFLOW,
  ThreadId,
  type EnvironmentId,
  type KnowledgeEntry,
  type WorkflowStep,
  type WorkflowRunDetail,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Link } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useThreadShell } from "~/state/entities";
import { useTranslation } from "~/i18n";
import type { KnowledgeSectionProps } from "./KnowledgePanel";
import { SaveTaskResult } from "./SaveTaskResult";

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

const decodeResult = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      projectId: Schema.String,
      taskId: Schema.String,
      recipe: Schema.Literals(["quick", "ui", "standard", "complex", "council", "team"]),
      accepted: Schema.NullOr(Schema.Boolean),
      evidence: Schema.String,
      lesson: Schema.String,
    }),
  ),
);

const marker = "COX_TEAM_RESULT:";
const withoutMarker = (text: string) => text.replaceAll(/COX_TEAM_RESULT:[^\n]*/gu, "").trimEnd();

export function taskRunText(
  detail: WorkflowRunDetail | undefined,
  target: { readonly projectId: string; readonly taskId: string },
  zh: boolean,
) {
  const output = detail?.run.result;
  if (output == null) return "";
  if (typeof output !== "string") return JSON.stringify(output, null, 2);
  if (!output.includes(marker)) return output;
  const summary = withoutMarker(output);
  const last = output.trimEnd().split("\n").at(-1);
  if (
    detail?.run.workflow !== TASK_TEAM_WORKFLOW ||
    detail.run.status !== "completed" ||
    !last?.startsWith(marker)
  )
    return summary;
  const result = Option.getOrUndefined(decodeResult(last.slice(marker.length)));
  if (!result || result.projectId !== target.projectId || result.taskId !== target.taskId)
    return summary;
  const status =
    result.accepted === null
      ? zh
        ? "未验证"
        : "Not verified"
      : result.accepted
        ? zh
          ? "已通过"
          : "Passed"
        : zh
          ? "未通过"
          : "Failed";
  return [
    summary,
    `${zh ? "团队验收" : "Team acceptance"}: ${status}`,
    result.evidence && `${zh ? "验证证据" : "Evidence"}: ${withoutMarker(result.evidence)}`,
    result.lesson && `${zh ? "经验" : "Lessons"}: ${withoutMarker(result.lesson)}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

function MemberStep({ step, environmentId }: { step: WorkflowStep; environmentId: EnvironmentId }) {
  const { t, language } = useTranslation();
  const local =
    step.threadId && (!step.environmentId || step.environmentId === environmentId)
      ? scopeThreadRef(environmentId, ThreadId.make(step.threadId))
      : null;
  const thread = useThreadShell(local);
  const label = thread?.title.split(" · ")[0] || step.name;
  const report =
    step.said ??
    (typeof step.result === "string"
      ? step.result
      : (step.detail ?? (step.result == null ? "" : JSON.stringify(step.result))));
  return (
    <details>
      <summary className="min-h-11 cursor-pointer py-3 text-sm wrap-anywhere sm:min-h-7 sm:py-1">
        {label} · {t(statusLabels[step.status])}
      </summary>
      {thread && !thread.deletedAt && (
        <Link
          className="inline-block py-2 text-sm text-muted-foreground underline underline-offset-2"
          to="/$environmentId/$threadId"
          params={{ environmentId, threadId: thread.id }}
        >
          {language === "zh" ? "查看执行会话" : "Open execution thread"}
        </Link>
      )}
      {report && (
        <p className="max-h-56 overflow-auto whitespace-pre-wrap wrap-anywhere select-text">
          {withoutMarker(report)}
        </p>
      )}
    </details>
  );
}

export function TaskTeamRuns({
  section,
  todo,
  details,
  openRun,
}: {
  readonly section: KnowledgeSectionProps;
  readonly todo: KnowledgeEntry;
  readonly details: ReadonlyMap<string, WorkflowRunDetail>;
  readonly openRun: (id: string) => void;
}) {
  const { t, language } = useTranslation();
  const target = { projectId: section.projectId, taskId: todo.id };
  return todo.task?.runs?.toReversed().map((record) => {
    const detail = details.get(record.id);
    const text = taskRunText(detail, target, language === "zh");
    return (
      <article key={record.id} className="grid min-w-0 gap-1 border-b py-2">
        <button
          type="button"
          className="min-h-11 text-start font-medium wrap-anywhere hover:underline"
          onClick={() => openRun(record.id)}
        >
          {record.title} · {detail ? t(statusLabels[detail.run.status]) : t("Open run")} ↗
        </button>
        {detail?.steps
          .filter((s) => s.kind === "agent")
          .map((s) => (
            <MemberStep key={s.name} step={s} environmentId={section.environmentId} />
          ))}
        {text && (
          <>
            <p className="max-h-64 overflow-auto whitespace-pre-wrap wrap-anywhere select-text">
              {text}
            </p>
            <div>
              <SaveTaskResult section={section} task={todo} text={text} />
            </div>
          </>
        )}
      </article>
    );
  });
}
