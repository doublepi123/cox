import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { Tooltip, TooltipTrigger, TooltipPopup } from "./ui/tooltip";
import { useTranslation } from "../i18n";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { FileDiffContentsLoader, FileDiffMetadata } from "@pierre/diffs";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { safeErrorLogAttributes } from "@t3tools/client-runtime/errors";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadStructure } from "@t3tools/client-runtime/state/shell";
import {
  CHECKPOINT_DIFF_TRUNCATED_MARKER,
  type DiffLayout,
  type ReviewBranchCommitsResult,
  type ScopedThreadRef,
  type RunId,
} from "@t3tools/contracts";
import {
  ArrowRightIcon,
  CheckIcon,
  ChevronDownIcon,
  Columns2Icon,
  FlaskConicalOffIcon,
  FolderTreeIcon,
  PilcrowIcon,
  Rows3Icon,
  TextWrapIcon,
} from "lucide-react";
import { ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown } from "lucide";
import * as Schema from "effect/Schema";
import {
  memo,
  type MouseEvent as ReactMouseEvent,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { useCodeViewFileReveal } from "./diffs/useCodeViewFileReveal";
import { useCodeViewScrollRestore } from "./diffs/useCodeViewScrollRestore";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { useOpenInPreferredEditor } from "../editorPreferences";
import { useFileContextMenuHandler } from "../fileContextMenu";
import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import {
  joinDiffFilePath,
  openDiffFilePrimaryAction,
  resolveDiffPathForWorkspace,
} from "../diffFileActions";
import { toolCallDiff } from "../lib/toolCallDiff";
import { useCheckpointDiff, useTurnItemDetail } from "~/state/queries";
import {
  branchChangesStatusRevision,
  revisionedQuery,
  workingTreeStatusRevision,
} from "~/state/revisionedQuery";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import {
  type DiffPanelSelection,
  resolveToolCallDiffTarget,
  selectThreadBranchBaseRef,
  selectThreadDiffPanelSelection,
  useDiffPanelSessionStore,
  useDiffPanelStore,
} from "../diffPanelStore";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { DIFF_PANEL_MOBILE_MEDIA_QUERY } from "../rightPanelLayout";
import { isTestChangedFile } from "@t3tools/shared/changedFileKind";
import { sanitizeNewRefName } from "@t3tools/shared/git";
import { workspaceRelativeFilePath } from "@t3tools/shared/path";
import { isWorkspaceImagePreviewPath } from "@t3tools/shared/mediaPreview";
import { ChatMarkdownAssetImage } from "./chat/ChatMarkdownMedia";
import { workspaceAssetResource } from "./files/filePreviewMode";
import { useHideTestFiles } from "./diffs/useHideTestFiles";
import { useRenderedAppearance } from "../hooks/useTheme";
import { useStableCallback } from "../hooks/useStableCallback";
import { observeIntersection } from "~/lib/observeIntersection";
import {
  buildFileDiffEntries,
  getDiffLineStat,
  getRenderablePatch,
  getRenderablePatchSections,
  useDiffThemeName,
  resolveFileDiffPath,
} from "../lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "../lib/syntaxHighlighting";
import {
  areAllDiffFilesCollapsed,
  toggleAllDiffFiles,
  withNewFilesFolded,
} from "../lib/diffCollapse";
import { LIVE_REFRESH_MIN_INTERVAL_MS, useLiveRefresh } from "../hooks/useLiveRefresh";
import {
  useProject,
  useThreadCheckpointSummaries,
  useThreadWorkspace,
  useQuietThreadVisibleTurnItems,
  useQuietThreadProjection,
} from "../state/entities";
import { useClientSettings, updateClientSettings } from "../hooks/useSettings";
import { formatRelativeTimeLabel, formatShortTimestamp } from "../timestampFormat";
import { DiffFilePathCopyButton } from "./DiffFilePathCopyButton";
import { DiffPanelLoadingState, DiffPanelShell, type DiffPanelMode } from "./DiffPanelShell";
import { useDiffWorkerPool, useDiffWorkerPoolReady } from "./DiffWorkerPoolProvider";
import { DiffStatLabel } from "./chat/DiffStatLabel";
import { AnnotatableCodeView, type AnnotatableCodeViewHandle } from "./diffs/AnnotatableCodeView";
import { DiffFileTree } from "./diffs/DiffFileTree";
import { FileExplorerPane } from "./files/FileExplorerPane";
import { diffFileTreeEntries } from "./diffs/diffFileTree.logic";
import { Button, InlineButton } from "./ui/button";
import { MorphIcon } from "~/components/MorphIcon";
import { ToggleGroup, Toggle } from "./ui/toggle-group";
import { Switch } from "./ui/switch";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxSearchInput,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxStatus,
  ComboboxTrigger,
} from "./ui/combobox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "./ui/menu";

import { useEnvironmentQuery, useEnvironmentQueryRefresh } from "../state/query";
import { useAtomCommand } from "../state/use-atom-command";
import { serverEnvironment } from "../state/server";
import { reviewEnvironment } from "../state/review";
import { filesystemEnvironment } from "../state/filesystem";
import { vcsEnvironment } from "../state/vcs";
import { buildBaseRefChoices, filterBaseRefChoices } from "../lib/baseRefChoices";
import { createGitDiffFileContentsLoader } from "../lib/diffFileContents";

import { useReviewFilePatches } from "./diffs/useReviewFilePatches";
import { DiffFileLoadingBoundary } from "./diffs/DiffFileLoadingBoundary";
import { DiffFileStatus } from "./diffs/DiffFileStatus";
import { useThreadRouteRef } from "../hooks/useThreadRouteTarget";
import { projectCommitUrl } from "@t3tools/client-runtime/change-request-links";
import {
  isRelativePathInsideFolder,
  repositorySectionForPath,
  threadChangedRepositories,
  threadGitRepositories,
  turnDiffSections,
  type TurnDiffSection,
} from "@t3tools/client-runtime/state/thread-repositories";
import { useOpenLink } from "../browser/useOpenLink";
import { getDiffHeaderClickAction } from "./diffs/diffHeaderClick";

type DiffThemeType = "light" | "dark";
const AUTOMATIC_BASE_REF = "__automatic_base_ref__";
const ALL_REPOSITORIES = "__all_repositories__";
const THREAD_FOLDER = "__thread_folder__";
const NO_GIT_REPOSITORIES: ReturnType<typeof threadChangedRepositories> = Object.freeze([]);
const NO_TURN_DIFF_SECTIONS: ReadonlyArray<TurnDiffSection> = [];
const DIFF_FILE_TREE_STORAGE_KEY = "t3code.diffFileTreeOpen";

const EMPTY_COLLAPSED_DIFF_FILE_KEYS: ReadonlySet<string> = new Set();

