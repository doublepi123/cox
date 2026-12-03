import type { OrchestrationV2FileChangeDetail, OrchestrationV2TurnItem } from "@t3tools/contracts";
import { turnItemHasDetail } from "@t3tools/client-runtime/work-log/item-detail";

import { resolveWorkspaceFilePath } from "@t3tools/shared/path";

const editPath = (path: string, workspaceRoot: string | undefined) =>
  workspaceRoot ? resolveWorkspaceFilePath(path, workspaceRoot) : path;

export function formatFileChangeLine(
  change: OrchestrationV2FileChangeDetail,
  workspaceRoot: string | undefined,
): string {
  const path = editPath(change.path, workspaceRoot);
  const oldPath = change.oldPath ? `${editPath(change.oldPath, workspaceRoot)} → ` : "";
  const fileType =
    change.fileType || change.mimeType
      ? ` (${[change.fileType, change.mimeType].filter(Boolean).join(", ")})`
      : "";
  return `${change.operation} ${oldPath}${path}${fileType}`;
}

export function fileChangeInspectorPaths(
  item: Pick<Extract<OrchestrationV2TurnItem, { type: "file_change" }>, "fileName" | "changes">,
  workspaceRoot: string | undefined,
) {
  const changes = item.changes ?? [];
  const change = changes.length === 1 ? changes[0] : undefined;
  if (!changes.length) return { filePath: editPath(item.fileName, workspaceRoot), lines: [] };
  if (
    change &&
    !change.oldPath &&
    !change.fileType &&
    !change.mimeType &&
    (change.operation === "update" || change.operation === "modify")
  ) {
    return { filePath: editPath(change.path, workspaceRoot), lines: [] };
  }
  return {
    filePath: null,
    lines: changes.map((change) => ({
      key: JSON.stringify([change.operation, change.oldPath, change.path]),
      text: formatFileChangeLine(change, workspaceRoot),
    })),
  };
}

/** The row label already shows a search pattern unless the provider titled the search itself. */
export function fileSearchInspectorShowsPattern(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "file_search" }>,
): boolean {
  const pattern = item.pattern?.trim();
  return Boolean(pattern && item.title && !item.title.includes(pattern));
}

export function inspectorHasDetail(item: OrchestrationV2TurnItem): boolean {
  return item.type === "file_search"
    ? Boolean(item.results?.length) || fileSearchInspectorShowsPattern(item)
    : turnItemHasDetail(item);
}
