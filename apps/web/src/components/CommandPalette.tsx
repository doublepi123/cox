import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import * as DateTime from "effect/DateTime";
import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import { copyThreadReference } from "../lib/copyThreadReference";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { useTranslation } from "../i18n";
import { threadPullRequestLinkMode } from "@t3tools/client-runtime/thread-pull-request-compatibility";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import { resolvePastedPath } from "@t3tools/shared/path";

import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import {
  canCreateProjectInEnvironment,
  getCloneDestinationBrowsePath,
  getCloneDestinationPath,
  getCloneDirectoryLeafName,
  getCloneDirectoryPath,
  getDefaultCloneUrl,
  getNewProjectPathPreview,
  getNewProjectPublishTarget,
  getNewProjectPublishTargets,
  getNewProjectRepository,
  getAddProjectInitialQuery,
  normalizePastedCloneUrl,
  projectPathWhitespaceMessage,
  addProjectRemoteSourceLabel,
  addProjectRemoteSourcePathHint,
  addProjectRemoteSourceProvider,
  sortAddProjectProviderSources,
  type AddProjectRemoteSource,
  type AddProjectRemoteSourceReadiness,
} from "@t3tools/client-runtime/operations/projects";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";

import {
  canPreloadBrowsePath,
  createBrowseNavigationCoordinator,
  filterFilesystemBrowseEntries,
  getFilesystemBrowsePath,
  getFilesystemBrowseTabCompletion,
} from "@t3tools/client-runtime/state/filesystem";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  AuthFilesystemReadScope,
  type EnvironmentId,
  type FilesystemBrowseResult,
  SourceControlProviderKind,
  type ScopedProjectRef,
} from "@t3tools/contracts";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import {
  ArrowLeftIcon,
  BookOpenIcon,
  BotIcon,
  BugIcon,
  ChartNoAxesColumnIcon,
  WorkflowIcon,
  ChevronRightIcon,
  CornerLeftUpIcon,
  FileSearchIcon,
  FolderGit2Icon,
  FolderIcon,
  FolderPlusIcon,
  MessageSquareDashedIcon,
  LinkIcon,
  MessageSquareIcon,
  PaletteIcon,
  RotateCcwIcon,
  SettingsIcon,
  MonitorIcon,
  PinIcon,
  PinOffIcon,
  SquarePenIcon,
  TextSearchIcon,
} from "lucide-react";
import { openThreadFind } from "./chat/threadFindStore";
import { openKnowledge } from "./knowledge/knowledgeEvents";
import { openTasks } from "./knowledge/taskViewEvents";
import { openAttention } from "./attention/attentionEvents";
import { useKnowledgeReadPermission } from "./knowledge/useProjectKnowledge";
import {
  useDeferredValue,
  useEffect,
  useImperativeHandle,
  useReducer,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import type { LegendListRef } from "@legendapp/list/react";
import { useAtomValue } from "@effect/atom-react";
import { useStore } from "zustand";

import { useHandleNewThread } from "../hooks/useHandleNewThread";
import {
  copyActiveReference,
  useActiveCopyReferenceTarget,
} from "../hooks/useActiveCopyReferenceTarget";
import { moveDraftToProject } from "../lib/moveDraftToProject";
import {
  queueWorkspaceFocusFromPalette,
  restoreWorkspaceFocusFromPalette,
} from "../lib/workspaceFocus";
import {
  composerPromptLink,
  copyPromptLink,
  promptLinkRepositoryOf,
} from "./promptLinks/copyPromptLink";
import { updateClientSettings, useClientSettings } from "../hooks/useSettings";
import { useStableCallback } from "../hooks/useStableCallback";

import { filesystemEnvironment, useFilesystemReadAccess } from "../state/filesystem";
import { projectEnvironment } from "../state/projects";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { threadEnvironment } from "../state/threads";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { sourceControlEnvironment } from "../state/sourceControl";
import { useAtomCommand } from "../state/use-atom-command";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { useAtomQueryRunner } from "../state/use-atom-query-runner";
import { useScratchProject } from "../hooks/useScratchProject";
import { useWorkflowEnvironmentIds } from "./workflows/useWorkflowEnvironmentIds";
import { useStartTriage } from "../hooks/useStartTriage";
import { pickTriageEnvironment } from "../lib/triageTarget";
import { holdProjectCloneToasts, silenceProjectCloneToasts } from "../state/projectClones";
import { useNewProject } from "../hooks/useNewProject";
import { useOrderWhileOpen } from "../hooks/useOrderWhileOpen";
import { reportProjectFailure, useProjectPin } from "../hooks/useProjectGroupUpdate";
import {
  readEnvironmentProviders,
  useEnvironmentProviders,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../state/environments";
import {
  readThreadShells,
  useProjects,
  useServerConfigs,
  useThreadHasSubagents,
  waitForProject,
} from "../state/entities";
import { filterSearchableThreads } from "@t3tools/client-runtime/state/thread-search";
import { resolveThreadActionProjectRef, startNewThreadFromContext } from "../lib/chatThreadActions";
import { readNewThreadProjectRef } from "../lib/newThreadProject";
import {
  appendBrowsePathSegment,
  findProjectByPath,
  getBrowseDirectoryPath,
  hasTrailingPathSeparator,
  hasUnrepresentableProjectPathWhitespace,
  inferProjectTitleFromPath,
  isExplicitRelativeProjectPath,
  isFilesystemBrowseQuery,
  isScratchProject,
  isUnsupportedWindowsProjectPath,
  resolveProjectPathForDispatch,
} from "@t3tools/client-runtime/state/projects";
import {
  dispatchCommandPalette,
  getCommandPaletteReturnFocus,
  useCommandPaletteMount,
  useCommandPalettePopupMount,
  useCommandPaletteStore,
} from "../commandPaletteStore";
import { PULL_REQUESTS_PANEL_REF, useRightPanelStore } from "../rightPanelStore";
import { preloadThreadPullRequestsPanel } from "./chat/rightPanelSurfacePreload";
import { getLatestThreadForProject, sortThreads } from "@t3tools/client-runtime/state/thread-sort";
import { isMacPlatform, isWindowsPlatform, newProjectId } from "../lib/utils";
import { buildThreadRouteParams } from "../threadRoutes";
import { useCommandPaletteSettingsItems } from "./CommandPaletteSettingsItems";

import {
  resolveCommandPaletteProject,
  ADDON_ICON_CLASS,
  browseInputEndPaddingClass,
  buildBrowseGroups,
  buildRootGroups,
  buildLinkedThreadActionItems,
  buildCommandPaletteRows,
  enumerateCommandPaletteItems,
  newThreadNoProjectIndex,
  findHighlightedCommandPaletteItem,
  type CommandPaletteActionItem,
  type CommandPaletteOpenIntent,
  type CommandPaletteProject,
  type CommandPaletteReturnContext,
  type CommandPaletteSubmenuItem,
  type CommandPaletteView,
  filterCommandPaletteGroups,
  buildNestedSearchItems,
  filterPinnedBrowseEntries,
  getCommandPaletteInputPlaceholder,
  getCommandPaletteMode,
  ITEM_ICON_CLASS,
  RECENT_THREAD_LIMIT,
  createCommandPaletteSearchState,
  type CommandPaletteGroup,
  type AddProjectCloneFlow,
  buildPaletteRemoteSourceReadiness,
  errorMessage,
  getEnvironmentBrowsePlatform,
  remoteProjectInputPlaceholder,
  reduceCommandPaletteSearchState,
  type SearchOverlayMode,
} from "./CommandPalette.logic";

import { CommandPaletteContent, type PendingInputSelection } from "./CommandPaletteContent";
import {
  selectCommandPaletteClientSettings,
  useEnvironmentLookups,
  useProjectLookups,
  useSortedProjectGroups,
} from "./CommandPaletteLookups";
import {
  buildNewThreadInProjectItems,
  buildProjectSearchItems,
} from "./CommandPaletteProjectItems";
import {
  CommandPaletteSubmitButton,
  NewProjectPublishHostPicker,
  NewProjectSummary,
  RemoteRepositorySummary,
  remoteProjectSourceIcon,
  sourceControlHostIcon,
} from "./CommandPaletteAddProject";
import { useCommandPaletteThreadActions } from "./CommandPaletteThreadActions";
import {
  CommandPaletteThreadQueryContext,
  useCommandPaletteThreadItems,
} from "./CommandPaletteThreadItems";
import { useCommandPaletteThemeItems } from "./CommandPaletteThemeItems";
import {
  CommandPaletteVirtualizedResults,
  createPaletteHighlight,
  scrollCommandPaletteRowIntoView,
} from "./CommandPaletteResults";

import { Checkbox } from "./ui/checkbox";
import { ProjectFilePicker } from "./files/ProjectFilePicker";
import { openLinkPullRequestDialog } from "./pullRequest/LinkPullRequestDialog";
import { openThreadProjectMoveDialog } from "./ThreadProjectMoveDialog";
import { ProjectContentSearchDialog } from "./search/ProjectContentSearchDialog";
import { primaryServerKeybindingsAtom } from "../state/server";
import { resolveShortcutCommand, threadJumpIndexFromCommand } from "../keybindings";
import { CommandDialog, CommandDialogPopup } from "./ui/command";
import { Button } from "./ui/button";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { suggestAppAccessForRemote } from "./sourceControlAppAccessToast";

import { ComposerHandleContext, useComposerHandleContext } from "../composerHandleContext";
import type { ChatComposerHandle } from "./chat/ChatComposer";
import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import { buildSidebarProjectPickerEntries } from "../sidebarProjectGrouping";
import { projectHasReadyProvider } from "@t3tools/client-runtime/state/new-thread-project";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { readPullRequestListPreferences } from "~/components/pullRequest/pullRequestListPreferences";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { threadRecentUse } from "@t3tools/shared/paletteSearch";

const EMPTY_BROWSE_ENTRIES: FilesystemBrowseResult["entries"] = [];
const ADD_PROJECT_ENTRY_GROUP = "add-project";
const latestDraftProjectOpen = new Map<DraftId, symbol>();
const NEW_THREAD_IN_GROUP = "projects";

/** The submenu an open intent starts in; its groups resolve while rendering. */
function openIntentView(
  intent: CommandPaletteOpenIntent | null,
  t: (key: string) => string,
): CommandPaletteView | null {
  switch (intent?.kind) {
    case "add-project":
      return {
        addonIcon: <FolderPlusIcon className={ADDON_ICON_CLASS} />,
        groups: [{ value: ADD_PROJECT_ENTRY_GROUP, label: "", items: [] }],
      };
    case "new-thread-in":
      return {
        addonIcon: <SquarePenIcon className={ADDON_ICON_CLASS} />,
        groups: [{ value: NEW_THREAD_IN_GROUP, label: t("Projects"), items: [] }],
      };
    case "change-theme":
      return {
        addonIcon: <PaletteIcon className={ADDON_ICON_CLASS} />,
        groups: [{ value: "themes", label: t("Change theme"), items: [] }],
      };
    case "search":
    case undefined:
      return null;
  }
}

const NEW_THREAD_NO_PROJECT_VALUE = "new-thread-in:no-project";

export function CommandPalette({ children }: { children: ReactNode }) {
  useCommandPaletteMount();
  const state = useCommandPaletteStore();
  const setOpen = (open: boolean) => dispatchCommandPalette({ _tag: "SetOpen", open });
  const openChildSearch = (mode: "files" | "content", context: CommandPaletteReturnContext) =>
    dispatchCommandPalette({ _tag: "OpenChildSearch", mode, context });
  const composerHandleRef = useRef<ChatComposerHandle | null>(null);
  const submenuEscapeRef = useRef<(() => boolean) | null>(null);

  return (
    <ComposerHandleContext value={composerHandleRef}>
      <CommandDialog
        open={state.open}
        onOpenChange={(open, eventDetails) => {
          // Held Escape emits repeat keydowns; only a fresh press should step back or close.
          if (!open && eventDetails.reason === "escape-key" && eventDetails.event.repeat) {
            eventDetails.cancel();
            return;
          }
          if (!open && eventDetails.reason === "escape-key" && state.mode !== "command") {
            eventDetails.cancel();
            dispatchCommandPalette({ _tag: "BackToCommand" });
            return;
          }
          if (
            !open &&
            eventDetails.reason === "escape-key" &&
            state.mode === "command" &&
            submenuEscapeRef.current?.()
          ) {
            eventDetails.cancel();
            return;
          }
          setOpen(open);
        }}
      >
        <div className="contents" inert={state.open}>
          {children}
        </div>
        <CommandPaletteDialog
          mode={state.mode}
          session={state.session}
          openIntent={state.openIntent}
          setOpen={setOpen}
          openChildSearch={openChildSearch}
          initialContext={state.restoredSearch}
          submenuEscapeRef={submenuEscapeRef}
        />
      </CommandDialog>
    </ComposerHandleContext>
  );
}

function CommandPalettePopupMountMarker() {
  useCommandPalettePopupMount();
  return null;
}

function CommandPaletteDialog(props: {
  readonly mode: SearchOverlayMode;
  readonly session: number;
  readonly openIntent: CommandPaletteOpenIntent | null;
  readonly setOpen: (open: boolean) => void;
  readonly openChildSearch: (
    mode: "files" | "content",
    context: CommandPaletteReturnContext,
  ) => void;
  readonly initialContext: CommandPaletteReturnContext | undefined;
  readonly submenuEscapeRef: RefObject<(() => boolean) | null>;
}) {
  const { t } = useTranslation();
  const composerHandleRef = useComposerHandleContext();

  return (
    <CommandDialogPopup
      aria-label={
        props.mode === "files"
          ? t("File picker")
          : props.mode === "content"
            ? t("Search project contents")
            : t("Command palette")
      }
      panel={props.mode === "content" ? "palette" : "clipped"}
      data-command-palette="true"
      data-palette-mode={props.mode}
      data-testid="command-palette"
      finalFocus={() => {
        if (restoreWorkspaceFocusFromPalette()) return false;
        const returnFocus = getCommandPaletteReturnFocus();
        if (returnFocus === false) return false;
        const composer = composerHandleRef?.current;
        // Behind the Settings modal the composer is inert and cannot take focus.
        if (!composer || document.querySelector("[data-app-modal]")) return returnFocus;
        composer.focusAtEnd();
        return false;
      }}
      onBackdropPointerDown={() => {
        props.setOpen(false);
      }}
    >
      <CommandPalettePopupMountMarker />
      {props.mode === "files" ? (
        <ProjectFilePicker setOpen={props.setOpen} />
      ) : props.mode === "content" ? (
        <ProjectContentSearchDialog onOpenChange={props.setOpen} />
      ) : (
        <OpenCommandPaletteDialog
          key={props.session}
          openIntent={props.openIntent}
          setOpen={props.setOpen}
          openChildSearch={props.openChildSearch}
          initialContext={props.initialContext}
          submenuEscapeRef={props.submenuEscapeRef}
        />
      )}
    </CommandDialogPopup>
  );
}

function OpenCommandPaletteDialog(props: {
  readonly openIntent: CommandPaletteOpenIntent | null;
  readonly setOpen: (open: boolean) => void;
  readonly openChildSearch: (
    mode: "files" | "content",
    context: CommandPaletteReturnContext,
  ) => void;
  readonly initialContext: CommandPaletteReturnContext | undefined;
  readonly submenuEscapeRef: RefObject<(() => boolean) | null>;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const router = useRouter();
  const { openChildSearch, setOpen } = props;
  // Keyed by palette session: the intent and restored search only seed this
  // mount, and closing must not change what the closing palette shows.
  const [initialSearch] = useState(
    () =>
      props.initialContext ?? {
        query: props.openIntent?.kind === "search" ? props.openIntent.query : "",
        linkedThreadSearch: props.openIntent?.kind === "search" ? props.openIntent : null,
      },
  );
  const linkedThreadSearch = initialSearch.linkedThreadSearch;
  const [searchState, dispatchSearch] = useReducer(reduceCommandPaletteSearchState, null, () => {
    const view = props.initialContext ? null : openIntentView(props.openIntent, t);
    return view
      ? { query: "", views: [{ view, parentQuery: "" }] }
      : createCommandPaletteSearchState(initialSearch.query);
  });
  const { query, views: viewStack } = searchState;
  const viewGeneration = useRef(0);
  const setQuery = (query: string) => dispatchSearch({ type: "query", query });
  const lazyQuery = useDeferredValue(query);
  // Enter and numbered shortcuts apply the typed text at once, so they never run a row that older
  // text left on screen.
  const [enteredSearch, setEnteredSearch] = useState<typeof searchState | null>(null);
  const deferredQuery = enteredSearch === searchState ? query : lazyQuery;
  const isActionsOnly = deferredQuery.startsWith(">");
  const [highlight] = useState(createPaletteHighlight);
  const setHighlightedItemValue = (value: string | null) => highlight.setState({ value });
  const [interactedSearchQuery, setInteractedSearchQuery] = useState<string | null>(null);
  const resultListRef = useRef<LegendListRef | null>(null);
  // A pushed view drops the typed highlight until the user moves it again.
  const highlightClearedRef = useRef(viewStack.length > 0);
  const markSearchInteracted = () => {
    if (threadSearchQuery.length > 0 && interactedSearchQuery !== threadSearchQuery) {
      setInteractedSearchQuery(threadSearchQuery);
    }
  };
  const remountSelectionRef = useRef<PendingInputSelection | null>(null);
  function clearTypedHighlight(): void {
    highlightClearedRef.current = true;
    setHighlightedItemValue(null);
  }
  function highlightItem(value: string | null): void {
    setHighlightedItemValue(value);
    if (value === "action:open-thread-pull-requests") preloadThreadPullRequestsPanel();
  }
  const clientSettings = useClientSettings(selectCommandPaletteClientSettings);
  const boringSidebarEnabled = useClientSettings(
    (settings) => settings.boringSidebarEnabled || settings.legacySidebarEnabled,
  );
  const createProject = useAtomCommand(projectEnvironment.create, {
    reportFailure: false,
  });
  const updateProject = useOrchestrationCommand(projectEnvironment.update, {
    label: "project unarchive",
  });
  const { scratchEnvironmentId, scratchWorkspaceRootFor, startScratchThread } = useScratchProject();
  const startTriage = useStartTriage();
  const lookupRepository = useAtomQueryRunner(sourceControlEnvironment.repository, {
    reportFailure: false,
  });
  const loadBrowsePath = useAtomQueryRunner(filesystemEnvironment.browse, {
    reportFailure: false,
    reportDefect: false,
  });
  const startProjectClone = useAtomCommand(sourceControlEnvironment.startProjectClone, {
    reportFailure: false,
  });
  const stopThreadSession = useAtomCommand(threadEnvironment.stopSession, {
    reportFailure: false,
  });
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const settingsSearchItems = useCommandPaletteSettingsItems(deferredQuery.trim().length > 0);
  const { activeDraftThread, activeThread, defaultProjectRef, handleNewThread } =
    useHandleNewThread();
  const paletteRouteTarget = useThreadRouteTarget();
  const projects = useProjects();
  const referenceThreadRef =
    pathname === "/pull-requests"
      ? environments.some((environment) => environment.serverConfig !== null)
        ? PULL_REQUESTS_PANEL_REF
        : null
      : activeThread
        ? scopeThreadRef(activeThread.environmentId, activeThread.id)
        : null;
  const activeCopyTarget = useActiveCopyReferenceTarget({
    panelRef: referenceThreadRef,
    workspaceRoot:
      activeThread?.worktreePath ??
      (activeThread
        ? projects.find(
            (project) =>
              project.environmentId === activeThread.environmentId &&
              project.id === activeThread.projectId,
          )?.workspaceRoot
        : undefined),
    thread: activeThread
      ? {
          threadRef: scopeThreadRef(activeThread.environmentId, activeThread.id),
          title: activeThread.title,
          pullRequests: activeThread.pullRequests,
          linkedPullRequestUrl:
            activeThread.linkedPullRequest?.url ?? activeThread.branchPullRequest?.url ?? null,
        }
      : null,
  });
  const copyActiveThreadReference = async () => {
    if (activeCopyTarget !== null) await copyActiveReference(activeCopyTarget);
  };
  const workflowEnvironmentIds = useWorkflowEnvironmentIds();
  const workflowsReachable = workflowEnvironmentIds.length > 0;
  const serverConfigs = useServerConfigs();
  const activeThreadServerConfig = serverConfigs.get(
    activeThread?.environmentId ?? ("" as EnvironmentId),
  );
  const canMoveActiveThread = useEnvironmentScope(
    activeThread?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const activeThreadHasSubagents = useThreadHasSubagents(
    activeThread ? scopeThreadRef(activeThread.environmentId, activeThread.id) : null,
  );
  const { changeThemeItem, changeAppearanceItem, themeEditorItem } = useCommandPaletteThemeItems();
  const currentView = viewStack.at(-1)?.view ?? null;
  const threadSearchQuery = currentView === null && !isActionsOnly ? deferredQuery : "";
  const [previousThreadSearchQuery, setPreviousThreadSearchQuery] = useState(threadSearchQuery);
  if (previousThreadSearchQuery !== threadSearchQuery) {
    setPreviousThreadSearchQuery(threadSearchQuery);
    if (interactedSearchQuery !== null) setInteractedSearchQuery(null);
  }
  const [browseGeneration, setBrowseGeneration] = useState(0);
  const [browseNavigation] = useState(createBrowseNavigationCoordinator);
  const [pendingBrowseItemValue, setPendingBrowseItemValue] = useState<string | null>(null);
  const [addProjectEnvironmentId, setAddProjectEnvironmentId] = useState<EnvironmentId | null>(
    null,
  );
  const [addProjectCloneFlow, setAddProjectCloneFlow] = useState<AddProjectCloneFlow | null>(null);
  const [newProjectFlow, setNewProjectFlow] = useState<{
    readonly environmentId: EnvironmentId;
    readonly sourcesEnvironmentId: EnvironmentId | null;
  } | null>(null);
  const [newProjectPublishes, setNewProjectPublishes] = useState(false);
  const [newProjectPublishKind, setNewProjectPublishKind] =
    useState<SourceControlProviderKind | null>(null);
  const [isCreatingNewProject, setIsCreatingNewProject] = useState(false);
  // State lags a render behind, so a repeated Enter could start a second create.
  const newProjectSubmittingRef = useRef(false);
  const addProjectDraftId =
    props.openIntent?.kind === "add-project" ? (props.openIntent.draftId ?? null) : null;
  const captureProjectOpen = () => {
    const draftId = addProjectDraftId;
    const request = Symbol();
    if (draftId !== null) latestDraftProjectOpen.set(draftId, request);
    let draftProjectChanged = false;
    const assignment =
      draftId === null ? null : useComposerDraftStore.getState().getDraftSession(draftId);
    // A draft can move away and back before this project is ready.
    const unsubscribe =
      draftId === null
        ? undefined
        : useComposerDraftStore.subscribe((state) => {
            const draft = state.getDraftSession(draftId);
            draftProjectChanged ||=
              draft?.environmentId !== assignment?.environmentId ||
              draft?.projectId !== assignment?.projectId;
          });
    return {
      pathname: router.latestLocation.pathname,
      isCurrent: () =>
        !draftProjectChanged &&
        (draftId === null || latestDraftProjectOpen.get(draftId) === request),
      [Symbol.dispose]: () => {
        unsubscribe?.();
        if (draftId !== null && latestDraftProjectOpen.get(draftId) === request) {
          latestDraftProjectOpen.delete(draftId);
        }
      },
    };
  };
  const moveDraftToAddedProject = async (
    project: EnvironmentProject,
    pathnameAtSubmit: string,
  ): Promise<boolean> => {
    if (addProjectDraftId === null || !moveDraftToProject(addProjectDraftId, project)) {
      return false;
    }
    if (router.latestLocation.pathname === pathnameAtSubmit) {
      await navigate({ to: "/draft/$draftId", params: { draftId: addProjectDraftId } });
    }
    return true;
  };
  const openSyncedProject = async (
    projectRef: ScopedProjectRef,
    project: EnvironmentProject | null,
    projectOpen: ReturnType<typeof captureProjectOpen>,
  ): Promise<void> => {
    if (!projectOpen.isCurrent()) return;
    if (project !== null && (await moveDraftToAddedProject(project, projectOpen.pathname))) return;
    if (router.latestLocation.pathname === projectOpen.pathname) {
      await handleNewThread(projectRef);
    }
  };
  const openAddedProject = async (
    projectRef: ScopedProjectRef,
    created: EnvironmentProject,
    projectOpen: ReturnType<typeof captureProjectOpen>,
  ): Promise<void> => {
    // Project defaults read the synced record, but a lagging shell must not strand the draft.
    const project =
      addProjectDraftId === null
        ? null
        : ((await waitForProject(projectRef, 3_000).catch(() => null)) ?? created);
    await openSyncedProject(projectRef, project, projectOpen);
  };
  const createNewProject = useNewProject();
  const cloneLookupGeneration = useRef(0);
  const [isRemoteProjectLookingUp, setIsRemoteProjectLookingUp] = useState(false);
  const [isRemoteProjectCloning, setIsRemoteProjectCloning] = useState(false);
  const { environmentLabelById, projectEnvironmentLocationById } = useEnvironmentLookups();
  const projectGroups = useSortedProjectGroups(environmentLabelById);
  const contextualProjectRef = resolveThreadActionProjectRef({
    activeDraftThread,
    activeThread: activeThread ?? undefined,
    defaultProjectRef,
    handleNewThread,
  });
  const providersByEnvironment = useEnvironmentProviders();
  const connectedEnvironmentIds = new Set(
    environments.flatMap(({ connection, environmentId }) =>
      connection.phase === "connected" ? [environmentId] : [],
    ),
  );
  const projectPickerEntries = buildSidebarProjectPickerEntries({
    groups: pickableProjectGroups(projectGroups),
    preferredProjectRef: contextualProjectRef,
    hasReadyProvider: ({ environmentId, id }) => {
      const providers = providersByEnvironment.get(environmentId);
      return projectHasReadyProvider(
        connectedEnvironmentIds.has(environmentId) &&
          readEnvironmentScope(environmentId, AuthOrchestrationOperateScope),
        providers && { ...serverConfigs.get(environmentId), providers },
        id,
      );
    },
  });
  const pickerProjects = projectPickerEntries.map(({ group, targetProject }) => ({
    ...targetProject,
    displayName: group.displayName,
  }));
  const projectGroupByTargetKey = new Map(
    projectPickerEntries.map(({ group, targetProject }) => [
      `${targetProject.environmentId}:${targetProject.id}`,
      group,
    ]),
  );
  const { canPinProjectGroup, toggleProjectGroupPin } = useProjectPin();
  // A row's target record can change when another machine's copy loads, so the kept
  // order follows the project group instead.
  const rowOrderKey = (prefix: string) => (item: CommandPaletteActionItem) =>
    projectGroupByTargetKey.get(item.value.slice(prefix.length + 1))?.projectKey ?? item.value;
  const projectPin = (project: CommandPaletteProject) => {
    const group = projectGroupByTargetKey.get(`${project.environmentId}:${project.id}`);
    return group && canPinProjectGroup(group)
      ? {
          name: group.displayName,
          pinned: group.pinned,
          toggle: () => toggleProjectGroupPin(group),
        }
      : null;
  };

  const defaultAddProjectEnvironmentId =
    environments.find(
      (environment) =>
        environment.environmentId === primaryEnvironmentId &&
        canCreateProjectInEnvironment(environment.connection.phase),
    )?.environmentId ?? null;
  const browseEnvironmentId = addProjectEnvironmentId ?? defaultAddProjectEnvironmentId;
  const canCreateProject = useEnvironmentScope(browseEnvironmentId, AuthOrchestrationOperateScope);
  const browseEnvironment =
    environments.find((environment) => environment.environmentId === browseEnvironmentId) ?? null;
  const sourceControlDiscovery = useEnvironmentQuery(
    browseEnvironmentId === null
      ? null
      : sourceControlEnvironment.discovery({
          environmentId: browseEnvironmentId,
          input: {},
        }),
  );
  const browseEnvironmentPlatform = getEnvironmentBrowsePlatform(
    browseEnvironment?.serverConfig?.environment.platform.os,
  );
  const isRemoteProjectCloneFlow = addProjectCloneFlow !== null;
  const isRemoteProjectRepositoryStep = addProjectCloneFlow?.step === "repository";
  const canBrowsePaths =
    browseEnvironmentId !== null && !isRemoteProjectRepositoryStep && newProjectFlow === null;
  const pinnedCloneDirectoryName =
    addProjectCloneFlow?.step === "confirm"
      ? getCloneDirectoryLeafName(
          addProjectCloneFlow.remoteUrl,
          environments.find(
            (candidate) => candidate.environmentId === addProjectCloneFlow.environmentId,
          )?.serverConfig?.settings.ghqCloneLayout === true,
          addProjectCloneFlow.repository?.nameWithOwner ?? addProjectCloneFlow.remoteUrl,
        )
      : "";
  const browsePath = getFilesystemBrowsePath(query, browseEnvironmentPlatform, canBrowsePaths);
  const isBrowsing = browsePath.isBrowsing;
  const paletteMode = getCommandPaletteMode({ currentView, isBrowsing });
  const getAddProjectInitialQueryForEnvironment = (environmentId: EnvironmentId | null): string => {
    const environment = environments.find((candidate) => candidate.environmentId === environmentId);
    return getAddProjectInitialQuery(environment?.serverConfig?.settings.addProjectBaseDirectory);
  };

  const { projectByKey } = useProjectLookups();

  const activeThreadKey = activeThread
    ? scopedThreadKey(scopeThreadRef(activeThread.environmentId, activeThread.id))
    : null;
  const supportsThreadFind =
    environments.find((environment) => environment.environmentId === activeThread?.environmentId)
      ?.serverConfig?.threadFind === true;
  const currentProjectEnvironmentId =
    activeThread?.environmentId ?? activeDraftThread?.environmentId ?? null;
  const currentProjectId = activeThread?.projectId ?? activeDraftThread?.projectId ?? null;
  const scratchTargetEnvironmentId = scratchEnvironmentId(currentProjectEnvironmentId);
  const supportsTriage = (environmentId: EnvironmentId | null) =>
    environments.find((environment) => environment.environmentId === environmentId)?.serverConfig
      ?.environment.capabilities.triage === true;
  const triageEnvironmentId = pickTriageEnvironment({
    onScreen: currentProjectEnvironmentId,
    primary: primaryEnvironmentId,
    connected: environments
      .filter((environment) => environment.connection.phase === "connected")
      .map((environment) => environment.environmentId),
    supportsTriage,
  });
  const canTriage =
    useAtomValue(serverEnvironment.prepareTriage.permissionAtom(triageEnvironmentId)) &&
    supportsTriage(triageEnvironmentId);
  const currentProject = resolveCommandPaletteProject(
    projectByKey,
    currentProjectEnvironmentId,
    currentProjectId,
  );
  const currentProjectCwd = currentProject?.workspaceRoot ?? null;
  const currentThreadActionItems = useCommandPaletteThreadActions({
    threadRef: activeThread ? scopeThreadRef(activeThread.environmentId, activeThread.id) : null,
    projectCwd: currentProjectCwd,
  });
  const currentProjectCwdForBrowse =
    browseEnvironmentId && currentProjectEnvironmentId === browseEnvironmentId
      ? currentProjectCwd
      : null;
  const getBrowseCwdForEnvironment = (environmentId: EnvironmentId | null): string | null =>
    environmentId && currentProjectEnvironmentId === environmentId ? currentProjectCwd : null;
  const relativePathNeedsActiveProject =
    isExplicitRelativeProjectPath(query.trim()) && currentProjectCwdForBrowse === null;
  const browseAccess = useFilesystemReadAccess(browseEnvironmentId);
  const knowledgeThread =
    paletteRouteTarget === null
      ? null
      : paletteRouteTarget.kind === "draft"
        ? activeDraftThread
        : (activeThread ?? activeDraftThread);
  const knowledgeProject = resolveCommandPaletteProject(
    projectByKey,
    knowledgeThread?.environmentId ?? null,
    knowledgeThread?.projectId ?? null,
  );
  const canReadKnowledge = useKnowledgeReadPermission(
    knowledgeThread?.environmentId ?? ("" as EnvironmentId),
  );
  const projectKnowledgeTarget: ScopedProjectRef | null =
    canReadKnowledge &&
    knowledgeThread !== null &&
    (activeThread === null || activeThread.archivedAt === null) &&
    knowledgeProject !== undefined &&
    !knowledgeProject.isScratch &&
    knowledgeProject.archivedAt == null
      ? {
          environmentId: knowledgeProject.environmentId,
          projectId: knowledgeProject.id,
        }
      : null;
  const hasBrowseTarget =
    isBrowsing &&
    browsePath.directoryPath.length > 0 &&
    browseEnvironmentId !== null &&
    !relativePathNeedsActiveProject;
  const browseQuery = useEnvironmentQuery(
    browseAccess.canReadFiles && hasBrowseTarget
      ? filesystemEnvironment.browse({
          environmentId: browseEnvironmentId,
          input: {
            partialPath: browsePath.directoryPath,
            ...(currentProjectCwdForBrowse ? { cwd: currentProjectCwdForBrowse } : {}),
          },
        })
      : null,
  );
  const browseResult = browseQuery.data;
  const isBrowsePending = hasBrowseTarget && (browseAccess.isPending || browseQuery.isPending);
  const browseAccessError =
    hasBrowseTarget && !browseAccess.isPending && !browseAccess.canReadFiles
      ? (browseAccess.error ?? t("This connection cannot browse host folders."))
      : null;
  const browseEntries = browseResult?.entries ?? EMPTY_BROWSE_ENTRIES;
  const { visibleEntries: visibleBrowseEntries, exactEntry: exactBrowseEntry } =
    pinnedCloneDirectoryName
      ? filterPinnedBrowseEntries({
          browseEntries,
          filterQuery: browsePath.filterQuery,
          pinnedDirectoryName: pinnedCloneDirectoryName,
          caseSensitive: !isWindowsPlatform(browseEnvironmentPlatform),
        })
      : filterFilesystemBrowseEntries(browseEntries, browsePath.filterQuery);

  const prefetchBrowsePath = async (
    partialPath: string,
    environmentId: EnvironmentId | null = browseEnvironmentId,
    cwd: string | null = currentProjectCwdForBrowse,
  ): Promise<void> => {
    if (!environmentId) {
      return;
    }
    const environment = environments.find((candidate) => candidate.environmentId === environmentId);
    if (
      !readEnvironmentScope(environmentId, AuthFilesystemReadScope) ||
      !canPreloadBrowsePath(environment?.connection.phase)
    ) {
      return;
    }

    await loadBrowsePath({
      environmentId,
      input: {
        partialPath,
        ...(cwd ? { cwd } : {}),
      },
    });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- invalidates the browse navigation coordinator and in-flight clone lookups when the palette session unmounts
  useEffect(
    () => () => {
      browseNavigation.invalidate();
      // A replaced or closed session must not report its in-flight lookup or clone start.
      cloneLookupGeneration.current += 1;
    },
    [browseNavigation],
  );

  const openProjectFromSearch = useStableCallback(async (project: (typeof projects)[number]) => {
    const group = projectGroupByTargetKey.get(`${project.environmentId}:${project.id}`);
    const groupedProjectKeys = group
      ? new Set(
          group.memberProjectRefs.map(
            (projectRef) => `${projectRef.environmentId}:${projectRef.projectId}`,
          ),
        )
      : null;
    const now = DateTime.formatIso(DateTime.nowUnsafe());
    // Side chats and subagents open inside their parent, so opening a project never lands on one.
    const openableThreads = filterSearchableThreads(readThreadShells()).filter(
      (thread) => thread.settledOverride !== "settled" && !effectiveSnoozed(thread, { now }),
    );
    const latestThread = groupedProjectKeys
      ? (sortThreads(
          openableThreads.filter(
            (thread) =>
              thread.archivedAt === null &&
              groupedProjectKeys.has(`${thread.environmentId}:${thread.projectId}`),
          ),
          clientSettings.sidebarThreadSortOrder,
        )[0] ?? null)
      : getLatestThreadForProject(
          openableThreads.filter((thread) => thread.environmentId === project.environmentId),
          project.id,
          clientSettings.sidebarThreadSortOrder,
        );
    if (latestThread) {
      await navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(latestThread.environmentId, latestThread.id)),
      });
      return;
    }

    await handleNewThread(scopeProjectRef(project.environmentId, project.id));
  });

  // Pinning from a row keeps rows in place while the palette is open.
  const projectSearchItems = useOrderWhileOpen(
    buildProjectSearchItems({
      projects: pickerProjects,
      projectGroupByTargetKey,
      locationByEnvironmentId: projectEnvironmentLocationById,
      runProject: openProjectFromSearch,
      pin: projectPin,
    }),
    rowOrderKey("project"),
    true,
  );

  const openingOrderThreadItems = useOrderWhileOpen(
    (() => {
      const isScratch = (project: CommandPaletteProject) =>
        isScratchProject(project, scratchWorkspaceRootFor(project.environmentId));
      const projectItems = buildNewThreadInProjectItems({
        projects: pickerProjects.filter((project) => !isScratch(project)),
        projectGroupByTargetKey,
        locationByEnvironmentId: projectEnvironmentLocationById,
        pin: projectPin,
        runProject: async (project) => {
          await handleNewThread(scopeProjectRef(project.environmentId, project.id));
        },
      });
      if (scratchTargetEnvironmentId === null) return projectItems;

      const noProjectIndex = newThreadNoProjectIndex(
        projectPickerEntries.map(({ group, targetProject, isPreferred }) => ({
          isScratch: isScratchProject(
            targetProject,
            scratchWorkspaceRootFor(targetProject.environmentId),
          ),
          pinned: group.pinned,
          isPreferred,
        })),
      );
      return [
        ...projectItems.slice(0, noProjectIndex),
        {
          kind: "action" as const,
          value: NEW_THREAD_NO_PROJECT_VALUE,
          searchTerms: ["no project", "without project", "none"],
          title: t("No project"),
          icon: <MessageSquareDashedIcon className={ITEM_ICON_CLASS} />,
          shortcutCommand: "chat.newWithoutProject" as const,
          run: () => startScratchThread(scratchTargetEnvironmentId),
        },
        ...projectItems.slice(noProjectIndex),
      ];
    })(),
    rowOrderKey("new-thread-in"),
    true,
  );
  // Jump shortcuts follow the rows as shown, so a pin cannot move a number to another row.
  const projectJumpItems = new Map(
    enumerateCommandPaletteItems(
      openingOrderThreadItems.filter((item) => item.value !== NEW_THREAD_NO_PROJECT_VALUE),
    ).map((item) => [item.value, item] as const),
  );
  const projectThreadItems = openingOrderThreadItems.map(
    (item) => projectJumpItems.get(item.value) ?? item,
  );

  const {
    threadItems: allThreadItems,
    threadMessageItems,
    leadingMessageValue,
    now: searchNow,
    isSearchPending: isThreadSearchPending,
  } = useCommandPaletteThreadItems({
    activeThread: activeThread ?? null,
    threadSearchQuery,
    hasInteractedWithResults:
      threadSearchQuery.length > 0 && interactedSearchQuery === threadSearchQuery,
  });
  // Recent means used recently: written in or opened, whichever is later. The
  // open thread would always lead that list, so it is left out.
  const activeThreadValue = activeThread
    ? `thread:${activeThread.environmentId}:${activeThread.id}`
    : null;
  const recentThreadItems = allThreadItems
    .filter((item) => item.value !== activeThreadValue)
    .toSorted(
      (left, right) =>
        (right.threadSearch ? threadRecentUse(right.threadSearch) : 0) -
        (left.threadSearch ? threadRecentUse(left.threadSearch) : 0),
    )
    .slice(0, RECENT_THREAD_LIMIT);

  const pushPaletteView = useStableCallback((view: CommandPaletteView): void => {
    viewGeneration.current += 1;
    browseNavigation.invalidate();
    setPendingBrowseItemValue(null);
    dispatchSearch({ type: "push", view });
    highlightClearedRef.current = true;
    setHighlightedItemValue(null);
  });

  const popView = useStableCallback((): void => {
    viewGeneration.current += 1;
    browseNavigation.invalidate();
    setPendingBrowseItemValue(null);
    cloneLookupGeneration.current += 1;
    setIsRemoteProjectLookingUp(false);
    setAddProjectCloneFlow(null);
    setNewProjectFlow(null);
    if (viewStack.length <= 1) {
      setAddProjectEnvironmentId(null);
    } else if (newProjectFlow?.sourcesEnvironmentId) {
      setAddProjectEnvironmentId(newProjectFlow.sourcesEnvironmentId);
    }
    dispatchSearch({ type: "back" });
    setHighlightedItemValue(null);
  });

  function handleQueryChange(input: string, source: EventTarget | null): void {
    const nextQuery = canBrowsePaths ? resolvePastedPath(query, input) : input;
    browseNavigation.invalidate();
    setPendingBrowseItemValue(null);
    clearTypedHighlight();
    if (isRemoteProjectRepositoryStep && nextQuery !== query) {
      cloneLookupGeneration.current += 1;
      setIsRemoteProjectLookingUp(false);
    }
    if (
      source instanceof HTMLInputElement &&
      (canBrowsePaths && isFilesystemBrowseQuery(nextQuery, browseEnvironmentPlatform)) !==
        isBrowsing
    ) {
      remountSelectionRef.current = {
        value: nextQuery,
        start: nextQuery === input ? source.selectionStart : nextQuery.length,
        end: nextQuery === input ? source.selectionEnd : nextQuery.length,
        direction: source.selectionDirection,
      };
    }
    setQuery(nextQuery);
    if (nextQuery === "" && currentView?.initialQuery) {
      popView();
    }
  }

  const runBrowseNavigation = async (
    pendingItemValue: string | null,
    load: () => Promise<void>,
    commit: () => void,
  ): Promise<void> => {
    setPendingBrowseItemValue(pendingItemValue);
    await browseNavigation.run(load, () => {
      setPendingBrowseItemValue(null);
      commit();
    });
  };

  const startAddProjectBrowse = async (
    environmentId: EnvironmentId,
    pendingItemValue: string,
  ): Promise<void> => {
    const initialQuery = getAddProjectInitialQueryForEnvironment(environmentId);
    const initialBrowsePath = getBrowseDirectoryPath(initialQuery);
    const browseCwd = getBrowseCwdForEnvironment(environmentId);
    const view: CommandPaletteView = {
      addonIcon: <FolderPlusIcon className={ADDON_ICON_CLASS} />,
      groups: [],
      initialQuery,
    };

    await runBrowseNavigation(
      pendingItemValue,
      () =>
        initialBrowsePath.length > 0
          ? prefetchBrowsePath(initialBrowsePath, environmentId, browseCwd)
          : Promise.resolve(),
      () => {
        setAddProjectEnvironmentId(environmentId);
        setAddProjectCloneFlow(null);
        pushPaletteView(view);
      },
    );
  };

  const startAddProjectClone = (
    environmentId: EnvironmentId,
    source: AddProjectRemoteSource,
  ): void => {
    setAddProjectEnvironmentId(environmentId);
    setAddProjectCloneFlow({ step: "repository", environmentId, source });
    pushPaletteView({
      addonIcon: remoteProjectSourceIcon(source, ADDON_ICON_CLASS),
      groups: [],
      initialQuery: "",
    });
  };

  const newProjectsRootFor = (environmentId: EnvironmentId | null): string | null =>
    environments.find((environment) => environment.environmentId === environmentId)?.serverConfig
      ?.newProjectsRoot ?? null;

  const startNewProject = (
    environmentId: EnvironmentId,
    sourcesEnvironmentId: EnvironmentId | null,
  ): void => {
    setAddProjectEnvironmentId(environmentId);
    setAddProjectCloneFlow(null);
    setNewProjectFlow({ environmentId, sourcesEnvironmentId });
    setNewProjectPublishes(false);
    setNewProjectPublishKind(null);
    pushPaletteView({
      addonIcon: <FolderGit2Icon className={ADDON_ICON_CLASS} />,
      groups: [],
    });
  };

  const openSourceControlSettings = () => {
    setOpen(false);
    void navigate({ to: "/settings/source-control" });
  };

  const buildAddProjectSourceGroups = (
    environmentId: EnvironmentId,
    readinessBySource: AddProjectRemoteSourceReadiness,
  ): CommandPaletteView["groups"] => {
    const localFolderItemValue = `action:add-project:${environmentId}:local`;
    const sourceItems: Array<CommandPaletteActionItem | CommandPaletteSubmenuItem> = [
      {
        kind: "action",
        value: localFolderItemValue,
        searchTerms: ["local", "folder", "directory", "browse"],
        title: t("Local folder"),
        description: t("Browse a folder on disk"),
        icon: <FolderPlusIcon className={ITEM_ICON_CLASS} />,
        keepOpen: true,
        run: async () => {
          await startAddProjectBrowse(environmentId, localFolderItemValue);
        },
      },
    ];

    if (newProjectsRootFor(environmentId) !== null) {
      sourceItems.unshift({
        kind: "action",
        value: `action:add-project:${environmentId}:new`,
        searchTerms: ["new project", "create", "empty", "repository", "git init"],
        title: t("New project"),
        description: t("Start a new Git repository from a name"),
        icon: <FolderGit2Icon className={ITEM_ICON_CLASS} />,
        keepOpen: true,
        run: async () => {
          startNewProject(environmentId, environmentId);
        },
      });
    }

    const orderedSources: ReadonlyArray<AddProjectRemoteSource> = [
      "url",
      ...sortAddProjectProviderSources(readinessBySource),
    ];

    for (const source of orderedSources) {
      const label = addProjectRemoteSourceLabel(source);
      const title =
        source === "url" ? t("Git URL") : t("{provider} repository", { provider: label });
      const description =
        source === "url"
          ? t("Clone from a remote URL")
          : t("Clone {provider} {hint}", {
              provider: label,
              hint: addProjectRemoteSourcePathHint(source),
            });
      const readiness = readinessBySource(source);
      const disabledHint = readiness.hint;

      const titleTrailingContent = readiness.ready ? undefined : (
        <span className="ml-auto">
          <SharedTooltipTrigger
            render={
              <Button
                variant="warning-outline"
                size="micro"
                onClick={() => {
                  openSourceControlSettings();
                }}
              >
                {t("Setup Required")}
              </Button>
            }
            align="end"
            side="left"
            label={
              <>
                {disabledHint ?? t("Open Settings -> Source control to configure this provider.")}
              </>
            }
          />
        </span>
      );

      if (!readiness.ready) {
        sourceItems.push({
          kind: "action",
          value: `action:add-project:${environmentId}:${source}:not-ready`,
          searchTerms: ["clone", "remote", "repository", "repo", "git", label, "setup required"],
          title,
          description,
          disabled: true,
          icon: remoteProjectSourceIcon(source, ITEM_ICON_CLASS),
          ...(titleTrailingContent ? { titleTrailingContent } : {}),
          run: async () => {},
        });
        continue;
      }

      sourceItems.push({
        kind: "action",
        value: `action:add-project:${environmentId}:${source}`,
        searchTerms: ["clone", "remote", "repository", "repo", "git", label],
        title,
        description,
        icon: remoteProjectSourceIcon(source, ITEM_ICON_CLASS),
        ...(titleTrailingContent ? { titleTrailingContent } : {}),
        keepOpen: true,
        run: async () => {
          startAddProjectClone(environmentId, source);
        },
      });
    }

    return [{ value: `sources:${environmentId}`, label: t("Sources"), items: sourceItems }];
  };

  const startAddProjectSourceSelection = (environmentId: EnvironmentId): void => {
    const environment = environments.find((candidate) => candidate.environmentId === environmentId);
    if (!canCreateProjectInEnvironment(environment?.connection.phase)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("Environment unavailable"),
          description: t("{environment} is not connected.", {
            environment: environment?.label ?? t("The selected environment"),
          }),
        }),
      );
      return;
    }
    setAddProjectEnvironmentId(environmentId);
    setAddProjectCloneFlow(null);
    pushPaletteView({
      addonIcon: <FolderPlusIcon className={ADDON_ICON_CLASS} />,
      groups: buildAddProjectSourceGroups(
        environmentId,
        buildPaletteRemoteSourceReadiness(
          browseEnvironmentId === environmentId ? sourceControlDiscovery.data : null,
        ),
      ),
    });
  };

  const canCreateNewProject =
    defaultAddProjectEnvironmentId !== null &&
    newProjectsRootFor(defaultAddProjectEnvironmentId) !== null;

  const openConnectionDiagnostics = () => {
    setOpen(false);
    void navigate({ to: "/settings/diagnostics" });
  };

  const openAddProjectFlow = () => {
    if (defaultAddProjectEnvironmentId !== null) {
      startAddProjectSourceSelection(defaultAddProjectEnvironmentId);
    } else {
      openConnectionDiagnostics();
    }
  };

  const addProjectEntryGroups = (): ReadonlyArray<CommandPaletteGroup> => {
    if (defaultAddProjectEnvironmentId !== null) {
      return buildAddProjectSourceGroups(
        defaultAddProjectEnvironmentId,
        buildPaletteRemoteSourceReadiness(sourceControlDiscovery.data),
      );
    }
    return [
      {
        value: ADD_PROJECT_ENTRY_GROUP,
        label: "",
        items: [
          {
            kind: "action",
            value: "action:add-project:local-diagnostics",
            searchTerms: ["local", "connection", "settings"],
            title: t("Local server unavailable"),
            description: t("Check the local server connection to add a project."),
            icon: <SettingsIcon className={ITEM_ICON_CLASS} />,
            run: async () => {
              openConnectionDiagnostics();
            },
          },
        ],
      },
    ];
  };

  const openNewProjectFlow = () => {
    if (canCreateNewProject && defaultAddProjectEnvironmentId !== null) {
      startNewProject(defaultAddProjectEnvironmentId, null);
    }
  };

  const actionItems: Array<CommandPaletteActionItem | CommandPaletteSubmenuItem> = [];

  if (projects.length > 0) {
    const activeProjectTitle =
      projectPickerEntries.find((entry) => entry.isPreferred)?.group.displayName ??
      currentProject?.title ??
      null;

    if (activeProjectTitle) {
      actionItems.push({
        kind: "action",
        value: "action:new-thread",
        searchTerms: ["new thread", "chat", "create", "draft"],
        title: (
          <>
            {t("New thread in")}
            <span className="font-semibold">{activeProjectTitle}</span>
          </>
        ),
        searchTitle: t("New thread in {project}", { project: activeProjectTitle }),
        icon: <SquarePenIcon className={ITEM_ICON_CLASS} />,
        shortcutCommand: "chat.newLocal",
        run: async () => {
          await startNewThreadFromContext({
            activeDraftThread,
            activeThread: activeThread ?? undefined,
            defaultProjectRef,
            handleNewThread: (ref) => handleNewThread(readNewThreadProjectRef(ref)),
          });
        },
      });
    }

    actionItems.push({
      kind: "submenu",
      value: "action:new-thread-in",
      searchTerms: ["new thread", "project", "pick", "choose", "select"],
      title: t("New thread in..."),
      icon: <SquarePenIcon className={ITEM_ICON_CLASS} />,
      addonIcon: <SquarePenIcon className={ADDON_ICON_CLASS} />,
      groups: [{ value: NEW_THREAD_IN_GROUP, label: t("Projects"), items: projectThreadItems }],
    });
  }

  if (scratchTargetEnvironmentId !== null) {
    actionItems.push({
      kind: "action",
      value: "action:new-thread-without-project",
      searchTerms: ["new thread", "no project", "without project", "none", "chat"],
      title: t("New thread without a project"),
      icon: <MessageSquareDashedIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "chat.newWithoutProject",
      run: () => startScratchThread(scratchTargetEnvironmentId),
    });
  }

  if (triageEnvironmentId !== null && canTriage) {
    actionItems.push({
      kind: "action",
      value: "action:triage",
      searchTerms: ["triage", "bug", "issue", "report", "broken", "debug", "help", "support"],
      title: t("Triage an issue"),
      description: t("An agent investigates a Cox problem and helps file an issue"),
      icon: <BugIcon className={ITEM_ICON_CLASS} />,
      run: () => startTriage(triageEnvironmentId),
    });
  }

  if (activeThreadKey !== null && supportsThreadFind) {
    actionItems.push({
      kind: "action",
      value: "find-current-thread",
      title: t("Find in current thread"),
      searchTerms: ["find", "search", "messages", "plans"],
      icon: <TextSearchIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "chat.find",
      run: async () => {
        openThreadFind(activeThreadKey);
      },
    });
  }

  const promptLinkTarget = paletteRouteTarget
    ? paletteRouteTarget.kind === "server"
      ? paletteRouteTarget.threadRef
      : paletteRouteTarget.draftId
    : null;
  const promptLinkProjectRef = activeThread ?? activeDraftThread;
  const promptLinkInput =
    promptLinkTarget === null
      ? null
      : {
          target: promptLinkTarget,
          project: projects.find(
            (project) =>
              project.environmentId === promptLinkProjectRef?.environmentId &&
              project.id === promptLinkProjectRef.projectId,
          ),
          threadModelSelection: activeThread?.modelSelection ?? null,
        };
  const plainPromptLink = promptLinkInput
    ? composerPromptLink({ ...promptLinkInput, providers: [], withContext: false })
    : null;
  if (promptLinkInput !== null && plainPromptLink !== null) {
    actionItems.push({
      kind: "action",
      value: "action:copy-prompt-link",
      searchTerms: ["copy", "share", "prompt", "link"],
      title: t("Copy prompt link"),
      icon: <LinkIcon className={ITEM_ICON_CLASS} />,
      run: () => copyPromptLink(plainPromptLink),
    });
    if (promptLinkRepositoryOf(promptLinkInput.project) !== null) {
      actionItems.push({
        kind: "action",
        value: "action:copy-prompt-link-with-context",
        searchTerms: ["copy", "share", "prompt", "link", "repository", "model"],
        title: t("Copy prompt link with repo and model"),
        icon: <LinkIcon className={ITEM_ICON_CLASS} />,
        // Provider statuses change on every push, so the link reads them when picked.
        run: async () => {
          const contextLink = composerPromptLink({
            ...promptLinkInput,
            providers:
              (promptLinkProjectRef
                ? readEnvironmentProviders(promptLinkProjectRef.environmentId)
                : undefined) ?? [],
            withContext: true,
          });
          if (contextLink !== null) await copyPromptLink(contextLink);
        },
      });
    }
  }

  if (activeCopyTarget !== null) {
    actionItems.push({
      kind: "action",
      value: "action:copy-active-reference",
      searchTerms: activeCopyTarget.paletteSearchTerms,
      title: activeCopyTarget.paletteTitle,
      description: activeCopyTarget.description,
      icon: <LinkIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "thread.copyReference",
      run: copyActiveThreadReference,
    });
  }

  const target = activeThread
    ? threadChipCopyTarget(
        scopeThreadRef(activeThread.environmentId, activeThread.id),
        activeThread.title,
      )
    : null;
  if (target !== null && target.value !== activeCopyTarget?.value) {
    actionItems.push({
      kind: "action",
      value: "action:copy-thread-link",
      searchTerms: ["copy thread link", "thread reference", t("Thread link")],
      title: t("Copy thread link"),
      description: target.description,
      icon: <LinkIcon className={ITEM_ICON_CLASS} />,
      run: () => copyThreadReference(target),
    });
  }

  if (
    activeThread !== null &&
    activeThread.archivedAt === null &&
    activeThread.lineage.relationshipToParent !== "subagent" &&
    activeThread.lineage.sideChat !== true &&
    canMoveActiveThread &&
    activeThreadServerConfig?.environment.capabilities.threadProjectMove === true &&
    projects.some(
      (project) =>
        project.environmentId === activeThread.environmentId &&
        project.id !== activeThread.projectId &&
        !project.isScratch &&
        project.archivedAt == null,
    )
  ) {
    const threadRef = scopeThreadRef(activeThread.environmentId, activeThread.id);
    actionItems.push({
      kind: "action",
      value: "action:move-thread-to-project",
      title: t("Move to project…"),
      searchTerms: ["move thread", "change workspace", "project"],
      icon: <FolderIcon className={ITEM_ICON_CLASS} />,
      run: async () => openThreadProjectMoveDialog(threadRef),
    });
  }

  if (
    activeThread !== null &&
    threadPullRequestLinkMode(activeThreadServerConfig?.environment.capabilities) !== "unsupported"
  ) {
    const threadRef = scopeThreadRef(activeThread.environmentId, activeThread.id);
    actionItems.push({
      kind: "action",
      value: "action:link-pull-request",
      searchTerms: ["link", "pull request", "pr", "merge request", "mr", "attach", "stack"],
      title: t("Link pull request to thread"),
      icon: <PullRequestGlyph.link className={ITEM_ICON_CLASS} />,
      run: async () => {
        openLinkPullRequestDialog(threadRef);
      },
    });
    actionItems.push({
      kind: "action",
      value: "action:open-thread-pull-requests",
      searchTerms: ["pull requests", "merge requests", "linked", "stack", "prs", "mrs"],
      title: t("Show linked pull requests"),
      disabled: visibleThreadPullRequests(activeThread.pullRequests).length === 0,
      icon: <PullRequestGlyph.link className={ITEM_ICON_CLASS} />,
      run: async () => {
        useRightPanelStore.getState().open(threadRef, "pull-requests");
      },
    });
  }

  if (activeThread != null) {
    const threadRef = scopeThreadRef(activeThread.environmentId, activeThread.id);
    const hasSubagents =
      activeThread.pendingBackgroundTasks.some((task) => task.kind === "subagent") ||
      (activeThread.runningSubagentCount ?? 0) > 0 ||
      activeThreadHasSubagents;
    actionItems.push({
      kind: "action",
      value: "action:open-thread-subagents",
      searchTerms: ["subagents", "agents", "lineage", "delegated", "children", "panel"],
      title: t("Show subagents"),
      disabled: !hasSubagents,
      icon: <BotIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        useRightPanelStore.getState().open(threadRef, "subagents");
      },
    });
  }

  if (activeThread !== null) {
    const thread = activeThread;
    actionItems.push({
      kind: "action",
      value: "action:restart-agent-session",
      searchTerms: ["restart", "reset", "reload", "agent", "session", "skills", "plugins", "mcp"],
      title: t("Restart agent session"),
      icon: <RotateCcwIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        const { environmentId } = thread;
        if (thread.runtime !== null) {
          const stopped = await stopThreadSession({
            environmentId,
            input: { threadId: thread.id },
          });
          if (stopped._tag === "Failure") throw squashAtomCommandFailure(stopped);
        }
        toastManager.add({
          type: "success",
          title: t("Agent session will restart"),
          description: t("Your next message restarts the agent. This conversation is kept."),
        });
        const project = projectByKey.get(`${environmentId}:${thread.projectId}`);
        if (!project) return;
        const refreshed = await refreshProviders({
          environmentId,
          input: {
            instanceId: thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId,
            cwd: thread.worktreePath ?? project.workspaceRoot,
            fresh: true,
          },
        });
        if (refreshed._tag === "Failure") throw squashAtomCommandFailure(refreshed);
      },
    });
  }

  actionItems.push(...currentThreadActionItems);

  actionItems.push({
    kind: "action",
    value: "action:attention",
    searchTerms: ["inbox", "approvals", t("Awaiting approval"), t("Awaiting review")],
    title: t("Action inbox"),
    icon: <BookOpenIcon className={ITEM_ICON_CLASS} />,
    run: async () => openAttention(),
  });

  if (projectKnowledgeTarget !== null) {
    const target = projectKnowledgeTarget;
    actionItems.push({
      kind: "action",
      value: "action:project-tasks",
      searchTerms: [t("To do"), t("Board")],
      title: t("Project tasks"),
      icon: <BookOpenIcon className={ITEM_ICON_CLASS} />,
      run: async () => openTasks(target),
    });
    actionItems.push({
      kind: "action",
      value: "action:manage-agents",
      searchTerms: ["agent", "team", t("Project roles")],
      title: t("Manage agents"),
      icon: <BookOpenIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({
          to: "/agents",
          search: { env: target.environmentId, project: target.projectId },
        });
      },
    });
    actionItems.push({
      kind: "action",
      value: "action:project-knowledge",
      searchTerms: ["knowledge", t("Notes"), t("Plans"), t("Decisions"), t("Memories")],
      title: t("Project knowledge"),
      icon: <BookOpenIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openKnowledge(target);
      },
    });
  }

  actionItems.push({
    kind: "action",
    value: "action:open-file-picker",
    searchTerms: ["go to file", "open file", "file picker", "find file", "quick open"],
    title: t("Go to file"),
    icon: <FileSearchIcon className={ITEM_ICON_CLASS} />,
    keepOpen: true,
    shortcutCommand: "filePicker.toggle",
    run: async () => {
      openChildSearch("files", { query, linkedThreadSearch });
    },
  });

  actionItems.push({
    kind: "action",
    value: "action:search-project-contents",
    searchTerms: ["search project", "find in files", "grep", "content search", "text search"],
    title: t("Search project contents"),
    icon: <TextSearchIcon className={ITEM_ICON_CLASS} />,
    keepOpen: true,
    shortcutCommand: "projectSearch.toggle",
    run: async () => {
      openChildSearch("content", { query, linkedThreadSearch });
    },
  });

  if (canCreateNewProject) {
    actionItems.push({
      kind: "action",
      value: "action:new-project",
      searchTerms: ["new project", "create project", "empty", "repository", "repo", "git init"],
      title: t("New project"),
      icon: <FolderGit2Icon className={ITEM_ICON_CLASS} />,
      keepOpen: true,
      run: async () => {
        openNewProjectFlow();
      },
    });
  }

  const addProjectAction: CommandPaletteActionItem = {
    kind: "action",
    value: "action:add-project",
    searchTerms: [
      "add project",
      "folder",
      "directory",
      "browse",
      "clone",
      "remote",
      "repository",
      "repo",
      "git",
      ...sourceControlClients.definitions.flatMap((definition) =>
        definition.pickerLabel
          .toLowerCase()
          .split(/[^a-z0-9]+/u)
          .filter(Boolean),
      ),
      "url",
      "environment",
    ],
    title: t("Add project"),
    icon: <FolderPlusIcon className={ITEM_ICON_CLASS} />,
    keepOpen: true,
    run: async () => {
      openAddProjectFlow();
    },
  };
  actionItems.push(addProjectAction);

  actionItems.push(changeThemeItem);
  actionItems.push(changeAppearanceItem);

  actionItems.push(themeEditorItem);

  actionItems.push({
    kind: "action",
    value: "action:toggle-boring-sidebar",
    title: boringSidebarEnabled ? t("Turn off boring sidebar") : t("Turn on boring sidebar"),
    searchTerms: [
      "toggle boring sidebar",
      "group by project",
      "project folders",
      t("Boring sidebar (group by project)"),
    ],
    icon: <FolderIcon className={ITEM_ICON_CLASS} />,
    run: () =>
      updateClientSettings({
        boringSidebarEnabled: !boringSidebarEnabled,
        legacySidebarEnabled: false,
      }),
  });

  if (environments.some((environment) => environment.serverConfig !== null)) {
    actionItems.push({
      kind: "action",
      value: "action:pull-requests",
      searchTerms: [
        ...new Set(
          sourceControlClients.definitions.flatMap((definition) => {
            const shortLabel = definition.changeRequest.shortLabel.toLowerCase();
            return [
              definition.changeRequest.plural,
              `${shortLabel}s`,
              shortLabel,
              ...definition.label.toLowerCase().split(/[^a-z0-9]+/u),
            ].filter(Boolean);
          }),
        ),
        "review",
        "merge",
        "branch",
      ],
      title: t("Open pull requests"),
      icon: <PullRequestGlyph.pullRequest className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/pull-requests", search: readPullRequestListPreferences() });
      },
    });
  }

  if (workflowsReachable) {
    actionItems.push({
      kind: "action",
      value: "action:workflows",
      searchTerms: ["workflows", "workflow", "runs", "automation", "definitions", "schedule"],
      title: t("Open workflows"),
      icon: <WorkflowIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        const activeChatEnvironmentId = currentProjectEnvironmentId;
        if (
          activeChatEnvironmentId !== null &&
          workflowEnvironmentIds.includes(activeChatEnvironmentId)
        ) {
          await navigate({ to: "/workflows", search: { env: activeChatEnvironmentId } });
          return;
        }
        await navigate({ to: "/workflows" });
      },
    });
  }

  actionItems.push({
    kind: "action",
    value: "action:usage",
    searchTerms: ["usage", "use", "tokens", "cost", "spend", "limits", "stats", "analytics"],
    title: t("Open usage"),
    icon: <ChartNoAxesColumnIcon className={ITEM_ICON_CLASS} />,
    shortcutCommand: "usage.open",
    run: async () => {
      await navigate({ to: "/usage" });
    },
  });

  for (const direction of [1, -1] as const) {
    const title =
      direction === 1 ? t("Focus Next Workspace Area") : t("Focus Previous Workspace Area");
    actionItems.push({
      kind: "action",
      value: `action:workspace-focus:${direction}`,
      title,
      searchTerms: [title, "accessibility", "navigation", "focus", "F6"],
      icon: <MonitorIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: direction === 1 ? "workspace.focusNext" : "workspace.focusPrevious",
      run: async () => {
        queueWorkspaceFocusFromPalette(direction);
      },
    });
  }

  actionItems.push({
    kind: "action",
    value: "action:settings",
    searchTerms: ["settings", "preferences", "configuration", "keybindings"],
    title: t("Open settings"),
    icon: <SettingsIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      await navigate({ to: "/settings" });
    },
  });

  // Every group, so an archived project's thread still opens its own settings.
  const currentProjectGroup =
    (contextualProjectRef
      ? projectGroups.find((group) =>
          group.memberProjectRefs.some(
            (ref) =>
              ref.environmentId === contextualProjectRef.environmentId &&
              ref.projectId === contextualProjectRef.projectId,
          ),
        )
      : null) ?? null;
  if (currentProjectGroup && canPinProjectGroup(currentProjectGroup)) {
    actionItems.push({
      kind: "action",
      value: "action:project-pin",
      searchTerms: ["pin", "unpin", "project", "favorite"],
      title: currentProjectGroup.pinned ? t("Unpin project") : t("Pin project"),
      description: currentProjectGroup.displayName,
      icon: currentProjectGroup.pinned ? (
        <PinOffIcon className={ITEM_ICON_CLASS} />
      ) : (
        <PinIcon className={ITEM_ICON_CLASS} />
      ),
      run: async () => toggleProjectGroupPin(currentProjectGroup),
    });
  }
  const contextualProjectGroup = currentProjectGroup ?? projectGroups[0] ?? null;
  if (contextualProjectGroup) {
    actionItems.push({
      kind: "action",
      value: "action:project-settings",
      searchTerms: [
        "project",
        "settings",
        "name",
        "icon",
        "scripts",
        "model",
        "workspace",
        "grouping",
        "checkout",
        "remove",
        "t3.json",
      ],
      title: t("Project settings"),
      description: contextualProjectGroup.displayName,
      icon: <FolderIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({
          to: "/projects/$projectKey",
          params: { projectKey: contextualProjectGroup.projectKey },
        });
      },
    });
  }

  const rootGroups = buildRootGroups({ actionItems, recentThreadItems });
  const sourceSelectionViewValue =
    addProjectEnvironmentId === null ? null : `sources:${addProjectEnvironmentId}`;
  const activeGroups =
    addProjectEnvironmentId !== null &&
    currentView !== null &&
    currentView.groups[0]?.value === sourceSelectionViewValue
      ? buildAddProjectSourceGroups(
          addProjectEnvironmentId,
          buildPaletteRemoteSourceReadiness(sourceControlDiscovery.data),
        )
      : currentView?.groups[0]?.value === ADD_PROJECT_ENTRY_GROUP
        ? addProjectEntryGroups()
        : currentView?.groups[0]?.value === NEW_THREAD_IN_GROUP
          ? [
              {
                value: NEW_THREAD_IN_GROUP,
                label: t("Projects"),
                // Every project archived and no "No project" home leaves only adding one.
                items: projectThreadItems.length > 0 ? projectThreadItems : [addProjectAction],
              },
            ]
          : currentView?.groups[0]?.value === "themes"
            ? changeThemeItem.groups
            : currentView?.groups[0]?.value === "appearance"
              ? changeAppearanceItem.groups
              : (currentView?.groups ?? rootGroups);

  const isLinkedThreadSearch =
    linkedThreadSearch?.linkedThreads !== undefined && deferredQuery === linkedThreadSearch.query;
  const searchedGroups = filterCommandPaletteGroups({
    activeGroups,
    query: deferredQuery,
    isInSubmenu: currentView !== null,
    ...(deferredQuery.trim().length > 0
      ? {
          allOptions: {
            rootGroups,
            nestedItems: buildNestedSearchItems(actionItems, deferredQuery),
          },
        }
      : {}),
    projectSearchItems: projectSearchItems,
    settingsSearchItems,
    threadSearchItems:
      isLinkedThreadSearch && linkedThreadSearch?.linkedThreads
        ? buildLinkedThreadActionItems({
            ...linkedThreadSearch.linkedThreads,
            query: linkedThreadSearch.query,
            icon: <MessageSquareIcon className={ITEM_ICON_CLASS} />,
            runThread: async (thread) => {
              await navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
              });
            },
          })
        : allThreadItems,
    threadMessageItems: isLinkedThreadSearch ? [] : threadMessageItems,
    leadingMessageValue,
    now: searchNow,
  });
  const filteredGroups = searchedGroups.map((group) => {
    if (group.value !== NEW_THREAD_IN_GROUP) return group;
    const jumpItems = new Map(
      enumerateCommandPaletteItems(
        group.items.filter(
          (item): item is CommandPaletteActionItem =>
            item.kind === "action" &&
            item.value !== NEW_THREAD_NO_PROJECT_VALUE &&
            item.value !== addProjectAction.value,
        ),
      ).map((item) => [item.value, item] as const),
    );
    return { ...group, items: group.items.map((item) => jumpItems.get(item.value) ?? item) };
  });

  function captureProjectViewClose(): () => void {
    const palette = useCommandPaletteStore.getState();
    const view = viewGeneration.current;
    return () => {
      if (useCommandPaletteStore.getState() === palette && viewGeneration.current === view) {
        setOpen(false);
      }
    };
  }

  const handleAddProjectForEnvironment = async (
    input: {
      readonly environmentId: EnvironmentId;
      readonly rawCwd: string;
      readonly platform: string;
      readonly currentProjectCwd: string | null;
    },
    closeProjectView = captureProjectViewClose(),
  ) => {
    const environment = environments.find(
      (candidate) => candidate.environmentId === input.environmentId,
    );
    if (!canCreateProjectInEnvironment(environment?.connection.phase)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("Environment unavailable"),
          description: t("{environment} is not connected.", {
            environment: environment?.label ?? t("The selected environment"),
          }),
        }),
      );
      return;
    }
    if (
      hasUnrepresentableProjectPathWhitespace(input.rawCwd, input.platform, input.currentProjectCwd)
    ) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("Failed to add project"),
          description: t(projectPathWhitespaceMessage),
        }),
      );
      return;
    }
    const rawCwd = input.rawCwd;

    if (isUnsupportedWindowsProjectPath(rawCwd.trim(), input.platform)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("Failed to add project"),
          description: t("Windows-style paths are only supported on Windows."),
        }),
      );
      return;
    }

    if (isExplicitRelativeProjectPath(rawCwd.trim()) && !input.currentProjectCwd) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("Failed to add project"),
          description: t("Relative paths require an active project."),
        }),
      );
      return;
    }

    const cwd = resolveProjectPathForDispatch(rawCwd, input.currentProjectCwd, input.platform);
    if (cwd.length === 0) return;

    const existing = findProjectByPath(
      projects.filter((project) => project.environmentId === input.environmentId),
      cwd,
    );
    if (existing) {
      // Adding an archived project's folder again brings the project back.
      if (existing.archivedAt != null) {
        void updateProject({
          environmentId: existing.environmentId,
          input: { projectId: existing.id, archived: false },
        }).then((result) => reportProjectFailure(t("Failed to unarchive project"), result));
      }
      if (await moveDraftToAddedProject(existing, router.latestLocation.pathname)) {
        closeProjectView();
        return;
      }
      const latestThread = getLatestThreadForProject(
        filterSearchableThreads(readThreadShells()).filter(
          (thread) => thread.environmentId === existing.environmentId,
        ),
        existing.id,
        clientSettings.sidebarThreadSortOrder,
      );
      if (latestThread && latestThread.settledOverride !== "settled") {
        await navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(
            scopeThreadRef(latestThread.environmentId, latestThread.id),
          ),
        });
      } else {
        const navigationResult = await settlePromise(() =>
          handleNewThread(scopeProjectRef(existing.environmentId, existing.id)),
        );
        if (navigationResult._tag === "Failure") {
          const error = squashAtomCommandFailure(navigationResult);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: t("Failed to open project"),
              description: error instanceof Error ? error.message : t("An error occurred."),
            }),
          );
          return;
        }
      }
      closeProjectView();
      return;
    }

    if (!readEnvironmentScope(input.environmentId, AuthOrchestrationOperateScope)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("Cannot add project"),
          description: t("This connection cannot add projects."),
        }),
      );
      return;
    }
    using projectOpen = captureProjectOpen();
    const projectId = newProjectId();
    const title = inferProjectTitleFromPath(cwd);
    const createdAt = new Date().toISOString();
    const project = {
      id: projectId,
      environmentId: input.environmentId,
      title,
      workspaceRoot: cwd,
      defaultModelSelection: null,
      scripts: [],
      createdAt,
      updatedAt: createdAt,
    } satisfies EnvironmentProject;
    const createResult = await createProject({
      environmentId: input.environmentId,
      input: {
        projectId,
        title,
        workspaceRoot: cwd,
        createWorkspaceRootIfMissing: true,
        defaultModelSelection: null,
      },
    });
    if (createResult._tag === "Failure") {
      if (!isAtomCommandInterrupted(createResult)) {
        const error = squashAtomCommandFailure(createResult);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: t("Failed to add project"),
            description: error instanceof Error ? error.message : t("An error occurred."),
          }),
        );
      }
      return;
    }

    const navigationResult = await settlePromise(() =>
      openAddedProject(scopeProjectRef(input.environmentId, projectId), project, projectOpen),
    );
    if (navigationResult._tag === "Failure") {
      const error = squashAtomCommandFailure(navigationResult);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("Failed to add project"),
          description: error instanceof Error ? error.message : t("An error occurred."),
        }),
      );
      return;
    }
    closeProjectView();
  };

  const handleAddProject = async (rawCwd: string, closeProjectView?: () => void) => {
    if (!browseEnvironmentId) return;
    await handleAddProjectForEnvironment(
      {
        environmentId: browseEnvironmentId,
        rawCwd,
        platform: browseEnvironmentPlatform,
        currentProjectCwd: currentProjectCwdForBrowse,
      },
      closeProjectView,
    );
  };

  const newProjectPublishTargets =
    newProjectFlow === null ? [] : getNewProjectPublishTargets(sourceControlDiscovery.data ?? null);
  const newProjectPublishTarget = getNewProjectPublishTarget(
    newProjectPublishTargets,
    newProjectPublishKind,
  );
  const newProjectName = query.trim();
  const canSubmitNewProject =
    newProjectFlow !== null &&
    newProjectName.length > 0 &&
    !isCreatingNewProject &&
    canCreateProjectInEnvironment(browseEnvironment?.connection.phase);

  async function submitNewProject(): Promise<void> {
    if (newProjectFlow === null || !canSubmitNewProject || newProjectSubmittingRef.current) {
      return;
    }
    const closeProjectView = captureProjectViewClose();
    using projectOpen = captureProjectOpen();
    newProjectSubmittingRef.current = true;
    setIsCreatingNewProject(true);
    const created = await settlePromise(() =>
      createNewProject(
        {
          environmentId: newProjectFlow.environmentId,
          name: newProjectName,
          publishTo: newProjectPublishes ? newProjectPublishTarget : null,
        },
        (projectRef, project) => openSyncedProject(projectRef, project, projectOpen),
      ),
    );
    newProjectSubmittingRef.current = false;
    setIsCreatingNewProject(false);
    if (created._tag === "Failure") throw squashAtomCommandFailure(created);
    if (created.value) closeProjectView();
  }

  function getDefaultCloneDestination(
    environmentId: EnvironmentId,
    remoteUrl: string,
    repository: string,
  ): string {
    const environment = environments.find((candidate) => candidate.environmentId === environmentId);
    return getCloneDestinationPath(
      getAddProjectInitialQueryForEnvironment(environmentId),
      getCloneDirectoryPath(
        remoteUrl,
        environment?.serverConfig?.settings.ghqCloneLayout === true,
        repository,
      ),
    );
  }

  async function submitAddProjectCloneFlow(destinationPathInput?: string): Promise<void> {
    if (!addProjectCloneFlow) {
      return;
    }
    if (!canCreateProjectInEnvironment(browseEnvironment?.connection.phase)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("Environment unavailable"),
          description: t("{environment} is not connected.", {
            environment: browseEnvironment?.label ?? t("The selected environment"),
          }),
        }),
      );
      return;
    }

    if (addProjectCloneFlow.step === "repository") {
      const rawRepository = query.trim();
      if (rawRepository.length === 0 || isRemoteProjectLookingUp) {
        return;
      }

      const provider = addProjectRemoteSourceProvider(addProjectCloneFlow.source);
      if (!provider) {
        const remoteUrl = normalizePastedCloneUrl(rawRepository, {
          discovery: sourceControlDiscovery.data,
          settings: browseEnvironment?.serverConfig?.settings,
          projects,
        });
        const destinationPath = getDefaultCloneDestination(
          addProjectCloneFlow.environmentId,
          remoteUrl,
          rawRepository,
        );
        setAddProjectCloneFlow({
          step: "confirm",
          environmentId: addProjectCloneFlow.environmentId,
          source: addProjectCloneFlow.source,
          repositoryInput: rawRepository,
          repository: null,
          remoteUrl,
        });
        setHighlightedItemValue(null);
        setQuery(destinationPath);
        setBrowseGeneration((generation) => generation + 1);
        return;
      }

      setIsRemoteProjectLookingUp(true);
      const lookupGeneration = ++cloneLookupGeneration.current;
      const lookupResult = await lookupRepository({
        environmentId: addProjectCloneFlow.environmentId,
        input: {
          provider,
          repository: rawRepository,
        },
      });
      if (lookupGeneration !== cloneLookupGeneration.current) return;
      setIsRemoteProjectLookingUp(false);
      if (lookupResult._tag === "Failure") {
        if (!isAtomCommandInterrupted(lookupResult)) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: t("Repository lookup failed"),
              description: errorMessage(squashAtomCommandFailure(lookupResult)),
            }),
          );
        }
        return;
      }
      const repository = lookupResult.value;
      const remoteUrl = getDefaultCloneUrl(repository);
      const destinationPath = getDefaultCloneDestination(
        addProjectCloneFlow.environmentId,
        remoteUrl,
        repository.nameWithOwner,
      );
      setAddProjectCloneFlow({
        step: "confirm",
        environmentId: addProjectCloneFlow.environmentId,
        source: addProjectCloneFlow.source,
        repositoryInput: rawRepository,
        repository,
        remoteUrl,
      });
      setHighlightedItemValue(null);
      setQuery(destinationPath);
      setBrowseGeneration((generation) => generation + 1);
      return;
    }

    const destinationInput = destinationPathInput ?? query;
    const rawDestination = destinationInput.trim();
    if (
      !readEnvironmentScope(addProjectCloneFlow.environmentId, AuthSourceControlWriteScope) ||
      !readEnvironmentScope(addProjectCloneFlow.environmentId, AuthOrchestrationOperateScope)
    ) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("Clone unavailable"),
          description: t(
            "This connection needs permission to write source control and add projects.",
          ),
        }),
      );
      return;
    }
    if (rawDestination.length === 0 || isRemoteProjectCloning) return;

    if (isUnsupportedWindowsProjectPath(rawDestination, browseEnvironmentPlatform)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("Clone failed"),
          description: t("Windows-style paths are only supported on Windows."),
        }),
      );
      return;
    }

    if (isExplicitRelativeProjectPath(rawDestination) && !currentProjectCwdForBrowse) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("Clone failed"),
          description: t("Relative paths require an active project."),
        }),
      );
      return;
    }

    if (
      hasUnrepresentableProjectPathWhitespace(
        destinationInput,
        browseEnvironmentPlatform,
        currentProjectCwdForBrowse,
      )
    ) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("Clone failed"),
          description: t(projectPathWhitespaceMessage),
        }),
      );
      return;
    }

    const destinationPath = resolveProjectPathForDispatch(
      rawDestination,
      currentProjectCwdForBrowse,
      browseEnvironmentPlatform,
    );
    if (destinationPath.length === 0) {
      return;
    }

    using projectOpen = captureProjectOpen();
    setIsRemoteProjectCloning(true);
    const requestedId = newProjectId();
    const { session } = useCommandPaletteStore.getState();
    const flowGeneration = cloneLookupGeneration.current;
    let dismissed = false;
    const stopWatching = useCommandPaletteStore.subscribe((state) => {
      if (!state.open || state.mode !== "command" || state.session !== session) dismissed = true;
    });
    const releaseToastHold = holdProjectCloneToasts(
      scopeProjectRef(addProjectCloneFlow.environmentId, requestedId),
    );
    const navigateAfterClone = async () => {
      const startResult = await startProjectClone({
        environmentId: addProjectCloneFlow.environmentId,
        input: {
          projectId: requestedId,
          title: inferProjectTitleFromPath(destinationPath),
          createdAt: new Date().toISOString(),
          remoteUrl: addProjectCloneFlow.remoteUrl,
          destinationPath,
        },
      });
      setIsRemoteProjectCloning(false);
      if (startResult._tag === "Failure") {
        if (!isAtomCommandInterrupted(startResult)) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: t("Clone failed"),
              description: errorMessage(squashAtomCommandFailure(startResult)),
            }),
          );
        }
        return;
      }
      void suggestAppAccessForRemote(
        addProjectCloneFlow.environmentId,
        addProjectCloneFlow.remoteUrl,
      );
      const projectRef = scopeProjectRef(
        addProjectCloneFlow.environmentId,
        startResult.value.projectId,
      );
      const project = await waitForProject(
        projectRef,
        addProjectDraftId === null ? 3_000 : 6_000,
      ).catch(() => null);
      if (dismissed || cloneLookupGeneration.current !== flowGeneration) return;
      silenceProjectCloneToasts(projectRef);
      stopWatching();
      setOpen(false);
      return settlePromise(() => openSyncedProject(projectRef, project, projectOpen));
    };
    const navigationResult = await navigateAfterClone().finally(() => {
      stopWatching();
      releaseToastHold();
    });
    if (navigationResult === undefined) return;
    if (navigationResult._tag === "Failure") {
      const error = squashAtomCommandFailure(navigationResult);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("Failed to open project"),
          description: error instanceof Error ? error.message : t("An error occurred."),
        }),
      );
    }
  }

  const browseTo = async (name: string): Promise<void> => {
    const nextQuery = pinnedCloneDirectoryName
      ? getCloneDestinationBrowsePath({
          browseDirectoryPath: browsePath.directoryPath,
          selectedDirectoryName: name,
          cloneDirectoryName: pinnedCloneDirectoryName,
          caseSensitive: !isWindowsPlatform(browseEnvironmentPlatform),
        })
      : appendBrowsePathSegment(browsePath.directoryPath, name);
    const entry = visibleBrowseEntries.find((candidate) => candidate.name === name);
    await runBrowseNavigation(
      entry ? `browse:${entry.fullPath}` : null,
      () => prefetchBrowsePath(getBrowseDirectoryPath(nextQuery)),
      () => {
        setHighlightedItemValue(null);
        setQuery(nextQuery);
        setBrowseGeneration((generation) => generation + 1);
      },
    );
  };

  const browseUp = async (): Promise<void> => {
    const parentPath = browsePath.parentPath;
    if (parentPath === null) {
      return;
    }

    const nextQuery = getCloneDestinationPath(parentPath, pinnedCloneDirectoryName);
    await runBrowseNavigation(
      "browse:up",
      () => prefetchBrowsePath(parentPath),
      () => {
        setHighlightedItemValue(null);
        setQuery(nextQuery);
        setBrowseGeneration((generation) => generation + 1);
      },
    );
  };

  const resolvedAddProjectPath = hasTrailingPathSeparator(query)
    ? (browseResult?.parentPath ?? query.trim())
    : (exactBrowseEntry?.fullPath ?? query.trim());

  const canBrowseUp = !relativePathNeedsActiveProject && browsePath.canBrowseUp;

  const browseGroups = buildBrowseGroups({
    browseEntries: visibleBrowseEntries,
    browseQuery: query,
    canBrowseUp,
    upIcon: <CornerLeftUpIcon className={ITEM_ICON_CLASS} />,
    directoryIcon: <FolderIcon className={ITEM_ICON_CLASS} />,
    browseUp,
    browseTo,
  });
  const cloneDestinationBrowseGroups = browseGroups.map((group) =>
    group.value === "directories" ? { ...group, label: t("Select where to clone") } : group,
  );

  const newProjectsRoot = newProjectFlow ? newProjectsRootFor(newProjectFlow.environmentId) : null;
  const newProjectPathPreview =
    newProjectsRoot === null ? null : getNewProjectPathPreview(newProjectsRoot, newProjectName);
  const newProjectPublishToggleValue = "new-project:publish";
  const showExistingProjectSources = (environmentId: EnvironmentId) => {
    const sourcesEnvironmentId = newProjectFlow?.sourcesEnvironmentId ?? null;
    if (sourcesEnvironmentId === environmentId) {
      popView();
      return;
    }
    if (sourcesEnvironmentId !== null) {
      dispatchSearch({ type: "back" });
    }
    popView();
    startAddProjectSourceSelection(environmentId);
  };
  const newProjectExistingGroup: CommandPaletteView["groups"][number] | null =
    newProjectFlow === null
      ? null
      : {
          value: "new-project-existing",
          label: "",
          items: [
            {
              kind: "action",
              value: "new-project:existing",
              searchTerms: [],
              title: t("Add existing project"),
              description: t("Open a folder or clone a repository"),
              icon: <FolderPlusIcon className={ITEM_ICON_CLASS} />,
              titleTrailingContent: (
                <ChevronRightIcon className="-me-0.5 ms-auto size-4 shrink-0 text-muted-foreground/70" />
              ),
              keepOpen: true,
              run: async () => {
                showExistingProjectSources(newProjectFlow.environmentId);
              },
            },
          ],
        };
  const newProjectOptionGroups: CommandPaletteView["groups"] =
    newProjectPublishTarget === null || newProjectPathPreview === null
      ? []
      : [
          {
            value: "new-project-options",
            label: t("Options"),
            items: [
              {
                kind: "action",
                value: newProjectPublishToggleValue,
                searchTerms: [],
                title:
                  newProjectPublishTargets.length > 1
                    ? t("Create private repository")
                    : t("Create private repository on {target}", {
                        target: newProjectPublishTarget.definition.label,
                      }),
                description:
                  newProjectName.length > 0
                    ? getNewProjectRepository(newProjectPublishTarget, newProjectPathPreview)
                    : (newProjectPublishTarget.owner ??
                      t("Your {target} account", {
                        target: newProjectPublishTarget.definition.label,
                      })),
                icon: sourceControlHostIcon(newProjectPublishTarget.definition, ITEM_ICON_CLASS),
                titleTrailingContent: (
                  <span className="ms-auto flex items-center gap-2">
                    {newProjectPublishTargets.length > 1 ? (
                      <NewProjectPublishHostPicker
                        disabled={isCreatingNewProject}
                        targets={newProjectPublishTargets}
                        value={newProjectPublishTarget.definition.kind}
                        onValueChange={setNewProjectPublishKind}
                      />
                    ) : null}
                    <span className="pointer-events-none flex">
                      <Checkbox checked={newProjectPublishes} tabIndex={-1} aria-hidden />
                    </span>
                  </span>
                ),
                ...(isCreatingNewProject ? { disabled: true } : {}),
                keepOpen: true,
                checked: newProjectPublishes,
                run: async () => {
                  setNewProjectPublishes((publishes) => !publishes);
                },
              },
            ],
          },
        ];

  let displayedGroups: CommandPaletteView["groups"] = filteredGroups;
  if (newProjectFlow !== null) {
    displayedGroups = [
      ...newProjectOptionGroups,
      ...(newProjectExistingGroup ? [newProjectExistingGroup] : []),
    ];
  } else if (addProjectCloneFlow?.step === "repository") {
    displayedGroups = [];
  } else if (addProjectCloneFlow?.step === "confirm") {
    displayedGroups = relativePathNeedsActiveProject ? [] : cloneDestinationBrowseGroups;
  } else if (isBrowsing) {
    displayedGroups = relativePathNeedsActiveProject ? [] : browseGroups;
  }
  const resultRows = buildCommandPaletteRows(displayedGroups);
  const autoHighlightsFirstRow =
    !isBrowsing && !isRemoteProjectCloneFlow && newProjectFlow === null;
  // Stable, so Enter and numbered shortcuts read the new rows after their flushSync.
  const findActiveItem = useStableCallback((highlightedItemValue: string | null) =>
    findHighlightedCommandPaletteItem(
      displayedGroups,
      highlightedItemValue ?? (autoHighlightsFirstRow ? (resultRows.itemValues[0] ?? null) : null),
    ),
  );

  const findShortcutItem = useStableCallback((command: string | null | undefined) =>
    displayedGroups
      // A setting row only shows its keybinding; pressing those keys never opens the setting.
      .flatMap((group) => (group.value === "settings-search" ? [] : group.items))
      .find((item) => item.shortcutCommand === command),
  );

  const inputPlaceholder =
    newProjectFlow !== null
      ? t("Project name")
      : (remoteProjectInputPlaceholder(addProjectCloneFlow) ??
        getCommandPaletteInputPlaceholder(paletteMode));
  const isSubmenu = paletteMode === "submenu" || paletteMode === "submenu-browse";
  const handleSubmenuEscape = useStableCallback((): boolean => {
    if (!isSubmenu) return false;
    popView();
    return true;
  });
  useImperativeHandle(props.submenuEscapeRef, () => handleSubmenuEscape, [handleSubmenuEscape]);
  // Subscribe only to what the input and footer show, so an ordinary move renders just its rows.
  const hasHighlightedBrowseItem = useStore(
    highlight,
    ({ value }) => value?.startsWith("browse:") ?? false,
  );
  const canWriteSourceControl = useEnvironmentScope(
    addProjectCloneFlow?.environmentId ?? null,
    AuthSourceControlWriteScope,
  );
  const canCreateClonedProject = useEnvironmentScope(
    addProjectCloneFlow?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const canCloneProject = canWriteSourceControl && canCreateClonedProject;
  const isCloneDestinationStep = addProjectCloneFlow?.step === "confirm";
  const canSubmitBrowsePath =
    isBrowsing &&
    !relativePathNeedsActiveProject &&
    canCreateProject &&
    (!isCloneDestinationStep || canCloneProject) &&
    canCreateProjectInEnvironment(browseEnvironment?.connection.phase);
  const willCreateProjectPath =
    canSubmitBrowsePath &&
    !isBrowsePending &&
    browseAccessError === null &&
    query.trim().length > 0 &&
    !hasHighlightedBrowseItem &&
    (hasTrailingPathSeparator(query) ? !browseResult : exactBrowseEntry === null);
  const useMetaForMod = isMacPlatform(navigator.platform);
  const submitModifierLabel = useMetaForMod ? "\u2318" : "Ctrl";
  const submitActionLabel = isCloneDestinationStep
    ? willCreateProjectPath
      ? t("Create & Clone")
      : t("Clone")
    : willCreateProjectPath
      ? t("Create & Add")
      : t("Add");
  const addShortcutLabel = hasHighlightedBrowseItem ? `${submitModifierLabel} Enter` : "Enter";
  const hasHighlightedNewProjectItem = useStore(
    highlight,
    ({ value }) => newProjectFlow !== null && value !== null,
  );
  const isPublishToggleHighlighted = useStore(
    highlight,
    ({ value }) => newProjectFlow !== null && value === newProjectPublishToggleValue,
  );
  const createShortcutLabel = hasHighlightedNewProjectItem
    ? `${submitModifierLabel} Enter`
    : "Enter";
  const remoteProjectButtonLabel = addProjectCloneFlow
    ? addProjectCloneFlow.source === "url"
      ? t("Continue")
      : t("Lookup")
    : null;
  const isRemoteProjectPending = isRemoteProjectLookingUp || isRemoteProjectCloning;
  const canSubmitRemoteProjectFlow =
    addProjectCloneFlow?.step === "repository" &&
    query.trim().length > 0 &&
    canCreateProjectInEnvironment(browseEnvironment?.connection.phase) &&
    !isRemoteProjectPending;
  function isPrimaryModifierPressed(event: KeyboardEvent<HTMLInputElement>): boolean {
    return useMetaForMod ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    const highlightedItemValue = highlight.getState().value;
    if (event.key === "Enter" && (event.nativeEvent.isComposing || event.keyCode === 229)) {
      // Confirming an IME candidate must not submit a path or select a row.
      (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
      return;
    }

    const command = resolveShortcutCommand(event, keybindings, {
      platform: navigator.platform,
      context: { modelPickerOpen: false, editableFocus: true },
    });
    if (command === "thread.pin") {
      const highlightedItem = findActiveItem(highlightedItemValue);
      if (highlightedItem?.kind === "action" && highlightedItem.pin) {
        event.preventDefault();
        event.stopPropagation();
        highlightedItem.pin.toggle();
        return;
      }
    }
    // Global new-thread handlers ignore shortcuts while the palette is open.
    const isJump = threadJumpIndexFromCommand(command ?? "") !== null;
    const isNewThread =
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229 &&
      (command === "chat.new" ||
        command === "chat.newLocal" ||
        command === "chat.newWithoutProject");
    if (isJump && deferredQuery !== query) flushSync(() => setEnteredSearch(searchState));
    const matchingItem = isJump || isNewThread ? findShortcutItem(command) : undefined;
    if (isJump || matchingItem) {
      (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
      event.preventDefault();
      event.stopPropagation();
      if (matchingItem) {
        executeItem(matchingItem);
      }
      return;
    }
    if (command === "thread.copyReference") {
      event.preventDefault();
      event.stopPropagation();
      if (activeCopyTarget === null) return;
      setOpen(false);
      void copyActiveThreadReference();
      return;
    }
    // ChatView ignores shortcuts while the palette is open, so intercept find here.
    if (command === "chat.find" && activeThreadKey !== null && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      if (supportsThreadFind) openThreadFind(activeThreadKey);
      else
        toastManager.add({
          id: "thread-find-unavailable",
          title: t("Thread search is unavailable on this server."),
          description: t("Update the server to enable it."),
        });
      return;
    }

    if (addProjectCloneFlow?.step === "repository" && event.key === "Enter") {
      event.preventDefault();
      void submitAddProjectCloneFlow();
      return;
    }

    if (
      newProjectFlow !== null &&
      event.key === "Enter" &&
      (!hasHighlightedNewProjectItem || isPrimaryModifierPressed(event)) &&
      // Enter that confirms an IME composition is part of typing the name.
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229
    ) {
      // Base UI would otherwise also click the highlighted row.
      (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
      event.preventDefault();
      void submitNewProject();
      return;
    }

    const shouldSubmitBrowsePath =
      canSubmitBrowsePath &&
      event.key === "Enter" &&
      (!hasHighlightedBrowseItem || isPrimaryModifierPressed(event));

    if (shouldSubmitBrowsePath) {
      event.preventDefault();
      if (isCloneDestinationStep) {
        void submitAddProjectCloneFlow(resolvedAddProjectPath);
      } else {
        void handleAddProject(resolvedAddProjectPath);
      }
      return;
    }

    if (event.shiftKey && (event.key === "Home" || event.key === "End")) {
      // Base UI's list navigation would cancel these; they extend the text selection.
      (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
      return;
    }

    if (event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;

    if (
      event.key === "Backspace" &&
      query === "" &&
      isSubmenu &&
      !event.repeat &&
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229
    ) {
      event.preventDefault();
      popView();
      return;
    }

    if (event.key === "Tab" && isBrowsing && !relativePathNeedsActiveProject) {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      const claimTab = () => {
        (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
        event.preventDefault();
      };
      if (highlightedItemValue === "browse:up") {
        claimTab();
        void browseUp();
        return;
      }
      const highlightedEntry = visibleBrowseEntries.find(
        (entry) => `browse:${entry.fullPath}` === highlightedItemValue,
      );
      const completion = highlightedEntry
        ? { name: highlightedEntry.name, isComplete: true }
        : getFilesystemBrowseTabCompletion(visibleBrowseEntries, browsePath.filterQuery);
      if (completion?.isComplete) {
        claimTab();
        void browseTo(completion.name);
      } else if (completion && !pinnedCloneDirectoryName) {
        claimTab();
        setHighlightedItemValue(null);
        setQuery(`${browsePath.directoryPath}${completion.name}`);
      } else if (isBrowsePending) {
        // Nothing to complete yet; keep Tab so a fast typist is not thrown out while entries load.
        claimTab();
      }
      return;
    }

    // Virtualization may unmount the highlighted row; handle Enter directly instead of Base UI's click.
    if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      const rowsAreStale = deferredQuery !== query;
      if (rowsAreStale) flushSync(() => setEnteredSearch(searchState));
      // The new rows move the highlight to whatever took its position, so look up the row chosen before.
      const highlightedItem =
        findActiveItem(highlightedItemValue) ?? (rowsAreStale ? findActiveItem(null) : null);
      if (highlightedItem || rowsAreStale) {
        (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
        event.preventDefault();
        event.stopPropagation();
      }
      if (highlightedItem) executeItem(highlightedItem);
    }
  }

  function executeItem(item: CommandPaletteActionItem | CommandPaletteSubmenuItem): void {
    if (item.disabled) {
      return;
    }

    if (item.kind === "submenu") {
      pushPaletteView(item);
      return;
    }

    if (!item.keepOpen) {
      setOpen(false);
    }

    void item.run().catch((error: unknown) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("Unable to run command"),
          description: error instanceof Error ? error.message : t("An unexpected error occurred."),
        }),
      );
    });
  }

  const inputAccessory =
    newProjectFlow !== null ? (
      <CommandPaletteSubmitButton
        label={isCreatingNewProject ? t("Creating") : t("Create")}
        shortcutLabel={createShortcutLabel}
        ariaLabel={t("{action} ({shortcut})", {
          action: t("Create"),
          shortcut: createShortcutLabel,
        })}
        tooltip={t("{action} ({shortcut})", {
          action: t("Create"),
          shortcut: createShortcutLabel,
        })}
        disabled={!canSubmitNewProject}
        onSubmit={() => {
          void submitNewProject();
        }}
      />
    ) : addProjectCloneFlow?.step === "repository" ? (
      <CommandPaletteSubmitButton
        label={isRemoteProjectPending ? t("Working") : remoteProjectButtonLabel}
        shortcutLabel="Enter"
        ariaLabel={t("{action} ({shortcut})", {
          action: remoteProjectButtonLabel ?? t("Continue"),
          shortcut: "Enter",
        })}
        tooltip={t("{action} ({shortcut})", {
          action: remoteProjectButtonLabel ?? t("Continue"),
          shortcut: "Enter",
        })}
        disabled={!canSubmitRemoteProjectFlow}
        onSubmit={() => {
          void submitAddProjectCloneFlow();
        }}
      />
    ) : isBrowsing ? (
      <CommandPaletteSubmitButton
        label={isCloneDestinationStep && isRemoteProjectPending ? t("Cloning") : submitActionLabel}
        shortcutLabel={addShortcutLabel}
        ariaLabel={t("{action} ({shortcut})", {
          action: submitActionLabel,
          shortcut: addShortcutLabel,
        })}
        tooltip={
          isCloneDestinationStep && !canCloneProject
            ? t("This connection needs permission to write source control and add projects.")
            : canCreateProject
              ? t("{action} ({shortcut})", {
                  action: submitActionLabel,
                  shortcut: addShortcutLabel,
                })
              : t("This connection cannot add projects.")
        }
        disabled={
          !canCreateProject ||
          !canCreateProjectInEnvironment(browseEnvironment?.connection.phase) ||
          relativePathNeedsActiveProject ||
          (isCloneDestinationStep && (!canCloneProject || isRemoteProjectPending))
        }
        onSubmit={() => {
          if (relativePathNeedsActiveProject) {
            return;
          }
          if (isCloneDestinationStep) {
            void submitAddProjectCloneFlow(resolvedAddProjectPath);
          } else {
            void handleAddProject(resolvedAddProjectPath);
          }
        }}
      />
    ) : null;

  const footerActionLabel =
    newProjectFlow !== null
      ? !hasHighlightedNewProjectItem
        ? t("Create")
        : isPublishToggleHighlighted
          ? t("Toggle")
          : t("Select")
      : addProjectCloneFlow?.step === "repository"
        ? (remoteProjectButtonLabel ?? t("Continue"))
        : !canSubmitBrowsePath || hasHighlightedBrowseItem
          ? t("Select")
          : undefined;

  const footerTrailing =
    isThreadSearchPending && !isLinkedThreadSearch && !isBrowsing && resultRows.rows.length > 0 ? (
      // In the footer, so the list keeps its height while message results may
      // still arrive below it.
      <span className="text-muted-foreground text-xs">{t("Searching messages…")}</span>
    ) : null;

  return (
    <CommandPaletteContent
      key={`${viewStack.length}-${browseGeneration}-${isBrowsing}-${newProjectFlow ? "new-project" : (addProjectCloneFlow?.step ?? "none")}`}
      aria-label={t("Command palette")}
      autoHighlight={autoHighlightsFirstRow ? "always" : false}
      footerActionLabel={footerActionLabel}
      footerTrailing={footerTrailing}
      inputAccessory={inputAccessory}
      inputProps={{
        className: hasHighlightedNewProjectItem
          ? "*:data-[slot=autocomplete-input]:pr-38!"
          : addProjectCloneFlow?.step === "repository" || newProjectFlow !== null
            ? "*:data-[slot=autocomplete-input]:pr-32!"
            : isBrowsing
              ? browseInputEndPaddingClass({
                  willCreateProjectPath,
                  hasHighlightedBrowseItem,
                })
              : undefined,
        placeholder: inputPlaceholder,
        ...(isBrowsing ? { dir: "ltr" } : {}),
        ...(isSubmenu
          ? {
              startAddon: (
                <button
                  type="button"
                  className="flex cursor-pointer items-center"
                  aria-label={t("Back")}
                  onClick={popView}
                >
                  <ArrowLeftIcon />
                </button>
              ),
            }
          : isBrowsing
            ? { startAddon: <FolderPlusIcon /> }
            : {}),
        onKeyDown: handleKeyDown,
      }}
      mode="none"
      items={resultRows.itemValues}
      virtualized
      onItemHighlighted={(value, eventDetails) => {
        if (eventDetails.reason === "none" && highlightClearedRef.current) return;
        highlightClearedRef.current = false;
        highlightItem(typeof value === "string" ? value : null);
        if (eventDetails.reason === "keyboard" || eventDetails.reason === "pointer") {
          markSearchInteracted();
        }
        const rowIndex = resultRows.rowIndexByItemIndex[eventDetails.index];
        if (eventDetails.reason === "keyboard" && rowIndex !== undefined) {
          scrollCommandPaletteRowIntoView(
            resultListRef.current,
            rowIndex,
            eventDetails.index === 0,
          );
        }
      }}
      onValueChange={(nextQuery, { event }) => handleQueryChange(nextQuery, event.target)}
      pendingSelectionRef={remountSelectionRef}
      escapeLabel={isSubmenu ? t("Back") : undefined}
      showBackHint={isSubmenu}
      value={query}
    >
      {newProjectPathPreview !== null ? (
        <NewProjectSummary
          name={newProjectName}
          pathPreview={newProjectPathPreview}
          projectsRoot={newProjectsRoot}
          environmentLabel={null}
        />
      ) : null}
      {addProjectCloneFlow?.step === "confirm" ? (
        <RemoteRepositorySummary
          source={addProjectCloneFlow.source}
          title={
            addProjectCloneFlow.repository?.nameWithOwner ?? addProjectCloneFlow.repositoryInput
          }
          description={addProjectCloneFlow.repository?.url ?? addProjectCloneFlow.remoteUrl}
        />
      ) : null}
      {browseAccessError ? (
        <div role="alert" className="px-4 py-3 text-sm text-muted-foreground">
          {browseAccessError}
        </div>
      ) : isBrowsePending && browseResult === null ? (
        <div role="status" className="px-4 py-3 text-sm text-muted-foreground">
          {t("Loading folders…")}
        </div>
      ) : null}
      <CommandPaletteThreadQueryContext value={threadSearchQuery}>
        <CommandPaletteVirtualizedResults
          rows={resultRows.rows}
          listRef={resultListRef}
          highlight={highlight}
          highlightsFirstRow={autoHighlightsFirstRow}
          pendingItemValue={pendingBrowseItemValue}
          isActionsOnly={isActionsOnly}
          keybindings={keybindings}
          onExecuteItem={executeItem}
          onHoverItem={(value) => {
            if (!highlightClearedRef.current) return;
            highlightClearedRef.current = false;
            highlightItem(value);
            markSearchInteracted();
          }}
          {...(addProjectCloneFlow?.step === "repository"
            ? {
                emptyStateMessage:
                  addProjectCloneFlow.source === "url"
                    ? t("Enter a Git clone URL and press Enter to continue.")
                    : t("Enter a repository path and press Enter to look it up."),
              }
            : addProjectCloneFlow?.step === "confirm"
              ? {
                  emptyStateMessage: t("Choose a destination path and press Enter to clone."),
                }
              : relativePathNeedsActiveProject
                ? { emptyStateMessage: t("Relative paths require an active project.") }
                : willCreateProjectPath
                  ? {
                      emptyStateMessage: t(
                        "Press Enter to create this folder and add it as a project.",
                      ),
                    }
                  : isThreadSearchPending
                    ? { emptyStateMessage: t("Searching thread messages…") }
                    : {})}
        />
      </CommandPaletteThreadQueryContext>
    </CommandPaletteContent>
  );
}