// The diff view calls its header slots again for every file whenever the panel renders;
// memo keeps a file's header from rendering again while its own props are unchanged.
const DiffFileCollapseToggle = memo(function DiffFileCollapseToggle({
  filePath,
  fileKey,
  collapsed,
  mobile,
  needsLoad,
  onToggle,
  onLoadFile,
}: {
  filePath: string;
  fileKey: string;
  collapsed: boolean;
  mobile: boolean;
  needsLoad: boolean;
  onToggle: (fileKey: string) => void;
  onLoadFile: (filePath: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <Tooltip>
      <span className="inline-flex min-w-0 -ms-0.5">
        <TooltipTrigger
          render={
            <Button
              size={mobile ? "icon-xl" : "icon-micro"}
              variant="ghost"
              aria-label={
                collapsed
                  ? t("Expand {name}", { name: filePath })
                  : t("Collapse {name}", { name: filePath })
              }
              aria-expanded={!collapsed}
              data-diff-file-key={fileKey}
              ref={(node) => {
                if (!node || !needsLoad) return;
                return observeIntersection(
                  node,
                  (entry) => {
                    if (entry.isIntersecting) onLoadFile(filePath);
                  },
                  { rootMargin: "600px" },
                );
              }}
              onClick={(event) => {
                event.stopPropagation();
                onToggle(fileKey);
              }}
            />
          }
        >
          <MorphIcon
            className="size-4 text-muted-foreground/80"
            icon={collapsed ? ChevronRight : ChevronDown}
          />
        </TooltipTrigger>
      </span>
      <TooltipPopup side="top">{collapsed ? t("Expand diff") : t("Collapse diff")}</TooltipPopup>
    </Tooltip>
  );
});

const DiffFileHeaderSuffix = memo(function DiffFileHeaderSuffix({
  filePath,
  hasStat,
  error,
  truncated,
  onRetry,
}: {
  filePath: string;
  hasStat: boolean;
  error: boolean;
  truncated: boolean;
  onRetry: (path: string) => void;
}) {
  return (
    <>
      <span data-diff-copy-path className="inline-flex">
        <DiffFilePathCopyButton filePath={filePath} />
      </span>
      {hasStat && (error || truncated) ? (
        <DiffFileStatus error={error} retry={() => onRetry(filePath)} />
      ) : null}
    </>
  );
});

function useRetainedScopedValue<T>(
  scopeKey: string | null,
  value: T | null,
  retain: boolean,
): T | null {
  const [retained, setRetained] = useState<{ readonly scopeKey: string; readonly value: T } | null>(
    null,
  );
  if (
    scopeKey !== null &&
    value !== null &&
    (retained?.scopeKey !== scopeKey || retained.value !== value)
  ) {
    setRetained({ scopeKey, value });
  } else if (
    retained !== null &&
    (scopeKey === null || (value === null && retained.scopeKey !== scopeKey))
  ) {
    setRetained(null);
  }
  if (value !== null) return value;
  return retain && scopeKey !== null && retained?.scopeKey === scopeKey ? retained.value : null;
}

interface DiffPanelProps {
  mode?: DiffPanelMode;
  composerDraftTarget: ScopedThreadRef | DraftId;
  workspaceMutationId: string | null;
  visible: boolean;
}

export default function DiffPanel({
  mode = "inline",
  composerDraftTarget,
  workspaceMutationId,
  visible,
}: DiffPanelProps) {
  const { t, language } = useTranslation();
  const resolvedTheme = useRenderedAppearance();
  const diffThemeName = useDiffThemeName(resolvedTheme);
  const settings = useClientSettings((settings) => ({
    diffFilesCollapsed: settings.diffFilesCollapsed,
    diffIgnoreWhitespace: settings.diffIgnoreWhitespace,
    diffLayout: settings.diffLayout,
    timestampFormat: settings.timestampFormat,
    wordWrap: settings.wordWrap,
  }));
  const diffLayout = settings.diffLayout;
  const mobileDiff = useMediaQuery(DIFF_PANEL_MOBILE_MEDIA_QUERY);
  const [mobileDiffLayout, setMobileDiffLayout] = useState<DiffLayout | null>(null);
  const resolvedDiffLayout = mobileDiff ? (mobileDiffLayout ?? "stacked") : diffLayout;
  const [mobileFilePath, setMobileFilePath] = useState<string | null>(null);
  const [wordWrap, setWordWrap] = useState(settings.wordWrap);
  const [diffIgnoreWhitespace, setDiffIgnoreWhitespace] = useState(settings.diffIgnoreWhitespace);
  const [fileTreeOpen, setFileTreeOpen] = useLocalStorage(
    DIFF_FILE_TREE_STORAGE_KEY,
    false,
    Schema.Boolean,
  );
  const [hideTestFiles, setHideTestFiles] = useHideTestFiles();
  const [baseRefQuery, setBaseRefQuery] = useState("");
  const baseRefSearch = sanitizeNewRefName(baseRefQuery);
  const [baseRefPickerOpen, setBaseRefPickerOpen] = useState(false);
  // The open commit menu keeps the list it opened with, so rows do not move under the pointer.
  const [openCommitMenu, setOpenCommitMenu] = useState<ReviewBranchCommitsResult | null>(null);
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false);

  const routeThreadRef = useThreadRouteRef();
  const activeThreadId = routeThreadRef?.threadId ?? null;
  const serverThreadWorkspace = useThreadWorkspace(routeThreadRef);
  // A new thread has no server thread yet; its draft names the checkout to diff.
  const draftThread = useComposerDraftStore((store) =>
    routeThreadRef === null && typeof composerDraftTarget === "string"
      ? store.getDraftSession(composerDraftTarget)
      : null,
  );
  const activeThread =
    routeThreadRef !== null && serverThreadWorkspace !== null
      ? {
          environmentId: routeThreadRef.environmentId,
          projectId: serverThreadWorkspace.projectId,
          worktreePath: serverThreadWorkspace.worktreePath,
        }
      : draftThread;
  const panelThreadRef =
    routeThreadRef ??
    (draftThread ? scopeThreadRef(draftThread.environmentId, draftThread.threadId) : null);
  const fileAccess = useFilesystemReadAccess(activeThread?.environmentId ?? null);
  const { canReadFiles } = fileAccess;
  const activeProjectId = activeThread?.projectId ?? null;
  const activeProject = useProject(
    activeThread && activeProjectId
      ? {
          environmentId: activeThread.environmentId,
          projectId: activeProjectId,
        }
      : null,
  );
  const activeCwd = activeThread?.worktreePath ?? activeProject?.workspaceRoot;
  const availableEditors = useAtomValue(
    serverEnvironment.configValueAtom(activeThread?.environmentId ?? null),
    (config) => config?.availableEditors,
  );
  const onFileContextMenu = useFileContextMenuHandler(activeThread?.environmentId ?? null);
  const openInPreferredEditor = useOpenInPreferredEditor(
    activeThread?.environmentId ?? null,
    availableEditors ?? [],
  );
  const getDiffFileContents = useAtomCommand(reviewEnvironment.diffFileContents);
  const atomRegistry = useContext(RegistryContext);
  const gitStatusScopeKey =
    activeThread !== null && activeThread !== undefined && activeCwd != null
      ? JSON.stringify([activeThread.environmentId, activeCwd])
      : null;
  const gitStatusQuery = useEnvironmentQuery(
    visible && activeThread !== null && activeThread !== undefined && activeCwd != null
      ? vcsEnvironment.status({
          environmentId: activeThread.environmentId,
          input: { cwd: activeCwd },
        })
      : null,
  );
  const gitStatusData = useRetainedScopedValue(gitStatusScopeKey, gitStatusQuery.data, !visible);
  const activeRepositoryRoot =
    gitStatusData?.workingTree.rootPath ??
    (activeThread?.worktreePath ? undefined : activeProject?.repositoryIdentity?.rootPath);
  const storedDiffSelection = useDiffPanelStore((state) =>
    selectThreadDiffPanelSelection(state, panelThreadRef),
  );
  const threadFolderIsRepo = gitStatusData?.isRepo ?? true;
  // The checkout the Git scopes read: the thread's folder, or a repository the thread changed.
  // A plain folder has no history of its own, so it starts on the latest one changed.
  const repositoryStructure = useQuietThreadProjection(
    visible || storedDiffSelection.kind === "tool-call" ? routeThreadRef : null,
  );
  const tracksFolders = (activeProject?.trackedFolders?.length ?? 0) > 0;
  const threadWorktreePath = activeThread?.worktreePath ?? null;
  // Unchanged repositories are listed too: work done outside a turn only shows in these scopes.
  const taskFolderScopeKey =
    tracksFolders && activeThread != null && threadWorktreePath !== null
      ? JSON.stringify([activeThread.environmentId, threadWorktreePath])
      : null;
  const taskFolderQuery = useEnvironmentQuery(
    visible && tracksFolders && activeThread != null && threadWorktreePath !== null
      ? filesystemEnvironment.taskFolder({
          environmentId: activeThread.environmentId,
          input: { worktreePath: threadWorktreePath },
        })
      : null,
  );
  const taskFolderData = useRetainedScopedValue(taskFolderScopeKey, taskFolderQuery.data, !visible);
  const projectFoldersScopeKey =
    tracksFolders && activeThread != null && threadWorktreePath === null
      ? JSON.stringify([activeThread.environmentId, activeThread.projectId])
      : null;
  const projectFoldersQuery = useEnvironmentQuery(
    visible && tracksFolders && activeThread != null && threadWorktreePath === null
      ? filesystemEnvironment.listFolders({
          environmentId: activeThread.environmentId,
          input: { projectId: activeThread.projectId },
        })
      : null,
  );
  const projectFoldersData = useRetainedScopedValue(
    projectFoldersScopeKey,
    projectFoldersQuery.data,
    !visible,
  );
  const retainedRepositoryStructure = useRetainedScopedValue(
    routeThreadRef ? JSON.stringify([routeThreadRef.environmentId, routeThreadRef.threadId]) : null,
    repositoryStructure,
    !visible,
  );
  const gitRepositories = threadGitRepositories({
    changed:
      retainedRepositoryStructure === null
        ? NO_GIT_REPOSITORIES
        : threadChangedRepositories(retainedRepositoryStructure.projection),
    taskFolder: taskFolderData?.taskFolder ?? null,
    folders: projectFoldersData?.folders ?? null,
    threadCwd: activeCwd ?? null,
  });
  const gitRepositoryPath = useDiffPanelStore((state) =>
    panelThreadRef
      ? state.gitRepositoryPathByThreadKey[scopedThreadKey(panelThreadRef)]
      : undefined,
  );
  const savedGitRepository = gitRepositories.find(
    (repository) => repository.repositoryPath === gitRepositoryPath,
  );
  const gitRepositoryResolving =
    gitRepositoryPath !== undefined &&
    savedGitRepository === undefined &&
    (!visible || taskFolderQuery.isPending || projectFoldersQuery.isPending);
  const gitRepository =
    savedGitRepository ?? (threadFolderIsRepo ? null : (gitRepositories[0] ?? null));
  const gitCwd = gitRepositoryResolving ? null : (gitRepository?.cwd ?? activeCwd);
  const isGitRepo = threadFolderIsRepo || gitRepository !== null;
  const turnDiffSummaries = useThreadCheckpointSummaries(routeThreadRef);
  const orderedTurnDiffSummaries = turnDiffSummaries.toSorted((left, right) => {
    if (left.checkpointTurnCount !== right.checkpointTurnCount) {
      return right.checkpointTurnCount - left.checkpointTurnCount;
    }
    return right.completedAt.localeCompare(left.completedAt);
  });
  const latestTurn = orderedTurnDiffSummaries[0];
  const hasRepositoryChanges = turnDiffSummaries.some(
    (summary) => summary.repositories !== undefined,
  );
  // A plain folder holding tracked repositories has no branch or working tree of its own; every
  // way into the panel lands on its latest turn.
  const turnDiffsOnly = !isGitRepo && hasRepositoryChanges;
  const rememberedBaseRef = useDiffPanelStore((state) =>
    selectThreadBranchBaseRef(state, panelThreadRef),
  );
  const diffSelection: DiffPanelSelection =
    latestTurn !== undefined &&
    (storedDiffSelection.kind === "latest-turn" ||
      (turnDiffsOnly &&
        storedDiffSelection.kind !== "turn" &&
        storedDiffSelection.kind !== "tool-call"))
      ? { kind: "turn", turnId: latestTurn.runId, filePath: null, revealRequestId: 0 }
      : storedDiffSelection.kind === "latest-turn"
        ? { kind: "branch", baseRef: rememberedBaseRef }
        : storedDiffSelection;
  const toolCallSelection = diffSelection.kind === "tool-call" ? diffSelection : null;
  // Turn and git diffs name files from the repository root; a tool call's diff names them as
  // its provider recorded them, absolute or relative to the workspace.
  const diffPathRepositoryRoot = toolCallSelection ? undefined : activeRepositoryRoot;
  const isGitSelection =
    diffSelection.kind === "branch" ||
    diffSelection.kind === "unstaged" ||
    diffSelection.kind === "commit";
  const toolCallItems = useQuietThreadVisibleTurnItems(toolCallSelection ? routeThreadRef : null);
  const toolCallTarget =
    toolCallSelection && routeThreadRef
      ? {
          ...resolveToolCallDiffTarget(toolCallSelection, toolCallItems),
          environmentId: routeThreadRef.environmentId,
        }
      : null;
  const toolCallScopeKey = toolCallTarget
    ? JSON.stringify([
        toolCallTarget.environmentId,
        toolCallTarget.threadId,
        toolCallTarget.itemId,
        toolCallTarget.revision,
      ])
    : null;
  const toolCallDetail = useTurnItemDetail(visible ? toolCallTarget : null);
  const toolCallItem = useRetainedScopedValue(
    toolCallScopeKey,
    toolCallDetail.data?.item ?? null,
    toolCallDetail.error === null,
  );

  const threadLoaded = repositoryStructure !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- rewrites the persisted diff store selection when the selected turn disappears
  useEffect(() => {
    if (!routeThreadRef || !threadLoaded || storedDiffSelection.kind !== "turn") return;
    useDiffPanelStore.getState().reconcileTurnSelection(
      routeThreadRef,
      orderedTurnDiffSummaries.map((summary) => summary.runId),
    );
  }, [storedDiffSelection, orderedTurnDiffSummaries, routeThreadRef, threadLoaded]);

  // A side chat's or subagent's tool call lives on its own thread, whose runs the parent lacks.
  const toolCallThread = useQuietThreadProjection(
    toolCallSelection && routeThreadRef && toolCallSelection.threadId !== routeThreadRef.threadId
      ? scopeThreadRef(routeThreadRef.environmentId, toolCallSelection.threadId)
      : null,
  );
  const runRolledBack = (
    thread: EnvironmentThreadStructure | null,
    runId: RunId | null | undefined,
  ) =>
    thread?.projection.runs.some((run) => run.id === runId && run.status === "rolled_back") ??
    false;
  const toolCallRolledBack =
    toolCallSelection !== null &&
    (runRolledBack(toolCallThread ?? repositoryStructure, toolCallItem?.runId) ||
      (repositoryStructure?.projection.subagents.some(
        (subagent) =>
          subagent.childThreadId === toolCallSelection.threadId &&
          runRolledBack(repositoryStructure, subagent.runId),
      ) ??
        false));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- rewrites the persisted diff store selection when a rewind discards the selected tool call
  useEffect(() => {
    if (!routeThreadRef || !toolCallRolledBack) return;
    useDiffPanelStore.getState().selectGitScope(routeThreadRef, "branch");
  }, [toolCallRolledBack, routeThreadRef]);

  const selectedRunId = diffSelection.kind === "turn" ? diffSelection.turnId : null;
  const selectedGitScope =
    diffSelection.kind === "unstaged" || diffSelection.kind === "commit"
      ? diffSelection.kind
      : "branch";
  const selectedCommitSha = diffSelection.kind === "commit" ? diffSelection.sha : null;
  const selectedBaseRef =
    diffSelection.kind === "branch" || diffSelection.kind === "commit"
      ? diffSelection.baseRef
      : null;
  // @pierre/diffs trims trailing whitespace from parsed file names; leading whitespace survives.
  const selectedFilePath =
    diffSelection.kind === "turn" ? diffSelection.filePath?.trimEnd() || null : null;
  const selectedFileRevealRequestId =
    diffSelection.kind === "turn" ? diffSelection.revealRequestId : 0;
  const selectedTurn =
    selectedRunId === null
      ? undefined
      : (orderedTurnDiffSummaries.find((summary) => summary.runId === selectedRunId) ??
        orderedTurnDiffSummaries[0]);
  const selectedCheckpointTurnCount = selectedTurn?.checkpointTurnCount;
  const reviewSectionId = toolCallSelection
    ? `tool-call:${toolCallSelection.threadId}:${toolCallSelection.itemId}`
    : selectedTurn
      ? `turn:${selectedTurn.runId}`
      : selectedCommitSha !== null
        ? `commit:${selectedCommitSha}`
        : selectedGitScope;
  const collapseScopeKey = panelThreadRef
    ? `${panelThreadRef.environmentId}:${panelThreadRef.threadId}:${reviewSectionId}`
    : null;
  const codeViewMountKey = collapseScopeKey ?? reviewSectionId;
  const selectedCheckpointRange =
    typeof selectedCheckpointTurnCount === "number"
      ? {
          fromTurnCount: Math.max(0, selectedCheckpointTurnCount - 1),
          toTurnCount: selectedCheckpointTurnCount,
        }
      : null;
  const checkpointDiffScopeKey =
    (isGitRepo || hasRepositoryChanges) &&
    selectedTurn !== undefined &&
    activeThread &&
    selectedCheckpointRange
      ? JSON.stringify([
          activeThread.environmentId,
          activeThreadId,
          selectedTurn.runId,
          selectedCheckpointRange.fromTurnCount,
          selectedCheckpointRange.toTurnCount,
          diffIgnoreWhitespace,
        ])
      : null;
  const activeCheckpointDiff = useCheckpointDiff(
    {
      environmentId: activeThread?.environmentId ?? null,
      threadId: activeThreadId,
      fromTurnCount: selectedCheckpointRange?.fromTurnCount ?? null,
      toTurnCount: selectedCheckpointRange?.toTurnCount ?? null,
      ignoreWhitespace: diffIgnoreWhitespace,
      cacheScope: selectedTurn ? `turn:${selectedTurn.runId}` : null,
    },
    { enabled: visible && (isGitRepo || hasRepositoryChanges) && selectedTurn !== undefined },
  );
  const checkpointDiffData = useRetainedScopedValue(
    checkpointDiffScopeKey,
    activeCheckpointDiff.data,
    activeCheckpointDiff.error === null,
  );
  const branchDiffPreviewScopeKey =
    canReadFiles && isGitSelection && activeThread && gitCwd
      ? JSON.stringify([
          activeThread.environmentId,
          panelThreadRef?.threadId ?? null,
          gitCwd,
          selectedBaseRef,
          selectedCommitSha,
          selectedGitScope,
          diffIgnoreWhitespace,
        ])
      : null;
  const branchDiffPreviewInput =
    visible && canReadFiles && isGitSelection && activeThread && gitCwd
      ? {
          cwd: gitCwd,
          ...(selectedBaseRef ? { baseRef: selectedBaseRef } : {}),
          ...(selectedCommitSha !== null ? { commitSha: selectedCommitSha } : {}),
          ignoreWhitespace: diffIgnoreWhitespace,
          metadataOnly: true,
          ...(selectedCommitSha === null
            ? {
                sourceKind:
                  selectedGitScope === "unstaged"
                    ? ("working-tree" as const)
                    : ("branch-range" as const),
              }
            : {}),
        }
      : undefined;
  const canRefreshGitDiff = isGitRepo && isGitSelection && activeThread != null && gitCwd != null;
  const readsStatus = branchDiffPreviewInput !== undefined && selectedCommitSha === null;
  const selectedRepositoryStatus = useEnvironmentQuery(
    readsStatus && activeThread && gitCwd && gitCwd !== activeCwd
      ? vcsEnvironment.status({ environmentId: activeThread.environmentId, input: { cwd: gitCwd } })
      : null,
  );
  const previewStatus = readsStatus
    ? (gitCwd === activeCwd ? gitStatusQuery : selectedRepositoryStatus).data
    : undefined;
  const statusRevision =
    selectedGitScope === "unstaged"
      ? workingTreeStatusRevision(previewStatus)
      : branchChangesStatusRevision(previewStatus);
  // Read under the workspace mutation id, so each mutation refetches the diff; the panel stays
  // mounted while hidden, so a mutation made then is already reflected when it shows.
  const branchDiffPreviewAtom =
    branchDiffPreviewInput && activeThread
      ? revisionedQuery(
          reviewEnvironment.diffPreview({
            environmentId: activeThread.environmentId,
            input: branchDiffPreviewInput,
          }),
          canRefreshGitDiff ? workspaceMutationId : undefined,
          statusRevision === undefined ? {} : { detail: statusRevision },
        )
      : null;
  const branchDiffPreview = useEnvironmentQuery(branchDiffPreviewAtom);
  const preview = useRetainedScopedValue(
    branchDiffPreviewScopeKey,
    branchDiffPreview.data,
    branchDiffPreview.error === null,
  );
  const previewDataUpdatedAt =
    useRetainedScopedValue(
      branchDiffPreviewScopeKey,
      branchDiffPreview.data !== null ? branchDiffPreview.dataUpdatedAt : null,
      branchDiffPreview.error === null,
    ) ?? 0;
  const workerPoolReady = useDiffWorkerPoolReady(useDiffWorkerPool());
  const diffReadIsPending = useEnvironmentQueryRefresh(branchDiffPreviewAtom).isPending;
  const branchCommitsQuery = useEnvironmentQuery(
    visible && scopeMenuOpen && isGitRepo && canReadFiles && activeThread && gitCwd
      ? reviewEnvironment.branchCommits({
          environmentId: activeThread.environmentId,
          input: {
            cwd: gitCwd,
            ...(rememberedBaseRef ? { baseRef: rememberedBaseRef } : {}),
          },
        })
      : null,
  );
  const branchCommits = openCommitMenu ?? branchCommitsQuery.data;
  const activeThreadRefreshKey = panelThreadRef
    ? `${panelThreadRef.environmentId}:${panelThreadRef.threadId}`
    : null;

  const selectedGitSource = preview?.sources.find(
    (source) =>
      source.kind ===
      (selectedGitScope === "unstaged"
        ? "working-tree"
        : selectedGitScope === "commit"
          ? "commit"
          : "branch-range"),
  );
  const comparisonHeadRef =
    selectedGitSource?.headRef ??
    (gitRepository === null ? gitStatusData?.refName : null) ??
    "HEAD";
  const comparisonBaseRef = selectedGitSource?.baseRef ?? selectedBaseRef ?? t("Automatic");
  const selectedCommitSubject =
    selectedCommitSha !== null && selectedGitSource?.headRef === selectedCommitSha
      ? selectedGitSource.commitSubject
      : undefined;
  const selectedGitScopeLabel =
    selectedCommitSha !== null
      ? (selectedCommitSubject ?? t("Commit {sha}", { sha: selectedCommitSha.slice(0, 7) }))
      : selectedGitScope === "unstaged"
        ? t("Uncommitted")
        : t("Changes");
  const selectedScopeLabel = toolCallSelection
    ? t("Tool call")
    : selectedRunId === null
      ? selectedCommitSha !== null
        ? (selectedCommitSubject ?? t("Commit"))
        : selectedGitScopeLabel
      : selectedTurn?.runId === latestTurn?.runId
        ? t("Latest turn")
        : t("Turn {count}", { count: selectedCheckpointTurnCount ?? "?" });
  const reviewSectionTitle = toolCallSelection
    ? t("Tool call")
    : selectedTurn
      ? t("Turn {count}", { count: selectedCheckpointTurnCount ?? "?" })
      : selectedGitScopeLabel;
  const headerCommitSha = selectedRunId === null ? selectedCommitSha : null;
  // The project's remote is the thread folder's; another repository's commits are not on it.
  const commitLinkIdentity =
    gitRepository === null && !gitRepositoryResolving ? activeProject?.repositoryIdentity : null;
  const selectedCommitUrl =
    headerCommitSha !== null ? projectCommitUrl(commitLinkIdentity, headerCommitSha) : null;
  const openLink = useOpenLink(routeThreadRef);
  // A SHA link goes to the code host; it must not route back into this pane's commit selection.
  const openCommitUrl = (event: ReactMouseEvent<HTMLElement>, url: string) => {
    event.stopPropagation();
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button === 1)
      return;
    event.preventDefault();
    void openLink(url, { event });
  };
  const refreshPreviewQuery = branchDiffPreview.refresh;
  const refreshDiffFromUserAction = () => {
    if (activeThread && branchDiffPreviewInput) {
      reviewEnvironment.markDiffPreviewUserRefresh(atomRegistry, {
        environmentId: activeThread.environmentId,
        input: branchDiffPreviewInput,
      });
    }
    refreshPreviewQuery();
  };

  const threadFolderName = activeProject?.title ?? t("Project folder");
  const gitDiff = selectedGitSource?.diff;

  const toolCallPreview =
    toolCallSelection && toolCallItem?.type === "file_change"
      ? toolCallDiff(toolCallItem, activeCwd)
      : null;
  const turnSections =
    selectedTurn && checkpointDiffData
      ? turnDiffSections(checkpointDiffData, threadFolderName)
      : NO_TURN_DIFF_SECTIONS;
  // Sections only matter when a repository changed; otherwise the turn has its one patch.
  const repositorySections = turnSections.some((section) => section.repositoryPath !== null)
    ? turnSections
    : NO_TURN_DIFF_SECTIONS;
  const repositoryFilter =
    diffSelection.kind === "turn" ? (diffSelection.repository ?? null) : null;
  const selectedSection =
    repositorySections.find((section) => section.key === repositoryFilter) ?? null;
  const shownSections = selectedSection ? [selectedSection] : repositorySections;
  const selectedPatch = toolCallSelection
    ? toolCallPreview?.patch
    : selectedTurn
      ? shownSections.length > 0
        ? shownSections.map((section) => section.diff).join("\n")
        : checkpointDiffData?.diff
      : gitDiff;
  const isSelectedPatchTruncated =
    toolCallPreview?.truncated === true ||
    (isGitSelection && selectedGitSource?.truncated === true) ||
    (!toolCallSelection &&
      Boolean(selectedTurn) &&
      selectedPatch?.endsWith(CHECKPOINT_DIFF_TRUNCATED_MARKER) === true);
  const selectedPatchQuery = toolCallSelection
    ? toolCallDetail
    : selectedTurn
      ? activeCheckpointDiff
      : branchDiffPreview;
  const selectedPatchData = toolCallSelection
    ? toolCallItem
    : selectedTurn
      ? checkpointDiffData
      : preview;
  const isLoadingSelectedPatch =
    selectedPatchQuery.isPending &&
    (selectedPatchData === null ||
      (isGitSelection && preview?.incomplete === true && selectedGitSource?.files?.length === 0));
  const selectedPatchError = toolCallSelection
    ? toolCallDetail.error
    : selectedTurn
      ? activeCheckpointDiff.error
      : branchDiffPreview.error;
  const selectedPatchLoadingLabel = toolCallSelection
    ? t("Loading tool call diff...")
    : selectedTurn
      ? t("Loading checkpoint diff...")
      : selectedGitScope === "unstaged"
        ? t("Loading uncommitted changes...")
        : selectedGitScope === "commit"
          ? t("Loading commit...")
          : t("Loading changes...");
  const hasResolvedPatch = typeof selectedPatch === "string";
  const hasNoNetChanges =
    hasResolvedPatch &&
    selectedPatch.trim().length === 0 &&
    !preview?.incomplete &&
    (!selectedGitSource?.patchesDeferred || selectedGitSource.files?.length === 0);
  const lazySource =
    isGitSelection &&
    (selectedGitSource?.truncated || selectedGitSource?.patchesDeferred) &&
    selectedGitSource.files?.length
      ? selectedGitSource
      : null;
  const renderablePatch =
    shownSections.length > 0
      ? getRenderablePatchSections(shownSections, `diff-panel:${resolvedTheme}`)
      : getRenderablePatch(lazySource ? undefined : selectedPatch, `diff-panel:${resolvedTheme}`, {
          compactPartialHunkOffsets: isGitSelection,
          ...(toolCallSelection ? { ignoreWhitespace: diffIgnoreWhitespace } : {}),
        });
  const recordedToolCallFileCount =
    toolCallSelection && toolCallItem?.type === "file_change"
      ? (toolCallItem.changes?.length ?? 0)
      : 0;
  const omittedToolCallFiles =
    renderablePatch?.kind === "files"
      ? Math.max(0, recordedToolCallFileCount - renderablePatch.files.length)
      : 0;
  const fileStats = new Map(lazySource?.files?.map((file) => [file.path, file]));
  const sourceLineStat =
    isGitSelection && selectedGitSource?.files
      ? selectedGitSource.files.reduce(
          (total, file) => ({
            additions: total.additions + file.additions,
            deletions: total.deletions + file.deletions,
          }),
          { additions: 0, deletions: 0 },
        )
      : null;
  const currentLoadDiffFiles =
    isGitSelection && activeThread && preview && selectedGitSource && canReadFiles
      ? createGitDiffFileContentsLoader(getDiffFileContents, {
          environmentId: activeThread.environmentId,
          cwd: preview.cwd,
          sourceKind: selectedGitSource.kind,
          baseRef: selectedGitSource.baseRef,
          headRef: selectedGitSource.headRef,
          cacheKey: selectedGitSource.diffHash,
        })
      : undefined;
  const loadDiffFiles: FileDiffContentsLoader = useStableCallback(async (fileDiff) => {
    if (!currentLoadDiffFiles) {
      throw new Error("Diff file contents are unavailable for this selection.");
    }
    return currentLoadDiffFiles(fileDiff);
  });
  const baseRefCwd = branchDiffPreview.data?.cwd ?? gitCwd;
  const branchRefsTarget =
    visible &&
    baseRefPickerOpen &&
    canReadFiles &&
    canRefreshGitDiff &&
    selectedGitScope === "branch" &&
    activeThread &&
    baseRefCwd
      ? { environmentId: activeThread.environmentId, cwd: baseRefCwd }
      : null;
  const localBranchRefs = useEnvironmentQuery(
    branchRefsTarget
      ? vcsEnvironment.listRefs({
          environmentId: branchRefsTarget.environmentId,
          input: {
            cwd: branchRefsTarget.cwd,
            includeMatchingRemoteRefs: true,
            refKind: "local",
            ...(baseRefSearch.length > 0 ? { query: baseRefSearch } : {}),
            limit: 100,
          },
        })
      : null,
  );
  const remoteBranchRefs = useEnvironmentQuery(
    branchRefsTarget
      ? vcsEnvironment.listRefs({
          environmentId: branchRefsTarget.environmentId,
          input: {
            cwd: branchRefsTarget.cwd,
            includeMatchingRemoteRefs: true,
            refKind: "remote",
            ...(baseRefSearch.length > 0 ? { query: baseRefSearch } : {}),
            limit: 100,
          },
        })
      : null,
  );
  const isLoadingBaseRefs = [localBranchRefs, remoteBranchRefs].some(
    (refs) => refs.isPending && refs.data === null,
  );
  const baseRefsError = localBranchRefs.error ?? remoteBranchRefs.error;
  const baseRefChoices = buildBaseRefChoices(
    localBranchRefs.data?.refs.filter((ref) => ref.name !== selectedGitSource?.headRef) ?? [],
    remoteBranchRefs.data?.refs ?? [],
  );
  const matchingBaseRefChoices = filterBaseRefChoices(baseRefChoices, baseRefQuery);
  const valueForBaseRefChoice = (choice: (typeof baseRefChoices)[number]) =>
    selectedBaseRef && selectedBaseRef === choice.remote?.name
      ? selectedBaseRef
      : (choice.local?.name ?? choice.remote?.name ?? choice.id);
  const baseRefChoiceByItem = new Map(
    baseRefChoices.map((choice) => [valueForBaseRefChoice(choice), choice]),
  );
  const baseRefItems = [AUTOMATIC_BASE_REF, ...baseRefChoiceByItem.keys()];
  const filteredBaseRefItems = [
    ...(baseRefSearch.length === 0 ? [AUTOMATIC_BASE_REF] : []),
    ...matchingBaseRefChoices.map(valueForBaseRefChoice),
  ];
  const canSelectBranchBase = canReadFiles && selectedGitScope === "branch";
  const {
    scope: filePatchScope,
    isPending: areFilePatchesPending,
    fileStates,
    retry,
    requestFile,
    renderableFiles,
    remainingFileCount,
    loadNextFiles,
  } = useReviewFilePatches({
    enabled: visible,
    environmentId: activeThread?.environmentId,
    cwd: preview?.cwd,
    source: lazySource,
    baseRef:
      selectedCommitSha !== null ? selectedBaseRef : (lazySource?.baseRef ?? selectedBaseRef),
    ignoreWhitespace: diffIgnoreWhitespace,
    theme: resolvedTheme,
    previewInput: branchDiffPreviewInput,
    preview: renderablePatch,
    startsFolded: settings.diffFilesCollapsed,
  });
  const refreshBranchDiffPreview = refreshPreviewQuery;
  const diffRefreshKey = `diff:${activeThreadRefreshKey ?? ""}`;

  // The panel stays mounted while hidden, and edits made outside Cox bump no mutation id, so
  // showing it revalidates the diff; that also stands in for focus events missed while hidden.
  // A git diff is too costly to repeat on a timer nobody asked for. A diff read within the floor,
  // such as a mutation's refetch while hidden, already counts as that revalidation.
  useLiveRefresh(
    branchDiffPreview.data !== null && !branchDiffPreview.isPending
      ? () => {
          if (diffReadIsPending()) return false;
          if (Date.now() - branchDiffPreview.dataUpdatedAt < LIVE_REFRESH_MIN_INTERVAL_MS)
            return false;
          refreshBranchDiffPreview();
          return true;
        }
      : null,
    {
      enabled: visible && canReadFiles && canRefreshGitDiff,
      key: diffRefreshKey,
      intervalMs: null,
      refreshOnShow: true,
    },
  );

  const isRefreshingDiff = branchDiffPreview.isPending || areFilePatchesPending;
  const repeatedStatPaths = new Set<string>();
  if (lazySource) {
    const seenPaths = new Set<string>();
    for (const file of renderableFiles) {
      const path = resolveFileDiffPath(file);
      if (seenPaths.has(path)) repeatedStatPaths.add(path);
      seenPaths.add(path);
    }
  }
  const pathOccurrences = new Map<string, number>();
  const renderableFileEntries = buildFileDiffEntries(renderableFiles).map((entry) => {
    if (!isGitSelection) return entry;
    const { fileDiff } = entry;
    // Metadata's change type can be missing or differ from the patch's; key each path's identity by path.
    const pathKey = JSON.stringify([fileDiff.prevName ?? fileDiff.name, fileDiff.name]);
    const occurrence = pathOccurrences.get(pathKey) ?? 0;
    pathOccurrences.set(pathKey, occurrence + 1);
    return { ...entry, fileKey: `${pathKey}:${occurrence}` };
  });
  const diffFileKeys = renderableFileEntries.map((file) => file.fileKey);
  const testFileCount = renderableFiles.filter((file) =>
    isTestChangedFile(resolveFileDiffPath(file)),
  ).length;
  // Hiding is display-only: lazy loading indexes into the full list. A requested file stays visible.
  const isFileShown = (file: FileDiffMetadata) => {
    const path = resolveFileDiffPath(file);
    return !hideTestFiles || path === selectedFilePath || !isTestChangedFile(path);
  };
  const shownFileEntries = renderableFileEntries.filter(({ fileDiff }) => isFileShown(fileDiff));
  const shownFilePaths = [
    ...new Set(shownFileEntries.map(({ fileDiff }) => resolveFileDiffPath(fileDiff))),
  ];
  const mobileActiveFilePath =
    (mobileFilePath !== null && shownFilePaths.includes(mobileFilePath) ? mobileFilePath : null) ??
    (selectedFilePath !== null && shownFilePaths.includes(selectedFilePath)
      ? selectedFilePath
      : null) ??
    shownFilePaths[0] ??
    "";
  const shownFileKeys = shownFileEntries.map((file) => file.fileKey);
  const defaultCollapsedDiffFileKeys =
    !toolCallSelection && settings.diffFilesCollapsed
      ? new Set(diffFileKeys)
      : EMPTY_COLLAPSED_DIFF_FILE_KEYS;
  const storedCollapsedDiffFileKeys = useDiffPanelSessionStore((state) =>
    collapseScopeKey ? state.collapsedFileKeysByScopeKey[collapseScopeKey] : undefined,
  );
  const knownDiffFileKeys = useDiffPanelSessionStore((state) =>
    collapseScopeKey ? state.knownFileKeysByScopeKey[collapseScopeKey] : undefined,
  );
  const collapsedDiffFileKeys = withNewFilesFolded(
    storedCollapsedDiffFileKeys,
    knownDiffFileKeys,
    defaultCollapsedDiffFileKeys,
  );
  const updateCollapsedDiffFiles = (
    update: (current: ReadonlySet<string>) => ReadonlySet<string>,
  ) => {
    if (!collapseScopeKey) return;
    useDiffPanelSessionStore
      .getState()
      .updateCollapsedFileKeys(
        collapseScopeKey,
        diffFileKeys,
        defaultCollapsedDiffFileKeys,
        update,
      );
  };
  const renderLoadingBoundary = () =>
    remainingFileCount > 0 ? (
      <DiffFileLoadingBoundary load={loadNextFiles} count={remainingFileCount} />
    ) : null;
  const codeViewFiles = shownFileEntries.map(({ fileDiff, fileKey, fileVersion }) => ({
    fileDiff,
    filePath: resolveFileDiffPath(fileDiff),
    fileKey,
    fileVersion,
    collapsed:
      collapsedDiffFileKeys.has(fileKey) || fileDiff.cacheKey?.endsWith(":pending") === true,
  }));
  const pendingFiles = renderableFiles.filter(
    (file) => file.cacheKey?.endsWith(":pending") && isFileShown(file),
  );
  const allDiffFilesCollapsed = areAllDiffFilesCollapsed(shownFileKeys, collapsedDiffFileKeys);
  const diffLineStat = sourceLineStat ?? getDiffLineStat(renderableFiles);
  const fileTreeEntries = diffFileTreeEntries(renderableFiles.filter(isFileShown));
  const codeViewReveal = useCodeViewFileReveal();
  const loadPlaceholderFile = useStableCallback((fileKey: string) => {
    const file = renderableFileEntries.find((entry) => entry.fileKey === fileKey);
    if (!file?.fileDiff.cacheKey?.endsWith(":pending")) return false;
    requestFile(resolveFileDiffPath(file.fileDiff));
    return true;
  });
  // Lazy files that sat above the saved position load again only when asked for.
  const codeViewScroll = useCodeViewScrollRestore(
    collapseScopeKey,
    !isRefreshingDiff && remainingFileCount === 0,
    remainingFileCount > 0 ? () => loadNextFiles("restore") : null,
    loadPlaceholderFile,
  );
  const attachCodeView = useStableCallback((handle: AnnotatableCodeViewHandle | null) => {
    codeViewScroll.attach(handle);
    codeViewReveal.attach(handle);
  });
  const flushCodeView = useStableCallback(() => {
    codeViewScroll.flushAfterRender();
    codeViewReveal.flush();
  });
  const revealDiffFile = (filePath: string) => {
    const index = renderableFileEntries.findIndex(
      (candidate) => resolveFileDiffPath(candidate.fileDiff) === filePath,
    );
    const file = renderableFileEntries[index];
    if (!file) return false;
    codeViewScroll.discard();
    updateCollapsedDiffFiles((current) => {
      // An expanded file in folds that already record every file leaves the session unchanged.
      if (
        !current.has(file.fileKey) &&
        current === storedCollapsedDiffFileKeys &&
        knownDiffFileKeys !== undefined &&
        diffFileKeys.every((fileKey) => knownDiffFileKeys.has(fileKey))
      ) {
        return current;
      }
      const next = new Set(current);
      next.delete(file.fileKey);
      return next;
    });
    if (lazySource) requestFile(filePath);
    codeViewReveal.request(file.fileKey);
    return true;
  };

  // A file another view asked to reveal (a chat diff link): retried as the diff loads until it
  // holds the file, then not again until a new request, so it does not undo what the user did since.
  const externalRevealRef = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveals an externally requested file in the diff viewer, retrying as the diff DOM loads
  useEffect(() => {
    if (!selectedFilePath) {
      externalRevealRef.current = null;
      return;
    }
    const key = JSON.stringify([collapseScopeKey, selectedFilePath, selectedFileRevealRequestId]);
    if (externalRevealRef.current === key) return;
    if (revealDiffFile(selectedFilePath)) {
      externalRevealRef.current = key;
    }
  }, [collapseScopeKey, selectedFilePath, selectedFileRevealRequestId, revealDiffFile]);

  // A tracked repository's file is named from the thread's folder; on disk it belongs to the
  // repository's own folder, which may sit outside the thread's.
  const repositoryFileTarget = (filePath: string) => {
    // A Git scope of a repository lists paths from that repository's folder.
    if (isGitSelection && gitRepository !== null) {
      const folder = workspaceRelativeFilePath(gitRepository.cwd, activeCwd);
      const readable = folder !== null && !folder.startsWith("~") && !folder.includes("\\");
      const threadPath = !readable ? null : folder === "." ? filePath : `${folder}/${filePath}`;
      return {
        path: filePath,
        threadPath:
          threadPath !== null &&
          resolveDiffPathForWorkspace({
            filePath: threadPath,
            workspaceRoot: activeCwd,
            repositoryRoot: undefined,
          }) !== null
            ? threadPath
            : null,
        cwd: gitRepository.cwd,
      };
    }
    const match = repositorySectionForPath(repositorySections, filePath);
    if (match === null) return null;
    return {
      path: match.path,
      threadPath: isRelativePathInsideFolder(match.section.relativePath) ? filePath : null,
      cwd: selectedTurn?.repositories?.find(
        (repository) => repository.repositoryPath === match.section.repositoryPath,
      )?.cwd,
    };
  };
  // Only uncommitted and branch changes end at the working tree, the one version that can be shown.
  const workingTreeImagePath = (filePath: string) => {
    if (
      !isGitSelection ||
      selectedCommitSha !== null ||
      !activeCwd ||
      !isWorkspaceImagePreviewPath(filePath)
    ) {
      return null;
    }
    if (gitRepository !== null) return joinDiffFilePath(gitRepository.cwd, filePath);
    const workspacePath = resolveDiffPathForWorkspace({
      filePath,
      workspaceRoot: activeCwd,
      repositoryRoot: activeRepositoryRoot,
    });
    return workspacePath === null ? null : joinDiffFilePath(activeCwd, workspacePath);
  };
  const imagePreviewPath = (fileDiff: FileDiffMetadata) => {
    const filePath = resolveFileDiffPath(fileDiff);
    return fileDiff.hunks.length === 0 &&
      fileDiff.type !== "deleted" &&
      workingTreeImagePath(filePath) !== null
      ? filePath
      : null;
  };
  const renderImagePreview = (filePath: string) => {
    const absolutePath = workingTreeImagePath(filePath);
    if (!panelThreadRef || !activeCwd || absolutePath === null) return null;
    const resource = workspaceAssetResource({
      kind: "workspace-file",
      threadRef: panelThreadRef,
      draft: routeThreadRef === null,
      workspaceRoot: activeCwd,
      absolutePath,
    });
    return resource._tag === "workspace-file" ||
      resource._tag === "media-file" ||
      resource._tag === "draft-workspace-file" ? (
      <div className="flex justify-center p-3">
        <ChatMarkdownAssetImage
          environmentId={panelThreadRef.environmentId}
          resource={resource}
          alt={filePath}
          workspaceRoot={activeCwd}
          // A binary change keeps the same diff metadata, and a draft has no mutation id: follow
          // each diff fetch so Refresh diff also re-reads the image.
          workspaceMutationId={`${workspaceMutationId ?? ""}:${previewDataUpdatedAt}`}
        />
      </div>
    ) : null;
  };
  const openDiffFile = (filePath: string) => {
    const repositoryFile = repositoryFileTarget(filePath);
    openDiffFilePrimaryAction({
      // The file viewer reads below the thread's folder; a repository outside it opens in the editor.
      threadRef: repositoryFile?.threadPath === null ? null : panelThreadRef,
      filePath:
        repositoryFile === null ? filePath : (repositoryFile.threadPath ?? repositoryFile.path),
      activeCwd: repositoryFile?.threadPath === null ? repositoryFile.cwd : activeCwd,
      repositoryRoot: repositoryFile ? undefined : diffPathRepositoryRoot,
      openInEditor: (targetPath, options) => {
        void (async () => {
          const result = await openInPreferredEditor(targetPath, options);
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            console.warn("Failed to open diff file in editor.", {
              operation: "open-diff-file",
              ...(routeThreadRef
                ? {
                    environmentId: routeThreadRef.environmentId,
                    threadId: routeThreadRef.threadId,
                  }
                : {}),
              ...safeErrorLogAttributes(squashAtomCommandFailure(result)),
            });
          }
        })();
      },
    });
  };
  // Until they load, unfolded files are one line high, so a fast scroll reaches many at once.
  const loadUnfoldedFile = useStableCallback((filePath: string) => {
    const unfolded = shownFileEntries.filter(({ fileKey }) => !collapsedDiffFileKeys.has(fileKey));
    requestFile(filePath, new Set(unfolded.map(({ fileDiff }) => resolveFileDiffPath(fileDiff))));
  });
  const toggleDiffFileCollapsed = useStableCallback((fileKey: string) => {
    const file = renderableFileEntries.find((entry) => entry.fileKey === fileKey);
    if (file?.fileDiff.cacheKey?.endsWith(":pending")) {
      revealDiffFile(resolveFileDiffPath(file.fileDiff));
      return;
    }
    updateCollapsedDiffFiles((current) => {
      const next = new Set(current);
      if (next.has(fileKey)) {
        next.delete(fileKey);
      } else {
        next.add(fileKey);
      }
      return next;
    });
  });
  // Find can ask again before the unfolded file reaches the viewer, so this must never fold.
  const unfoldDiffFile = useStableCallback((fileKey: string) => {
    updateCollapsedDiffFiles((current) => {
      if (!current.has(fileKey)) return current;
      const next = new Set(current);
      next.delete(fileKey);
      return next;
    });
  });

  const toggleDiffFileCollapse = () => {
    codeViewScroll.discard();
    updateCollapsedDiffFiles((current) => toggleAllDiffFiles(shownFileKeys, current));
  };

  const selectTurn = (runId: RunId) => {
    if (!routeThreadRef) return;
    useDiffPanelStore.getState().selectTurn(routeThreadRef, runId);
  };
  const selectGitScope = (scope: "branch" | "unstaged") => {
    if (!panelThreadRef) return;
    useDiffPanelStore.getState().selectGitScope(panelThreadRef, scope);
  };
  const selectBranchBaseRef = (baseRef: string | null) => {
    if (!panelThreadRef) return;
    useDiffPanelStore.getState().selectBranchBaseRef(panelThreadRef, baseRef);
  };
  const selectGitRepository = (value: string) => {
    const nextPath = value === THREAD_FOLDER ? null : value;
    // Saved even when already shown: an unsaved default moves to the repository changed last.
    if (panelThreadRef) useDiffPanelStore.getState().selectGitRepository(panelThreadRef, nextPath);
    if (nextPath === (gitRepository?.repositoryPath ?? null)) return;
    // A commit or base ref of the repository being left means nothing in the next one.
    if (selectedCommitSha === null && rememberedBaseRef === null) return;
    selectBranchBaseRef(null);
    if (selectedGitScope === "unstaged") selectGitScope("unstaged");
  };
  const selectedTurnValue = selectedTurn ? `turn:${selectedTurn.runId}` : "";
  const selectedCommitValue = selectedCommitSha !== null ? `commit:${selectedCommitSha}` : "";
  const selectedScopeValue = toolCallSelection
    ? ""
    : selectedRunId === null
      ? selectedCommitValue || selectedGitScope
      : selectedTurn?.runId === latestTurn?.runId
        ? "latest"
        : selectedTurnValue;
  const selectRepository = (key: string) => {
    if (!routeThreadRef || !selectedTurn) return;
    useDiffPanelStore
      .getState()
      .selectTurnRepository(
        routeThreadRef,
        selectedTurn.runId,
        key === ALL_REPOSITORIES ? null : key,
      );
  };
  const selectScopeValue = (value: string) => {
    if (value === "unstaged" || value === "branch") {
      selectGitScope(value);
      useDiffPanelStore.getState().setDefaultScope(value);
    } else if (value === selectedCommitValue) {
      selectGitScope("branch");
    } else if (value.startsWith("commit:")) {
      if (panelThreadRef) {
        useDiffPanelStore
          .getState()
          .selectCommit(
            panelThreadRef,
            value.slice("commit:".length),
            gitRepository?.repositoryPath ?? null,
          );
      }
    } else if (value === "latest") {
      if (latestTurn) selectTurn(latestTurn.runId);
      useDiffPanelStore.getState().setDefaultScope("latest-turn");
    } else {
      const turn = orderedTurnDiffSummaries.find((summary) => `turn:${summary.runId}` === value);
      if (turn) selectTurn(turn.runId);
    }
  };

  // Two pickers leave no room for these in a phone-width panel, where a split view cannot fit anyway.
  const narrowHeaderHidden =
    repositorySections.length > 0 ? "@max-[30rem]/diff-header:hidden" : undefined;
  const headerRow = (
    <>
      <div className="@container/diff-refs flex min-w-0 flex-1 items-center gap-3 [-webkit-app-region:no-drag] max-[768px]:min-h-11">
        <DropdownMenu onOpenChange={setScopeMenuOpen}>
          <span
            className={cn(
              "inline-flex min-w-0",
              cn("max-w-full", headerCommitSha !== null && "min-w-0 shrink"),
            )}
          >
            <DropdownMenuTrigger
              render={<Button size="xs" variant="secondary" />}
              aria-label={t("Diff scope: {scope}", { scope: selectedScopeLabel })}
              data-workspace-focus-default
            >
              <span className="truncate">{selectedScopeLabel}</span>
              <ChevronDownIcon className="size-3.5 shrink-0 opacity-70" />
            </DropdownMenuTrigger>
          </span>
          {headerCommitSha !== null ? (
            selectedCommitUrl ? (
              <SharedTooltipTrigger
                render={
                  <a
                    href={selectedCommitUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="shrink-0 font-mono text-xs text-muted-foreground underline underline-offset-4"
                    onClick={(event) => openCommitUrl(event, selectedCommitUrl)}
                  />
                }
                side="top"
                label={selectedCommitUrl}
              >
                {headerCommitSha.slice(0, 7)}
              </SharedTooltipTrigger>
            ) : (
              <span className="shrink-0 font-mono text-xs text-muted-foreground">
                {headerCommitSha.slice(0, 7)}
              </span>
            )
          ) : null}
          <DropdownMenuContent align="start">
            <DropdownMenuRadioGroup value={selectedScopeValue} onValueChange={selectScopeValue}>
              {turnDiffsOnly ? null : (
                <>
                  <DropdownMenuRadioItem value="branch" closeOnClick>
                    <span>{t("Changes")}</span>
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="unstaged" closeOnClick>
                    <span>{t("Uncommitted")}</span>
                  </DropdownMenuRadioItem>
                </>
              )}
              {latestTurn !== undefined ? (
                <DropdownMenuRadioItem value="latest" closeOnClick>
                  <span>{t("Latest turn")}</span>
                </DropdownMenuRadioItem>
              ) : null}
            </DropdownMenuRadioGroup>
            {orderedTurnDiffSummaries.length > 0 ? (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>{t("Turn")}</DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  <DropdownMenuRadioGroup
                    value={selectedTurnValue}
                    onValueChange={selectScopeValue}
                  >
                    {orderedTurnDiffSummaries.map((summary) => {
                      const turnCount = summary.checkpointTurnCount;
                      return (
                        <DropdownMenuRadioItem
                          key={summary.runId}
                          value={`turn:${summary.runId}`}
                          closeOnClick
                        >
                          <span className="flex items-center gap-2">
                            <span>{t("Turn {count}", { count: turnCount })}</span>
                            <span className="ml-auto text-xs tabular-nums text-muted-foreground">
                              {formatShortTimestamp(summary.completedAt, settings.timestampFormat)}
                            </span>
                          </span>
                        </DropdownMenuRadioItem>
                      );
                    })}
                  </DropdownMenuRadioGroup>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            ) : null}
            {turnDiffsOnly ? null : (
              <DropdownMenuSub
                onOpenChange={(open) => {
                  setOpenCommitMenu(open ? (branchCommitsQuery.data ?? null) : null);
                  if (!open) return;
                  // The menu keeps the list it opened with; the refreshed one shows next time.
                  branchCommitsQuery.refresh();
                }}
              >
                <DropdownMenuSubTrigger>{t("Commits")}</DropdownMenuSubTrigger>
                <DropdownMenuSubContent width="history" limit="history">
                  <DropdownMenuRadioGroup
                    value={selectedCommitValue}
                    onValueChange={selectScopeValue}
                  >
                    {branchCommits?.commits.map((commit) => {
                      const commitUrl = projectCommitUrl(commitLinkIdentity, commit.sha);
                      return (
                        <div
                          key={commit.sha}
                          className={cn(
                            "flex items-center rounded-sm hover:bg-accent has-data-highlighted:bg-accent has-focus-visible:bg-accent [&_[data-checked]]:bg-transparent [&_[data-highlighted]]:bg-transparent [&_[role=menuitemradio]]:min-w-0 [&_[role=menuitemradio]]:flex-1",
                            selectedCommitSha === commit.sha && "bg-foreground/[0.08]",
                          )}
                        >
                          <SharedTooltipTrigger
                            render={
                              <DropdownMenuRadioItem value={`commit:${commit.sha}`} closeOnClick />
                            }

                            side="right"
                            label={commit.subject}
                          >
                            <span className="flex items-center gap-3">
                              <span
                                className="min-w-0 flex-1 truncate"
                                dir={textDirection(commit.subject)}
                              >
                                {commit.subject}
                              </span>
                              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                                {formatRelativeTimeLabel(commit.committedAt, undefined, language)}
                              </span>
                            </span>
                          </SharedTooltipTrigger>
                          {commitUrl ? (
                            <DropdownMenuItem
                              className="shrink-0"
                              render={
                                <a
                                  href={commitUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  aria-label={t("Open commit {sha}", {
                                    sha: commit.sha.slice(0, 7),
                                  })}
                                />
                              }
                              onClick={(event) => openCommitUrl(event, commitUrl)}
                            >
                              <span className="font-mono text-xs text-muted-foreground underline underline-offset-4">
                                {commit.sha.slice(0, 7)}
                              </span>
                            </DropdownMenuItem>
                          ) : (
                            <span className="shrink-0 px-2 font-mono text-xs text-muted-foreground">
                              {commit.sha.slice(0, 7)}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </DropdownMenuRadioGroup>
                  {branchCommitsQuery.error ? (
                    <DropdownMenuItem disabled>{branchCommitsQuery.error}</DropdownMenuItem>
                  ) : !canReadFiles ? (
                    <DropdownMenuItem disabled>
                      {fileAccess.isPending
                        ? t("Checking file access...")
                        : (fileAccess.error ?? t("This connection cannot read local diffs."))}
                    </DropdownMenuItem>
                  ) : branchCommits === null ? (
                    <DropdownMenuItem disabled>{t("Loading commits...")}</DropdownMenuItem>
                  ) : branchCommits.commits.length === 0 ? (
                    <DropdownMenuItem disabled>{t("No commits on this branch.")}</DropdownMenuItem>
                  ) : branchCommits.truncated ? (
                    <DropdownMenuItem disabled>
                      {t("Showing latest {count} commits", {
                        count: branchCommits.commits.length,
                      })}
                    </DropdownMenuItem>
                  ) : null}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        {isGitSelection && gitRepositories.length > 0 && (
          <DropdownMenu>
            <div className="min-w-14 max-w-48 shrink">
              <DropdownMenuTrigger
                render={<Button size="xs" variant="ghost-muted" fill />}
                aria-label={t("Repository: {name}", {
                  name: gitRepository?.name ?? threadFolderName,
                })}
              >
                <span dir={gitRepository ? "ltr" : "auto"} className="truncate">
                  {gitRepository?.name ?? threadFolderName}
                </span>
                <ChevronDownIcon className="size-3.5 shrink-0 opacity-70" />
              </DropdownMenuTrigger>
            </div>
            <DropdownMenuContent align="start" limit="history" width="repository">
              <DropdownMenuRadioGroup
                value={gitRepository?.repositoryPath ?? THREAD_FOLDER}
                onValueChange={selectGitRepository}
              >
                {threadFolderIsRepo ? (
                  <DropdownMenuRadioItem value={THREAD_FOLDER} closeOnClick>
                    <span dir="auto" className="min-w-0 truncate">
                      {threadFolderName}
                    </span>
                  </DropdownMenuRadioItem>
                ) : null}
                {gitRepositories.map((repository) => (
                  <DropdownMenuRadioItem
                    key={repository.repositoryPath}
                    value={repository.repositoryPath}
                    closeOnClick
                  >
                    <span dir="ltr" className="min-w-0 truncate">
                      {repository.name}
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {repositorySections.length > 0 && (
          <DropdownMenu>
            <div className="min-w-14 max-w-48 shrink">
              <DropdownMenuTrigger
                render={<Button size="xs" variant="ghost-muted" fill />}
                aria-label={t("Repository: {name}", {
                  name: selectedSection?.name ?? t("All repositories"),
                })}
              >
                <span
                  dir={selectedSection?.repositoryPath === null ? "auto" : "ltr"}
                  className="truncate"
                >
                  {selectedSection?.name ?? t("All repositories")}
                </span>
                <ChevronDownIcon className="size-3.5 shrink-0 opacity-70" />
              </DropdownMenuTrigger>
            </div>
            <DropdownMenuContent align="start" limit="history" width="repository">
              <DropdownMenuRadioGroup
                value={selectedSection?.key ?? ALL_REPOSITORIES}
                onValueChange={selectRepository}
              >
                <DropdownMenuRadioItem value={ALL_REPOSITORIES} closeOnClick>
                  <span>{t("All repositories")}</span>
                </DropdownMenuRadioItem>
                {repositorySections.map((section) => (
                  <DropdownMenuRadioItem key={section.key} value={section.key} closeOnClick>
                    <span className="flex min-w-0 items-center gap-3">
                      <span
                        dir={section.repositoryPath === null ? "auto" : "ltr"}
                        className="min-w-0 truncate"
                      >
                        {section.name}
                      </span>
                      {section.relativePath !== "" && section.relativePath !== section.name ? (
                        <span
                          dir="ltr"
                          className="ml-auto min-w-0 truncate text-xs text-muted-foreground"
                        >
                          {section.relativePath}
                        </span>
                      ) : null}
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {canSelectBranchBase && (
          <div
            className="flex min-w-0 max-w-full items-center gap-2 overflow-hidden text-xs text-muted-foreground"
            aria-label={t("Comparing {head} against {base}", {
              head: comparisonHeadRef,
              base: comparisonBaseRef,
            })}
          >
            <SharedTooltipTrigger
              render={
                // Too narrow for both refs, keep the target readable and drop the head, which
                // is the thread's own branch.
                <span className="flex min-w-[min(3rem,calc(100%-2.75rem))] items-center gap-2 overflow-hidden @max-[20rem]/diff-refs:hidden" />
              }
              side="top"
              label={<bdi dir="ltr">{`${comparisonHeadRef} → ${comparisonBaseRef}`}</bdi>}
            >
              <span dir="ltr" className="min-w-0 max-w-48 truncate">
                {comparisonHeadRef}
              </span>
              <ArrowRightIcon className="size-3.5 shrink-0 opacity-70" />
            </SharedTooltipTrigger>
            <SharedTooltipTrigger
              render={
                <span
                  aria-hidden
                  className="hidden whitespace-nowrap @max-[20rem]/diff-refs:inline"
                />
              }
              side="top"
              label={<bdi dir="ltr">{`${comparisonHeadRef} → ${comparisonBaseRef}`}</bdi>}
            >
              {t("vs")}
            </SharedTooltipTrigger>
            <Combobox
              items={baseRefItems}
              filteredItems={filteredBaseRefItems}
              autoHighlight
              value={selectedBaseRef ?? AUTOMATIC_BASE_REF}
              onOpenChange={(open) => {
                setBaseRefPickerOpen(open);
                if (!open) setBaseRefQuery("");
              }}
              onValueChange={(value) => {
                if (!value) return;
                selectBranchBaseRef(value === AUTOMATIC_BASE_REF ? null : value);
              }}
            >
              <span className="inline-flex min-w-0 min-w-9 max-w-48 shrink-0 @max-[20rem]/diff-refs:shrink">
                <ComboboxTrigger
                  render={<Button variant="ghost-muted" size="xs" />}
                  aria-label={t("Change comparison target. Currently {ref}", {
                    ref: comparisonBaseRef,
                  })}
                >
                  <span dir="ltr" className="min-w-0 truncate">
                    {comparisonBaseRef}
                  </span>
                  <ChevronDownIcon className="size-3.5 shrink-0 opacity-70" />
                </ComboboxTrigger>
              </span>
              <ComboboxPopup align="start" width="diff">
                <ComboboxSearchInput
                  dir="ltr"
                  pending={isLoadingBaseRefs}
                  placeholder={t("Search refs...")}
                  value={baseRefQuery}
                  onChange={(event) => setBaseRefQuery(event.target.value)}
                />
                <div className="grid shrink-0 grid-cols-[1rem_minmax(0,1fr)] items-center gap-2 border-b border-border/70 ps-3 pe-6.5 pt-2 pb-1.5 font-medium text-3xs text-muted-foreground uppercase tracking-wide">
                  <span aria-hidden="true" />
                  <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_2rem] items-center">
                    <span>{t("Branch")}</span>
                    <span className="text-right">{t("Remote")}</span>
                  </div>
                </div>
                <ComboboxEmpty>
                  {isLoadingBaseRefs
                    ? t("Loading refs...")
                    : baseRefsError === null && <>{t("No matching refs.")}</>}
                </ComboboxEmpty>
                <ComboboxList limit="compact">
                  {(item: string) => {
                    if (item === AUTOMATIC_BASE_REF) {
                      return (
                        <ComboboxItem key={item} layout="branch" value={item}>
                          <span className="block min-w-0 truncate">{t("Automatic")}</span>
                        </ComboboxItem>
                      );
                    }
                    const choice = baseRefChoiceByItem.get(item);
                    if (!choice) return null;
                    const hasBoth = choice.local !== null && choice.remote !== null;
                    const useRemote = choice.remote?.name === item;
                    return (
                      <ComboboxItem key={choice.id} layout="branch" value={item}>
                        <div className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)_2rem] items-center overflow-hidden">
                          <span dir="ltr" className="block min-w-0 truncate pe-2">
                            {choice.label}
                          </span>
                          {hasBoth ? (
                            <div
                              className="flex justify-end"
                              onClick={(event) => event.stopPropagation()}
                              onPointerDown={(event) => event.stopPropagation()}
                            >
                              <Switch
                                aria-label={t("Use remote version of {label}", {
                                  label: choice.label,
                                })}
                                checked={useRemote}
                                size="compact"
                                onCheckedChange={(checked) => {
                                  const nextRef = checked
                                    ? choice.remote?.name
                                    : choice.local?.name;
                                  if (nextRef) selectBranchBaseRef(nextRef);
                                }}
                              />
                            </div>
                          ) : choice.remote ? (
                            <SharedTooltipTrigger
                              render={
                                <span className="flex justify-end text-muted-foreground">
                                  <CheckIcon
                                    role="img"
                                    aria-label={t("Remote only")}
                                    className="size-3"
                                  />
                                </span>
                              }
                              side="top"
                              label={t("Remote only")}
                            />
                          ) : null}
                        </div>
                      </ComboboxItem>
                    );
                  }}
                </ComboboxList>
                {baseRefsError ? <ComboboxStatus>{baseRefsError}</ComboboxStatus> : null}
              </ComboboxPopup>
            </Combobox>
          </div>
        )}
      </div>
      <div
        className={cn(
          "flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag] max-[768px]:w-full max-[768px]:flex-wrap max-[768px]:justify-end",
          headerCommitSha !== null && "gap-0",
        )}
      >
        {codeViewFiles.length > 0 || (isGitSelection && selectedGitSource?.files?.length) ? (
          <span className={cn("contents", narrowHeaderHidden)}>
            <DiffStatLabel
              additions={diffLineStat.additions}
              deletions={diffLineStat.deletions}
              className="mr-1 text-2xs"
              layout="inline"
            />
          </span>
        ) : null}
        {canRefreshGitDiff && (
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                size={mobileDiff ? "icon-xl" : "icon-sm"}
                variant="ghost"
                aria-label={isRefreshingDiff ? t("Refreshing diff") : t("Refresh diff")}
                onClick={refreshDiffFromUserAction}
              />
            }
            side="top"
            label={<>{isRefreshingDiff ? t("Refreshing diff…") : t("Refresh diff")}</>}
          >
            <RefreshIcon size="sm" refreshing={isRefreshingDiff} />
          </SharedTooltipTrigger>
        )}
        {shownFileKeys.length > 0 && (
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                size={mobileDiff ? "icon-xl" : "icon-sm"}
                variant="ghost"
                aria-label={allDiffFilesCollapsed ? t("Expand all files") : t("Collapse all files")}
                onClick={toggleDiffFileCollapse}
              />
            }
            side="top"
            label={<>{allDiffFilesCollapsed ? t("Expand all files") : t("Collapse all files")}</>}
          >
            <MorphIcon
              className="size-3.5"
              icon={allDiffFilesCollapsed ? ChevronsUpDown : ChevronsDownUp}
            />
          </SharedTooltipTrigger>
        )}
        <span className="inline-flex min-w-0 shrink-0">
          <ToggleGroup
            aria-label={t("Diff layout")}
            variant="segmented"
            value={[resolvedDiffLayout]}
            onValueChange={(value) => {
              const next = value[0];
              if (next === "stacked" || next === "split") {
                if (mobileDiff) setMobileDiffLayout(next);
                updateClientSettings({ diffLayout: next });
              }
            }}
          >
            <Toggle
              aria-label={t("Stacked diff view")}
              value="stacked"
              size={mobileDiff ? "touch" : undefined}
            >
              <Rows3Icon className="size-3.5" />
            </Toggle>
            <Toggle
              aria-label={t("Split diff view")}
              value="split"
              size={mobileDiff ? "touch" : undefined}
            >
              <Columns2Icon className="size-3.5" />
            </Toggle>
          </ToggleGroup>
        </span>
        <SharedTooltipTrigger
          render={
            <Toggle
              aria-label={
                wordWrap ? t("Disable diff line wrapping") : t("Enable diff line wrapping")
              }
              variant="ghost"
              size={mobileDiff ? "touch" : "sm"}
              pressed={wordWrap}
              onPressedChange={(pressed) => {
                setWordWrap(Boolean(pressed));
              }}
            />
          }
          side="top"
          label={<>{wordWrap ? t("Disable line wrapping") : t("Enable line wrapping")}</>}
        >
          <TextWrapIcon className="size-3.5" />
        </SharedTooltipTrigger>
        <SharedTooltipTrigger
          render={
            <Toggle
              aria-label={
                diffIgnoreWhitespace ? t("Show whitespace changes") : t("Hide whitespace changes")
              }
              variant="ghost"
              size={mobileDiff ? "touch" : "sm"}
              pressed={diffIgnoreWhitespace}
              onPressedChange={(pressed) => {
                setDiffIgnoreWhitespace(Boolean(pressed));
              }}
            />
          }
          side="top"
          label={
            <>
              {diffIgnoreWhitespace ? t("Show whitespace changes") : t("Hide whitespace changes")}
            </>
          }
        >
          <PilcrowIcon className="size-3.5" />
        </SharedTooltipTrigger>
        {testFileCount > 0 && (
          <SharedTooltipTrigger
            render={
              <Toggle
                aria-label={t("Hide test files")}
                variant="ghost"
                size={mobileDiff ? "touch" : "sm"}
                pressed={hideTestFiles}
                onPressedChange={(pressed) => setHideTestFiles(Boolean(pressed))}
              />
            }
            side="top"
            label={
              <>
                {hideTestFiles
                  ? t(
                      testFileCount === 1
                        ? "Show {count} hidden test file"
                        : "Show {count} hidden test files",
                      { count: testFileCount },
                    )
                  : t("Hide test files")}
              </>
            }
          >
            <FlaskConicalOffIcon className="size-3.5" />
          </SharedTooltipTrigger>
        )}
        {shownFileKeys.length > 0 && !mobileDiff && (
          <SharedTooltipTrigger
            render={
              <Toggle
                aria-label={fileTreeOpen ? t("Hide file tree") : t("Show file tree")}
                variant="ghost"
                size="sm"
                pressed={fileTreeOpen}
                onPressedChange={(pressed) => setFileTreeOpen(Boolean(pressed))}
              />
            }
            side="top"
            label={<>{fileTreeOpen ? t("Hide file tree") : t("Show file tree")}</>}
          >
            <FolderTreeIcon className="size-3.5" />
          </SharedTooltipTrigger>
        )}
      </div>
    </>
  );

  return (
    <DiffPanelShell mode={mode} header={headerRow}>
      {!activeThread ? (
        <div className="flex flex-1 items-center justify-center px-5 text-center text-xs text-muted-foreground/70">
          {t("Select a thread to inspect turn diffs.")}
        </div>
      ) : !isGitRepo && !hasRepositoryChanges && !toolCallSelection ? (
        <div className="flex flex-1 items-center justify-center px-5 text-center text-xs text-muted-foreground/70">
          {t("Turn diffs are unavailable because this project is not a git repository.")}
        </div>
      ) : selectedRunId !== null && orderedTurnDiffSummaries.length === 0 ? (
        <div className="flex flex-1 items-center justify-center px-5 text-center text-xs text-muted-foreground/70">
          {t("No completed turns yet.")}
        </div>
      ) : isGitSelection && !canReadFiles ? (
        fileAccess.isPending ? (
          <DiffPanelLoadingState label={t("Checking file access...")} />
        ) : (
          <div className="flex flex-1 items-center justify-center px-5 text-center text-xs text-muted-foreground/70">
            {fileAccess.error ?? t("This connection cannot read local diffs.")}
          </div>
        )
      ) : (
        <>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
            {mobileDiff && shownFileEntries.length > 0 ? (
              <div className="flex shrink-0 items-center border-b border-border/60 px-3 py-2 sm:hidden">
                <label className="flex min-w-0 flex-1 items-center">
                  <span className="sr-only">{t("Jump to changed file")}</span>
                  <select
                    aria-label={t("Jump to changed file")}
                    className="h-11 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
                    value={mobileActiveFilePath}
                    onChange={(event) => {
                      const path = event.currentTarget.value;
                      setMobileFilePath(path);
                      revealDiffFile(path);
                    }}
                  >
                    {shownFilePaths.map((path) => (
                      <option key={path} value={path}>
                        {path}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            ) : null}
            {preview?.incomplete && (selectedPatchError || !isLoadingSelectedPatch) && (
              <p className="shrink-0 border-b border-border/70 bg-muted/40 px-3 py-1.5 text-2xs text-muted-foreground">
                {selectedPatchError
                  ? t(
                      "Showing tracked changes. Untracked changes could not be loaded. Refresh to retry.",
                    )
                  : t("Showing tracked changes. Checking untracked files...")}
              </p>
            )}
            {isSelectedPatchTruncated && !lazySource && (
              <p className="shrink-0 border-b border-border/70 bg-muted/40 px-3 py-1.5 text-2xs text-muted-foreground">
                {t(
                  isGitSelection && selectedGitSource?.files && !preview?.incomplete
                    ? "This preview exceeds the size limit. Changes shown are incomplete. Totals include all changes."
                    : "This preview exceeds the size limit. Changes shown are incomplete.",
                )}
              </p>
            )}
            {omittedToolCallFiles > 0 && (
              <p className="shrink-0 border-b border-border/70 bg-muted/40 px-3 py-1.5 text-2xs text-muted-foreground">
                {t(
                  "This tool call changed {count} files. The recorded patch omits {omitted} of them.",
                  {
                    count: recordedToolCallFileCount,
                    omitted: omittedToolCallFiles,
                  },
                )}
              </p>
            )}
            {selectedPatchError && !renderablePatch && (
              <div className="px-3">
                <p className="mb-2 text-2xs text-error/80">{selectedPatchError}</p>
              </div>
            )}
            {!renderablePatch && toolCallPreview && toolCallPreview.content.length > 0 ? (
              <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3 text-xs">
                <p className="text-muted-foreground">
                  {t("The provider recorded file content without a diff.")}
                </p>
                {toolCallPreview.content.map(({ label, text }) => (
                  <div key={label} className="space-y-1">
                    <p className="text-muted-foreground">{label}</p>
                    <pre
                      className={cn(
                        "overflow-auto font-mono text-2xs",
                        wordWrap && "whitespace-pre-wrap wrap-break-word",
                      )}
                    >
                      {text === "" ? t("Empty content.") : text}
                    </pre>
                  </div>
                ))}
              </div>
            ) : !renderablePatch && !lazySource ? (
              isLoadingSelectedPatch ? (
                <DiffPanelLoadingState label={selectedPatchLoadingLabel} />
              ) : (
                <div className="flex h-full items-center justify-center px-3 py-2 text-xs text-muted-foreground/70">
                  <p>
                    {hasNoNetChanges
                      ? t("No net changes in this selection.")
                      : t("No patch available for this selection.")}
                  </p>
                </div>
              )
            ) : shownFileEntries.length === 0 && testFileCount > 0 ? (
              <div className="flex h-full flex-wrap items-center justify-center gap-2 px-3 py-2 text-xs text-muted-foreground/70">
                <p>
                  {testFileCount === 1
                    ? t("1 test file hidden")
                    : t("{count} test files hidden", { count: testFileCount })}
                </p>
                <InlineButton onClick={() => setHideTestFiles(false)}>
                  {t("Show test files")}
                </InlineButton>
              </div>
            ) : (lazySource || renderablePatch?.kind === "files") && !workerPoolReady ? (
              <DiffPanelLoadingState label={selectedPatchLoadingLabel} />
            ) : lazySource || renderablePatch?.kind === "files" ? (
              <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
                <div
                  className="min-h-0 min-w-0 flex-1"
                  aria-keyshortcuts="Space Shift+Space"
                  onWheelCapture={codeViewReveal.cancel}
                  onTouchStartCapture={codeViewReveal.cancel}
                  onPointerDownCapture={codeViewReveal.cancel}
                  onKeyDownCapture={codeViewReveal.cancel}
                  onClickCapture={(event) => {
                    const action = getDiffHeaderClickAction(event.nativeEvent);
                    if (action?.type === "open") openDiffFile(action.filePath);
                    else if (action?.type === "toggle") toggleDiffFileCollapsed(action.fileKey);
                  }}
                  onContextMenuCapture={(event) => {
                    const composedPath = event.nativeEvent.composedPath?.() ?? [];
                    const title = composedPath.find(
                      (node): node is HTMLElement =>
                        node instanceof HTMLElement && node.hasAttribute("data-title"),
                    );
                    const filePath = title?.textContent;
                    if (!filePath) return;
                    event.preventDefault();
                    const repositoryFile = repositoryFileTarget(filePath);
                    onFileContextMenu(
                      repositoryFile?.cwd === undefined
                        ? {
                            environmentId: activeThread?.environmentId ?? null,
                            filePath,
                            workspaceRoot: activeCwd,
                            repositoryRoot: repositoryFile ? undefined : diffPathRepositoryRoot,
                          }
                        : {
                            environmentId: activeThread?.environmentId ?? null,
                            filePath: repositoryFile.path,
                            workspaceRoot: repositoryFile.cwd,
                          },
                      event,
                    );
                  }}
                >
                  <AnnotatableCodeView
                    key={collapseScopeKey ?? reviewSectionId}
                    viewerRef={attachCodeView}
                    onScroll={codeViewScroll.onScroll}
                    codeViewKey={`${codeViewMountKey}:${lazySource ? filePatchScope : "preview"}`}
                    className="h-full min-h-0 min-w-0 max-w-full overflow-auto"
                    files={codeViewFiles}
                    pendingFiles={pendingFiles}
                    renderCodeViewFooter={renderLoadingBoundary}
                    sectionId={reviewSectionId}
                    sectionTitle={reviewSectionTitle}
                    composerDraftTarget={composerDraftTarget}
                    renderHeaderFilenameSuffix={(fileDiff) => {
                      const path = resolveFileDiffPath(fileDiff);
                      const state = fileStates.get(path);
                      return (
                        <DiffFileHeaderSuffix
                          filePath={path}
                          hasStat={fileStats.has(path)}
                          error={state?.error ?? false}
                          truncated={state?.truncated ?? false}
                          onRetry={retry}
                        />
                      );
                    }}
                    {...(lazySource
                      ? {
                          unsafeCSSExtra:
                            "[data-additions-count], [data-deletions-count] { display: none; }",
                          renderHeaderMetadata: (fileDiff: FileDiffMetadata) => {
                            const path = resolveFileDiffPath(fileDiff);
                            const stat = repeatedStatPaths.has(path)
                              ? undefined
                              : fileStats.get(path);
                            return stat ? (
                              <DiffStatLabel
                                additions={stat.additions}
                                deletions={stat.deletions}
                              />
                            ) : null;
                          },
                        }
                      : {})}
                    onRevealSearchMatch={unfoldDiffFile}
                    imagePreviewPath={imagePreviewPath}
                    renderImagePreview={renderImagePreview}
                    renderHeaderPrefix={(fileDiff, fileKey) => {
                      const unavailable = fileDiff.cacheKey?.endsWith(":pending") === true;
                      return (
                        <DiffFileCollapseToggle
                          filePath={resolveFileDiffPath(fileDiff)}
                          fileKey={fileKey}
                          collapsed={unavailable || collapsedDiffFileKeys.has(fileKey)}
                          mobile={mobileDiff}
                          needsLoad={Boolean(
                            fileDiff.cacheKey?.endsWith(":pending") &&
                            !collapsedDiffFileKeys.has(fileKey),
                          )}
                          onToggle={toggleDiffFileCollapsed}
                          onLoadFile={loadUnfoldedFile}
                        />
                      );
                    }}
                    options={{
                      diffStyle: resolvedDiffLayout === "split" ? "split" : "unified",
                      lineDiffType: "none",
                      overflow: wordWrap ? "wrap" : "scroll",
                      theme: diffThemeName,
                      preferredHighlighter: PREFERRED_HIGHLIGHTER,
                      themeType: resolvedTheme as DiffThemeType,
                      stickyHeaders: true,
                      onPostRender: flushCodeView,
                      ...(currentLoadDiffFiles ? { loadDiffFiles } : {}),
                    }}
                  />
                </div>
                {fileTreeOpen && !mobileDiff ? (
                  <FileExplorerPane
                    resizable
                    storageKey="t3code:changes-file-tree-width"
                    defaultWidthFraction={0.4}
                    resizeLabel={t("Resize Changes files")}
                  >
                    <DiffFileTree
                      ariaLabel={t("{title} files", { title: reviewSectionTitle })}
                      entries={fileTreeEntries}
                      selectedPath={selectedFilePath}
                      revealRequestId={selectedFileRevealRequestId}
                      onSelectFile={revealDiffFile}
                    />
                  </FileExplorerPane>
                ) : null}
              </div>
            ) : (
              <div className="min-h-0 flex-1 overflow-auto p-2">
                <div className="space-y-2">
                  <p className="text-2xs text-muted-foreground/75">
                    {renderablePatch?.kind === "raw" ? renderablePatch.reason : null}
                  </p>
                  <pre
                    className={cn(
                      "max-h-[72vh] rounded-md border border-border/70 bg-background/70 p-3 font-mono text-2xs leading-relaxed text-muted-foreground/90",
                      wordWrap
                        ? "overflow-auto whitespace-pre-wrap wrap-break-word"
                        : "overflow-auto",
                    )}
                  >
                    {renderablePatch?.kind === "raw" ? renderablePatch.text : null}
                  </pre>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </DiffPanelShell>
  );
}
