import {
  parsePullRequestAnchor,
  pullRequestDiffPathMatches,
  pullRequestLinkCommit,
  resolvePullRequestAnchorRange,
} from "@t3tools/shared/pullRequestAnchor";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import { translateCurrent, useTranslation } from "../../i18n";
import {
  capitalizeTerm,
  sourceControlClients,
} from "@t3tools/client-runtime/source-control-clients";
import { textDirection } from "~/textDirection";
import type {
  CodeViewItem,
  DiffLineAnnotation,
  FileDiffMetadata,
  SelectedLineRange,
} from "@pierre/diffs";
import type { CodeViewAnnotationArgs, CodeViewDiffItem, CodeViewHandle } from "@pierre/diffs/react";
import type {
  EnvironmentId,
  PullRequestDetailView,
  PullRequestDiffSide,
  PullRequestDiffResult,
  PullRequestOmittedFileStat,
  PullRequestRef,
  PullRequestReviewPosition,
  PullRequestReviewThread,
  ScopedThreadRef,
  PullRequestThreadCommentsResult,
} from "@t3tools/contracts";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  Columns2Icon,
  EyeOffIcon,
  FlaskConicalOffIcon,
  FolderTreeIcon,
  InfoIcon,
  MessageSquareOffIcon,
  PilcrowIcon,
  Rows3Icon,
  Settings2Icon,
  TextWrapIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown } from "lucide";
import { useAtomRefresh } from "@effect/atom-react";
import * as Schema from "effect/Schema";
import {
  memo,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";

import { observeIntersection } from "~/lib/observeIntersection";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useClientSettings, updateClientSettings } from "~/hooks/useSettings";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { areAllDiffFilesCollapsed } from "~/lib/diffCollapse";
import {
  pullRequestFindingKey,
  type PullRequestChatSubject,
  type PullRequestFinding,
} from "./pullRequestDetail.logic";
import {
  canEditPullRequestComment,
  canResolvePullRequestThread,
} from "@t3tools/client-runtime/pull-request-editing";
import { isTestChangedFile } from "@t3tools/shared/changedFileKind";
import { orderByTime } from "@t3tools/client-runtime/time-order";
import { orderDiffFiles } from "./pullRequestFileOrder.logic";
import {
  buildFileDiffContentVersion,
  buildFileDiffIdentityKey,
  buildFileDiffRenderKey,
  fnv1a32,
  getDiffLineStat,
  getRenderablePatch,
  useDiffThemeName,
  resolveFileDiffPath,
  resolveFileDiffPreviousPath,
  type RenderablePatch,
} from "~/lib/diffRendering";
import { APP_BASE_NAME } from "~/branding";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";
import { cn } from "~/lib/utils";
import { createPullRequestDiffFileContentsLoader } from "~/lib/diffFileContents";
import {
  buildDiffReviewComment,
  resolveDiffReviewAnchor,
  type ReviewCommentContext,
} from "~/reviewCommentContext";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { DiffPanelLoadingState } from "../DiffPanelShell";
import { useDiffWorkerPool, useDiffWorkerPoolReady } from "../DiffWorkerPoolProvider";
import { DiffCommentAnnotation } from "../diffs/DiffCommentAnnotation";
import { DiffFileTree } from "../diffs/DiffFileTree";
import { getDiffHeaderFileKey } from "../diffs/diffHeaderClick";
import { FileExplorerPane } from "../files/FileExplorerPane";
import { useCodeViewFileReveal } from "../diffs/useCodeViewFileReveal";
import { useCodeViewScrollRestore } from "../diffs/useCodeViewScrollRestore";
import { useHideTestFiles } from "../diffs/useHideTestFiles";
import { diffFileTreeEntries, orderDiffFilesLikeTree } from "../diffs/diffFileTree.logic";
import { StyledDiffCodeView } from "../diffs/StyledDiffCodeView";
import { Button, InlineButton } from "../ui/button";
import { MorphIcon } from "~/components/MorphIcon";
import { Checkbox } from "../ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/menu";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

import {
  explainUnanchoredReviewSelection,
  getReviewPositionAnchor,
  PendingReviewCommentCard,
  ReviewThreadCard,
  toViewerSide,
} from "./PullRequestReviewAnnotation";
import { pullRequestCompletionScope } from "./PullRequestMarkdownTextarea";
import {
  getFileViewedRange,
  isFileDiffCollapsed,
  isLineInFileDiff,
  toggleFileDiffFoldForViewed,
  type DiffFoldOverride,
} from "./pullRequestDiff.logic";
import { PullRequestDiffStat, PullRequestMetaLine } from "./pullRequestPresentation";
import { PullRequestDiffUnavailableState } from "./PullRequestDiffUnavailableState";
import { usePullRequestFilesViewed } from "./usePullRequestFilesViewed";
import {
  nextPendingReviewCommentId,
  pullRequestReviewKey,
  usePendingReviewComments,
  usePullRequestReviewStore,
  type PendingReviewComment,
} from "./pullRequestReviewStore";

import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { TooltipPath } from "../ui/tooltip";

interface ReviewAnnotationGroup {
  readonly threads: ReadonlyArray<PullRequestReviewThread>;
  readonly pending: ReadonlyArray<PendingReviewComment>;
  readonly draft: DraftAnchor | null;
}

interface ReviewDiffItem extends CodeViewDiffItem<ReviewAnnotationGroup> {
  readonly viewed: boolean;
  readonly stale: boolean;
  readonly additions: number;
  readonly deletions: number;
}

function isReviewDiffItem(item: CodeViewItem<ReviewAnnotationGroup>): item is ReviewDiffItem {
  return item.type === "diff" && "viewed" in item;
}

type ReviewAnnotation = DiffLineAnnotation<ReviewAnnotationGroup>;

const COMMIT_PAGE_SIZE = 10;

const PULL_REQUEST_FILE_TREE_STORAGE_KEY = "t3code.pullRequestFileTreeOpen";

interface DiffSlice {
  readonly source: PullRequestDiffResult;
  readonly cursor: string | null;
  readonly patch: string;
  readonly truncated: boolean;
  readonly nextCursor: string | null;
  readonly omittedFileStats: ReadonlyArray<PullRequestOmittedFileStat>;
}

// Show host counts outside the shadow root; hunk totals are zero when hosts withhold hunks.
const REPLACE_FILE_COUNTS_CSS = `
[data-diffs-header] [data-additions-count],
[data-diffs-header] [data-deletions-count] {
  display: none !important;
}`;

const NO_SLICES: ReadonlyArray<DiffSlice> = [];

// Query results outlive the panel's slices, so their parses survive closing and reopening
// without retaining anything beyond the query cache's lifetime.
const sliceParses = new WeakMap<PullRequestDiffResult, Map<string, RenderablePatch | null>>();

function parseSlice(slice: DiffSlice, cacheKey: string, ignoreWhitespace: boolean) {
  let parses = sliceParses.get(slice.source);
  if (parses === undefined) {
    parses = new Map();
    sliceParses.set(slice.source, parses);
  }
  if (parses.has(cacheKey)) return parses.get(cacheKey) ?? null;
  const parsed = getRenderablePatch(slice.patch, cacheKey, {
    compactPartialHunkOffsets: true,
    ignoreWhitespace,
  });
  parses.set(cacheKey, parsed);
  return parsed;
}

type DiffModel = {
  readonly parsedSlices: ReadonlyArray<RenderablePatch | null>;
  readonly loadedFiles: ReadonlyArray<Extract<RenderablePatch, { kind: "files" }>["files"][number]>;
  readonly sourceFileStats: ReadonlyMap<string, ReturnType<typeof getDiffLineStat>>;
};
const diffModels = new WeakMap<ReadonlyArray<DiffSlice>, Map<string, DiffModel>>();
const patchHashes = new WeakMap<DiffSlice, number>();

// Hashing, ordering and counting every file of a huge pull request costs a second, and the tab
// renders far more often than its slices change, so the model is kept per slice list.
function diffModel(
  slices: ReadonlyArray<DiffSlice>,
  keyPrefix: string,
  ignoreWhitespace: boolean,
): DiffModel {
  let models = diffModels.get(slices);
  if (models === undefined) diffModels.set(slices, (models = new Map()));
  const cached = models.get(keyPrefix);
  if (cached !== undefined) return cached;
  const parsedSlices = slices.map((slice) => {
    let hash = patchHashes.get(slice);
    if (hash === undefined) patchHashes.set(slice, (hash = fnv1a32(slice.patch)));
    // The cache key carries the theme, which the tokenizer caches against, and the patch's
    // hash: a refreshed page reuses its cursor, so position alone would return a stale parse.
    return parseSlice(slice, `${keyPrefix}:${slice.cursor ?? "first"}:${hash}`, ignoreWhitespace);
  });
  const model: DiffModel = {
    parsedSlices,
    loadedFiles: orderDiffFilesLikeTree(
      parsedSlices.flatMap((parsed) =>
        parsed?.kind === "files" ? orderDiffFiles(parsed.files) : [],
      ),
    ),
    sourceFileStats: new Map(
      parsedSlices.flatMap((parsed) =>
        parsed?.kind === "files"
          ? parsed.files.map(
              (file, index) =>
                [
                  buildFileDiffRenderKey(file),
                  getDiffLineStat([parsed.sourceFiles[index] ?? file]),
                ] as const,
            )
          : [],
      ),
    ),
  };
  models.set(keyPrefix, model);
  return model;
}

