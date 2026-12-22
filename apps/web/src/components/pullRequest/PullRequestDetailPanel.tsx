import {
  parsePullRequestAnchor,
  pullRequestLinkCommit,
  pullRequestAnchorMatchesUrl,
  resolvePullRequestReviewAnchor,
  type PullRequestAnchor,
} from "@t3tools/shared/pullRequestAnchor";
import type { SelectedLineRange } from "@pierre/diffs";
import { useMemo } from "react";
import { translateCurrent, useFormattingLocale, useTranslation } from "../../i18n";
import { projectChangeRequestUrl } from "@t3tools/client-runtime/change-request-links";
import { PULL_REQUEST_ACTIVITY_STALE_TIME_MS } from "@t3tools/client-runtime/state/pull-requests";
import { normalizeThreadPullRequestKey } from "@t3tools/client-runtime/thread-pull-requests";
import { useAtomValue } from "@effect/atom-react";
import { usePullRequestStack } from "~/state/usePullRequestStack";
import { pullRequestReferenceHostTarget } from "@t3tools/client-runtime/change-request-links";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  executeAtomQuery,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  type EnvironmentId,
  type PullRequestAction,
  type PullRequestDetail,
  type PullRequestMergeMethod,
  type PullRequestListEntry,
  type PullRequestUpdateMethod,
  type PullRequestRef,
  type PullRequestReviewGuideStop,
  type PullRequestSummary,
  resolveEnvironmentMachineKind,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import {
  ArrowDownUpIcon,
  ArrowLeftIcon,
  CircleDotIcon,
  FileDiffIcon,
  GitCommitHorizontalIcon,
  MessageSquareIcon,
  PanelRightIcon,
  TriangleAlertIcon,
} from "lucide-react";
import {
  lazy,
  Suspense,
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { type PullRequestDetailTab, useRightPanelStore } from "~/rightPanelStore";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { isCommandPaletteOpen } from "~/commandPaletteBus";
import { resolveShortcutCommand, type ShortcutMatchContext } from "~/keybindings";
import { primaryServerKeybindingsAtom } from "~/state/server";
import {
  prepareDraftCheckout,
  usePullRequestDefaultMergeMethodResolver,
  writeHandoffToComposer,
} from "./usePullRequestActions";
import { offHeadPullRequestCheckoutToast } from "./pullRequestCheckoutToast";
import { usePreparePullRequestThreadAction } from "~/state/sourceControlActions";
import { cn } from "~/lib/utils";
import { readLocalApi } from "~/localApi";
import type { ReviewCommentContext } from "~/reviewCommentContext";
import { useProjects, useServerConfigs } from "~/state/entities";
import { useEnvironments } from "~/state/environments";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/state/query";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { useLiveRefresh } from "~/hooks/useLiveRefresh";
import { pullRequestEnvironment, usePullRequestTurnRefresh } from "~/state/pullRequests";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useAtomCommand } from "~/state/use-atom-command";
import { PullRequestStackMenu } from "./PullRequestStackMenu";
import { pullRequestCompletionScope } from "./PullRequestMarkdownTextarea";
import { PullRequestChangeBreakdownStat } from "./PullRequestChangeBreakdownStat";
import {
  capitalizeTerm,
  sourceControlClients,
} from "@t3tools/client-runtime/source-control-clients";
import { PullRequestThreadLinks } from "./PullRequestThreadLinks";
import { vcsEnvironment } from "~/state/vcs";
import { RelativeTime } from "~/components/RelativeTime";
import { useUiStateStore } from "~/uiStateStore";

import { BackgroundThreadContext } from "../chat/backgroundThread";
import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { TooltipProvider } from "../ui/tooltip";
import { MiddleTruncate } from "../ui/middle-truncate";
import {
  PullRequestChecksStatusLine,
  PullRequestDetailHeaderBody,
  PullRequestDetailTabBar,
} from "./PullRequestDetailLayout";
import { PullRequestDetailGhost, PullRequestTimelineGhost } from "./PullRequestGhosts";
import { PullRequestCopyableCode } from "./PullRequestCopyableCode";
import { useStableCallback } from "~/hooks/useStableCallback";
import { SharedTooltipProvider, SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  internPullRequestReference,
  pullRequestRefKey,
  usePullRequestDetail,
} from "./usePullRequestDetail";
import { PullRequestActionsMenu } from "./PullRequestActionsMenu";
import {
  PullRequestApproveAction,
  PullRequestApproveWorkflowsButton,
  PullRequestCheckoutMenu,
  PullRequestPrimaryAction,
  PullRequestResolveConflictsButton,
} from "./PullRequestDetailActions";
import { PullRequestBaseBranch } from "./PullRequestBaseBranch";
import { PullRequestDetailCrumbs } from "./PullRequestDetailCrumbs";
import { PullRequestTitleEditor } from "./PullRequestTitleEditor";
import { PullRequestActivityUnavailableState } from "./PullRequestActivityUnavailableState";
import { SourceControlAppAccessNotice } from "../SourceControlAppAccessNotice";
import { DiffPanelLoadingState } from "../DiffPanelShell";
import { PullRequestsUnavailableState } from "./PullRequestsUnavailableState";
import type { PullRequestAgentSelectionInput } from "./PullRequestCodeTab";
import { openOnHostLabel } from "./pullRequestLinkContextMenu";
import { PullRequestMarkdownContext } from "./PullRequestMarkdown";
import { pullRequestMarkdownExtensions } from "./pullRequestMarkdown.logic";
import { PullRequestComposer } from "./PullRequestComposer";
import { PullRequestSummaryTab } from "./PullRequestSummaryTab";
import { PullRequestTimelineTab } from "./PullRequestTimelineTab";
import {
  buildAddSelectionToAgentHandoff,
  buildAskAboutGuideStopHandoff,
  buildAskAboutPullRequestHandoff,
  buildExplainPullRequestHandoff,
  buildFixFindingHandoff,
  buildFixFindingsHandoff,
  buildPullRequestCommentContext,
  buildPullRequestContext,
  buildResolveConflictsPrompt,
  latestPullRequestReviewOutcomes,
  loadingPullRequestCheckoutCommand,
  isPullRequestNotFound,
  buildPullRequestTimeline,
  isStackedPullRequestBase,
  pullRequestActionNeedsHostRefresh,
  pullRequestCheckoutCommand,
  pullRequestFindingKey,
  pullRequestHandoffLabels,
  PULL_REQUEST_MERGE_METHOD_LABELS,
  checkoutFailureDescription,
  mergeHeadPin,
  seenPullRequestHead,
  readableFailure,
  resolvePullRequestReferenceHost,
  resolvePullRequestPrimaryControl,
  resolvePullRequestViewerReview,
  allowedPullRequestMergeMethods,
  allowsSinglePullRequestMerge,
  canDeletePullRequestBranch,
  isPullRequestConflicting,
  resolveBaseFreshness,
  resolvePullRequestMergeMethod,
  pullRequestTabUsesActivity,
  type PullRequestChatSubject,
  type PullRequestFinding,
  shouldLoadPullRequestActivity,
  shouldRefreshPullRequestActivity,
  shouldRefreshPullRequestActivityRead,
} from "./pullRequestDetail.logic";
import { resolvePickableEnvironments } from "./pullRequestProjectAssignment.logic";
import { PullRequestChecksPopover } from "./PullRequestChecksPopover";
import {
  PullRequestActorLabel,
  PullRequestMetaLine,
  PullRequestReviewDecisionGlyph,
  PullRequestReviewOutcomeIcon,
  pullRequestChecksState,
  pullRequestChecksStatePresentation,
  pullRequestReviewOutcomeToneClassName,
  resolvePullRequestState,
  summarizePullRequestChecks,
} from "./pullRequestPresentation";
import { PullRequestGuideTab } from "./PullRequestGuideTab";
import { guideRunKey, useGuideRunStore } from "./guide/guideRunStore";
import { useReviewGuideWriter } from "./guide/useReviewGuideWriter";

const actionFailureLabels = (term: string): Record<PullRequestAction, string> => ({
  merge: translateCurrent("Could not merge this {term}", { term }),
  ready: translateCurrent("Could not mark this ready for review"),
  draft: translateCurrent("Could not convert this to a draft"),
  close: translateCurrent("Could not close this {term}", { term }),
  reopen: translateCurrent("Could not reopen this {term}", { term }),
  "update-branch": translateCurrent("Could not update this branch"),
  "enable-auto-merge": translateCurrent("Could not turn on auto-merge"),
  "disable-auto-merge": translateCurrent("Could not turn off auto-merge"),
  revert: translateCurrent("Could not open a revert {term}", { term }),
  "delete-branch": translateCurrent("Could not delete this branch"),
  "approve-workflows": translateCurrent("Could not approve workflows"),
});

const actionFailureHints = (term: string): Record<PullRequestAction, string> => ({
  merge: translateCurrent(
    "The host refused the merge. Check that you have write access, that the checks it requires have passed, and that the branch is not conflicting.",
  ),
  ready: translateCurrent(
    "The host refused it. Check that you have write access to this repository.",
  ),
  draft: translateCurrent(
    "The host refused it. Check that you have write access to this repository.",
  ),
  close: translateCurrent(
    "The host refused it. Check that you have write access, or that you opened it.",
  ),
  reopen: translateCurrent(
    "The host refused it. Check that you have write access, and that the branch still exists.",
  ),
  "update-branch": translateCurrent(
    "The host refused it. Check that you have write access to the branch (a fork branch also needs its author to allow edits from maintainers), and that it does not conflict with the base.",
  ),
  "enable-auto-merge": translateCurrent(
    "The host refused it. Check that this repository allows auto-merge, that you have write access, and that there is something left for it to wait on.",
  ),
  "disable-auto-merge": translateCurrent(
    "The host refused it. Check that you have write access, and that the merge has not already happened.",
  ),
  revert: translateCurrent(
    "The host refused it. Check that you have write access and that this {term} was merged on the host.",
    { term },
  ),
  "delete-branch": translateCurrent(
    "The host refused it. Check that you have write access to the source repository and that the branch has not moved since this page loaded.",
  ),
  "approve-workflows": translateCurrent(
    "The host refused it. Check that you have Actions write access and that these workflow runs are still awaiting approval.",
  ),
});

const UPDATE_BRANCH_REBASE_FAILURE_HINT =
  "The host refused it. A rebase stops at the first commit that does not apply cleanly; updating with a merge commit may still work.";

const TABS: ReadonlyArray<{ value: PullRequestDetailTab; label: string }> = [
  { value: "summary", label: "Summary" },
  { value: "guide", label: "Guide" },
  { value: "timeline", label: "Timeline" },
  { value: "code", label: "Code" },
  { value: "artifacts", label: "Artifacts" },
];

