import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { readWorkflowQuestion } from "@t3tools/client-runtime/workflows";
import {
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type ProjectId,
  type ScopedThreadRef,
  type WorkflowQuestion,
  type WorkflowRun,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { InboxIcon } from "lucide-react";
import { isGuestPage } from "~/guestPage";
import { useTranslation } from "~/i18n";
import { useDestinationThreadShells, useProjects } from "~/state/entities";
import { useConnectedEnvironmentIds } from "~/state/environments";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { usePendingReviews } from "../knowledge/pendingReviews";
import { SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";
import { openAttention, useAttention } from "./attentionEvents";
import { attentionQueue, threadAttentionLabel } from "./attentionQueue";

export type AttentionItem = {
  key: string;
  title: string;
  label: string;
  at: string;
  projectId: ProjectId | null;
} & (
  | { kind: "thread"; ref: ScopedThreadRef }
  | { kind: "review"; id: string; projectId: ProjectId }
  | { kind: "workflow"; runId: string; question?: WorkflowQuestion; run?: WorkflowRun }
);

export function useAttentionRows(environmentId: EnvironmentId | null) {
  const { t } = useTranslation();
  const selected = useAttention((s) => s.filter);
  const online = useConnectedEnvironmentIds().some((id) => id === environmentId);
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const threads = useDestinationThreadShells(Boolean(environmentId && canRead));
  const projects = useProjects().filter((p) => p.environmentId === environmentId && !p.archivedAt);
  const filter = projects.some((p) => p.id === selected) ? selected : "";
  const pending = usePendingReviews(online ? environmentId : null);
  const workflows = useWorkflowEnvironmentIds();
  const live = useAtomValue(
    serverEnvironment.workflowsLiveAcross(
      JSON.stringify(
        environmentId && canRead && workflows.includes(environmentId) ? [environmentId] : [],
      ),
    ),
  );
  const items: AttentionItem[] = [];
  const archived = new Map<string, WorkflowRun>();
  const archivedIds = new Set<string>();
  for (const { result } of live) {
    for (const run of AsyncResult.getOrElse(result, () => null)?.runs ?? []) {
      if (!run.archived) continue;
      archivedIds.add(run.runId);
      archived.set(JSON.stringify(["paused", run.runId, run.updatedAt]), run);
    }
  }
  let incomplete = pending.incomplete;
  if (environmentId && !isGuestPage()) {
    const workflowProjects = new Map<string, ProjectId>();
    for (const thread of threads) {
      if (thread.environmentId !== environmentId || thread.deletedAt || thread.archivedAt) continue;
      if (thread.workflowRun) workflowProjects.set(thread.workflowRun.runId, thread.projectId);
      const reason = threadAttentionLabel(thread);
      if (!reason) continue;
      if (reason === "Failed" && thread.workflowRun && archivedIds.has(thread.workflowRun.runId))
        continue;
      items.push({
        kind: "thread",
        key: JSON.stringify(["thread", thread.id, thread.latestRun?.runId, reason]),
        ref: scopeThreadRef(environmentId, thread.id),
        projectId: thread.projectId,
        title: thread.title,
        label: t(reason),
        at: thread.pendingUserInputAt ?? thread.updatedAt,
      });
    }
    for (const item of pending.rows)
      items.push({
        ...item,
        kind: "review",
        key: JSON.stringify(["review", item.projectId, item.id, item.submittedAt]),
        label: t("Awaiting acceptance"),
        at: item.submittedAt,
      });
    for (const { result } of live) {
      const data = AsyncResult.getOrElse(result, () => null);
      if (!data || data.unlisted?.runs) incomplete = true;
      const asked = new Set<string>();
      for (const q of data?.questions ?? []) {
        asked.add(q.runId);
        const projectId =
          workflowProjects.get(q.runId) ??
          threads.find((th) => th.environmentId === environmentId && th.id === q.thread?.threadId)
            ?.projectId ??
          null;
        items.push({
          kind: "workflow",
          key: JSON.stringify(["workflow", q.runId, q.name, q.askedAt]),
          projectId,
          runId: q.runId,
          question: q,
          title: readWorkflowQuestion(q).title,
          label: t("Workflow"),
          at: q.askedAt,
        });
      }
      for (const run of data?.runs ?? []) {
        if (
          asked.has(run.runId) ||
          run.archived ||
          run.resumesAt ||
          run.retired ||
          !(run.recoverable || (run.status === "paused" && !run.pauseKind && run.pauses > 0))
        )
          continue;
        items.push({
          kind: "workflow",
          key: JSON.stringify(["paused", run.runId, run.updatedAt]),
          run,
          projectId: workflowProjects.get(run.runId) ?? null,
          runId: run.runId,
          title: run.title || run.workflow,
          label: run.status === "paused" ? t("Paused") : t("Failed"),
          at: run.updatedAt,
        });
      }
    }
  }
  return { projects, filter, online, incomplete, archived, rows: attentionQueue(items, filter) };
}

export function TaskAttentionButton({
  environmentId,
  closeDrawer,
}: {
  environmentId: EnvironmentId | null;
  closeDrawer: () => void;
}) {
  const { t } = useTranslation();
  const { rows, online, incomplete } = useAttentionRows(environmentId);
  const returning = useAttention((s) => s.returning);
  if (!environmentId || isGuestPage()) return null;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        type="button"
        onClick={() => {
          openAttention(environmentId);
          closeDrawer();
        }}
      >
        <InboxIcon aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate">
          {returning ? t("Back to inbox") : t("Action inbox")}
        </span>
        <span className="text-xs tabular-nums text-muted-foreground">
          {!online
            ? t("Offline")
            : rows.length || incomplete
              ? `${rows.length || ""}${incomplete ? "…" : ""}`
              : null}
        </span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}