const threadsByPathCache = new WeakMap<
  ReadonlyArray<PullRequestReviewThread>,
  ReadonlyMap<string, ReadonlyArray<PullRequestReviewThread>>
>();

function reviewThreadsByPath(threads: ReadonlyArray<PullRequestReviewThread>) {
  let byPath = threadsByPathCache.get(threads);
  if (byPath === undefined) {
    const grouped = new Map<string, PullRequestReviewThread[]>();
    for (const thread of threads) {
      const list = grouped.get(thread.path);
      if (list) list.push(thread);
      else grouped.set(thread.path, [thread]);
    }
    threadsByPathCache.set(threads, (byPath = grouped));
  }
  return byPath;
}

const FileCollapseToggle = memo(function FileCollapseToggle({
  fileKey,
  collapsed,
  onToggle,
}: {
  readonly fileKey: string;
  readonly collapsed: boolean;
  readonly onToggle: (fileKey: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <span className="inline-flex min-w-0 mr-1">
      <Button
        size="icon-micro"
        variant="ghost-muted"
        data-diff-file-key={fileKey}
        aria-expanded={!collapsed}
        aria-label={collapsed ? t("Expand diff") : t("Collapse diff")}
        onClick={(event) => {
          event.stopPropagation();
          onToggle(fileKey);
        }}
      >
        <MorphIcon className="size-4" icon={collapsed ? ChevronRight : ChevronDown} />
      </Button>
    </span>
  );
});

const FileHeaderMetadata = memo(function FileHeaderMetadata({
  fileKey,
  enabled,
  viewed,
  stale,
  additions,
  deletions,
  onViewedChange,
}: {
  readonly fileKey: string;
  readonly enabled: boolean;
  readonly viewed: boolean;
  readonly stale: boolean;
  readonly additions: number;
  readonly deletions: number;
  readonly onViewedChange: (fileKey: string, viewed: boolean, extendRange: boolean) => void;
}) {
  const { t } = useTranslation();
  const stat = (
    <PullRequestDiffStat
      additions={additions}
      deletions={deletions}
      className="font-mono text-2xs"
    />
  );
  if (!enabled) return stat;
  return (
    <span className="flex items-center gap-3">
      {stat}
      <label
        data-viewed-toggle=""
        className="flex h-8 cursor-pointer select-none items-center gap-1.5 text-2xs text-muted-foreground max-sm:h-11 max-sm:min-w-11 max-sm:justify-center"
        onClick={(event) => event.stopPropagation()}
      >
        <Checkbox
          aria-label={stale ? t("Changed") : t("Viewed")}
          checked={viewed}
          onCheckedChange={(next, details) =>
            onViewedChange(
              fileKey,
              next === true,
              "shiftKey" in details.event && details.event.shiftKey === true,
            )
          }
        />
        {stale ? (
          <SharedTooltipTrigger
            render={<span className="text-warning-foreground" />}
            side="bottom"
            label={t("This file has been pushed to since you marked it viewed.")}
          >
            {t("Changed")}
          </SharedTooltipTrigger>
        ) : (
          <span className="@max-xs:hidden">{t("Viewed")}</span>
        )}
      </label>
    </span>
  );
});

interface MutableAnnotationGroup {
  readonly side: PullRequestDiffSide;
  readonly line: number;
  readonly threads: PullRequestReviewThread[];
  readonly pending: PendingReviewComment[];
  draft: DraftAnchor | null;
}

interface DraftAnchor {
  // A refresh re-keys every file's render key, so the draft finds its file by identity and content.
  readonly identityKey: string;
  readonly fileVersion: number;
  readonly path: string;
  readonly oldPath: string | null;
  readonly position: PullRequestReviewPosition;
  readonly startPosition?: PullRequestReviewPosition;
  readonly range: SelectedLineRange;
}

// The viewer remounts a file's annotations when a refresh re-keys it, so draft text lives outside.
const draftCommentTexts = new WeakMap<DraftAnchor, string>();

function PullRequestDraftCommentAnnotation({
  draft,
  ...props
}: Omit<ComponentProps<typeof DiffCommentAnnotation>, "text" | "onTextChange"> & {
  readonly draft: DraftAnchor;
}) {
  const [text, setText] = useState(() => draftCommentTexts.get(draft) ?? "");
  return (
    <DiffCommentAnnotation
      {...props}
      text={text}
      onTextChange={(next) => {
        setText(next);
        draftCommentTexts.set(draft, next);
      }}
    />
  );
}

export interface PullRequestAgentSelectionInput {
  readonly comment: ReviewCommentContext;
  readonly request: string;
}

function isRemovedLine(fileDiff: FileDiffMetadata, oldLine: number): boolean {
  return fileDiff.hunks.some((hunk) => {
    let next = hunk.deletionStart;
    return hunk.hunkContent.some((content) => {
      const count = content.type === "context" ? content.lines : content.deletions;
      const removed = content.type === "change" && oldLine >= next && oldLine < next + count;
      next += count;
      return removed;
    });
  });
}

// Session-only: switching threads unmounts the panel, and the Code tab comes back as it was left.
interface SavedCodeTabFolds {
  readonly toggledFiles: ReadonlySet<string>;
  readonly foldOverride: DiffFoldOverride;
  readonly keptViewedPaths: ReadonlySet<string>;
}
const EMPTY_SAVED_FOLDS: SavedCodeTabFolds = {
  toggledFiles: new Set(),
  foldOverride: null,
  keptViewedPaths: new Set(),
};
const foldsByScopeKey = new Map<string, SavedCodeTabFolds>();

function PullRequestCodeTab({
  scrollerRef,
  environmentId,
  threadRef = null,
  reference,
  detail,
  selectedCommitOid,
  onSelectedCommitChange,
  pendingFinding,
  fixFindingLabel,
  onFixFinding,
  onAddToChat,
  onAddToAgentSelection,
  onRefresh,
  refreshToken = 0,
  backgroundRefreshToken = 0,
  revealRequest = null,
  revealUrl,
  onRevealSettled,
}: {
  scrollerRef: (node: HTMLDivElement | null) => void;
  environmentId: EnvironmentId;
  threadRef?: ScopedThreadRef | null;
  reference: PullRequestRef;
  detail: PullRequestDetailView;
  selectedCommitOid: string | null;
  onSelectedCommitChange: (oid: string | null) => void;
  pendingFinding?: string | null;
  fixFindingLabel?: string;
  onFixFinding?: (finding: PullRequestFinding) => void;

  onAddToChat?: (subject: PullRequestChatSubject) => void;
  onAddToAgentSelection?: (input: PullRequestAgentSelectionInput) => void;
  onRefresh: () => void;
  refreshToken?: number;
  backgroundRefreshToken?: number;
  revealUrl?: string | undefined;
  onRevealSettled?: ((url: string) => void) | undefined;
  revealRequest?: {
    readonly path: string;
    readonly nonce: number;
    readonly range?: SelectedLineRange;
  } | null;
}) {
  const { t } = useTranslation();
  const resolvedFixFindingLabel = fixFindingLabel ?? t("Fix in a thread");
  const resolvedTheme = useRenderedAppearance();
  const diffThemeName = useDiffThemeName(resolvedTheme);
  // Initialize the shared tokenizer and workers while the diff request is still pending.
  const workerPoolReady = useDiffWorkerPoolReady(useDiffWorkerPool());
  const settings = useClientSettings((settings) => ({
    diffFilesCollapsed: settings.diffFilesCollapsed,
    diffIgnoreWhitespace: settings.diffIgnoreWhitespace,
    diffLayout: settings.diffLayout,
    wordWrap: settings.wordWrap,
  }));
  const referenceKey = pullRequestReviewKey(reference);
  // A commit opened from the timeline or left selected across a force-push may no longer be
  // part of the pull request; read it as "All commits" instead of requesting its diff.
  const commit =
    selectedCommitOid !== null && detail.commits.some((entry) => entry.oid === selectedCommitOid)
      ? selectedCommitOid
      : null;
  const scopeKey = JSON.stringify([environmentId, referenceKey, commit]);
  const [toggledFiles, setToggledFilesState] = useState<ReadonlySet<string>>(
    () => (foldsByScopeKey.get(scopeKey) ?? EMPTY_SAVED_FOLDS).toggledFiles,
  );
  const [lastViewedFileKey, setLastViewedFileKey] = useState<string | null>(null);
  const [visibleCommitCount, setVisibleCommitCount] = useState(COMMIT_PAGE_SIZE);
  const [foldOverride, setFoldOverrideState] = useState<DiffFoldOverride>(
    () => (foldsByScopeKey.get(scopeKey) ?? EMPTY_SAVED_FOLDS).foldOverride,
  );
  const effectiveFoldOverride =
    foldOverride ?? (settings.diffFilesCollapsed ? "folded" : "expanded");
  const diffLayout = settings.diffLayout;
  const [wordWrap, setWordWrap] = useState(settings.wordWrap);
  const [ignoreWhitespaceOverride, setIgnoreWhitespaceOverride] = useState<boolean | null>(null);
  const ignoreWhitespace = ignoreWhitespaceOverride ?? settings.diffIgnoreWhitespace;
  const [fileTreeOpen, setFileTreeOpen] = useLocalStorage(
    PULL_REQUEST_FILE_TREE_STORAGE_KEY,
    false,
    Schema.Boolean,
  );
  const [hideTestFiles, setHideTestFiles] = useHideTestFiles();
  const [hideViewedFiles, setHideViewedFiles] = useLocalStorage(
    "cox.pullRequestHideViewedFiles",
    false,
    Schema.Boolean,
  );
  const [keptViewedPaths, setKeptViewedPathsState] = useState<ReadonlySet<string>>(
    () => (foldsByScopeKey.get(scopeKey) ?? EMPTY_SAVED_FOLDS).keptViewedPaths,
  );
  const updateSavedFolds = (patch: Partial<SavedCodeTabFolds>) => {
    const prev = foldsByScopeKey.get(scopeKey) ?? EMPTY_SAVED_FOLDS;
    foldsByScopeKey.set(scopeKey, { ...prev, ...patch });
  };
  const setToggledFiles = (
    update: ReadonlySet<string> | ((current: ReadonlySet<string>) => ReadonlySet<string>),
  ) =>
    setToggledFilesState((current) => {
      const next = typeof update === "function" ? update(current) : update;
      updateSavedFolds({ toggledFiles: next });
      return next;
    });
  const setFoldOverride = (next: DiffFoldOverride) => {
    setFoldOverrideState(next);
    updateSavedFolds({ foldOverride: next });
  };
  const setKeptViewedPaths = (
    update: ReadonlySet<string> | ((current: ReadonlySet<string>) => ReadonlySet<string>),
  ) =>
    setKeptViewedPathsState((current) => {
      const next = typeof update === "function" ? update(current) : update;
      updateSavedFolds({ keptViewedPaths: next });
      return next;
    });
  const [selectedLines, setSelectedLines] = useState<{
    id: string;
    range: SelectedLineRange;
  } | null>(null);
  const [draft, setDraft] = useState<DraftAnchor | null>(null);
  const [threadPending, setThreadPending] = useState(false);
  const [orphansOpen, setOrphansOpen] = useState(false);
  // Scope slices before reset to prevent using a previous pull request's data or cursor.
  const [sliceState, setSliceState] = useState<{
    readonly key: string;
    readonly cursor: string | null;
    readonly slices: ReadonlyArray<DiffSlice>;
  }>({ key: "", cursor: null, slices: NO_SLICES });

  // The panel keeps this mounted across pull requests, so an open composer would otherwise
  // survive the switch and attach its comment to whichever one is on screen when it is sent.
  const [stateScopeKey, setStateScopeKey] = useState(scopeKey);
  if (stateScopeKey !== scopeKey) {
    const saved = foldsByScopeKey.get(scopeKey) ?? EMPTY_SAVED_FOLDS;
    setStateScopeKey(scopeKey);
    setLastViewedFileKey(null);
    setKeptViewedPathsState(saved.keptViewedPaths);
    setDraft(null);
    setSelectedLines(null);
    setToggledFilesState(saved.toggledFiles);
    setFoldOverrideState(saved.foldOverride);
    setVisibleCommitCount(COMMIT_PAGE_SIZE);
    setOrphansOpen(false);
    setSliceState({ key: scopeKey, cursor: null, slices: NO_SLICES });
  }

  const loadedSlices = sliceState.key === scopeKey ? sliceState.slices : NO_SLICES;
  const cursor = sliceState.key === scopeKey ? sliceState.cursor : null;
  const diffQuery = useEnvironmentQuery(
    pullRequestEnvironment.diff({
      environmentId,
      input: {
        ...reference,
        ...(cursor === null ? {} : { cursor }),
        ...(commit === null ? {} : { commit }),
      },
    }),
  );
  const [appliedPage, setAppliedPage] = useState<{
    readonly data: typeof diffQuery.data;
    readonly cursor: string | null;
    readonly scopeKey: string;
  } | null>(null);
  const data = diffQuery.data;
  if (
    data !== null &&
    (appliedPage?.data !== data ||
      appliedPage.cursor !== cursor ||
      appliedPage.scopeKey !== scopeKey)
  ) {
    setAppliedPage({ data, cursor, scopeKey });
    setSliceState((previous) => {
      const slices = previous.key === scopeKey ? previous.slices : NO_SLICES;
      const next = {
        source: data,
        cursor,
        patch: data.patch,
        truncated: data.truncated,
        nextCursor: data.nextCursor,
        omittedFileStats: data.omittedFileStats ?? [],
      };
      const index = slices.findIndex((slice) => slice.cursor === cursor);
      if (index === -1) {
        return { key: scopeKey, cursor, slices: [...slices, next] };
      }
      const existing = slices[index];
      if (
        existing !== undefined &&
        existing.patch === next.patch &&
        existing.truncated === next.truncated &&
        existing.nextCursor === next.nextCursor &&
        existing.omittedFileStats.length === next.omittedFileStats.length &&
        existing.omittedFileStats.every((file, index) => {
          const refreshed = next.omittedFileStats[index];
          return (
            refreshed !== undefined &&
            refreshed.path === file.path &&
            refreshed.additions === file.additions &&
            refreshed.deletions === file.deletions
          );
        })
      ) {
        return previous;
      }
      // Drop later slices when replacing a changed page; their cursors target the old diff.
      return { key: scopeKey, cursor, slices: [...slices.slice(0, index), next] };
    });
  }
  const refreshFirstDiffPage = useAtomRefresh(
    pullRequestEnvironment.diff({
      environmentId,
      input: { ...reference, ...(commit === null ? {} : { commit }) },
    }),
  );
  const pendingComments = usePendingReviewComments(reference);
  const addComment = usePullRequestReviewStore((store) => store.addComment);
  const removeComment = usePullRequestReviewStore((store) => store.removeComment);
  const replyToThread = useAtomCommand(pullRequestEnvironment.replyToThread, {
    reportFailure: false,
  });
  const setThreadResolution = useAtomCommand(pullRequestEnvironment.setThreadResolution, {
    reportFailure: false,
  });
  const updateComment = useAtomCommand(pullRequestEnvironment.updateComment, {
    reportFailure: false,
  });
  const loadThreadComments = useAtomCommand(pullRequestEnvironment.threadComments, {
    reportFailure: false,
  });
  const getDiffFileContents = useAtomCommand(pullRequestEnvironment.diffFileContents);

  const viewedFilesStore = detail.capabilities.viewedFiles;
  const filesViewed = usePullRequestFilesViewed({
    environmentId,
    reference,
    enabled: viewedFilesStore !== undefined,
  });
  const {
    setViewed,
    refresh: refreshFilesViewed,
    enabled: filesViewedEnabled,
    isViewed: isFileViewed,
    isStale: isFileViewedStale,
  } = filesViewed;
  const appliedRefreshToken = useRef(refreshToken);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a new refresh token clears loaded slices and refetches the first diff page and viewed files
  useEffect(() => {
    if (appliedRefreshToken.current === refreshToken) return;
    appliedRefreshToken.current = refreshToken;
    setSliceState({ key: scopeKey, cursor: null, slices: NO_SLICES });
    // An equal refetch keeps the answer's identity, so the emptied slices refill only if the
    // applied page is forgotten too.
    setAppliedPage(null);
    refreshFirstDiffPage();
    refreshFilesViewed();
  }, [refreshToken, scopeKey, refreshFirstDiffPage, refreshFilesViewed]);
  const appliedBackgroundRefreshToken = useRef(backgroundRefreshToken);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a background refresh token refetches the first diff page and viewed files while keeping slices
  useEffect(() => {
    if (appliedBackgroundRefreshToken.current === backgroundRefreshToken) return;
    appliedBackgroundRefreshToken.current = backgroundRefreshToken;
    // Keeping slices mounted preserves scroll; the page merge invalidates changed pages.
    setSliceState((previous) => ({ ...previous, cursor: null }));
    refreshFirstDiffPage();
    refreshFilesViewed();
  }, [backgroundRefreshToken, refreshFirstDiffPage, refreshFilesViewed]);

  const codeViewReveal = useCodeViewFileReveal();
  const answeredRevealNonce = useRef<number | null>(null);

  const loadDiffFiles = createPullRequestDiffFileContentsLoader(getDiffFileContents, {
    environmentId,
    reference,
    commit,
    cacheKey: `pull-request:${referenceKey}:${detail.updatedAt}:${commit ?? "all"}`,
  });
  const completionScope = pullRequestCompletionScope(detail, environmentId, reference);
  const hostReview = detail.capabilities.review;
  const review = {
    inlineComment: hostReview.inlineComment && detail.viewerPermissions.comment,
    reply: hostReview.reply && detail.viewerPermissions.comment,
    resolve: hostReview.resolve && detail.viewerPermissions.resolve,
  };
  const canCommentOnLines = review.inlineComment && commit === null;
  const rangeComments = hostReview.rangeComment === true;
  // Agent context is local, so it does not require host comment permission.
  const canSelectLines =
    commit === null && (review.inlineComment || onAddToAgentSelection !== undefined);
  const { parsedSlices, loadedFiles, sourceFileStats } = diffModel(
    loadedSlices,
    `pull-request:${scopeKey}:${resolvedTheme}:${ignoreWhitespace}`,
    ignoreWhitespace,
  );
  const testFileCount = loadedFiles.filter((file) =>
    isTestChangedFile(resolveFileDiffPath(file)),
  ).length;
  // A requested file stays visible so a jump to a hidden test still lands.
  const linkAnchor = parsePullRequestAnchor(revealUrl);
  const linkedFile =
    linkAnchor?.kind === "diff"
      ? loadedFiles.find((file) =>
          pullRequestDiffPathMatches(linkAnchor.digest, resolveFileDiffPath(file)),
        )
      : undefined;
  const pendingLinkPath = linkedFile ? resolveFileDiffPath(linkedFile) : null;
  const [revealedLink, setRevealedLink] = useState<{ scope: string; path: string } | null>(null);
  const linkPath = pendingLinkPath ?? (revealedLink?.scope === scopeKey ? revealedLink.path : null);
  const filesWithTestsFilter = hideTestFiles
    ? loadedFiles.filter((file) => {
        const path = resolveFileDiffPath(file);
        return path === revealRequest?.path || path === linkPath || !isTestChangedFile(path);
      })
    : loadedFiles;
  const hiddenTestFileCount = loadedFiles.length - filesWithTestsFilter.length;
  const filterViewed = filesViewedEnabled && hideViewedFiles;
  const files = filterViewed
    ? filesWithTestsFilter.filter((file) => {
        const path = resolveFileDiffPath(file);
        return (
          !isFileViewed(path) ||
          path === revealRequest?.path ||
          path === linkPath ||
          keptViewedPaths.has(path) ||
          buildFileDiffIdentityKey(file) === draft?.identityKey
        );
      })
    : filesWithTestsFilter;
  const hiddenViewedCount = filesWithTestsFilter.length - files.length;
  const nextCursor = loadedSlices.at(-1)?.nextCursor ?? null;
  const draftFile =
    draft === null
      ? undefined
      : loadedFiles.find((file) => buildFileDiffIdentityKey(file) === draft.identityKey);
  const draftFileKey =
    draftFile !== undefined && buildFileDiffContentVersion(draftFile) === draft?.fileVersion
      ? buildFileDiffRenderKey(draftFile)
      : null;
  if (draft !== null && draftFileKey === null) {
    // Never attach the draft to lines of a changed file; one missing mid-refresh may come back.
    if (draftFile !== undefined || (loadedSlices.length > 0 && nextCursor === null)) {
      setDraft(null);
      setSelectedLines(null);
    }
  }
  const filePaths = files.map((file) => resolveFileDiffPath(file));
  const omittedFileStats = new Map(
    loadedSlices.flatMap((slice) =>
      slice.omittedFileStats.map((file) => [file.path, file] as const),
    ),
  );
  const fileTreeEntries = diffFileTreeEntries(files);
  const threadsByPath = reviewThreadsByPath(detail.reviewThreads);
  // File membership does not guarantee a rendered hunk for the thread.
  const placedThreadIds = (() => {
    const placed = new Set<string>();
    // Commit diffs use different line coordinates; list conversations separately.
    if (commit !== null) return placed;
    for (const file of files) {
      for (const thread of threadsByPath.get(resolveFileDiffPath(file)) ?? []) {
        if (thread.line !== null && isLineInFileDiff(file, thread.side, thread.line)) {
          placed.add(thread.id);
        }
      }
    }
    return placed;
  })();

  const annotatedFiles = files.map((fileDiff) => {
    const fileKey = buildFileDiffRenderKey(fileDiff);
    const path = resolveFileDiffPath(fileDiff);
    const groups = new Map<string, MutableAnnotationGroup>();
    const groupAt = (side: PullRequestDiffSide, line: number) => {
      const key = `${side}:${line}`;
      const existing = groups.get(key);
      if (existing) return existing;
      const created: MutableAnnotationGroup = {
        side,
        line,
        threads: [],
        pending: [],
        draft: null,
      };
      groups.set(key, created);
      return created;
    };

    for (const thread of threadsByPath.get(path) ?? []) {
      if (thread.line === null || !placedThreadIds.has(thread.id)) continue;
      groupAt(thread.side, thread.line).threads.push(thread);
    }
    if (commit === null) {
      for (const comment of pendingComments) {
        if (comment.path !== path) continue;
        const anchor = getReviewPositionAnchor(comment.position);
        groupAt(anchor.side, anchor.line).pending.push(comment);
      }
    }
    if (draft !== null && draftFileKey === fileKey) {
      const anchor = getReviewPositionAnchor(draft.position);
      groupAt(anchor.side, anchor.line).draft = draft;
    }

    const annotations: ReviewAnnotation[] = [...groups.values()].map((group) => ({
      side: toViewerSide(group.side),
      lineNumber: group.line,
      metadata: { threads: group.threads, pending: group.pending, draft: group.draft },
    }));
    return {
      fileKey,
      path,
      fileDiff,
      annotations,
      // The viewer redraws annotations only when their version changes.
      annotationsVersion: fnv1a32(
        annotations
          .map(
            ({ side, lineNumber, metadata }) =>
              `${side}:${lineNumber}:${metadata.draft ? "d" : ""}:${metadata.pending
                .map((comment) => `${comment.id}:${comment.body}`)
                .join(",")}:${metadata.threads
                .map(
                  (thread) =>
                    `${thread.id}:${thread.isResolved ? "r" : ""}:${
                      thread.isOutdated ? "o" : ""
                    }:${thread.commentCount ?? ""}:${thread.nextCommentsCursor ?? ""}:${thread.comments
                      .map(
                        (comment) =>
                          `${comment.id}:${comment.author?.login ?? ""}:${comment.createdAt}:${comment.body}:${(
                            comment.reactions ?? []
                          )
                            .map((r) => `${r.content}:${r.count}:${r.viewerHasReacted ? "v" : ""}`)
                            .join(",")}`,
                      )
                      .join(";")}`,
                )
                .join(",")}`,
          )
          .join("|"),
      ),
    };
  });

  const withheldContent =
    loadedSlices.some((slice) => slice.truncated) ||
    parsedSlices.some((parsed) => parsed?.kind === "raw");
  // Keep the sentinel until all pages load; returning raw slices early would stop pagination.
  const rawSlices =
    nextCursor === null
      ? parsedSlices.flatMap((parsed) => (parsed?.kind === "raw" ? [parsed] : []))
      : [];
  const rawSlicesView =
    files.length === 0 && rawSlices.length > 0 ? (
      <div className="space-y-4 px-4 py-5">
        {rawSlices.map((slice) => (
          <div key={`${slice.reason}:${slice.text.slice(0, 64)}`} className="space-y-2">
            <p className="text-xs text-muted-foreground">{slice.reason}</p>
            <pre className="whitespace-pre-wrap break-words font-mono text-xs">{slice.text}</pre>
          </div>
        ))}
      </div>
    ) : null;
  const unstructured =
    rawSlices.length === 0 ? null : (
      <div className="space-y-4 border-t border-border/60 px-4 py-5">
        {rawSlices.map((slice) => (
          <div key={`${slice.reason}:${slice.text.slice(0, 64)}`} className="space-y-2">
            <p className="text-xs text-muted-foreground">{slice.reason}</p>
            <pre className="whitespace-pre-wrap break-words font-mono text-xs">{slice.text}</pre>
          </div>
        ))}
      </div>
    );

  const items: ReviewDiffItem[] = annotatedFiles.map(
    ({ fileKey, path, fileDiff, annotations, annotationsVersion }) => {
      const collapsed = isFileDiffCollapsed(
        buildFileDiffIdentityKey(fileDiff),
        effectiveFoldOverride,
        toggledFiles,
      );
      const viewed = isFileViewed(path);
      const stale = isFileViewedStale(path);
      let { additions, deletions } = sourceFileStats.get(fileKey) ?? getDiffLineStat([fileDiff]);
      if (additions === 0 && deletions === 0) {
        const withheld = omittedFileStats.get(path);
        if (withheld) ({ additions, deletions } = withheld);
      }
      const viewedMark = filesViewedEnabled ? `e${viewed ? "v" : ""}${stale ? "s" : ""}` : "";
      return {
        id: fileKey,
        type: "diff" as const,
        fileDiff,
        annotations,
        collapsed,
        viewed,
        stale,
        additions,
        deletions,
        version: fnv1a32(
          `${collapsed ? "1" : "0"}:${viewedMark}:${additions}:${deletions}:${annotationsVersion}`,
        ),
      };
    },
  );
  const fileKeys = items.map((item) => item.id);
  const collapsedFileKeys = new Set(
    items.filter((item) => item.collapsed === true).map((item) => item.id),
  );
  const allFilesCollapsed = areAllDiffFilesCollapsed(fileKeys, collapsedFileKeys);

  // Do not re-arm the visible sentinel after failure; it would retry indefinitely.
  const canLoadNextSlice =
    nextCursor !== null &&
    nextCursor !== cursor &&
    !diffQuery.isPending &&
    diffQuery.error === null;
  const loadNextSlice = () => {
    if (nextCursor === null) return;
    setSliceState((previous) => ({ ...previous, cursor: nextCursor }));
  };
  const codeViewScroll = useCodeViewScrollRestore(
    scopeKey,
    loadedSlices.length > 0 && nextCursor === null,
    canLoadNextSlice ? loadNextSlice : null,
  );
  const attachCodeView = useStableCallback(
    (handle: CodeViewHandle<ReviewAnnotationGroup, undefined> | null) => {
      codeViewScroll.attach(handle);
      codeViewReveal.attach(handle);
    },
  );
  const sentinelRef = (node: HTMLDivElement | null) => {
    if (node === null || !canLoadNextSlice) return;
    return observeIntersection(
      node,
      (entry) => {
        if (entry.isIntersecting) loadNextSlice();
      },
      { rootMargin: "240px" },
    );
  };

  const foldKeyByItem = new Map(
    items.map((item) => [item.id, buildFileDiffIdentityKey(item.fileDiff)]),
  );
  const toggleFile = useStableCallback((itemId: string) => {
    const fileKey = foldKeyByItem.get(itemId);
    if (fileKey === undefined) return;
    setToggledFiles((current) => {
      const next = new Set(current);
      if (next.has(fileKey)) next.delete(fileKey);
      else next.add(fileKey);
      return next;
    });
  });

  const changeViewed = (fileKey: string, viewed: boolean, extendRange: boolean) => {
    const range = getFileViewedRange(
      annotatedFiles,
      fileKey,
      extendRange ? lastViewedFileKey : null,
    );
    setLastViewedFileKey(fileKey);
    if (viewed && filterViewed) {
      setKeptViewedPaths((current) => new Set([...current, ...range.map((file) => file.path)]));
    }
    for (const file of range) {
      setViewed(file.path, viewed, commit === null ? file.fileDiff.newObjectId : undefined);
    }
    setToggledFiles((current) =>
      range.reduce(
        (next, file) =>
          toggleFileDiffFoldForViewed(
            buildFileDiffIdentityKey(file.fileDiff),
            viewed,
            effectiveFoldOverride,
            next,
          ),
        current,
      ),
    );
  };
  const setFileViewed = useStableCallback(changeViewed);

  const revealFile = (path: string, range?: SelectedLineRange) => {
    const item = items.find((candidate) => resolveFileDiffPath(candidate.fileDiff) === path);
    if (item === undefined) return;
    codeViewScroll.discard();
    // Unfold only: a second reveal before the unfold renders must not fold the file again.
    if (item.collapsed === true) {
      setToggledFiles((current) =>
        toggleFileDiffFoldForViewed(
          buildFileDiffIdentityKey(item.fileDiff),
          false,
          effectiveFoldOverride,
          current,
        ),
      );
    }
    codeViewReveal.request(item.id, range);
  };

  const toggleAllFiles = () => {
    codeViewScroll.discard();
    setFoldOverride(areAllDiffFilesCollapsed(fileKeys, collapsedFileKeys) ? "expanded" : "folded");
    setToggledFiles(new Set());
  };

  const orderedCommits =
    detail.provider === "github"
      ? detail.commits.toReversed()
      : orderByTime(detail.commits, (commit) => commit.committedDate, true);

  const beginComment = (
    range: SelectedLineRange | null,
    context: { item: CodeViewItem<ReviewAnnotationGroup> },
    explainInvalidSelection = false,
  ) => {
    if (!range || !canSelectLines) return;
    const item = context.item;
    if (item.type !== "diff") return;
    const file = files.find((candidate) => buildFileDiffRenderKey(candidate) === item.id);
    if (!file) return;
    // On a host without ranged comments a range collapses to its last line: one that silently
    // lost its first line there would be worse than one line.
    const path = resolveFileDiffPath(file);
    const previousPath = resolveFileDiffPreviousPath(file);
    const sourceFile = parsedSlices
      .flatMap((slice) => (slice?.kind === "files" ? slice.sourceFiles : []))
      .find((candidate) => resolveFileDiffPath(candidate) === path);
    const anchor =
      (sourceFile && resolveDiffReviewAnchor(sourceFile, range, rangeComments)) ??
      resolveDiffReviewAnchor(file, range, rangeComments);
    if (anchor === null) {
      if (explainInvalidSelection) explainUnanchoredReviewSelection();
      return;
    }
    setDraft({
      identityKey: buildFileDiffIdentityKey(file),
      fileVersion: buildFileDiffContentVersion(file),
      path,
      oldPath: previousPath === path ? null : previousPath,
      ...anchor,
      range,
    });
  };

  const finishDraft = (
    anchor: DraftAnchor,
    text: string,
    onFinish: (comment: ReviewCommentContext) => void,
  ) => {
    const comment =
      draftFile === undefined || draftFileKey === null
        ? null
        : buildDiffReviewComment({
            id: `pull-request-selection:${draftFileKey}:${anchor.range.start}:${anchor.range.end}`,
            sectionId: `pull-request:${detail.number}`,
            sectionTitle: `PR #${detail.number} review`,
            filePath: anchor.path,
            fileDiff: draftFile,
            range: anchor.range,
            text,
          });
    setDraft(null);
    setSelectedLines(null);
    if (comment !== null) onFinish(comment);
  };
  const finishSelection = useStableCallback(finishDraft);

  // Stable props preserve viewer portals during selection, typing, and review updates.
  const renderCodeViewFooter = () =>
    nextCursor === null ? null : (
      <div
        ref={sentinelRef}
        className="flex items-center justify-center gap-2 py-2 text-xs text-muted-foreground"
      >
        {diffQuery.error !== null ? (
          <>
            <span>{t("The rest of this diff could not be loaded.")}</span>
            <Button size="xs" variant="outline" onClick={() => diffQuery.refresh()}>
              {t("Retry")}
            </Button>
          </>
        ) : diffQuery.isPending ? (
          t("Loading more files...")
        ) : null}
      </div>
    );

  const renderHeaderPrefix = (item: CodeViewItem<ReviewAnnotationGroup>) => (
    <FileCollapseToggle
      fileKey={item.id}
      collapsed={item.collapsed === true}
      onToggle={toggleFile}
    />
  );

  const renderHeaderMetadata = (item: CodeViewItem<ReviewAnnotationGroup>) => {
    if (!isReviewDiffItem(item)) return null;
    return (
      <FileHeaderMetadata
        fileKey={item.id}
        enabled={filesViewedEnabled}
        viewed={item.viewed}
        stale={item.stale}
        additions={item.additions}
        deletions={item.deletions}
        onViewedChange={setFileViewed}
      />
    );
  };

  const diffViewOptions = {
    diffStyle: diffLayout === "split" ? ("split" as const) : ("unified" as const),
    lineDiffType: "none" as const,
    overflow: wordWrap ? ("wrap" as const) : ("scroll" as const),
    theme: diffThemeName,
    preferredHighlighter: PREFERRED_HIGHLIGHTER,
    themeType: resolvedTheme,
    stickyHeaders: true,
    loadDiffFiles: useStableCallback(loadDiffFiles),
    enableGutterUtility: canSelectLines && draft === null,
    enableLineSelection: canSelectLines && draft === null,
    onGutterUtilityClick: useStableCallback(beginComment),
    onLineSelectionEnd: useStableCallback(
      (range: SelectedLineRange | null, context: { item: CodeViewItem<ReviewAnnotationGroup> }) =>
        beginComment(range, context, true),
    ),
    onPostRender: useStableCallback(() => {
      codeViewScroll.flushAfterRender();
      codeViewReveal.flush();
    }),
  };

  const executeThreadCommand = async (
    label: string,
    run: () => Promise<{ readonly _tag: string }>,
  ): Promise<boolean> => {
    if (threadPending) return false;
    setThreadPending(true);
    const result = await run();
    setThreadPending(false);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: label });
      return false;
    }
    onRefresh();
    return true;
  };
  const runThreadCommand = useStableCallback(executeThreadCommand);

  const renderThreadCard = (thread: PullRequestReviewThread) => (
    <ReviewThreadCard
      // Host thread ids can collide across pull requests.
      key={`${reference.projectId}#${reference.number}:${thread.id}`}
      thread={thread}
      workspaceRoot={detail.workspaceRoot}
      canReply={review.reply}
      canResolve={review.resolve && canResolvePullRequestThread(detail, thread)}
      canReact={detail.capabilities.reactions === true}
      environmentId={environmentId}
      reference={reference}
      completionScope={completionScope}
      pending={threadPending}
      fixPending={pendingFinding === pullRequestFindingKey({ kind: "thread", thread })}
      fixLabel={resolvedFixFindingLabel}
      {...(onFixFinding ? { onFix: () => onFixFinding({ kind: "thread", thread }) } : {})}
      {...(onAddToChat
        ? { onAddToChat: (loaded) => onAddToChat({ kind: "thread", thread: loaded }) }
        : {})}
      onLoadMore={async (cursor): Promise<PullRequestThreadCommentsResult | null> => {
        const result = await loadThreadComments({
          environmentId,
          input: { ...reference, threadId: thread.id, cursor },
        });
        if (result._tag === "Failure") {
          toastManager.add({
            type: "error",
            title: translateCurrent("More comments could not be loaded"),
          });
          return null;
        }
        return result.value;
      }}
      onReply={(body) =>
        runThreadCommand(translateCurrent("Reply could not be posted"), () =>
          replyToThread({
            environmentId,
            input: { ...reference, threadId: thread.id, body },
          }),
        )
      }
      canEditComment={(comment) =>
        canEditPullRequestComment(detail, {
          author: comment.author,
          kind: "review-comment",
          canEdit: comment.canEdit,
        })
      }
      onEditComment={(commentId, body) =>
        runThreadCommand(translateCurrent("The comment could not be saved"), () =>
          updateComment({
            environmentId,
            input: { ...reference, commentId, kind: "review-comment", body },
          }),
        )
      }
      onToggleResolved={() =>
        void runThreadCommand(translateCurrent("The conversation could not be updated"), () =>
          setThreadResolution({
            environmentId,
            input: { ...reference, threadId: thread.id, resolved: !thread.isResolved },
          }),
        )
      }
      onReacted={onRefresh}
    />
  );

  const reviewKey = pullRequestReviewKey(reference);
  const renderAnnotation = (
    ...[
      {
        metadata: { threads, pending, draft },
      },
    ]: CodeViewAnnotationArgs<ReviewAnnotationGroup>
  ) => (
    <div className="py-1 font-sans text-foreground">
      {threads.map(renderThreadCard)}
      {pending.map((comment) => (
        <PendingReviewCommentCard
          key={comment.id}
          comment={comment}
          onRemove={() => removeComment(reviewKey, comment.id)}
        />
      ))}
      {draft && canSelectLines ? (
        <PullRequestDraftCommentAnnotation
          draft={draft}
          kind="draft"
          rangeLabel={`${draft.path}:${getReviewPositionAnchor(draft.position).line}`}
          completionScope={canCommentOnLines ? completionScope : null}
          submitLabel={canCommentOnLines ? t("Add to review") : t("Add to agent")}
          {...(canCommentOnLines && onAddToAgentSelection
            ? {
                secondaryAction: {
                  label: t("Add to agent"),
                  onAction: (text: string) =>
                    finishSelection(draft, text, (comment) =>
                      onAddToAgentSelection({ comment, request: text }),
                    ),
                },
              }
            : {})}
          onCancel={() => {
            setDraft(null);
            setSelectedLines(null);
          }}
          onComment={(body) => {
            if (!canCommentOnLines) {
              if (onAddToAgentSelection) {
                finishSelection(draft, body, (comment) =>
                  onAddToAgentSelection({ comment, request: body }),
                );
              }
              return;
            }
            addComment(reviewKey, {
              id: nextPendingReviewCommentId(),
              path: draft.path,
              ...(draft.oldPath === null ? {} : { oldPath: draft.oldPath }),
              ...(draft.startPosition === undefined ? {} : { startPosition: draft.startPosition }),
              position: draft.position,
              body,
            });
            setDraft(null);
            setSelectedLines(null);
          }}
        />
      ) : null}
    </div>
  );

  const selectedCommit = orderedCommits.find((entry) => entry.oid === commit);
  const scopeLabel = selectedCommit ? selectedCommit.messageHeadline : t("All commits");
  const reportedFileCount = selectedCommit ? selectedCommit.changedFiles : detail.changedFiles;
  const scopeFileCount = hideTestFiles || filterViewed ? 0 : (reportedFileCount ?? 0);
  const fileCount = Math.max(scopeFileCount, files.length);
  const fileCountSuffix =
    nextCursor !== null && (scopeFileCount === 0 || scopeFileCount < fileCount) ? "+" : "";
  const usePullRequestViewedCount =
    viewedFilesStore === "host" &&
    commit === null &&
    !hideTestFiles &&
    !filterViewed &&
    filesViewed.viewedCount <= fileCount;
  const viewedCount = usePullRequestViewedCount
    ? filesViewed.viewedCount
    : filePaths.filter(isFileViewed).length;
  const viewedCountSuffix =
    !usePullRequestViewedCount &&
    (nextCursor !== null || files.length < fileCount) &&
    viewedCount < filesViewed.viewedCount
      ? "+"
      : "";
  const hiddenTestFilesLabel =
    hiddenTestFileCount > 0
      ? hiddenTestFileCount === 1
        ? t("1 test file hidden")
        : t("{count} test files hidden", { count: hiddenTestFileCount })
      : null;
  const changeIgnoreWhitespace = (next: boolean) => {
    setIgnoreWhitespaceOverride(next);
    setDraft(null);
    setSelectedLines(null);
  };
  const toolbar = (
    <div className="@container flex h-10 min-h-10 shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-background px-4 text-xs text-muted-foreground">
      <div className="flex min-w-0 flex-1 items-center gap-3 overflow-x-clip">
        {orderedCommits.length > 0 ? (
          <DropdownMenu>
            <span className="inline-flex min-w-0 max-w-64 shrink-[999] [&>button]:min-w-0">
              <DropdownMenuTrigger
                render={<Button size="xs" variant="secondary" />}
                aria-label={t("Diff scope: {scope}", { scope: scopeLabel })}
              >
                <span className={cn("truncate", selectedCommit && "hidden @xl:inline")}>
                  {scopeLabel}
                </span>
                {selectedCommit ? (
                  <span className="truncate font-mono @xl:hidden">
                    {selectedCommit.oid.slice(0, 7)}
                  </span>
                ) : null}
                <ChevronDownIcon className="size-3.5 shrink-0 opacity-70" />
              </DropdownMenuTrigger>
            </span>
            <DropdownMenuContent align="start" width="diff">
              <DropdownMenuRadioGroup
                value={commit ?? "all"}
                onValueChange={(value) => onSelectedCommitChange(value === "all" ? null : value)}
              >
                <DropdownMenuRadioItem value="all" closeOnClick>
                  <span>{t("All commits")}</span>
                </DropdownMenuRadioItem>
                {orderedCommits.slice(0, visibleCommitCount).map((entry) => (
                  <DropdownMenuRadioItem key={entry.oid} value={entry.oid} closeOnClick>
                    <span className="flex items-center gap-2">
                      <SharedTooltipTrigger
                        render={
                          <span
                            className="min-w-0 truncate"
                            dir={textDirection(entry.messageHeadline)}
                          >
                            {entry.messageHeadline}
                          </span>
                        }
                        side="top"
                        label={entry.messageHeadline}
                      />
                      <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground">
                        {entry.oid.slice(0, 7)}
                      </span>
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
              {orderedCommits.length > visibleCommitCount ? (
                <DropdownMenuItem
                  closeOnClick={false}
                  onClick={() => setVisibleCommitCount((count) => count + COMMIT_PAGE_SIZE)}
                >
                  <span className="text-muted-foreground">
                    {t("Show more ({count} left)", {
                      count: orderedCommits.length - visibleCommitCount,
                    })}
                  </span>
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        <PullRequestMetaLine>
          <span className="flex shrink-0 items-center gap-1.5">
            <span className="tabular-nums">
              {fileCountSuffix === ""
                ? fileCount === 1
                  ? t("{count} file", { count: fileCount })
                  : t("{count} files", { count: fileCount })
                : t("{count}+ files", { count: fileCount })}
            </span>
            {hiddenTestFilesLabel !== null && (files.length > 0 || nextCursor !== null) ? (
              <span className="hidden items-center gap-1.5 @2xl:flex">
                <span aria-hidden className="text-muted-foreground/50">
                  ·
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="link"
                  onClick={() => setHideTestFiles(false)}
                >
                  {hiddenTestFilesLabel}
                </Button>
              </span>
            ) : null}
          </span>
          {filesViewed.enabled && files.length > 0 ? (
            <span className="flex min-w-0 items-center gap-1 tabular-nums">
              <span className="shrink-0">
                {viewedCount}
                {viewedCountSuffix} / {fileCount}
                {fileCountSuffix}
              </span>
              <span className="truncate">
                {viewedFilesStore === "environment"
                  ? t("viewed in {name}", { name: APP_BASE_NAME })
                  : t("viewed")}
              </span>
              {viewedFilesStore === "environment" ? (
                <SharedTooltipTrigger
                  render={<span className="flex shrink-0 items-center" />}
                  side="bottom"
                  label={t(
                    "This host keeps no shared record of which files you have read, so these ticks are kept by this environment. They follow you between the apps connected to it, but the host's own web UI will not show them.",
                  )}
                >
                  <InfoIcon
                    aria-label={t("These ticks are kept here, not on the host")}
                    className="text-muted-foreground size-3.5"
                  />
                </SharedTooltipTrigger>
              ) : null}
              {filesViewed.error !== null ? (
                <SharedTooltipTrigger
                  render={<span className="flex shrink-0 items-center" />}
                  side="bottom"
                  label={
                    <>
                      {t(
                        "The boxes below are whatever was last read, and empty if nothing has been read yet.",
                      )}{" "}
                      {filesViewed.error}
                    </>
                  }
                >
                  <TriangleAlertIcon
                    aria-label={t("Your ticks could not be read")}
                    className="size-3.5 text-warning-foreground"
                  />
                </SharedTooltipTrigger>
              ) : null}
              {filesViewed.truncated ? (
                <SharedTooltipTrigger
                  render={<span className="flex shrink-0 items-center" />}
                  side="bottom"
                  label={t(
                    "This change has more files than the host will report ticks for in one read, so the count is short and some boxes below start empty.",
                  )}
                >
                  <TriangleAlertIcon
                    aria-label={t("This count covers only part of the change")}
                    className="size-3.5 text-warning-foreground"
                  />
                </SharedTooltipTrigger>
              ) : null}
            </span>
          ) : null}
          {withheldContent ? (
            <SharedTooltipTrigger
              render={<span className="flex shrink-0 items-center" />}
              side="bottom"
              label={t(
                "The host withheld part of this diff: a binary file, or a change too large to inline.",
              )}
            >
              <TriangleAlertIcon
                aria-label={t("Some of this diff was not shown")}
                className="size-3.5 text-warning-foreground"
              />
            </SharedTooltipTrigger>
          ) : null}
          {commit !== null && review.inlineComment ? (
            <SharedTooltipTrigger
              render={<span className="flex shrink-0 items-center" />}
              side="bottom"
              label={t(
                "A comment is anchored to the whole change, so switch to All commits to write one.",
              )}
            >
              <MessageSquareOffIcon
                aria-label={t("Line comments are written from the whole change")}
                className="size-3.5"
              />
            </SharedTooltipTrigger>
          ) : null}
        </PullRequestMetaLine>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <DropdownMenu>
          <Tooltip>
            <span className="inline-flex min-w-0 @lg:hidden">
              <TooltipTrigger
                render={
                  <DropdownMenuTrigger
                    render={<Button size="icon-sm" variant="ghost" />}
                    aria-label={t("Diff options")}
                  />
                }
              >
                <Settings2Icon className="size-3.5" />
              </TooltipTrigger>
            </span>
            <TooltipPopup side="top">{t("Diff options")}</TooltipPopup>
          </Tooltip>
          <DropdownMenuContent align="end">
            <DropdownMenuCheckboxItem
              checked={ignoreWhitespace}
              onCheckedChange={(checked) => changeIgnoreWhitespace(checked)}
            >
              {t("Hide whitespace changes")}
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              checked={wordWrap}
              onCheckedChange={(checked) => setWordWrap(checked)}
            >
              {t("Wrap lines")}
            </DropdownMenuCheckboxItem>
            <DropdownMenuSeparator />
            <DropdownMenuRadioGroup
              value={diffLayout}
              onValueChange={(value) => {
                if (value === "stacked" || value === "split") {
                  updateClientSettings({ diffLayout: value });
                }
              }}
            >
              <DropdownMenuRadioItem value="stacked" closeOnClick>
                {t("Stacked")}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="split" closeOnClick>
                {t("Split")}
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <div className="hidden items-center gap-1 @lg:flex">
          <SharedTooltipTrigger
            render={
              <Toggle
                aria-label={
                  ignoreWhitespace ? t("Show whitespace changes") : t("Hide whitespace changes")
                }
                variant="ghost"
                size="sm"
                pressed={ignoreWhitespace}
                onPressedChange={(pressed) => changeIgnoreWhitespace(Boolean(pressed))}
              />
            }
            side="top"
            label={
              <>{ignoreWhitespace ? t("Show whitespace changes") : t("Hide whitespace changes")}</>
            }
          >
            <PilcrowIcon className="size-3.5" />
          </SharedTooltipTrigger>
          <span className="inline-flex min-w-0 shrink-0">
            <ToggleGroup
              aria-label={t("Diff layout")}
              variant="segmented"
              value={[diffLayout]}
              onValueChange={(value) => {
                const next = value[0];
                if (next === "stacked" || next === "split") {
                  updateClientSettings({ diffLayout: next });
                }
              }}
            >
              <Toggle aria-label={t("Stacked diff view")} value="stacked">
                <Rows3Icon className="size-3.5" />
              </Toggle>
              <Toggle aria-label={t("Split diff view")} value="split">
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
                size="sm"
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
        </div>
        {fileKeys.length > 0 ? (
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={allFilesCollapsed ? t("Expand all files") : t("Collapse all files")}
                onClick={toggleAllFiles}
              />
            }
            side="top"
            label={<>{allFilesCollapsed ? t("Expand all files") : t("Collapse all files")}</>}
          >
            <MorphIcon
              className="size-3.5"
              icon={allFilesCollapsed ? ChevronsUpDown : ChevronsDownUp}
            />
          </SharedTooltipTrigger>
        ) : null}
        {filesViewedEnabled && (filesViewed.viewedCount > 0 || hideViewedFiles) ? (
          <SharedTooltipTrigger
            render={
              <Toggle
                aria-label={hideViewedFiles ? t("Show viewed files") : t("Hide viewed files")}
                variant="ghost"
                size="sm"
                pressed={hideViewedFiles}
                onPressedChange={(pressed) => {
                  setKeptViewedPaths(new Set());
                  setHideViewedFiles(Boolean(pressed));
                }}
              />
            }
            side="top"
            label={hideViewedFiles ? t("Show viewed files") : t("Hide viewed files")}
          >
            <EyeOffIcon className="size-3.5" />
          </SharedTooltipTrigger>
        ) : null}
        {testFileCount > 0 ? (
          <SharedTooltipTrigger
            render={
              <Toggle
                aria-label={t("Hide test files")}
                variant="ghost"
                size="sm"
                pressed={hideTestFiles}
                onPressedChange={(pressed) => setHideTestFiles(Boolean(pressed))}
              />
            }
            side="top"
            label={hideTestFiles ? t("Show test files") : t("Hide test files")}
          >
            <FlaskConicalOffIcon className="size-3.5" />
          </SharedTooltipTrigger>
        ) : null}
        {fileKeys.length > 0 ? (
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
        ) : null}
      </div>
    </div>
  );
  // A file not loaded yet pages forward each time a slice arrives; once loaded, the viewer
  // positions it when it renders it.
  const answerReveal = useEffectEvent(() => {
    if (revealRequest === null || answeredRevealNonce.current === revealRequest.nonce) return;
    if (!items.some((item) => resolveFileDiffPath(item.fileDiff) === revealRequest.path)) {
      if (canLoadNextSlice) loadNextSlice();
      return;
    }
    answeredRevealNonce.current = revealRequest.nonce;
    revealFile(revealRequest.path, revealRequest.range);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the code view to a requested file once loaded, or pages forward until it arrives
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- A reveal for a file not loaded yet pages forward, which sets the slice cursor.
    answerReveal();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Re-checked as pages load until the requested file arrives.
  }, [canLoadNextSlice, items, revealRequest]);
  const answeredLink = useRef<string | null>(null);
  const revealLinkedDiff = useEffectEvent(() => {
    if (revealUrl === undefined) answeredLink.current = null;
    if (revealUrl === undefined || linkAnchor?.kind !== "diff") return;
    const linkCommit = pullRequestLinkCommit(revealUrl);
    if ((detail.commits.some((entry) => entry.oid === linkCommit) ? linkCommit : null) !== commit)
      return;
    const linkKey = `${scopeKey}:${revealUrl}`;
    if (answeredLink.current === linkKey) return;
    if (pendingLinkPath === null) {
      if (canLoadNextSlice) loadNextSlice();
      else if (loadedSlices.length > 0 && nextCursor === null) {
        answeredLink.current = linkKey;
        onRevealSettled?.(revealUrl);
      }
      return;
    }
    if (!items.some((item) => resolveFileDiffPath(item.fileDiff) === pendingLinkPath)) return;
    answeredLink.current = linkKey;
    setRevealedLink({ scope: scopeKey, path: pendingLinkPath });
    const range =
      linkAnchor.range &&
      resolvePullRequestAnchorRange(
        linkAnchor.range,
        (line) => linkedFile !== undefined && isRemovedLine(linkedFile, line),
      );
    revealFile(
      pendingLinkPath,
      range
        ? {
            start: range.start,
            end: range.end,
            side: toViewerSide(range.side),
            endSide: toViewerSide(range.endSide),
          }
        : undefined,
    );
    onRevealSettled?.(revealUrl);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveals the linked file as diff pages load
  useEffect(() => {
    if (revealUrl === undefined) {
      answeredLink.current = null;
      return;
    }
    if (
      pendingLinkPath === null &&
      !canLoadNextSlice &&
      (loadedSlices.length === 0 || nextCursor !== null)
    )
      return;
    const frame = requestAnimationFrame(() => revealLinkedDiff());
    return () => cancelAnimationFrame(frame);
  }, [revealUrl, pendingLinkPath, canLoadNextSlice, loadedSlices.length, nextCursor]);
  const withToolbar = (body: ReactNode) => (
    <div className="flex h-full min-h-0 flex-col">
      {toolbar}
      {/* Keyed so the diff replaces this node: a reused one keeps focus without its tabIndex. */}
      <div
        key="status"
        ref={scrollerRef}
        tabIndex={-1}
        data-workspace-focus-default
        className="min-h-0 flex-1 overflow-auto outline-none"
      >
        {body}
      </div>
    </div>
  );

  const term = sourceControlClients.get(detail.provider).changeRequest.singular;
  const diffLoading = <DiffPanelLoadingState label={t("Loading {term} diff...", { term })} />;
  if (diffQuery.isPending && loadedSlices.length === 0) {
    return withToolbar(diffLoading);
  }

  if (diffQuery.error && loadedSlices.length === 0) {
    return withToolbar(
      <PullRequestDiffUnavailableState
        error={diffQuery.error}
        provider={detail.provider}
        url={detail.url}
        threadRef={threadRef}
        onRetry={() => diffQuery.refresh()}
      />,
    );
  }

  if (rawSlicesView !== null) {
    return withToolbar(rawSlicesView);
  }

  if (items.length === 0 && nextCursor === null) {
    if (hiddenViewedCount > 0) {
      return withToolbar(
        <div className="flex flex-wrap items-center gap-2 px-4 py-5 text-sm text-muted-foreground">
          <p>{t("Viewed files are hidden.")}</p>
          <InlineButton onClick={() => setHideViewedFiles(false)}>
            {t("Show viewed files")}
          </InlineButton>
        </div>,
      );
    }
    if (hiddenTestFilesLabel !== null && files.length === 0) {
      return withToolbar(
        <div className="flex flex-wrap items-center gap-2 px-4 py-5 text-sm text-muted-foreground">
          <p>{hiddenTestFilesLabel}</p>
          <InlineButton onClick={() => setHideTestFiles(false)}>
            {t("Show test files")}
          </InlineButton>
        </div>,
      );
    }
    return withToolbar(
      <p className="px-4 py-5 text-sm text-muted-foreground">
        {commit === null
          ? t("This {term} has no file changes.", { term })
          : t("This commit has no file changes.")}
      </p>,
    );
  }

  const orphanThreads = detail.reviewThreads.filter((thread) => !placedThreadIds.has(thread.id));
  const orphanFiles = new Map<string, PullRequestReviewThread[]>();
  for (const thread of orphanThreads) {
    const existing = orphanFiles.get(thread.path);
    if (existing) existing.push(thread);
    else orphanFiles.set(thread.path, [thread]);
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {toolbar}
      {orphanFiles.size > 0 ? (
        <div className="shrink-0 border-b border-border/60">
          <Collapsible open={orphansOpen} onOpenChange={setOrphansOpen}>
            <h2>
              <CollapsibleTrigger variant="review-orphans">
                <span>
                  {nextCursor === null
                    ? t("Conversations not on the current diff")
                    : t("Conversations not on the diff loaded so far")}
                </span>
                <ChevronRightIcon
                  aria-hidden
                  className={cn("size-3.5 transition-transform", orphansOpen && "rotate-90")}
                />
                <span aria-hidden className="tabular-nums">
                  {orphanThreads.length}
                </span>
                <span className="sr-only">
                  {orphanThreads.length === 1
                    ? t("1 conversation")
                    : t("{count} conversations", { count: orphanThreads.length })}
                </span>
              </CollapsibleTrigger>
            </h2>
            <CollapsiblePanel>
              <div className="max-h-64 space-y-1 overflow-auto px-1 pb-1">
                {[...orphanFiles].map(([path, threads]) => (
                  <div key={path}>
                    <SharedTooltipTrigger
                      render={
                        <p dir="ltr" className="truncate px-3 text-xs text-muted-foreground">
                          {path}
                        </p>
                      }
                      label={<TooltipPath>{path}</TooltipPath>}
                    />
                    <div className="mt-1 space-y-2">
                      {threads.map((thread) => (
                        <div key={thread.id}>
                          {thread.line === null ? null : (
                            <p className="px-3 text-xs text-muted-foreground">
                              {t("Line {line}", { line: thread.line })}
                            </p>
                          )}
                          {renderThreadCard(thread)}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </CollapsiblePanel>
          </Collapsible>
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div
          className="relative min-h-0 min-w-0 flex-1"
          aria-keyshortcuts="Space Shift+Space"
          onWheelCapture={codeViewReveal.cancel}
          onTouchStartCapture={codeViewReveal.cancel}
          onPointerDownCapture={codeViewReveal.cancel}
          onKeyDownCapture={codeViewReveal.cancel}
          // Headers live in shadow DOM; composedPath crosses that boundary.
          onClickCapture={(event) => {
            const composedPath = event.nativeEvent.composedPath?.() ?? [];
            for (const node of composedPath) {
              if (!(node instanceof HTMLElement)) continue;
              if (node instanceof HTMLButtonElement || node instanceof HTMLAnchorElement) {
                return;
              }
              if (node.hasAttribute("data-viewed-toggle")) return;
              if (node.hasAttribute("data-diffs-header")) {
                const fileKey = getDiffHeaderFileKey(node);
                if (fileKey) toggleFile(fileKey);
                return;
              }
            }
          }}
        >
          {!workerPoolReady ? (
            <div tabIndex={-1} data-workspace-focus-default className="h-full outline-none">
              {diffLoading}
            </div>
          ) : (
            <StyledDiffCodeView<ReviewAnnotationGroup>
              key={scopeKey}
              className="@container h-full overflow-auto [scrollbar-gutter:stable]"
              containerRef={(node) => {
                // Pierre sets tabIndex -1 on this root and forwards no data attributes.
                node?.setAttribute("data-workspace-focus-default", "");
                scrollerRef(node);
              }}
              viewerRef={attachCodeView}
              onScroll={codeViewScroll.onScroll}
              items={items}
              selectedLines={selectedLines}
              onSelectedLinesChange={setSelectedLines}
              options={diffViewOptions}
              renderCodeViewFooter={renderCodeViewFooter}
              renderHeaderPrefix={renderHeaderPrefix}
              renderHeaderMetadata={renderHeaderMetadata}
              renderAnnotation={renderAnnotation}
              // Find may repeat requests before render; only unfold, never toggle.
              onRevealSearchMatch={(item) => {
                const key = foldKeyByItem.get(item.id);
                if (key !== undefined)
                  setToggledFiles((current) =>
                    toggleFileDiffFoldForViewed(key, false, effectiveFoldOverride, current),
                  );
              }}
              unsafeCSSExtra={REPLACE_FILE_COUNTS_CSS}
            />
          )}
        </div>
        {fileTreeOpen ? (
          <FileExplorerPane
            resizable
            storageKey="t3code:pr-code-file-tree-width"
            defaultWidth={320}
            defaultWidthFraction={0.4}
            minWidth={192}
            resizeLabel={t("Resize PR Code files")}
          >
            <DiffFileTree
              ariaLabel={t("{term} #{number} files", {
                term: capitalizeTerm(term),
                number: detail.number,
              })}
              entries={fileTreeEntries}
              expansionKey={scopeKey}
              onSelectFile={revealFile}
              footer={
                nextCursor === null ? null : (
                  <div className="shrink-0 border-t border-border/60 p-2">
                    <Button
                      fill
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={diffQuery.isPending}
                      onClick={diffQuery.error !== null ? () => diffQuery.refresh() : loadNextSlice}
                    >
                      {diffQuery.error !== null
                        ? t("Retry")
                        : diffQuery.isPending
                          ? t("Loading more files...")
                          : t("Load more files")}
                    </Button>
                  </div>
                )
              }
            />
          </FileExplorerPane>
        ) : null}
      </div>
      {unstructured}
    </div>
  );
}

export default PullRequestCodeTab;