// Defer the diff viewer's worker pool until Code is approached.
const loadCodeTab = () => import("./PullRequestCodeTab");
const PullRequestCodeTab = lazy(loadCodeTab);
const PullRequestArtifactsTab = lazy(() => import("./PullRequestArtifactsTab"));

function reportCheckoutCommandError(error: Error) {
  toastManager.add({
    type: "error",
    title: translateCurrent("Could not copy checkout command"),
    description: error.message,
  });
}

function resolvePullRequestReference(
  requestedReference: PullRequestRef,
  repositoryIdentity: Parameters<typeof resolvePullRequestReferenceHost>[1],
  supportsThreadPullRequests: boolean,
): PullRequestRef {
  return supportsThreadPullRequests
    ? resolvePullRequestReferenceHost(requestedReference, repositoryIdentity)
    : {
        projectId: requestedReference.projectId,
        repository: requestedReference.repository,
        number: requestedReference.number,
      };
}

// Takes the fields, not the detail: the detail is rebuilt whenever any of its queries changes
// state, and a new context value re-renders every markdown block in the panel.
function pullRequestMarkdownContext(
  provider: string | null,
  url: string | null,
  repository: string | null,
  threadRef: ScopedThreadRef | null,
) {
  return {
    extensions: pullRequestMarkdownExtensions(
      provider === null || url === null ? null : { provider, url },
    ),
    lineBreaks: sourceControlClients.find(provider ?? "")?.hardLineBreaks ?? false,
    threadRef,
    repository,
  };
}

function pullRequestStackReference(
  detail: Pick<PullRequestDetail, "url" | "capabilities"> | null,
  reference: PullRequestRef,
  supportsThreadPullRequests: boolean,
) {
  return detail === null || detail.capabilities.stacks !== true || !supportsThreadPullRequests
    ? null
    : {
        ...reference,
        host: reference.host ?? sourceControlClients.parseChangeRequestUrl(detail.url)?.link.host,
      };
}

const summaryCondensedByScopeKey = new Map<string, boolean>();
const condensedByScopeKey = new Map<string, Partial<Record<PullRequestDetailTab, boolean>>>();

function pullRequestLinkTab(anchor: PullRequestAnchor | null): PullRequestDetailTab | null {
  switch (anchor?.kind) {
    case "code":
    case "diff":
      return "code";
    case "commits":
    case "timeline":
      return "timeline";
    case "checks":
    case "summary":
      return "summary";
    default:
      return null;
  }
}

