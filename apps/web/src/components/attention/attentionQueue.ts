import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { resolveThreadRequest } from "@t3tools/client-runtime/state/thread-status";
import type { ProjectId } from "@t3tools/contracts";

export function threadAttentionLabel(thread: EnvironmentThreadShell) {
  if (thread.deletedAt || thread.archivedAt) return null;
  const status = resolveThreadRequest(thread);
  switch (status) {
    case "approval":
      return "Awaiting approval";
    case "input":
      return "Question";
    case "request":
      return "Request";
    case "action":
      return "Needs you";
    default:
      return thread.hasActionableProposedPlan ? "Review required" : null;
  }
}

export function attentionQueue<
  T extends { key: string; projectId: string | null; at: string; kind?: string },
>(rows: readonly T[], projectId: ProjectId | string) {
  const seen = new Set<string>();
  return rows
    .filter((row) => {
      if ((projectId && row.projectId !== projectId) || seen.has(row.key)) return false;
      seen.add(row.key);
      return true;
    })
    .sort(
      (a, b) =>
        Number(a.kind === "review") - Number(b.kind === "review") ||
        a.at.localeCompare(b.at) ||
        a.key.localeCompare(b.key),
    );
}

export function nextAttentionKey(
  keys: readonly string[],
  active: string,
  open: ReadonlySet<string>,
) {
  const position = keys.indexOf(active);
  return (
    [...keys.slice(position + 1), ...keys.slice(0, Math.max(0, position))].find((k) =>
      open.has(k),
    ) ?? null
  );
}
