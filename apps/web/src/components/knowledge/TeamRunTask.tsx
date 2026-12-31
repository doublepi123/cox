import { Link } from "@tanstack/react-router";
import { TaskTeamInput, ThreadId, type EnvironmentId, type ProjectId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useRef, useState } from "react";
import { useTranslation } from "~/i18n";
import { useThreadWorkspace } from "~/state/entities";
import { Button } from "../ui/button";
import { useWorkflowStudio } from "../workflows/useWorkflowStudio";
import { useProjectKnowledge } from "./useProjectKnowledge";

const decode = Schema.decodeUnknownOption(TaskTeamInput);

type Props = { environmentId: EnvironmentId; threadId: string; runId: string };

export function TeamRunTask(props: Props) {
  const workspace = useThreadWorkspace({
    environmentId: props.environmentId,
    threadId: ThreadId.make(props.threadId),
  });
  return workspace ? (
    <ProjectRunTask key={props.runId} {...props} projectId={workspace.projectId} />
  ) : null;
}

function ProjectRunTask({
  environmentId,
  projectId,
  threadId,
  runId,
}: Props & { projectId: ProjectId }) {
  const { language, t } = useTranslation();
  const { data, canWrite, mutate, saving } = useProjectKnowledge(environmentId, projectId);
  const { call, allowed } = useWorkflowStudio(environmentId);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  const current = data?.entries.find((e) => e.task?.runs?.some((r) => r.id === runId));
  if (current)
    return (
      <Button
        size="sm-touch"
        variant="outline"
        render={
          <Link to="/tasks" search={{ env: environmentId, project: projectId, task: current.id }} />
        }
      >
        {language === "zh" ? "查看任务" : "Open task"}
      </Button>
    );
  if (!allowed || !canWrite || !data) return null;
  const convert = async () => {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setError("");
    const perform = async () => {
      const { inspection } = await call({ action: "inspect", runId });
      const input = Option.getOrUndefined(decode(inspection?.input));
      if (
        !input ||
        input.projectId !== projectId ||
        inspection?.threadId !== threadId ||
        input.attachmentIds?.length
      )
        throw new Error(t("Task unavailable"));
      const profile = [...(data.teams ?? []), ...(data.globalTeams ?? [])].find(
        (item) => item.id === input.team?.id,
      );
      await mutate(
        {
          type: "create",
          fields: {
            kind: "todo",
            title: input.title,
            body: input.brief,
            threadId: ThreadId.make(threadId),
          },
          fromTeamRun: { runId, taskId: input.taskId },
          ...(profile ? { ownerTeamId: profile.id } : {}),
        },
        data.revision,
      );
    };
    await perform()
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : t("Could not update task."));
      })
      .finally(() => {
        lock.current = false;
        setPending(false);
      });
  };
  return (
    <>
      <Button
        variant="outline"
        size="sm-touch"
        disabled={pending || saving}
        onClick={() => void convert()}
      >
        {language === "zh" ? "转为任务" : "Convert to task"}
      </Button>
      {error && (
        <p role="alert" className="text-sm text-destructive-foreground wrap-anywhere">
          {error}
        </p>
      )}
    </>
  );
}