export function PullRequestDetailPanel({
  environmentId,
  shortcutsEnabled,
  getShortcutContext,
  threadRef = null,
  reference: requestedReference,
  listEntry = null,
  refreshToken: forcedRefreshToken = 0,
  tabOnPage = false,
  onActed,
  onClose,
  context = "page",
  composerDraftTarget,
  onBack,
  onSelectPullRequest,
  onGuideShown,
  revealUrl,
  onRevealSettled,
  initialTab = "summary",
  onTabChange,
}: {
  environmentId: EnvironmentId;
  shortcutsEnabled: boolean;
  getShortcutContext: () => ShortcutMatchContext;
  onSelectPullRequest?: ((reference: PullRequestRef) => void) | undefined;
  threadRef?: ScopedThreadRef | null;
  reference: PullRequestRef;
  listEntry?: PullRequestListEntry | null;
  refreshToken?: number;
  /**
   * The pull requests page's panel: its tab lives in the guide run store, where a review guide
   * notification can switch it.
   */
  tabOnPage?: boolean;
  onActed?: (
    action?: PullRequestAction,
    phase?: "sent" | "done" | "failed",
    reply?: PullRequestSummary,
  ) => void;
  onClose?: () => void;
  context?: "page" | "thread";
  composerDraftTarget?: ScopedThreadRef | DraftId;
  onBack?: (() => void) | undefined;
  onGuideShown?: (() => void) | undefined;
  revealUrl?: string | undefined;
  onRevealSettled?: ((url: string) => void) | undefined;
  initialTab?: PullRequestDetailTab;
  onTabChange?: ((tab: PullRequestDetailTab) => void) | undefined;
}) {
  const { t } = useTranslation();
  const formatCount = new Intl.NumberFormat(useFormattingLocale()).format;
  const environmentConfigs = useServerConfigs();
  const projects = useProjects();
  const project = projects.find(
    (project) =>
      project.id === requestedReference.projectId && project.environmentId === environmentId,
  );
  const repositoryIdentity = project?.repositoryIdentity;
  const supportsThreadPullRequests = environmentConfigs.get(environmentId) !== undefined;
  const reference = internPullRequestReference(
    resolvePullRequestReference(requestedReference, repositoryIdentity, supportsThreadPullRequests),
  );
  const loadingCheckoutCommand = loadingPullRequestCheckoutCommand(reference, repositoryIdentity);
  const referenceHost = pullRequestReferenceHostTarget(reference, repositoryIdentity);
  const unavailableHostUrl = referenceHost.url;
  const matchingListEntry =
    listEntry?.projectId === reference.projectId &&
    listEntry.repository.toLowerCase() === reference.repository.toLowerCase() &&
    (reference.host === undefined ||
      listEntry.host.toLowerCase() === reference.host.toLowerCase()) &&
    listEntry.number === reference.number
      ? listEntry
      : null;
  const linkedReference = sourceControlClients.parseChangeRequestUrl(
    matchingListEntry?.url ?? unavailableHostUrl ?? "",
  )?.link;
  useEnvironmentQuery(
    context === "page" &&
      supportsThreadPullRequests &&
      linkedReference &&
      (reference.host === undefined ||
        reference.host.toLowerCase() === linkedReference.host.toLowerCase())
      ? pullRequestEnvironment.linkedThreads({
          environmentId,
          input: { ...reference, ...normalizeThreadPullRequestKey(linkedReference) },
        })
      : null,
  );
  useEnvironmentQuery(pullRequestEnvironment.changeBreakdown({ environmentId, input: reference }));
  const [threadPickerOpen, setThreadPickerOpen] = useState(false);
  const [openReviewRequest, setOpenReviewRequest] = useState(0);
  const backgroundThread = use(BackgroundThreadContext);
  const revealAnchor = parsePullRequestAnchor(revealUrl);
  const [selectedTab, setTab] = useState<PullRequestDetailTab>(
    () => pullRequestLinkTab(revealAnchor) ?? initialTab,
  );
  const reviewGuidesEnabled = useEnvironmentSettings(
    environmentId,
    (settings) => settings.reviewGuidesEnabled,
  );
  const guideKey = guideRunKey(environmentId, reference);
  // Derived after the query hooks so React Compiler caches closures keyed on it.
  const pullRequestKey = pullRequestRefKey(reference);
  const pageTab = useGuideRunStore((state) =>
    tabOnPage ? (state.pageDetailTabs[guideKey] ?? null) : null,
  );
  const requestedTab = tabOnPage ? (pageTab ?? initialTab) : selectedTab;
  const tabScopeKey = `${environmentId}:${pullRequestKey}`;
  const effectiveTabBeforeDetail: PullRequestDetailTab =
    requestedTab === "guide" && !reviewGuidesEnabled ? "summary" : requestedTab;
  const [tabMountState, setTabMountState] = useState(() => ({
    key: tabScopeKey,
    tabs: new Set<PullRequestDetailTab>([effectiveTabBeforeDetail]),
  }));
  const [activityIntentKey, setActivityIntentKey] = useState<string | null>(null);
  const loadActivity = shouldLoadPullRequestActivity({
    activeTab: effectiveTabBeforeDetail,
    mountedTabs: tabMountState.key === tabScopeKey ? tabMountState.tabs : null,
    activityIntent: activityIntentKey === pullRequestKey,
    backgroundThread,
    hasTimelineReveal: revealAnchor?.kind === "timeline",
  });
  const {
    canWriteSourceControl,
    detailQuery,
    activityQuery,
    activity,
    sharedSummary,
    coreDetail,
    detail,
    observedAt,
  } = usePullRequestDetail(environmentId, reference, matchingListEntry, { loadActivity });
  const codeTabAvailable = detail === null || detail.capabilities.diff;
  const hostClient = sourceControlClients.get(detail?.provider);
  const artifactsUrl = detail?.capabilities.artifacts
    ? hostClient.changeRequestArtifactsUrl?.(detail.url)
    : null;
  const isTabAvailable = (value: PullRequestDetailTab) =>
    (value !== "code" || codeTabAvailable) &&
    (value !== "guide" || reviewGuidesEnabled) &&
    (value !== "artifacts" || !!artifactsUrl);
  // An unavailable tab falls back without overwriting the saved selection.
  const tab =
    detail === null || isTabAvailable(effectiveTabBeforeDetail)
      ? effectiveTabBeforeDetail
      : "summary";
  const selectTab = (next: PullRequestDetailTab) => {
    if (tabOnPage) useGuideRunStore.getState().showPageDetailTab(guideKey, next);
    else setTab(next);
    onTabChange?.(next);
  };
  const [timelineOrder, setTimelineOrder] = useState<"newest" | "oldest">("newest");
  const [codeCommitScope, setCodeCommitScope] = useState<{
    readonly pullRequestKey: string;
    readonly oid: string | null;
  }>(() => ({ pullRequestKey, oid: pullRequestLinkCommit(revealUrl) }));
  const selectedCodeCommitOid =
    codeCommitScope.pullRequestKey === pullRequestKey ? codeCommitScope.oid : null;
  const selectCodeCommit = (oid: string | null) => {
    setCodeCommitScope({ pullRequestKey, oid });
  };
  const openCommit = (oid: string) => {
    selectCodeCommit(oid);
    selectTab("code");
  };
  const [codeRevealRequest, setCodeRevealRequest] = useState<{
    readonly path: string;
    readonly nonce: number;
    readonly range?: SelectedLineRange;
  } | null>(null);
  const openFileInCode = (path: string, range?: SelectedLineRange) => {
    selectCodeCommit(null);
    setCodeRevealRequest((previous) => ({
      path,
      ...(range ? { range } : {}),
      nonce: (previous?.nonce ?? 0) + 1,
    }));
    void loadCodeTab();
    selectTab("code");
  };
  const followPullRequestLink = useEffectEvent(() => {
    if (revealUrl === undefined) return;
    const next = pullRequestLinkTab(revealAnchor);
    if (next === "code") {
      selectCodeCommit(pullRequestLinkCommit(revealUrl));
      void loadCodeTab();
    }
    if (next !== null) selectTab(next);
    if (next === null || revealAnchor?.kind === "code" || revealAnchor?.kind === "commits") {
      onRevealSettled?.(revealUrl);
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- selects the destination of a clicked PR link
  useEffect(() => {
    if (revealUrl === undefined) return;
    const frame = requestAnimationFrame(() => followPullRequestLink());
    return () => cancelAnimationFrame(frame);
  }, [revealUrl]);
  // Hidden Code tabs must not fetch later pull requests' diffs.
  const mountedTabs =
    tabMountState.key === tabScopeKey ? tabMountState.tabs : new Set<PullRequestDetailTab>([tab]);
  if (tabMountState.key !== tabScopeKey) {
    setTabMountState({ key: tabScopeKey, tabs: new Set([tab]) });
  } else if (!tabMountState.tabs.has(tab)) {
    setTabMountState({ key: tabScopeKey, tabs: new Set(tabMountState.tabs).add(tab) });
  }
  const [codeIntentKey, setCodeIntentKey] = useState<string | null>(null);
  useEnvironmentQuery(
    codeIntentKey === pullRequestKey && !mountedTabs.has("code")
      ? pullRequestEnvironment.diff({ environmentId, input: { ...reference } })
      : null,
  );
  const handleTabIntent = (item: PullRequestDetailTab) => {
    if (pullRequestTabUsesActivity(item)) setActivityIntentKey(pullRequestKey);
    if (item !== "code") return;
    void loadCodeTab();
    setCodeIntentKey(pullRequestKey);
  };
  // Each tab restores the condensed state its own scrolling left behind.
  const [condensedByTab, setCondensedByTab] = useState<
    Partial<Record<PullRequestDetailTab, boolean>>
  >(() => condensedByScopeKey.get(tabScopeKey) ?? {});
  const condensed = condensedByTab[tab] ?? false;
  const scrollerByTab = useRef<Partial<Record<PullRequestDetailTab, HTMLElement | null>>>({});
  // Fresh ref callbacks would detach and reattach every scroller on each render.
  const [scrollerRefs] = useState(() => ({
    summary: (node: HTMLElement | null) => {
      scrollerByTab.current.summary = node;
    },
    timeline: (node: HTMLElement | null) => {
      scrollerByTab.current.timeline = node;
    },
    code: (node: HTMLElement | null) => {
      scrollerByTab.current.code = node;
    },
  }));
  const foldRef = useRef<HTMLDivElement | null>(null);
  const condensedRowRef = useRef<HTMLDivElement | null>(null);
  // Save the target before collapse: the browser may clamp scrollTop as the viewport grows,
  // so applying a delta afterward would compensate twice.
  const compensationRef = useRef<{
    tab: PullRequestDetailTab;
    scroller: HTMLElement;
    target: number;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores the scroller's scrollTop before paint after the header condenses
  useLayoutEffect(() => {
    const compensation = compensationRef.current;
    if (compensation === null) return;
    compensationRef.current = null;
    if (
      !condensed ||
      compensation.tab !== tab ||
      scrollerByTab.current[tab] !== compensation.scroller
    )
      return;
    compensation.scroller.scrollTop = Math.max(0, compensation.target);
  }, [condensed, tab]);
  const lastSelectedMergeMethod = useUiStateStore((state) => state.pullRequestMergeMethod);
  const setLastSelectedMergeMethod = useUiStateStore((state) => state.setPullRequestMergeMethod);
  const resolveProjectDefaultMergeMethod = usePullRequestDefaultMergeMethodResolver(
    environmentId,
    reference.projectId,
  );
  const projectDefaultMergeMethod = resolveProjectDefaultMergeMethod();
  const [mergeMethodSelection, setMergeMethodSelection] = useState<{
    readonly pullRequestKey: string;
    readonly method: PullRequestMergeMethod;
  } | null>(null);
  const setMergeMethod = (method: PullRequestMergeMethod) => {
    setMergeMethodSelection({ pullRequestKey, method });
  };
  const [handoff, setHandoff] = useState<string | null>(null);
  const turnRefresh = usePullRequestTurnRefresh(environmentId, reference);
  const handoffSummary = detail ?? sharedSummary;
  const terminology = sourceControlClients.get(
    handoffSummary?.provider ?? listEntry?.provider ?? referenceHost.provider,
  ).changeRequest;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const { copyToClipboard: copyReference } = useCopyToClipboard<string>({
    target: t("{label} reference", { label: terminology.singular }),
    onCopy: (label) => toastManager.add({ type: "success", title: t("{label} copied", { label }) }),
    onError: (error, label) =>
      toastManager.add({
        type: "error",
        title: t("Failed to copy {label}", { label }),
        description: error.message,
      }),
  });
  const copyFromShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (
      !shortcutsEnabled ||
      backgroundThread ||
      event.defaultPrevented ||
      isCommandPaletteOpen() ||
      (event.target instanceof Element && event.target.closest("[data-keybinding-capture]"))
    )
      return;
    const command = resolveShortcutCommand(event, keybindings, {
      context: getShortcutContext(),
    });
    if (command !== "pullRequest.copyNumber") return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat)
      copyReference(`#${reference.number}`, t("{label} number", { label: terminology.shortLabel }));
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window keydown capture listener for the copy-number shortcut
  useEffect(() => {
    if (!shortcutsEnabled || backgroundThread) return;
    const onKeyDown = (event: KeyboardEvent) => copyFromShortcut(event);
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [backgroundThread, shortcutsEnabled]);
  const autoMergeKey = `${pullRequestKey}:${detail?.autoMergeMethod ?? ""}`;
  const [seenAutoMergeKey, setSeenAutoMergeKey] = useState<string | null>(null);
  if (seenAutoMergeKey !== autoMergeKey) {
    setSeenAutoMergeKey(autoMergeKey);
    if (detail?.autoMergeMethod !== undefined) setMergeMethod(detail.autoMergeMethod);
  }
  const repositoryUrl =
    detail === null
      ? null
      : (sourceControlClients.parseChangeRequestUrl(detail.url)?.link.repositoryUrl ?? null);
  const openOnHostText = openOnHostLabel(hostClient);
  const markdownContext = useMemo(
    () =>
      pullRequestMarkdownContext(
        detail?.provider ?? null,
        detail?.url ?? null,
        detail?.repository ?? null,
        threadRef,
      ),
    [detail?.provider, detail?.url, detail?.repository, threadRef],
  );
  const authorProfileUrl =
    detail?.author && repositoryUrl !== null
      ? hostClient.authorProfileUrl(detail.author, repositoryUrl)
      : null;
  const checkoutCommand = handoffSummary
    ? pullRequestCheckoutCommand(
        handoffSummary.provider,
        handoffSummary.number,
        handoffSummary.headBranch,
        detail?.headRepositoryNameWithOwner,
        sourceControlClients.parseChangeRequestUrl(handoffSummary.url)?.link.repositoryUrl ?? null,
      )
    : loadingCheckoutCommand;
  const branchRefsQuery = useEnvironmentQuery(
    detail === null
      ? null
      : vcsEnvironment.listRefs({
          environmentId,
          input: {
            cwd: detail.workspaceRoot,
            includeMatchingRemoteRefs: true,
            limit: 2,
          },
        }),
  );
  const isStackedPullRequest =
    detail !== null &&
    isStackedPullRequestBase(detail.baseBranch, branchRefsQuery.data?.refs ?? []);
  const stackReference = pullRequestStackReference(detail, reference, supportsThreadPullRequests);
  const nativeStackQuery = usePullRequestStack(environmentId, stackReference);
  const nativeStack = nativeStackQuery.data;
  const supportsStackActions =
    supportsThreadPullRequests &&
    detail?.capabilities.stacks === true &&
    detail.capabilities.stackActions === true;
  const canMergeSinglePullRequest = allowsSinglePullRequestMerge({
    supportsStackActions,
    hasStack: nativeStack !== null,
    stackPending: !nativeStackQuery.isFresh,
    stackError: nativeStackQuery.error,
  });
  const stackOwnsMerge = supportsStackActions && nativeStack !== null;
  const stackAutoMerge = supportsStackActions && detail?.capabilities.stackAutoMerge === true;
  const mergeBlockedReason = canMergeSinglePullRequest
    ? null
    : nativeStackQuery.error
      ? t("Couldn't check stack membership")
      : t("Checking stack membership…");
  const activityPending = activityQuery.isPending && activity === null;
  const activityError = activity === null ? activityQuery.error : null;
  const refreshDetail = () => {
    detailQuery.refresh();
    activityQuery.refresh();
    nativeStackQuery.refresh();
  };
  const [refreshToken, setRefreshToken] = useState(0);
  const seenHeadKey = `${environmentId}:${pullRequestKey}`;
  const [storedSeenHead, setSeenHead] = useState<ReturnType<typeof seenPullRequestHead> | null>(
    null,
  );
  // A stored answer paints first, so only a settled read counts as shown.
  const seenHead = seenPullRequestHead(
    storedSeenHead,
    seenHeadKey,
    detailQuery.isPending ? undefined : detail?.headSha,
  );
  if (seenHead !== storedSeenHead) setSeenHead(seenHead);
  const shownHeadSha = seenHead.sha ?? detail?.headSha;
  const unseenHeadSha =
    detail?.state === "open" && detail.headSha !== shownHeadSha ? detail.headSha : undefined;
  const [activityRevision, setActivityRevision] = useState<{
    readonly key: string;
    readonly updatedAt: string;
  } | null>(null);
  const [activityRevalidations, setActivityRevalidations] = useState(0);
  const coreUpdatedAt = coreDetail?.updatedAt ?? null;
  if (
    loadActivity &&
    coreUpdatedAt !== null &&
    (activityRevision?.key !== tabScopeKey || activityRevision.updatedAt !== coreUpdatedAt)
  ) {
    const next = { key: tabScopeKey, updatedAt: coreUpdatedAt };
    if (!shouldRefreshPullRequestActivity(activityRevision, next)) {
      setActivityRevision(next);
    } else if (!activityQuery.isPending) {
      // Interrupting a mutation's activity refresh can leave SWR displaying stale data.
      setActivityRevision(next);
      setActivityRevalidations((count) => count + 1);
      setRefreshToken((token) => token + 1);
    }
  }
  const revalidateActivity = useEffectEvent(() => {
    if (loadActivity) activityQuery.refresh();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes the activity query after commit when render counts a new detail revision
  useEffect(() => {
    if (activityRevalidations > 0) revalidateActivity();
  }, [activityRevalidations]);
  useLiveRefresh(
    () => {
      detailQuery.refresh();
    },
    { key: `pull-request:${environmentId}:${pullRequestKey}` },
  );
  const invalidate = useAtomCommand(pullRequestEnvironment.invalidate, { reportFailure: false });
  const [isInvalidating, setIsInvalidating] = useState(false);
  const refreshing = isInvalidating || detailQuery.isPending;
  const invalidateAndRefresh = async () => {
    setIsInvalidating(true);
    // Atom commands settle without throwing, so reset always runs.
    const result = await invalidate({ environmentId, input: { reference } });
    refreshDetail();
    setRefreshToken((token) => token + 1);
    setIsInvalidating(false);
    return result._tag === "Success";
  };
  const refreshArtifacts = useRef<(() => void) | null>(null);
  const refreshFromHost = async () => {
    await invalidateAndRefresh();
    refreshArtifacts.current?.();
  };
  const revealHostRead = useRef<{ url: string; after: number | null } | null>(null);
  const timelineAnchor =
    revealAnchor?.kind === "timeline" && detail
      ? resolvePullRequestReviewAnchor(revealAnchor.anchor, detail.comments, detail.reviewThreads)
      : null;
  const missingTimelineTarget =
    timelineAnchor !== null &&
    detail !== null &&
    loadActivity &&
    !activityQuery.isPending &&
    !buildPullRequestTimeline(detail).some(
      (event) =>
        pullRequestAnchorMatchesUrl(timelineAnchor, event.url) ||
        event.thread?.replies.some((reply) =>
          pullRequestAnchorMatchesUrl(timelineAnchor, reply.url),
        ),
    );
  const refreshForLink = useEffectEvent((url: string, observed: number, hasError: boolean) => {
    const read = revealHostRead.current;
    if (read?.url === url) {
      if (read.after !== null && (hasError || observed >= read.after)) onRevealSettled?.(url);
      return;
    }
    const request = { url, after: null };
    revealHostRead.current = request;
    void invalidateAndRefresh().then((invalidated) => {
      if (revealHostRead.current !== request) return;
      if (invalidated) revealHostRead.current = { url, after: Date.now() };
      else onRevealSettled?.(url);
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches activity once when the cached timeline lacks the linked item
  useEffect(() => {
    if (revealUrl === undefined || !missingTimelineTarget) return;
    const frame = requestAnimationFrame(() =>
      refreshForLink(revealUrl, activityQuery.dataUpdatedAt, activityQuery.error !== null),
    );
    return () => cancelAnimationFrame(frame);
  }, [revealUrl, missingTimelineTarget, activityQuery.dataUpdatedAt, activityQuery.error]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a completed old refresh must not settle a new link
  useEffect(() => {
    if (revealUrl === undefined) return;
    return () => {
      if (revealHostRead.current?.url === revealUrl) revealHostRead.current = null;
    };
  }, [revealUrl]);
  const refreshFromHostOnRequest = useEffectEvent(() => void refreshFromHost());
  const appliedForcedToken = useRef(forcedRefreshToken);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a new forced refresh token invalidates the host cache and refetches
  useEffect(() => {
    if (appliedForcedToken.current === forcedRefreshToken) return;
    appliedForcedToken.current = forcedRefreshToken;
    refreshFromHostOnRequest();
  }, [forcedRefreshToken]);
  const runAction = useAtomCommand(pullRequestEnvironment.runAction, {
    reportFailure: false,
  });
  const postComment = useAtomCommand(pullRequestEnvironment.comment, {
    reportFailure: false,
  });
  const [pendingAction, setPendingAction] = useState<PullRequestAction | null>(null);
  const actionPending = pendingAction !== null;
  const newThread = useNewThreadHandler();
  const { environments } = useEnvironments();
  const pickableEnvironments =
    context === "page"
      ? resolvePickableEnvironments(
          { environmentId, projectId: reference.projectId },
          projects,
          environments.map((environment) => ({
            environmentId: environment.environmentId,
            label: environment.label,
            machine: resolveEnvironmentMachineKind(environment.serverConfig),
          })),
        )
      : [];
  const [actingScope, setActingScope] = useState<{
    readonly pullRequestKey: string;
    readonly environmentId: EnvironmentId;
  } | null>(null);
  const chosenEnvironmentId =
    actingScope?.pullRequestKey === pullRequestKey ? actingScope.environmentId : environmentId;
  const acting =
    pickableEnvironments.find((entry) => entry.environmentId === chosenEnvironmentId) ?? null;
  const actingEnvironmentId = acting?.environmentId ?? environmentId;
  const checkoutRoot =
    acting?.workspaceRoot ?? detail?.workspaceRoot ?? project?.workspaceRoot ?? null;
  const canOperateThread = useEnvironmentScope(actingEnvironmentId, AuthOrchestrationOperateScope);
  const prepareThread = usePreparePullRequestThreadAction({
    environmentId: actingEnvironmentId,
    cwd: checkoutRoot,
  });

  const finishAction = async (
    action: PullRequestAction,
    method?: PullRequestMergeMethod,
    updateMethod?: PullRequestUpdateMethod,
  ) => {
    onActed?.(action, "sent");
    const result = await runAction({
      environmentId,
      input: {
        ...reference,
        action,
        ...mergeHeadPin(action, shownHeadSha),
        ...(method ? { mergeMethod: method } : {}),
        ...(updateMethod ? { updateMethod } : {}),
      },
    });
    setPendingAction(null);
    if (result._tag === "Failure") {
      // Azure DevOps provides no strategy availability; explain policy failures after the attempt.
      const failure = squashAtomCommandFailure(result);
      const hint =
        updateMethod === "rebase"
          ? translateCurrent(UPDATE_BRANCH_REBASE_FAILURE_HINT)
          : actionFailureHints(terminology.singular)[action];
      toastManager.add({
        type: "error",
        title: actionFailureLabels(terminology.singular)[action],
        description: readableFailure(failure, hint),
      });
      // A refused merge usually means new commits, so show what the host has now.
      if (action === "merge" || action === "enable-auto-merge") refreshDetail();
      onActed?.(action, "failed");
      return false;
    }
    if (action === "revert") {
      toastManager.add({
        type: "success",
        title: t("Revert {term} opened", { term: terminology.singular }),
      });
    }
    if (action === "delete-branch") {
      toastManager.add({ type: "success", title: t("Branch deleted") });
    }
    if (pullRequestActionNeedsHostRefresh(action)) {
      void invalidateAndRefresh();
    } else {
      activityQuery.refresh();
      nativeStackQuery.refresh();
    }
    onActed?.(action, "done", result.value);
    return true;
  };

  const perform = async (
    action: PullRequestAction,
    method?: PullRequestMergeMethod,
    updateMethod?: PullRequestUpdateMethod,
  ) => {
    if (!canWriteSourceControl || pendingAction !== null) return false;
    setPendingAction(action);
    return finishAction(action, method, updateMethod);
  };

  const performCommentAction = async (body: string, action: "close" | "reopen") => {
    if (!canWriteSourceControl || pendingAction !== null) return { commentPosted: false };
    setPendingAction(action);
    const commentResult = await postComment({
      environmentId,
      input: { ...reference, body },
    });
    if (commentResult._tag === "Failure") {
      setPendingAction(null);
      toastManager.add({ type: "error", title: t("Could not post the comment") });
      return { commentPosted: false };
    }
    const actionSucceeded = await finishAction(action);
    // Refresh the posted comment even if the subsequent state change fails.
    if (!actionSucceeded) refreshDetail();
    return { commentPosted: true };
  };

  type ThreadTask = {
    prompt: string;
    reviewComments?: ReadonlyArray<ReviewCommentContext>;
  };

  const attachTarget = composerDraftTarget ?? null;
  const canPrepareWorktree = prepareThread.isAllowed && canOperateThread;
  const canFixFindings = attachTarget !== null || canPrepareWorktree;
  const handoffLabels = pullRequestHandoffLabels(attachTarget !== null);
  const guideWriter = useReviewGuideWriter({
    environmentId,
    reference,
    title: detail?.title ?? null,
  });
  const writeGuide = () => {
    void guideWriter.write();
    if (guideWriter.data?.guide == null) selectTab("guide");
  };

  const openThreadWithTask = async (
    projectRef: ReturnType<typeof scopeProjectRef>,
    task: ThreadTask | null,
    opened?: { draftId: DraftId },
  ): Promise<{ draftId: DraftId } | null> => {
    const session =
      opened ??
      (await newThread(projectRef).then(
        (result) => result,
        () => null,
      ));
    if (session === null) return null;
    if (task === null) return session;
    writeHandoffToComposer(session.draftId, task);
    return session;
  };

  const startAsk = async (
    kind: string,
    task: ThreadTask,
    options?: { readonly keepGuide?: boolean },
  ) => {
    if (!detail || handoff !== null) return;
    if (attachTarget !== null) {
      writeHandoffToComposer(attachTarget, task);
      toastManager.add({
        type: "success",
        title: t("Added to the composer"),
        description:
          task.prompt.length > 0
            ? t("The question is in the composer. Read it over, then send.")
            : t("The {term} is in the composer. Type your question, then send.", {
                term: terminology.singular,
              }),
      });
      return;
    }
    setHandoff(kind);
    const projectRef = scopeProjectRef(actingEnvironmentId, acting?.projectId ?? detail.projectId);
    const opened = await openThreadWithTask(projectRef, task);
    setHandoff(null);
    if (opened !== null && options?.keepGuide === true) {
      const draft = useComposerDraftStore.getState().getDraftSession(opened.draftId);
      if (draft !== null) {
        useRightPanelStore
          .getState()
          .openPullRequest(scopeThreadRef(draft.environmentId, draft.threadId), {
            environmentId,
            projectId: reference.projectId,
            ...(reference.host === undefined ? {} : { host: reference.host }),
            repository: reference.repository,
            number: reference.number,
            url: detail.url,
            detailTab: "guide",
          });
      }
    }
    if (opened === null) {
      toastManager.add({
        type: "error",
        title: t("Could not open a thread"),
        description: t("Try again from the project, or open a thread first."),
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: t("Asked in a thread"),
      description:
        task.prompt.length > 0
          ? t("The question is in the composer. Read it over, then send.")
          : t("The {term} is in the composer. Type your question, then send.", {
              term: terminology.singular,
            }),
    });
  };

  const startHandoff = async (
    kind: string,
    task: { prompt: string; reviewComments?: ReadonlyArray<ReviewCommentContext> } | null,
    mode: "worktree" | "local" = "worktree",
    options?: { readonly preclaimed?: boolean },
  ) => {
    const preclaimed = options?.preclaimed === true;
    const releaseClaim = () => {
      if (preclaimed) setHandoff((current) => (current === kind ? null : current));
    };
    if (!handoffSummary || (!preclaimed && handoff !== null)) {
      releaseClaim();
      return;
    }
    if (attachTarget !== null && task !== null) {
      releaseClaim();
      writeHandoffToComposer(attachTarget, task);
      toastManager.add({
        type: "success",
        title: t("Added to the composer"),
        description: t("The task is in the composer. Read it over, then send."),
      });
      return;
    }
    if (checkoutRoot === null) {
      releaseClaim();
      return;
    }
    if (
      !prepareThread.isAllowed ||
      !readEnvironmentScope(actingEnvironmentId, AuthSourceControlWriteScope)
    ) {
      releaseClaim();
      return;
    }
    if (
      mode === "worktree" &&
      !readEnvironmentScope(actingEnvironmentId, AuthOrchestrationOperateScope)
    ) {
      releaseClaim();
      return;
    }
    if (!preclaimed) setHandoff(kind);
    const cancel = new AbortController();
    const toastId = toastManager.add({
      type: "loading",
      title: t("Preparing the {term} checkout...", { term: terminology.singular }),
      onClose: () => {
        cancel.abort();
      },
    });
    const projectRef = scopeProjectRef(
      actingEnvironmentId,
      acting?.projectId ?? handoffSummary.projectId,
    );
    // Checkout setup requires the thread to exist first.
    const opened = await newThread(projectRef).then(
      (session) => session,
      () => null,
    );
    if (cancel.signal.aborted) {
      setHandoff(null);
      return;
    }
    if (opened === null) {
      setHandoff(null);
      toastManager.update(toastId, {
        type: "error",
        title: t("Could not open a thread for the checkout"),
        description: t("Try again from the project, or open a thread first."),
      });
      return;
    }
    const checkout = prepareThread.run({
      reference: handoffSummary.url,
      mode,
      threadId: opened.threadId,
    });
    const prepared = await prepareDraftCheckout(
      opened.draftId,
      projectRef,
      mode,
      checkout,
      cancel.signal,
    );
    if (cancel.signal.aborted || prepared._tag === "Cancelled") {
      if (!cancel.signal.aborted) toastManager.close(toastId);
      // Dismissal frees the draft, but the server checkout runs on and a retry would race it.
      void checkout.then(
        () => setHandoff(null),
        () => setHandoff(null),
      );
      return;
    }
    setHandoff(null);
    if (prepared._tag === "Failure") {
      toastManager.update(toastId, {
        type: "error",
        title: t("Could not prepare the {term} checkout", { term: terminology.singular }),
        description: checkoutFailureDescription(
          isAtomCommandInterrupted(prepared) ? undefined : squashAtomCommandFailure(prepared),
        ),
      });
      return;
    }
    if (task === null) {
      toastManager.update(
        toastId,
        prepared.value.isOnPullRequestHead
          ? {
              type: "success",
              title: mode === "local" ? t("Checked out here") : t("Checked out"),
              description:
                mode === "local"
                  ? t("This repository is on the {term}'s branch, with a thread open on it.", {
                      term: terminology.singular,
                    })
                  : t("The {term} is in its own worktree, with a thread open on it.", {
                      term: terminology.singular,
                    }),
            }
          : offHeadPullRequestCheckoutToast(terminology),
      );
      return;
    }
    await openThreadWithTask(projectRef, task, opened);
    toastManager.update(
      toastId,
      prepared.value.isOnPullRequestHead
        ? {
            type: "success",
            title: t("Checkout ready"),
            description: t("The task is in the composer. Read it over, then send."),
          }
        : offHeadPullRequestCheckoutToast(terminology),
    );
  };

  const askAboutPullRequest = () => {
    if (!detail) return;
    void startAsk("ask", {
      ...buildAskAboutPullRequestHandoff({
        number: detail.number,
        title: detail.title,
        url: detail.url,
        headBranch: detail.headBranch,
        baseBranch: detail.baseBranch,
        state: detail.state,
        isDraft: detail.isDraft,
      }),
    });
  };

  const explainPullRequest = () => {
    if (!detail) return;
    void startAsk("explain", {
      ...buildExplainPullRequestHandoff({
        number: detail.number,
        title: detail.title,
        url: detail.url,
        headBranch: detail.headBranch,
        baseBranch: detail.baseBranch,
        state: detail.state,
        isDraft: detail.isDraft,
      }),
    });
  };

  const askAboutGuideStop = (stop: PullRequestReviewGuideStop, index: number, question: string) => {
    if (!detail) return;
    void startAsk(
      `guide-stop:${index}`,
      buildAskAboutGuideStopHandoff({
        number: detail.number,
        title: detail.title,
        url: detail.url,
        headBranch: detail.headBranch,
        baseBranch: detail.baseBranch,
        state: detail.state,
        isDraft: detail.isDraft,
        stop: {
          index,
          title: stop.title,
          summary: stop.summary,
          attention: stop.attention?.note ?? null,
          excerpts: stop.excerpts,
        },
        question,
      }),
      { keepGuide: true },
    );
  };

  const addSelectionToAgent = (
    selection: PullRequestAgentSelectionInput,
    options?: { readonly keepGuide?: boolean },
  ) => {
    if (!detail) return;
    void startAsk(
      `selection:${selection.comment.id}`,
      buildAddSelectionToAgentHandoff({
        number: detail.number,
        title: detail.title,
        url: detail.url,
        headBranch: detail.headBranch,
        baseBranch: detail.baseBranch,
        state: detail.state,
        isDraft: detail.isDraft,
        comment: selection.comment,
        request: selection.request,
      }),
      options,
    );
  };

  const addCommentToChat = (subject: PullRequestChatSubject) => {
    if (!detail || attachTarget === null) return;
    const thread =
      subject.kind === "comment"
        ? detail.reviewThreads.find((candidate) =>
            candidate.comments.some((comment) => comment.id === subject.comment.id),
          )
        : undefined;
    const comment = buildPullRequestCommentContext(
      detail,
      thread === undefined ? subject : { kind: "thread", thread },
    );
    if (comment === null) return;
    const store = useComposerDraftStore.getState();
    const reference = buildPullRequestContext({
      number: detail.number,
      title: detail.title,
      url: detail.url,
      headBranch: detail.headBranch,
      baseBranch: detail.baseBranch,
      state: detail.state,
      isDraft: detail.isDraft,
    });
    const hasReference = (store.getComposerDraft(attachTarget)?.reviewComments ?? []).some(
      (existing) => existing.pullRequest?.url === detail.url,
    );
    if (!hasReference) store.addReviewComment(attachTarget, reference, { insertAtCaret: false });
    store.addReviewComment(attachTarget, comment, { insertAtCaret: false });
    toastManager.add({ type: "success", title: t("Added to the composer") });
  };

  const startCheckout = (mode: "worktree" | "local") => {
    if (!handoffSummary) return;
    void startHandoff(`checkout:${mode}`, null, mode);
  };

  const startFixFinding = (finding: PullRequestFinding) => {
    if (!detail) return;
    void startHandoff(
      pullRequestFindingKey(finding),
      buildFixFindingHandoff({
        number: detail.number,
        title: detail.title,
        url: detail.url,
        headBranch: detail.headBranch,
        baseBranch: detail.baseBranch,
        state: detail.state,
        isDraft: detail.isDraft,
        finding,
        inThisThread: attachTarget !== null,
      }),
    );
  };

  const findingsFetchAbortRef = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts an in-flight on-demand activity fetch when switching pull requests or unmounting
  useEffect(() => {
    return () => {
      findingsFetchAbortRef.current?.abort();
      findingsFetchAbortRef.current = null;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- switching pull requests cancels any pending activity fetch for the previous PR
  }, [tabScopeKey]);

  const startFixFindings = () => {
    if (!detail || handoff !== null || findingsFetchAbortRef.current !== null) return;
    const buildTask = (loadedActivity: NonNullable<typeof activity>) =>
      buildFixFindingsHandoff({
        number: detail.number,
        title: detail.title,
        url: detail.url,
        headBranch: detail.headBranch,
        baseBranch: detail.baseBranch,
        state: detail.state,
        isDraft: detail.isDraft,
        reviewThreads: loadedActivity.reviewThreads,
        comments: loadedActivity.comments,
        checks: checksStale ? [] : detail.checks,
        commentsTruncated: loadedActivity.commentsTruncated,
        inThisThread: attachTarget !== null,
      });
    if (activity !== null) {
      void startHandoff("findings", buildTask(activity));
      return;
    }
    const controller = new AbortController();
    findingsFetchAbortRef.current = controller;
    setHandoff("findings");
    void (async () => {
      const activityAtom = pullRequestEnvironment.activity({ environmentId, input: reference });
      const fetched = await executeAtomQuery(appAtomRegistry, activityAtom, {
        refresh: shouldRefreshPullRequestActivityRead(
          appAtomRegistry.get(activityAtom),
          PULL_REQUEST_ACTIVITY_STALE_TIME_MS,
        ),
        reportFailure: false,
        signal: controller.signal,
      });
      if (findingsFetchAbortRef.current === controller) {
        findingsFetchAbortRef.current = null;
      }
      if (controller.signal.aborted) {
        setHandoff((current) => (current === "findings" ? null : current));
        return;
      }
      if (fetched._tag !== "Success") {
        setHandoff((current) => (current === "findings" ? null : current));
        toastManager.add({
          type: "error",
          title: t("Could not load pull request activity"),
          description: formatEnvironmentQueryError(fetched.cause),
        });
        return;
      }
      await startHandoff("findings", buildTask(fetched.value), "worktree", { preclaimed: true });
    })();
  };

  const startResolveConflicts = () => {
    if (!handoffSummary) return;
    void startHandoff("conflicts", {
      prompt: buildResolveConflictsPrompt({
        number: handoffSummary.number,
        url: handoffSummary.url,
        headBranch: handoffSummary.headBranch,
        baseBranch: handoffSummary.baseBranch,
        inThisThread: attachTarget !== null,
      }),
    });
  };

  const selectMergeMethod = (method: PullRequestMergeMethod) => {
    setMergeMethod(method);
    setLastSelectedMergeMethod(method);
  };
  const selectActingEnvironment = (next: EnvironmentId) =>
    setActingScope({ pullRequestKey, environmentId: next });
  const allowedMergeMethods = allowedPullRequestMergeMethods(detail);
  const currentMergeMethod =
    mergeMethodSelection?.pullRequestKey === pullRequestKey ? mergeMethodSelection.method : null;
  const selectedMergeMethod = resolvePullRequestMergeMethod(
    allowedMergeMethods,
    currentMergeMethod,
    projectDefaultMergeMethod,
    lastSelectedMergeMethod,
  );
  const mergeMethodLabel = (method: PullRequestMergeMethod) =>
    t(PULL_REQUEST_MERGE_METHOD_LABELS[method]);
  const selectedMergeMethodLabel = mergeMethodLabel(selectedMergeMethod);
  const pendingAutoMergeLabel = t("Auto-merge ({method})", {
    method: selectedMergeMethodLabel.toLowerCase(),
  });
  const conflicting = isPullRequestConflicting(detail);
  const queue = detail?.mergeQueue;
  const autoMergeArmed = detail?.state === "open" && detail.autoMergeEnabled === true;
  const armedMergeMethod = detail?.autoMergeMethod;
  const armedAutoMergeLabel = armedMergeMethod
    ? t("Auto-merge ({method})", {
        method: mergeMethodLabel(armedMergeMethod).toLowerCase(),
      })
    : t("Auto-merge");
  const workflowApprovalsRequired =
    detail?.state === "open" ? (detail.workflowApprovalsRequired ?? 0) : 0;
  const freshness = detail === null ? null : resolveBaseFreshness(detail);
  const visibleTabs = TABS.filter((item) => isTabAvailable(item.value)).map((item) => ({
    ...item,
    label: t(item.label),
  }));
  const can = (action: PullRequestAction) =>
    detail?.capabilities.actions.includes(action) === true &&
    detail.viewerPermissions.actions.includes(action);
  const detailChecksState = detail ? pullRequestChecksState(detail.checks) : null;
  const latestChecksState =
    sharedSummary?.checksState === undefined ? detailChecksState : sharedSummary.checksState;
  // List rollups can omit workflows awaiting approval. Only refreshed detail can clear those.
  const checksState =
    latestChecksState !== "failing" &&
    detail?.checks.some((check) => check.status === "action-required")
      ? "pending"
      : latestChecksState;
  const checksStale = checksState !== detailChecksState;
  const primaryAction = detail
    ? resolvePullRequestPrimaryControl({
        state: detail.state,
        isDraft: detail.isDraft,
        mergeability: detail.mergeability,
        checksState,
        autoMergeEnabled: detail.autoMergeEnabled,
        hasMergeMethod: allowedMergeMethods.length > 0,
        canMerge: !stackOwnsMerge && can("merge"),
        canMarkReady: can("ready"),
        canEnableAutoMerge: !stackOwnsMerge && can("enable-auto-merge"),
      })
    : null;
  const showsDraftToggle =
    detail?.state === "open" &&
    can(detail.isDraft ? "ready" : "draft") &&
    !(detail.isDraft && primaryAction === "ready");
  const showsAutoMerge =
    canMergeSinglePullRequest &&
    detail?.state === "open" &&
    ((autoMergeArmed && can("disable-auto-merge")) ||
      (!autoMergeArmed &&
        primaryAction !== "enable-auto-merge" &&
        !detail.isDraft &&
        !conflicting &&
        can("enable-auto-merge") &&
        allowedMergeMethods.length > 0));
  const showsMergeNow =
    !queue &&
    canMergeSinglePullRequest &&
    detail?.state === "open" &&
    (primaryAction === "enable-auto-merge" || primaryAction === "auto-merge-armed") &&
    can("merge") &&
    !detail.isDraft &&
    !conflicting &&
    allowedMergeMethods.length > 0;
  const showsMergeMethods =
    !queue &&
    detail?.state === "open" &&
    can("merge") &&
    !detail.isDraft &&
    !conflicting &&
    allowedMergeMethods.length > 1;
  const statePresentation = detail
    ? resolvePullRequestState({ state: detail.state, isDraft: detail.isDraft })
    : null;
  const showsDeleteBranch = detail !== null && canDeletePullRequestBranch(detail);
  const environmentConnected = environments.some(
    (environment) =>
      environment.environmentId === environmentId && environment.connection.phase === "connected",
  );
  const confirmDeleteBranch = async () => {
    if (detail === null) return;
    const confirmed = await readLocalApi()?.dialogs.confirm(
      [
        t("Delete branch {branch}?", { branch: detail.headBranch }),
        t(
          "This deletes {branch} from {repository}. Local branches and worktrees are not changed.",
          {
            branch: detail.headBranch,
            repository: detail.headRepositoryNameWithOwner ?? detail.repository,
          },
        ),
      ].join("\n"),
      { variant: "destructive" },
    );
    if (confirmed) void perform("delete-branch");
  };
  const showsApproveWorkflows =
    workflowApprovalsRequired > 0 && !checksStale && can("approve-workflows");
  const checksSummary = checksStale
    ? checksState === null
      ? t("No checks reported")
      : pullRequestChecksStatePresentation(checksState).label
    : detail
      ? summarizePullRequestChecks(detail.checks)
      : null;
  const reviewOutcomes =
    detail && activity !== null && !detail.commentsTruncated
      ? latestPullRequestReviewOutcomes(detail.comments, detail.commits)
      : null;
  const viewerReview =
    detail && reviewOutcomes !== null && !hostClient?.omitsReviewVerdicts
      ? resolvePullRequestViewerReview({
          viewer: detail.viewer,
          author: detail.author,
          state: detail.state,
          isDraft: detail.isDraft,
          canApprove:
            detail.capabilities.review.verdicts.includes("approve") &&
            detail.viewerPermissions.verdicts.includes("approve"),
          outcomes: reviewOutcomes,
        })
      : null;
  const approvalCount =
    reviewOutcomes?.filter((entry) => entry.outcome === "approved" && !entry.stale).length ?? 0;
  const approvalAdvisory = detail?.viewerPermissions.approvalAdvisory === true;

  const checkoutControl =
    context === "page" ? (
      <PullRequestCheckoutMenu
        term={terminology.singular}
        handoff={handoff}
        checkoutRoot={checkoutRoot}
        canPrepareWorktree={canPrepareWorktree}
        canCheckoutHere={prepareThread.isAllowed}
        onCheckout={startCheckout}
        pickableEnvironments={pickableEnvironments}
        actingEnvironmentId={actingEnvironmentId}
        onActingEnvironmentChange={selectActingEnvironment}
      />
    ) : null;

  const resolveConflictsControl = (
    <PullRequestResolveConflictsButton
      handoff={handoff}
      unavailable={attachTarget === null && (checkoutRoot === null || !canPrepareWorktree)}
      onResolve={startResolveConflicts}
    />
  );

  // The summary renders every comment; these change with every query state, and a new handler
  // would re-render that whole tree. They are only called from events.
  const startFixFindingStable = useStableCallback(startFixFinding);
  const addCommentToChatStable = useStableCallback(addCommentToChat);
  const refreshFromHostStable = useStableCallback(refreshFromHost);

  if (detailQuery.isPending && !detail) {
    return (
      <PullRequestDetailGhost
        seed={matchingListEntry}
        summary={sharedSummary}
        checkoutCommand={checkoutCommand}
        onCheckoutError={reportCheckoutCommandError}
        number={reference.number}
        tabs={visibleTabs}
        activeTab={tab}
        threadRef={threadRef}
        {...(onBack ? { onBack } : {})}
        {...(onClose ? { onClose } : {})}
        actions={
          handoffSummary ? (
            <TooltipProvider delay={150} closeDelay={150} timeout={400}>
              {handoffSummary.state === "open" && handoffSummary.mergeability === "conflicting"
                ? resolveConflictsControl
                : null}
              {checkoutControl}
            </TooltipProvider>
          ) : undefined
        }
      />
    );
  }

  return (
    <SharedTooltipProvider>
      <div className="relative flex h-full min-h-0 w-full flex-col bg-background">
        {threadPickerOpen && detail ? (
          <PullRequestThreadLinks
            key={`${environmentId}:${detail.url}`}
            display="picker"
            environmentId={environmentId}
            reference={reference}
            url={detail.url}
            threadRef={null}
            onPickerOpenChange={setThreadPickerOpen}
          />
        ) : null}
        <div
          className={cn(
            "@container/pr-header grid min-w-0 shrink-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2",
            detail && "border-b border-border/60",
            !detail && !onClose && "hidden",
          )}
        >
          <PullRequestDetailCrumbs
            detail={detail}
            threadRef={threadRef}
            toneClassName={statePresentation?.toneClassName ?? null}
            condensed={condensed}
            repositoryUrl={repositoryUrl}
            openOnHostText={openOnHostText}
            onBack={onBack}
          />
          <div className="mr-4 flex h-7 shrink-0 select-none items-center justify-end gap-1">
            {detail ? (
              <TooltipProvider delay={150} closeDelay={150} timeout={400}>
                {context === "page" ? (
                  <PullRequestThreadLinks
                    display="count"
                    environmentId={environmentId}
                    reference={reference}
                    url={detail.url}
                    threadRef={null}
                  />
                ) : null}
                {!nativeStack && supportsStackActions && nativeStackQuery.error ? (
                  <Button variant="ghost" size="xs" onClick={nativeStackQuery.refresh}>
                    {t("Retry stack lookup")}
                  </Button>
                ) : null}
                {nativeStack ? (
                  <PullRequestStackMenu
                    hostLabel={hostClient.label}
                    terminology={terminology}
                    stack={nativeStack}
                    notice={nativeStackQuery.notice}
                    onRetry={nativeStackQuery.error ? nativeStackQuery.refresh : undefined}
                    reference={reference}
                    environmentId={environmentId}
                    shownHeadSha={shownHeadSha}
                    onSelect={onSelectPullRequest}
                    mergeMethod={selectedMergeMethod}
                    stale={!nativeStackQuery.isFresh}
                    canMerge={
                      supportsStackActions && can("merge") && allowedMergeMethods.length > 0
                    }
                    canRebase={
                      supportsStackActions && detail.viewerPermissions.stackRebase === true
                    }
                    canAutoMerge={
                      stackAutoMerge && can("enable-auto-merge") && allowedMergeMethods.length > 0
                    }
                    preferAutoMerge={checksState !== null && checksState !== "passing"}
                    autoMergeArmed={stackAutoMerge && autoMergeArmed}
                    canCancelAutoMerge={stackAutoMerge && can("disable-auto-merge")}
                    onActed={() => {
                      refreshDetail();
                      onActed?.();
                    }}
                  />
                ) : null}
                {viewerReview !== null ? (
                  <PullRequestApproveAction
                    key={pullRequestKey}
                    environmentId={environmentId}
                    reference={reference}
                    pullRequestKey={pullRequestKey}
                    headSha={shownHeadSha}
                    viewerReview={viewerReview}
                    emphasized={
                      !approvalAdvisory &&
                      !stackOwnsMerge &&
                      primaryAction !== "merge" &&
                      primaryAction !== "enable-auto-merge"
                    }
                    approvalAdvisory={approvalAdvisory}
                    onFinishReview={() => setOpenReviewRequest((count) => count + 1)}
                    onApproved={refreshDetail}
                  />
                ) : null}
                <PullRequestPrimaryAction
                  mergeBlockedReason={mergeBlockedReason}
                  pullRequestKey={pullRequestKey}
                  primaryAction={primaryAction}
                  autoMergeArmed={autoMergeArmed}
                  armedAutoMergeLabel={armedAutoMergeLabel}
                  pendingAutoMergeLabel={pendingAutoMergeLabel}
                  selectedMergeMethod={selectedMergeMethod}
                  selectedMergeMethodLabel={selectedMergeMethodLabel}
                  statePresentation={statePresentation}
                  pendingAction={pendingAction}
                  perform={perform}
                  resolveConflicts={resolveConflictsControl}
                />
                {checkoutControl}
                <PullRequestActionsMenu
                  observedAt={observedAt}
                  environmentId={environmentId}
                  reference={reference}
                  pullRequestKey={pullRequestKey}
                  detail={detail}
                  terminology={terminology}
                  threadRef={threadRef}
                  linkThreadRef={
                    threadRef ??
                    (typeof composerDraftTarget === "object" ? composerDraftTarget : null)
                  }
                  onThreadPickerOpenChange={setThreadPickerOpen}
                  refreshing={refreshing}
                  refreshFromHost={refreshFromHost}
                  handoff={handoff}
                  attachesToComposer={attachTarget !== null}
                  askAboutPullRequest={askAboutPullRequest}
                  explainPullRequest={explainPullRequest}
                  canFixFindings={canFixFindings}
                  startFixFindings={startFixFindings}
                  handoffLabels={handoffLabels}
                  canWriteGuide={reviewGuidesEnabled && guideWriter.canWrite}
                  guideRunning={guideWriter.running}
                  guideWritten={guideWriter.data?.guide != null}
                  writeGuide={writeGuide}
                  pickableEnvironments={pickableEnvironments}
                  actingEnvironmentId={actingEnvironmentId}
                  onActingEnvironmentChange={selectActingEnvironment}
                  can={can}
                  autoMergeArmed={autoMergeArmed}
                  showsDraftToggle={showsDraftToggle}
                  showsMergeNow={showsMergeNow}
                  showsAutoMerge={showsAutoMerge}
                  showsMergeMethods={showsMergeMethods}
                  allowedMergeMethods={allowedMergeMethods}
                  selectedMergeMethod={selectedMergeMethod}
                  onSelectMergeMethod={selectMergeMethod}
                  showsDeleteBranch={showsDeleteBranch}
                  environmentConnected={environmentConnected}
                  canWriteSourceControl={canWriteSourceControl}
                  onMaintainerEditsSaved={refreshDetail}
                  confirmDeleteBranch={confirmDeleteBranch}
                  pendingAction={pendingAction}
                  perform={perform}
                  openOnHostText={openOnHostText}
                  copyReference={copyReference}
                />
              </TooltipProvider>
            ) : null}
            {onClose ? (
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={t("Collapse {term} panel", { term: terminology.singular })}
                onClick={onClose}
              >
                <PanelRightIcon className="size-3.5" />
              </Button>
            ) : null}
          </div>

          <div
            className={cn(
              "col-span-2 grid",
              condensed
                ? "grid-rows-[1fr]"
                : "grid-rows-[0fr] transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none",
            )}
          >
            <div
              ref={condensedRowRef}
              className={cn(
                "min-h-0 overflow-hidden transition-[opacity,transform] duration-150 ease-out motion-reduce:transform-none motion-reduce:transition-none",
                condensed
                  ? "translate-y-0 opacity-100 delay-50"
                  : "translate-y-1 opacity-0 duration-100",
              )}
              inert={!condensed}
              data-workspace-scroll-swap
            >
              {detail ? (
                <div className="col-span-2 min-w-0 px-4 pb-2 pt-1">
                  <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                    <span className="flex min-w-0 shrink items-center gap-1.5 overflow-hidden text-xs text-muted-foreground">
                      <PullRequestActorLabel
                        actor={detail.author}
                        profileUrl={authorProfileUrl}
                        threadRef={threadRef}
                        variant="avatar"
                        className="shrink-0"
                      />
                      <span className="shrink-0">
                        <RelativeTime timestamp={detail.updatedAt} />
                      </span>
                    </span>
                    <span aria-hidden className="h-3 w-px shrink-0 bg-border/70" />
                    <span className="flex min-w-0 flex-1 items-center gap-1.5 font-mono text-2xs text-muted-foreground/65">
                      <PullRequestBaseBranch
                        baseBranch={detail.baseBranch}
                        freshness={freshness}
                        stacked={isStackedPullRequest}
                        pending={actionPending}
                        onUpdate={(method) => void perform("update-branch", undefined, method)}
                        hidden={!condensed}
                        iconClassName="size-3"
                      />
                      <ArrowLeftIcon
                        aria-label={t("receives changes from")}
                        className="size-3 shrink-0 opacity-60"
                      />
                      <SharedTooltipTrigger
                        render={
                          <code className="flex min-w-0 flex-1">
                            <MiddleTruncate value={detail.headBranch} showTitle={false} />
                          </code>
                        }
                        side="top"
                        label={detail.headBranch}
                      />
                    </span>
                    <span className="ml-auto inline-flex shrink-0 items-baseline justify-end gap-2 text-2xs">
                      <span
                        className="inline-flex items-baseline gap-1 tabular-nums"
                        aria-label={t(
                          detail.changedFiles === 1
                            ? "{count} changed file"
                            : "{count} changed files",
                          { count: formatCount(detail.changedFiles) },
                        )}
                      >
                        <FileDiffIcon aria-hidden className="size-3 self-center" />
                        {formatCount(detail.changedFiles)}
                      </span>
                      <PullRequestChangeBreakdownStat
                        environmentId={environmentId}
                        reference={reference}
                        additions={detail.additions}
                        deletions={detail.deletions}
                        formatCount={formatCount}
                        className="shrink-0 font-mono text-2xs"
                        eager
                      />
                    </span>
                  </div>
                </div>
              ) : null}
            </div>
          </div>

          <div
            className={cn(
              "col-span-2 grid",
              condensed
                ? "grid-rows-[0fr]"
                : "grid-rows-[1fr] transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none",
            )}
          >
            <div
              ref={foldRef}
              className={cn(
                "min-h-0 overflow-hidden transition-[opacity,transform] duration-150 ease-out motion-reduce:transform-none motion-reduce:transition-none",
                condensed
                  ? "-translate-y-1 opacity-0 duration-100"
                  : "translate-y-0 opacity-100 delay-50",
              )}
              inert={condensed}
              data-workspace-scroll-swap
            >
              {detail ? (
                <PullRequestDetailHeaderBody
                  title={
                    <PullRequestTitleEditor
                      environmentId={environmentId}
                      reference={reference}
                      pullRequestKey={pullRequestKey}
                      detail={detail}
                      canWriteSourceControl={canWriteSourceControl}
                      onSaved={refreshDetail}
                    />
                  }
                  author={
                    <PullRequestActorLabel
                      actor={detail.author}
                      profileUrl={authorProfileUrl}
                      threadRef={threadRef}
                    />
                  }
                  updated={
                    <span>
                      {t("updated")} <RelativeTime timestamp={detail.updatedAt} />
                    </span>
                  }
                  checkout={
                    checkoutCommand ? (
                      <PullRequestCopyableCode
                        key={checkoutCommand}
                        value={checkoutCommand}
                        target={t("{term} checkout command", { term: terminology.singular })}
                        copyLabel={t("Copy checkout command")}
                        copiedLabel={t("Checkout command copied")}
                        className="ml-auto font-mono"
                        tooltipSide="bottom"
                        onError={reportCheckoutCommandError}
                      />
                    ) : null
                  }
                  base={
                    <PullRequestBaseBranch
                      baseBranch={detail.baseBranch}
                      freshness={freshness}
                      stacked={isStackedPullRequest}
                      pending={actionPending}
                      onUpdate={(method) => void perform("update-branch", undefined, method)}
                      hidden={condensed}
                    />
                  }
                  head={
                    <PullRequestCopyableCode
                      key={detail.headBranch}
                      value={detail.headBranch}
                      target={t("branch name")}
                      copyLabel={t("Copy {term} branch", { term: terminology.singular })}
                      copiedLabel={t("Branch name copied")}
                    />
                  }
                  files={t(detail.changedFiles === 1 ? "{count} file" : "{count} files", {
                    count: formatCount(detail.changedFiles),
                  })}
                  diffStat={
                    <PullRequestChangeBreakdownStat
                      environmentId={environmentId}
                      reference={reference}
                      additions={detail.additions}
                      deletions={detail.deletions}
                      formatCount={formatCount}
                      className="shrink-0 font-mono text-xs"
                      eager
                    />
                  }
                />
              ) : null}
            </div>
          </div>

          {unseenHeadSha !== undefined && shownHeadSha !== undefined ? (
            <div className="col-span-2 px-4 pb-2">
              <Alert variant="warning">
                <TriangleAlertIcon />
                <AlertDescription>
                  {t("New commits were pushed. A merge or review still applies to {sha}.", {
                    sha: shownHeadSha.slice(0, 7),
                  })}
                </AlertDescription>
                <AlertAction>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={isInvalidating}
                    onClick={() => {
                      void refreshFromHost().then(() =>
                        setSeenHead({ key: seenHeadKey, sha: unseenHeadSha }),
                      );
                    }}
                  >
                    {t("Load new commits")}
                  </Button>
                </AlertAction>
              </Alert>
            </div>
          ) : null}
          {detail ? (
            <PullRequestDetailTabBar
              tabs={visibleTabs}
              value={tab}
              onValueChange={selectTab}
              onTabIntent={handleTabIntent}
            >
              {tab === "summary" ? (
                showsApproveWorkflows ? (
                  <PullRequestApproveWorkflowsButton
                    pullRequestKey={pullRequestKey}
                    pendingAction={pendingAction}
                    perform={perform}
                  />
                ) : (
                  <PullRequestChecksStatusLine
                    className="text-muted-foreground"
                    aria-label={
                      checksSummary
                        ? t("Checks: {summary}", { summary: checksSummary })
                        : t("Checks")
                    }
                    icon={
                      checksState !== null ? (
                        <PullRequestChecksPopover
                          checks={detail.checks}
                          stale={checksStale}
                          checksState={checksState}
                          threadRef={threadRef}
                        />
                      ) : (
                        <CircleDotIcon aria-hidden className="size-3.5" />
                      )
                    }
                    label={checksSummary}
                  />
                )
              ) : tab === "timeline" ? (
                <div className="ml-auto flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                  <PullRequestMetaLine
                    className={cn(
                      "whitespace-nowrap text-2xs transition-opacity",
                      (activityPending || activityError) && "opacity-35",
                    )}
                  >
                    <span
                      className="inline-flex items-center gap-1"
                      aria-label={
                        activityError
                          ? t("Comments unavailable")
                          : t(detail.commentCount === 1 ? "{count} comment" : "{count} comments", {
                              count: formatCount(detail.commentCount),
                            })
                      }
                    >
                      <MessageSquareIcon aria-hidden className="size-3" />
                      {activityError
                        ? "-"
                        : activityPending
                          ? "…"
                          : formatCount(detail.commentCount)}
                    </span>
                    <span
                      className="inline-flex items-center gap-1"
                      aria-label={
                        activityError
                          ? t("Commits unavailable")
                          : t(detail.commits.length === 1 ? "{count} commit" : "{count} commits", {
                              count: formatCount(detail.commits.length),
                            })
                      }
                    >
                      <GitCommitHorizontalIcon aria-hidden className="size-3" />
                      {activityError
                        ? "-"
                        : activityPending
                          ? "…"
                          : formatCount(detail.commits.length)}
                    </span>
                    {detail.reviewDecision ? (
                      <PullRequestReviewDecisionGlyph decision={detail.reviewDecision} labeled />
                    ) : approvalCount > 0 ? (
                      <span
                        className={cn(
                          "inline-flex items-center gap-1",
                          pullRequestReviewOutcomeToneClassName("approved"),
                        )}
                      >
                        <PullRequestReviewOutcomeIcon outcome="approved" className="size-3" />
                        <span aria-hidden>{formatCount(approvalCount)}</span>
                        <span className="sr-only">
                          {t(approvalCount === 1 ? "{count} approval" : "{count} approvals", {
                            count: formatCount(approvalCount),
                          })}
                        </span>
                      </span>
                    ) : null}
                  </PullRequestMetaLine>
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    aria-label={
                      timelineOrder === "newest"
                        ? t("Show oldest activity first")
                        : t("Show newest activity first")
                    }
                    onClick={() =>
                      setTimelineOrder((value) => (value === "newest" ? "oldest" : "newest"))
                    }
                  >
                    <ArrowDownUpIcon aria-hidden className="size-3" />
                    {timelineOrder === "newest" ? t("Newest first") : t("Oldest first")}
                  </Button>
                </div>
              ) : null}
            </PullRequestDetailTabBar>
          ) : null}
        </div>

        <SourceControlAppAccessNotice
          environmentId={environmentId}
          provider={detail?.provider ?? repositoryIdentity?.provider}
          host={reference.host}
          repository={reference.repository}
          className="border-b border-border/60"
        />
        <div
          className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
          onScrollCapture={(event) => {
            const scroller = scrollerByTab.current[tab];
            if (event.target !== scroller || scroller === null || scroller === undefined) return;
            const top = scroller.scrollTop;
            const previous = condensedByTab[tab] ?? false;
            const foldHeight = foldRef.current?.scrollHeight ?? 0;
            let next = previous;
            if (previous) {
              if (top < 4 && foldHeight > 0) next = false;
            } else if (foldHeight > 0 && top > foldHeight + 32) {
              const chromeDelta = foldHeight - (condensedRowRef.current?.scrollHeight ?? 0);
              compensationRef.current = { tab, scroller, target: top - chromeDelta };
              next = true;
            }
            if (next === previous) return;
            if (tab === "summary") summaryCondensedByScopeKey.set(tabScopeKey, next);
            condensedByScopeKey.set(tabScopeKey, { ...condensedByTab, [tab]: next });
            setCondensedByTab({ ...condensedByTab, [tab]: next });
          }}
        >
          {detailQuery.error && !detail ? (
            <PullRequestsUnavailableState
              {...(isPullRequestNotFound(detailQuery.failure)
                ? {
                    title: t("{term} #{number} not found", {
                      term: capitalizeTerm(terminology.singular),
                      number: reference.number,
                    }),
                    error: t(
                      "It may be an issue rather than a {term}, or this account can't see it.",
                      { term: terminology.singular },
                    ),
                  }
                : { error: detailQuery.error })}
              refreshing={detailQuery.isPending}
              onRetry={refreshDetail}
              {...(unavailableHostUrl
                ? {
                    host: {
                      url: unavailableHostUrl,
                      threadRef,
                      openLabel: openOnHostLabel(
                        sourceControlClients.get(repositoryIdentity?.provider),
                      ),
                    },
                  }
                : {})}
            />
          ) : detail ? (
            <PullRequestMarkdownContext value={markdownContext}>
              {mountedTabs.has("artifacts") && artifactsUrl && !backgroundThread ? (
                <Suspense
                  fallback={tab === "artifacts" && <DiffPanelLoadingState label={t("Loading…")} />}
                >
                  <PullRequestArtifactsTab
                    key={`${tabScopeKey}:${shownHeadSha}`}
                    active={tab === "artifacts"}
                    refreshRef={refreshArtifacts}
                    environmentId={environmentId}
                    reference={reference}
                    headSha={shownHeadSha}
                    cwd={detail.workspaceRoot}
                    host={{ url: artifactsUrl, openLabel: openOnHostText, threadRef }}
                  />
                </Suspense>
              ) : null}
              {mountedTabs.has("summary") ? (
                <div className={cn("absolute inset-0", tab !== "summary" && "invisible")}>
                  <PullRequestSummaryTab
                    observedAt={observedAt}
                    scrollerRef={scrollerRefs.summary}
                    revealUrl={tab === "summary" ? revealUrl : undefined}
                    onRevealSettled={onRevealSettled}
                    environmentId={environmentId}
                    threadRef={threadRef}
                    reference={reference}
                    detail={detail}
                    activityPending={activityPending}
                    checksStale={checksStale}
                    activityError={activityError}
                    pendingFinding={handoff}
                    fixFindingLabel={handoffLabels.fixFinding}
                    fixCheckLabel={handoffLabels.fixCheck}
                    {...(canFixFindings ? { onFixFinding: startFixFindingStable } : {})}
                    {...(attachTarget === null ? {} : { onAddToChat: addCommentToChatStable })}
                    onRefresh={refreshDetail}
                    onRefreshChecks={refreshFromHostStable}
                  />
                </div>
              ) : null}
              {mountedTabs.has("guide") ? (
                <div
                  className={cn("absolute inset-0", tab !== "guide" && "invisible")}
                  // Read by the guide run notifier, which stays quiet for a guide on screen.
                  data-guide-shown={tab === "guide" ? guideKey : undefined}
                >
                  <PullRequestGuideTab
                    environmentId={environmentId}
                    reference={reference}
                    active={tab === "guide"}
                    title={detail.title}
                    workspaceRoot={detail.workspaceRoot}
                    canComment={
                      detail.capabilities.review.inlineComment && detail.viewerPermissions.comment
                    }
                    rangeComments={detail.capabilities.review.rangeComment === true}
                    completionScope={pullRequestCompletionScope(detail, environmentId, reference)}
                    onAskAboutLines={(comment, request) =>
                      addSelectionToAgent({ comment, request }, { keepGuide: true })
                    }
                    onAskAboutStop={askAboutGuideStop}
                    onFinishReview={
                      detail.capabilities.review.verdicts.some((verdict) =>
                        detail.viewerPermissions.verdicts.includes(verdict),
                      )
                        ? () => setOpenReviewRequest((count) => count + 1)
                        : null
                    }
                    onOpenFile={openFileInCode}
                    onTourShown={onGuideShown}
                  />
                </div>
              ) : null}
              {mountedTabs.has("timeline") ? (
                <div className={cn("absolute inset-0", tab !== "timeline" && "invisible")}>
                  {activityPending ? (
                    <div tabIndex={-1} data-workspace-focus-default className="h-full outline-none">
                      <PullRequestTimelineGhost />
                    </div>
                  ) : activityError ? (
                    <PullRequestActivityUnavailableState
                      error={activityError}
                      term={terminology.singular}
                      onRetry={activityQuery.refresh}
                    />
                  ) : (
                    <PullRequestTimelineTab
                      scrollerRef={scrollerRefs.timeline}
                      revealUrl={tab === "timeline" ? revealUrl : undefined}
                      onRevealSettled={onRevealSettled}
                      detail={detail}
                      environmentId={environmentId}
                      threadRef={threadRef}
                      reference={reference}
                      order={timelineOrder}
                      onOpenCommit={openCommit}
                      {...(attachTarget === null ? {} : { onAddToChat: addCommentToChat })}
                      onRefresh={refreshDetail}
                    />
                  )}
                </div>
              ) : null}
              {mountedTabs.has("code") ? (
                <div className={cn("absolute inset-0", tab !== "code" && "invisible")}>
                  <Suspense
                    fallback={
                      <div
                        tabIndex={-1}
                        data-workspace-focus-default
                        className="h-full outline-none"
                      >
                        <DiffPanelLoadingState
                          label={t("Loading {term} diff...", { term: terminology.singular })}
                        />
                      </div>
                    }
                  >
                    <PullRequestCodeTab
                      scrollerRef={scrollerRefs.code}
                      onAddToAgentSelection={addSelectionToAgent}
                      environmentId={environmentId}
                      threadRef={threadRef}
                      reference={reference}
                      detail={detail}
                      selectedCommitOid={selectedCodeCommitOid}
                      onSelectedCommitChange={selectCodeCommit}
                      pendingFinding={handoff}
                      fixFindingLabel={handoffLabels.fixFinding}
                      {...(canFixFindings ? { onFixFinding: startFixFinding } : {})}
                      {...(attachTarget === null ? {} : { onAddToChat: addCommentToChat })}
                      onRefresh={refreshDetail}
                      refreshToken={refreshToken}
                      backgroundRefreshToken={turnRefresh ?? 0}
                      revealRequest={codeRevealRequest}
                      revealUrl={tab === "code" ? revealUrl : undefined}
                      onRevealSettled={onRevealSettled}
                    />
                  </Suspense>
                </div>
              ) : null}
            </PullRequestMarkdownContext>
          ) : null}
        </div>

        {detail ? (
          <div className="absolute right-4 bottom-3 z-20">
            <PullRequestComposer
              key={JSON.stringify([
                environmentId,
                reference.projectId,
                reference.host,
                reference.repository,
                reference.number,
              ])}
              environmentId={environmentId}
              reference={reference}
              detail={detail}
              shownHeadSha={shownHeadSha}
              actionPending={actionPending}
              onCommentAction={performCommentAction}
              onCommented={refreshDetail}
              onReviewSubmitted={refreshDetail}
              openReviewRequest={openReviewRequest}
            />
          </div>
        ) : null}
      </div>
    </SharedTooltipProvider>
  );
}
