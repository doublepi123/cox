import { useAtomValue } from "@effect/atom-react";
import type { ComponentProps } from "react";
import { type ThreadWorkspace, workspaceRevisionOf } from "../../hooks/useWorkspaceRevision";
import { FilePreviewDialogHost } from "../files/FilePreviewDialog";
import { RightPanelSurfaceContent } from "./RightPanelSurfaceContent";

interface WorkspaceProps {
  readonly workspace: ThreadWorkspace;
  readonly filesHead: string | null;
}

function filesMutationId(id: string | null, head: string | null) {
  return head === null ? id : `${id ?? ""}:${head}`;
}

export function ThreadRightPanelSurfaceContent({
  workspace,
  filesHead,
  ...props
}: WorkspaceProps &
  Omit<
    ComponentProps<typeof RightPanelSurfaceContent>,
    "workspaceMutationId" | "workspaceRevision"
  >) {
  const id = useAtomValue(workspace.mutation);
  return (
    <RightPanelSurfaceContent
      {...props}
      workspaceMutationId={filesMutationId(id, filesHead)}
      workspaceRevision={workspaceRevisionOf(workspace.visit, id).revision}
    />
  );
}

export function ThreadFilePreviewDialogHost({
  workspace,
  filesHead,
  ...props
}: WorkspaceProps & Omit<ComponentProps<typeof FilePreviewDialogHost>, "workspaceMutationId">) {
  const id = useAtomValue(workspace.mutation);
  return <FilePreviewDialogHost {...props} workspaceMutationId={filesMutationId(id, filesHead)} />;
}
