import { useAtomValue } from "@effect/atom-react";
import { readWorkflowQuestion } from "@t3tools/client-runtime/workflows";
import type { EnvironmentId, WorkflowQuestion, WorkflowRunsSnapshot } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useMemo, useRef } from "react";

import { getClientSettings } from "../../hooks/useSettings";
import { useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { Badge } from "../ui/badge";
import { toastManager } from "../ui/toast";

export interface WorkflowChatBadgeTarget {
  readonly environmentId: EnvironmentId;
  readonly runId?: string | undefined;
}

/**
 * A compact sidebar indicator for workflow work. It reads one live snapshot per enabled
 * environment, never one per thread, and shows what waits on a person first, then active runs.
 */
export function WorkflowChatBadge({
  environmentIds,
  onOpen,
  className,
}: {
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly onOpen?: ((target: WorkflowChatBadgeTarget) => void) | undefined;
  readonly className?: string | undefined;
}) {
  const { t: gt } = useTranslation();
  const environmentKey = JSON.stringify(environmentIds);
  const live = useAtomValue(serverEnvironment.workflowsLiveAcross(environmentKey));
  const openRef = useRef(onOpen);
  useEffect(() => {
    openRef.current = onOpen;
  }, [onOpen]);
  const seenRef = useRef(new Map<string, ReadonlySet<string>>());

  const views = useMemo(
    () =>
      live.map(({ environmentId, result }) => ({
        environmentId,
        snapshot: AsyncResult.getOrElse(result, () => null) as WorkflowRunsSnapshot | null,
      })),
    [live],
  );

  const activeCount = useMemo(
    () =>
      views.reduce((total, { snapshot }) => {
        if (snapshot === null) return total;
        const active = snapshot.runs.filter((run) => run.endedAt === null && !run.archived).length;
        return total + active + (snapshot.unlisted?.runs ?? 0);
      }, 0),
    [views],
  );

  const questionCount = useMemo(
    () =>
      views.reduce((total, { snapshot }) => {
        if (snapshot === null) return total;
        return total + snapshot.questions.length + (snapshot.unlisted?.questions ?? 0);
      }, 0),
    [views],
  );

  useEffect(() => {
    const seen = seenRef.current;
    const present = new Set<string>();
    const fresh: Array<{ environmentId: EnvironmentId; question: WorkflowQuestion }> = [];
    for (const { environmentId, snapshot } of views) {
      if (snapshot === null) continue;
      present.add(environmentId);
      const keys = new Set(
        snapshot.questions.map((question) =>
          JSON.stringify([question.runId, question.name, question.askedAt]),
        ),
      );
      const previous = seen.get(environmentId);
      if (previous !== undefined) {
        for (const question of snapshot.questions) {
          if (!previous.has(JSON.stringify([question.runId, question.name, question.askedAt]))) {
            fresh.push({ environmentId, question });
          }
        }
      }
      seen.set(environmentId, keys);
    }
    for (const environmentId of seen.keys()) {
      if (!present.has(environmentId)) seen.delete(environmentId);
    }
    if (fresh.length === 0) return;
    const settings = getClientSettings();
    if (!settings.inAppNotificationsEnabled) return;
    if (document.visibilityState !== "visible" || !document.hasFocus()) return;
    const first = fresh[0]!;
    const view = readWorkflowQuestion(first.question);
    const title = fresh.length === 1 ? gt("Workflow needs you") : gt("Workflows need you");
    const description =
      fresh.length === 1
        ? view.title
        : gt("{count} workflow questions need answers", { count: fresh.length });
    const toastId = toastManager.add({
      type: "warning",
      title,
      description,
      data: { hideCopyButton: true },
      actionProps: {
        children: gt("Open"),
        onClick: () => {
          toastManager.close(toastId);
          openRef.current?.({
            environmentId: first.environmentId,
            runId: first.question.runId,
          });
        },
      },
    });
  }, [gt, views]);

  if (questionCount === 0 && activeCount === 0) return null;
  const count = questionCount > 0 ? questionCount : activeCount;
  const label =
    questionCount > 0
      ? questionCount === 1
        ? gt("{count} workflow question needs you", { count: questionCount })
        : gt("{count} workflow questions need you", { count: questionCount })
      : activeCount === 1
        ? gt("{count} active workflow run", { count: activeCount })
        : gt("{count} active workflow runs", { count: activeCount });

  return (
    <span
      data-slot="workflow-chat-badge"
      title={label}
      className={cn("inline-flex shrink-0 items-center tabular-nums", className)}
    >
      <Badge size="sm" variant={questionCount > 0 ? "warning" : "info"} aria-hidden="true">
        {count > 99 ? "99+" : count}
      </Badge>
      <span role="status" className="sr-only">
        {label}
      </span>
    </span>
  );
}
