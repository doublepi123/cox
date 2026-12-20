import { useTranslation } from "../../i18n";
import type {
  EditorId,
  EnvironmentId,
  PreviewAnnotationPayload,
  ProjectId,
  ProjectScript,
  ResolvedKeybindingsConfig,
  ScopedThreadRef,
  ThreadLinkedPullRequest,
  ThreadPullRequestLink,
} from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { lazy, Suspense, useState } from "react";
import SideChatPane from "./SideChatPane";
import { ThreadSubagentsPanel } from "./ThreadSubagentsPanel";
import type { ComposerImageAttachment, DraftId } from "../../composerDraftStore";
import type { ShortcutMatchContext } from "../../keybindings";
import { trackRequiredChunkLoad } from "../../lib/chunkReloadGuard";
import type { SideChatParentPanel } from "../../lib/sideChatPane";
import { type RightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import {
  PersistentThreadTerminalPanel,
  type PersistentThreadTerminalPanelProps,
} from "../PersistentThreadTerminals";
import { getConfiguredPreviewUrls } from "../preview/previewEmptyStateLogic";
import { pullRequestPanelContext } from "../pullRequest/pullRequestDetail.logic";
import { PullRequestDetailGhost } from "../pullRequest/PullRequestGhosts";
import { PullRequestsUnavailableState } from "../pullRequest/PullRequestsUnavailableState";
import { isOfficeDocumentSurface, keptDocumentSurfaceIds } from "./rightPanelKeptDocuments.logic";
import {
  loadPullRequestDetailPanel,
  loadThreadPullRequestsPanel,
} from "./rightPanelSurfacePreload";

const PreviewPanel = lazy(() =>
  import("../preview/PreviewPanel").then((module) => ({ default: module.PreviewPanel })),
);
const DiffPanel = lazy(() => import("../DiffPanel"));
const FilePreviewPanel = lazy(() => import("../files/FilePreviewPanel"));
const PullRequestDetailPanel = lazy(() => trackRequiredChunkLoad(loadPullRequestDetailPanel));
const ThreadPullRequestsPanel = lazy(() => trackRequiredChunkLoad(loadThreadPullRequestsPanel));

type RightPanelTerminalProps = Omit<
  PersistentThreadTerminalPanelProps,
  "visible" | "threadRef" | "surface"
>;

interface RightPanelPullRequestProps {
  readonly capabilityKnown: boolean;
  readonly supported: boolean;
  readonly projectId: ProjectId | null;
  readonly pullRequests: ReadonlyArray<ThreadPullRequestLink>;
  readonly linkedPullRequest: ThreadLinkedPullRequest | null;
  readonly branchPullRequest: ThreadLinkedPullRequest | null | undefined;
  readonly onBack: (() => void) | undefined;
}

interface RightPanelFileProps {
  readonly onAttachFile?: ((readFile: () => Promise<File>) => Promise<void>) | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly projectName: string | null;
  readonly workspaceRoot: string | undefined;
  readonly availableEditors: ReadonlyArray<EditorId>;
  readonly pendingSurfaceIds: ReadonlySet<string>;
  readonly onOpenFile: (relativePath: string, tabMode?: "preview" | "kept") => void;
  readonly onPendingChange: (relativePath: string, pending: boolean) => void;
}

interface RightPanelSurfaceContentProps {
  readonly surface: RightPanelSurface | null;
  readonly surfaces: ReadonlyArray<RightPanelSurface>;
  readonly activeSurfaceId: string | null;
  readonly threadRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly visible: boolean;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly configuredPreviewUrls?: ReadonlyArray<string> | undefined;
  readonly previewScripts: ReadonlyArray<ProjectScript> | undefined;
  readonly workspaceMutationId: string | null;
  readonly workspaceRevision?: string | number | null | undefined;
  readonly getShortcutContext: () => ShortcutMatchContext;
  readonly onAttachCapture?:
    | ((
        download: import("@t3tools/client-runtime/preview/server-browser-stream").PreviewStreamDownload,
      ) => Promise<void>)
    | undefined;
  readonly onSendAnnotation: (
    annotation: PreviewAnnotationPayload,
    image: ComposerImageAttachment | null,
  ) => void;
  readonly onCloseSurface: (surface: RightPanelSurface) => void;
  readonly terminal: RightPanelTerminalProps;
  readonly pullRequest: RightPanelPullRequestProps;
  readonly files: RightPanelFileProps;
  readonly sideChatParentPanel: SideChatParentPanel;
}

type FilePanelSurface = Extract<RightPanelSurface, { kind: "files" | "file" }>;

const isAttachmentSurface = (surface: FilePanelSurface): boolean =>
  surface.kind === "file" && surface.attachment !== undefined;

export function RightPanelSurfaceContent(props: RightPanelSurfaceContentProps) {
  const { surface, files } = props;
  const surfaces = props.surfaces ?? [];
  const scope = scopedThreadKey(props.threadRef);
  const [kept, setKept] = useState<{ scope: string; ids: ReadonlyArray<string> }>({
    scope,
    ids: [],
  });
  const keptIds = keptDocumentSurfaceIds(
    kept.scope === scope ? kept.ids : [],
    surfaces,
    surface?.id ?? null,
  );
  if (kept.scope !== scope || kept.ids !== keptIds) setKept({ scope, ids: keptIds });
  const keptSurfaces = keptIds.flatMap((id) => {
    const open = surfaces.find((candidate) => candidate.id === id);
    return open && isOfficeDocumentSurface(open) ? [open] : [];
  });
  const activeFile = surface?.kind === "files" || surface?.kind === "file" ? surface : null;
  const keptWorkspace = keptSurfaces.filter((candidate) => !isAttachmentSurface(candidate));
  const workspaceSurface =
    files.projectName === null || !files.workspaceRoot
      ? null
      : activeFile && !isAttachmentSurface(activeFile)
        ? activeFile
        : (keptWorkspace[0] ?? null);
  const keptAttachments = keptSurfaces.filter(isAttachmentSurface);
  const attachmentSurfaces =
    activeFile && isAttachmentSurface(activeFile) && !keptIds.includes(activeFile.id)
      ? [...keptAttachments, activeFile]
      : keptAttachments;
  const panels = [...(workspaceSurface ? [workspaceSurface] : []), ...attachmentSurfaces]
    .map((panel) => {
      const attachment = panel.kind === "file" ? panel.attachment : undefined;
      return {
        panel,
        attachment,
        key: `${props.environmentId}:${
          attachment ? `attachment:${attachment.id}` : files.workspaceRoot
        }`,
      };
    })
    .toSorted((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));
  return (
    <>
      <SelectedSurface key="selected" {...props} />
      {panels.map(({ panel, attachment, key }) => {
        const shown = panel.id === surface?.id;
        return (
          <div
            key={key}
            data-right-panel-kept-surface
            inert={!shown}
            className={
              shown
                ? "contents"
                : "pointer-events-none invisible absolute inset-0 flex flex-col overflow-hidden"
            }
          >
            <Suspense fallback={null}>
              <FilePanel
                {...props}
                surface={panel}
                shown={shown}
                keptDocumentPaths={
                  attachment
                    ? undefined
                    : keptWorkspace.map((candidate) => candidate.relativePath).toSorted()
                }
              />
            </Suspense>
          </div>
        );
      })}
    </>
  );
}

function FilePanel(
  props: RightPanelSurfaceContentProps & {
    readonly surface: FilePanelSurface;
    readonly shown: boolean;
    readonly keptDocumentPaths: ReadonlyArray<string> | undefined;
  },
) {
  const { surface, files, threadRef, shown } = props;
  const attachment = surface.kind === "file" ? surface.attachment : undefined;
  const [workspaceMutationId, setWorkspaceMutationId] = useState(props.workspaceMutationId);
  if (shown && workspaceMutationId !== props.workspaceMutationId) {
    setWorkspaceMutationId(props.workspaceMutationId);
  }
  return (
    <FilePreviewPanel
      environmentId={props.environmentId}
      cwd={files.workspaceRoot ?? ""}
      projectName={files.projectName ?? ""}
      threadRef={threadRef}
      composerDraftTarget={props.composerDraftTarget}
      keybindings={props.keybindings}
      availableEditors={files.availableEditors}
      openInShortcutEnabled={props.visible && shown}
      relativePath={surface.kind === "file" ? surface.relativePath : null}
      {...(attachment ? { attachment } : {})}
      keptDocumentPaths={props.keptDocumentPaths}
      revealLine={surface.kind === "file" ? (surface.revealLine ?? null) : null}
      revealRequestId={surface.kind === "file" ? surface.revealRequestId : 0}
      onOpenFile={files.onOpenFile}
      onAttachFile={files.onAttachFile}
      onNavigateFolder={(relativePath, folderTrail, keepSource) =>
        useRightPanelStore
          .getState()
          .navigateFolder(threadRef, surface.id, relativePath, folderTrail, keepSource)
      }
      folderTrail={surface.folderTrail}
      onPendingChange={files.onPendingChange}
      selectedFilePending={surface.kind === "file" && files.pendingSurfaceIds.has(surface.id)}
      workspaceMutationId={shown ? props.workspaceMutationId : workspaceMutationId}
    />
  );
}

function SelectedSurface(props: RightPanelSurfaceContentProps) {
  const { t } = useTranslation();
  const { surface, threadRef, visible, onCloseSurface } = props;
  if (surface === null) return null;
  switch (surface.kind) {
    case "preview":
      return (
        <Suspense fallback={null}>
          <PreviewPanel
            mode="embedded"
            threadRef={threadRef}
            tabId={surface.resourceId}
            configuredUrls={getConfiguredPreviewUrls(props.previewScripts)}
            visible={visible}
            onSendAnnotation={props.onSendAnnotation}
            onAttachCapture={props.onAttachCapture}
          />
        </Suspense>
      );
    case "terminal":
      return (
        <PersistentThreadTerminalPanel
          {...props.terminal}
          visible={visible}
          threadRef={threadRef}
          surface={surface}
        />
      );
    case "diff":
      return (
        <Suspense fallback={null}>
          <DiffPanel
            key={scopedThreadKey(threadRef)}
            mode="embedded"
            composerDraftTarget={props.composerDraftTarget}
            workspaceMutationId={props.workspaceMutationId}
            visible={visible}
          />
        </Suspense>
      );
    case "pull-request": {
      const pullRequest = props.pullRequest;
      if (!pullRequest.capabilityKnown) return <PullRequestDetailGhost />;
      if (!pullRequest.supported) {
        return (
          <PullRequestsUnavailableState
            title={t("Pull requests unavailable")}
            error="Update this environment's Cox server to browse pull requests."
          />
        );
      }
      return (
        <PullRequestDetailPanel
          getShortcutContext={props.getShortcutContext}
          shortcutsEnabled={visible && props.activeSurfaceId === surface.id}
          key={`${scopedThreadKey(threadRef)}:${surface.id}`}
          environmentId={props.environmentId}
          onSelectPullRequest={(reference) => {
            useRightPanelStore.getState().openPullRequest(threadRef, {
              projectId: reference.projectId,
              repository: reference.repository,
              number: reference.number,
              ...(reference.host ? { host: reference.host } : {}),
            });
          }}
          threadRef={threadRef}
          reference={{
            projectId: surface.projectId as ProjectId,
            ...(surface.host ? { host: surface.host } : {}),
            repository: surface.repository,
            number: surface.number,
          }}
          initialTab={surface.detailTab ?? "summary"}
          revealUrl={surface.revealUrl}
          onRevealSettled={(url) => {
            useRightPanelStore.getState().settlePullRequestReveal(threadRef, surface.id, url);
          }}
          onTabChange={(tab) => {
            useRightPanelStore.getState().setPullRequestDetailTab(threadRef, surface.id, tab);
          }}
          context={pullRequestPanelContext(
            {
              projectId: pullRequest.projectId,
              pullRequests: pullRequest.pullRequests,
              linkedPullRequest: pullRequest.linkedPullRequest,
              branchPullRequest: pullRequest.branchPullRequest,
            },
            surface,
          )}
          composerDraftTarget={props.composerDraftTarget}
          onBack={pullRequest.onBack}
        />
      );
    }
    case "pull-requests":
      return (
        <Suspense fallback={null}>
          <ThreadPullRequestsPanel threadRef={threadRef} />
        </Suspense>
      );
    case "subagents":
      return <ThreadSubagentsPanel key={scopedThreadKey(threadRef)} threadRef={threadRef} />;
    case "side-chat":
      return (
        <SideChatPane
          key={surface.id}
          parentRef={threadRef}
          threadId={surface.threadId}
          parentPanel={props.sideChatParentPanel}
          onClose={() => onCloseSurface(surface)}
        />
      );
    case "files":
    case "file":
      return null;
  }
}
