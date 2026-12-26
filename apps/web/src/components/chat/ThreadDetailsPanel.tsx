import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useTranslation } from "../../i18n";
import {
  type EditorId,
  type EnvironmentId,
  type ProjectId,
  type ProjectScript,
  type ResolvedKeybindingsConfig,
  type ThreadId,
} from "@t3tools/contracts";

import type { ComposerThreadTarget, DraftId } from "../../composerDraftStore";
import { useT3ProjectFileState } from "../../hooks/useT3ProjectFileScripts";
import { type EnvMode, type EnvironmentOption } from "../BranchToolbar.logic";
import { BranchToolbar } from "../BranchToolbar";
import BaseGitActionsControl from "../GitActionsControl";
import ProjectScriptsControl, { type ProjectScriptActionResult } from "../ProjectScriptsControl";
import { Fragment, lazy, memo, Suspense, useId, useState, type ComponentProps } from "react";
import { ThreadDetailsCard } from "./ThreadDetailsCard";
import { OpenInPicker } from "./OpenInPicker";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { ThreadAutomationsPanel } from "./ThreadAutomationsPanel";
import { ThreadRelationshipsPanel } from "./ThreadRelationshipsControl";
import { ThreadRepositorySections } from "./ThreadRepositorySections";
import { ThreadServersPanel } from "./ThreadServersPanel";
import { OmoDagPanel } from "./OmoDagPanel";
import { ThreadSubagentsPanel } from "./ThreadSubagentsPanel";
import { ThreadSessionOverview } from "./ThreadSessionOverview";
import { ThreadTasksPanel } from "./ThreadTasksPanel";
import { ThreadDetailsUsage, type ThreadDetailsUsageInput } from "./ThreadDetailsUsage";
import { ThreadDetailsMachineLoad } from "./ThreadDetailsMachineLoad";
import { ThreadDetailsTasks } from "./ThreadDetailsTasks";
import type { TaskListPlan } from "../../session-logic";
import { ThreadDetailsItemsMenuItems } from "./ThreadDetailsItemsMenu";
import {
  resolveThreadDetailsOrder,
  resolveThreadDetailsVisibility,
  THREAD_DETAILS_ITEMS,
} from "./threadDetailsItems";
import { useClientSettings } from "../../hooks/useSettings";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { useProject, useQuietThreadProjection, useQuietThreadShell } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { filesystemEnvironment } from "../../state/filesystem";
import { useEnvironmentQuery } from "../../state/query";
import { shortcutLabelForCommand } from "../../keybindings";
import { cn } from "../../lib/utils";
import { ChevronDownIcon, SlidersHorizontalIcon } from "lucide-react";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "./threadDetailsPanelStyles";
import { Menu, MenuPopup } from "../ui/menu";
import type { ComputerRunTiming } from "../../lib/computerRunTiming";
import { ComputerRunTimingSection } from "./ComputerRunTimingSection";

const GitActionsControl = memo(BaseGitActionsControl);

const LazyOmpControls = lazy(() =>
  import("./OmpControls").then((module) => ({ default: module.OmpControls })),
);

function OmpThreadDetailsSection({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const controlsId = useId();
  const ref = scopeThreadRef(environmentId, threadId);
  const thread = useQuietThreadProjection(ref);
  const shell = useQuietThreadShell(ref);
  const providers = useEnvironmentProviders().get(environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const projection = thread?.projection;
  const providerThreads = projection?.providerThreads ?? [];
  const activeProviderThread = providerThreads.find(
    (candidate) => candidate.id === projection?.thread?.activeProviderThreadId,
  );
  const providerInstanceId = projection?.thread?.providerInstanceId ?? shell?.providerInstanceId;
  const provider = providers.find((candidate) => candidate.instanceId === providerInstanceId);
  const isOmp = activeProviderThread?.driver === "omp" || provider?.driver === "omp";
  if (!isOmp) return null;
  return (
    <ThreadDetailsSection
      headingId={`thread-details-omp-${threadId}`}
      title={t("Oh My Pi")}
      data-omp-section
    >
      <div className="min-w-0 px-0.5">
        <button
          type="button"
          className="flex min-h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 text-start text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          aria-expanded={open}
          aria-controls={controlsId}
          onClick={() => setOpen((value) => !value)}
        >
          <span className="min-w-0 truncate">{t("Session controls")}</span>
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-180")}
          />
        </button>
        {open ? (
          <div id={controlsId} className="min-w-0 pt-1">
            <Suspense
              fallback={
                <p role="status" className="px-2 py-1 text-xs text-muted-foreground">
                  {t("Loading…")}
                </p>
              }
            >
              <LazyOmpControls environmentId={environmentId} threadId={threadId} />
            </Suspense>
          </div>
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}

interface ThreadDetailsPanelProps extends Pick<
  ComponentProps<typeof ThreadDetailsCard>,
  "anchor" | "handle"
> {
  forceNewWorktree?: boolean;
  environmentId: EnvironmentId;
  threadId: ThreadId;
  projectId: ProjectId;
  worktreePath: string | null;
  isServerThread: boolean;
  draftId?: DraftId;
  activeProjectName: string | undefined;
  activeProjectScripts: ReadonlyArray<ProjectScript> | undefined;
  preferredScriptId: string | null;
  keybindings: ResolvedKeybindingsConfig;
  availableEditors: ReadonlyArray<EditorId>;
  showOpenInPicker: boolean;
  openInShortcutEnabled: boolean;
  gitCwd: string | null;
  isGitRepo: boolean;
  offersWorkspaceModes: boolean;
  envLocked: boolean;
  availableEnvironments: readonly EnvironmentOption[];
  onEnvModeChange: (mode: EnvMode) => void;
  envMode: EnvMode;
  activeThreadBranchOverride?: string | null;
  onActiveThreadBranchOverrideChange?: (branch: string | null) => void;
  startFromOrigin: boolean;
  onStartFromOriginChange: (startFromOrigin: boolean) => void;
  onCheckoutPullRequestRequest?: (reference: string) => void;
  onComposerFocusRequest: () => void;
  composerDraftTarget: ComposerThreadTarget;
  onOpenChanges?: () => void;
  onRunProjectScript: (script: ProjectScript) => void;
  onAddProjectScript: ComponentProps<typeof ProjectScriptsControl>["onAddScript"];
  onUpdateProjectScript: ComponentProps<typeof ProjectScriptsControl>["onUpdateScript"];
  onDeleteProjectScript: (scriptId: string) => Promise<ProjectScriptActionResult>;
  usage: ThreadDetailsUsageInput;
  computerTiming: ComputerRunTiming | null;
  taskList: TaskListPlan | null;
}

const scratchWorkspaceRootAtomFamily = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): string | null | undefined => {
    const config = get(serverEnvironment.configValueAtom(environmentId));
    return config == null ? undefined : (config.scratchWorkspaceRoot ?? null);
  }).pipe(Atom.withLabel(`web-scratch-workspace-root:${environmentId}`)),
);

export function ThreadDetailsPanel(props: ThreadDetailsPanelProps) {
  const { t } = useTranslation();
  const visible = useClientSettings(resolveThreadDetailsVisibility);
  const order = useClientSettings((settings) => settings.threadDetailsOrder);
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null);
  const t3File = useT3ProjectFileState(
    props.environmentId,
    props.activeProjectScripts && visible.scripts ? props.gitCwd : null,
  );
  const activeThreadRef = { environmentId: props.environmentId, threadId: props.threadId };
  const project = useProject(scopeProjectRef(props.environmentId, props.projectId));
  const scratchWorkspaceRoot = useAtomValue(scratchWorkspaceRootAtomFamily(props.environmentId));
  const tracksFolders = (project?.trackedFolders?.length ?? 0) > 0;
  // A worktree thread reaches tracked repositories only through its own task folder.
  const taskFolderQuery = useEnvironmentQuery(
    // Asked whatever the project tracks now: a thread keeps its task folder when that changes.
    props.isServerThread && props.worktreePath !== null
      ? filesystemEnvironment.taskFolder({
          environmentId: props.environmentId,
          input: { worktreePath: props.worktreePath },
        })
      : null,
  );
  const taskFolder = taskFolderQuery.data?.taskFolder ?? null;
  // A task folder's plain project directory can sit inside someone else's repository.
  const folderIsRepo = props.isGitRepo && taskFolder?.projectIsWorktree !== false;
  // A No project thread's folder sits inside the shared scratch root, so it must never get git.
  // Until the config and project load, a No project thread looks like any other folder.
  const offersGit =
    props.gitCwd !== null &&
    scratchWorkspaceRoot !== undefined &&
    project !== null &&
    !isScratchProject(project, scratchWorkspaceRoot);
  // Until its new worktree exists, `gitCwd` is the project's checkout, whose changes it won't get.
  const awaitsNewWorktree =
    props.offersWorkspaceModes &&
    (props.forceNewWorktree || (props.envMode === "worktree" && props.worktreePath === null));
  const showChanges = visible.changes && !awaitsNewWorktree;
  const machine = props.availableEnvironments.find(
    (entry) => entry.environmentId === props.environmentId,
  );
  const branchToolbarProps = {
    showGitControls: folderIsRepo,
    environmentId: props.environmentId,
    threadId: props.threadId,
    projectId: props.projectId,
    worktreePath: props.worktreePath,
    isServerThread: props.isServerThread,
    ...(props.draftId ? { draftId: props.draftId } : {}),
    onEnvModeChange: props.onEnvModeChange,
    startFromOrigin: props.startFromOrigin,
    onStartFromOriginChange: props.onStartFromOriginChange,
    envMode: props.envMode,
    ...(props.activeThreadBranchOverride !== undefined
      ? { activeThreadBranchOverride: props.activeThreadBranchOverride }
      : {}),
    ...(props.onActiveThreadBranchOverrideChange
      ? { onActiveThreadBranchOverrideChange: props.onActiveThreadBranchOverrideChange }
      : {}),
    envLocked: props.envLocked,
    forceNewWorktree: props.forceNewWorktree ?? false,
    onComposerFocusRequest: props.onComposerFocusRequest,
    composerTarget: props.composerDraftTarget,
    ...(props.onCheckoutPullRequestRequest
      ? { onCheckoutPullRequestRequest: props.onCheckoutPullRequestRequest }
      : {}),
  };

  return (
    <ThreadDetailsCard
      threadRef={{ environmentId: props.environmentId, threadId: props.threadId }}
      anchor={props.anchor}
      handle={props.handle}
      contentKey={
        order.join(",") +
        THREAD_DETAILS_ITEMS.filter((item) => visible[item.id])
          .map((item) => item.id)
          .join(",") +
        `:${showChanges}`
      }
      onContextMenu={(event) => {
        // Popups the card opens bubble here through React; they, fields, links, and selected text
        // keep their own menus.
        const target = event.target;
        const selection = window.getSelection();
        if (
          !(target instanceof Element) ||
          !event.currentTarget.contains(target) ||
          target.closest("input, textarea, [contenteditable], a[href]") ||
          (selection &&
            !selection.isCollapsed &&
            (event.currentTarget.contains(selection.anchorNode) ||
              event.currentTarget.contains(selection.focusNode)))
        )
          return;
        event.preventDefault();
        setMenuPosition({ x: event.clientX, y: event.clientY });
      }}
    >
      {(density) => {
        // Section flags follow the rows that will render, so no empty section steals the divider rule.
        const show = {
          environment: visible.environment && machine !== undefined,
          workspace: visible.workspace,
          openIn: visible.openIn && props.showOpenInPicker,
          scripts: visible.scripts && props.activeProjectScripts !== undefined,
          branch: offersGit && folderIsRepo && visible.branch,
          // A plain folder that tracks repositories is not asked to become one itself.
          git:
            props.gitCwd !== null &&
            props.activeProjectName !== undefined &&
            (folderIsRepo || (!tracksFolders && taskFolder === null)) &&
            (visible.gitActions || (showChanges && folderIsRepo)),
          // Also for a project that tracks nothing: a thread can change a submodule.
          repositories: offersGit && density !== "essential" && visible.repositories,
        };
        const sections = {
          environment: (
            <ThreadSessionOverview
              environmentId={props.environmentId}
              threadId={props.threadId}
              projectTitle={props.activeProjectName ?? project?.title}
              showProject={show.environment || visible.workspace}
              contextWindow={visible.context ? props.usage.contextWindow : null}
              draft={props.draftId !== undefined}
              settingsControl={
                <ThreadDetailsControl
                  size="icon-xs"
                  variant="ghost"
                  part="icon"
                  aria-label={t("Session settings")}
                  onClick={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect();
                    setMenuPosition({ x: rect.left, y: rect.bottom });
                  }}
                >
                  <SlidersHorizontalIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
                </ThreadDetailsControl>
              }
              workspaceControls={
                show.environment || show.workspace || show.openIn || show.scripts ? (
                  <div className="flex flex-col">
                    {show.environment && machine ? (
                      <span
                        data-thread-details-block-id="environment"
                        className={cn(
                          "inline-flex items-center",
                          THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
                        )}
                      >
                        <EnvironmentMachineIcon
                          kind={machine.machine}
                          className={THREAD_DETAILS_PANEL_ICON_CLASS}
                        />
                        <span className="min-w-0 truncate" dir="auto">
                          {machine.label}
                        </span>
                      </span>
                    ) : null}
                    {show.workspace ? (
                      <div data-thread-details-block-id="workspace">
                        <BranchToolbar
                          layout="panel"
                          panelSection="workspace"
                          {...branchToolbarProps}
                          showGitControls={props.offersWorkspaceModes}
                        />
                      </div>
                    ) : null}
                    {show.openIn ? (
                      <OpenInPicker
                        openFavoriteEditorShortcutLabel={shortcutLabelForCommand(
                          props.keybindings,
                          "editor.openFavorite",
                        )}
                        environmentId={props.environmentId}
                        availableEditors={props.availableEditors}
                        openInCwd={props.gitCwd}
                        enableShortcut={props.openInShortcutEnabled}
                        displayMode="panel"
                      />
                    ) : null}

                    {show.scripts && props.activeProjectScripts ? (
                      <ProjectScriptsControl
                        environmentId={props.environmentId}
                        displayMode="panel"
                        scripts={props.activeProjectScripts}
                        fileScripts={t3File.scripts}
                        onActionsMenuOpen={t3File.refresh}
                        preferredScriptId={props.preferredScriptId}
                        onRunScript={props.onRunProjectScript}
                        onAddScript={props.onAddProjectScript}
                        onUpdateScript={props.onUpdateProjectScript}
                        onDeleteScript={props.onDeleteProjectScript}
                      />
                    ) : null}
                  </div>
                ) : null
              }
            />
          ),
          branch:
            show.branch || show.git || show.repositories ? (
              <ThreadDetailsSection
                headingId="thread-details-version-control-heading"
                title={t("Version Control")}
                showHeading={false}
                separated={density === "full"}
              >
                <div className="flex flex-col">
                  {show.branch ? (
                    <BranchToolbar layout="panel" panelSection="branch" {...branchToolbarProps} />
                  ) : null}
                  {show.git ? (
                    <GitActionsControl
                      compact={density !== "full"}
                      showActions={visible.gitActions}
                      showChanges={showChanges}
                      gitCwd={props.gitCwd}
                      name={props.activeProjectName ?? ""}
                      activeThreadRef={activeThreadRef}
                      {...(props.draftId ? { draftId: props.draftId } : {})}
                      {...(props.onOpenChanges ? { onOpenChanges: props.onOpenChanges } : {})}
                    />
                  ) : null}
                  {show.repositories ? (
                    <ThreadRepositorySections
                      environmentId={props.environmentId}
                      threadId={props.threadId}
                      projectId={props.projectId}
                      isServerThread={props.isServerThread}
                      threadCwd={props.gitCwd}
                      taskFolder={taskFolder}
                      reachesTracked={
                        props.worktreePath === null ? tracksFolders : taskFolder !== null
                      }
                      onTaskFolderChange={taskFolderQuery.refresh}
                      explainsEmpty={!folderIsRepo}
                      showActions={visible.gitActions}
                    />
                  ) : null}
                </div>
              </ThreadDetailsSection>
            ) : null,
          tasks:
            !props.draftId && visible.tasks ? (
              <ThreadTasksPanel environmentId={props.environmentId} threadId={props.threadId} />
            ) : null,
          subagents:
            !props.draftId && visible.subagents ? (
              <>
                <OmoDagPanel environmentId={props.environmentId} threadId={props.threadId} />
                <ThreadSubagentsPanel
                  environmentId={props.environmentId}
                  threadId={props.threadId}
                />
              </>
            ) : null,
          servers:
            density === "full" && !props.draftId && visible.servers ? (
              <ThreadServersPanel environmentId={props.environmentId} threadId={props.threadId} />
            ) : null,
          automations:
            density === "full" && !props.draftId && visible.automations ? (
              <ThreadAutomationsPanel
                environmentId={props.environmentId}
                threadId={props.threadId}
              />
            ) : null,
          lineage:
            density === "full" && !props.draftId && (visible.lineage || visible.sideChats) ? (
              <ThreadRelationshipsPanel
                environmentId={props.environmentId}
                threadId={props.threadId}
                showLineage={visible.lineage}
                showSideChats={visible.sideChats}
              />
            ) : null,
          agentTasks:
            visible.agentTasks && props.taskList ? (
              <ThreadDetailsTasks plan={props.taskList} compact={density !== "full"} />
            ) : null,
          machineLoad: visible.machineLoad ? (
            <ThreadDetailsMachineLoad environmentId={props.environmentId} />
          ) : null,
          usage: visible.usage ? (
            <>
              <ThreadDetailsUsage
                {...props.usage}
                environmentId={props.environmentId}
                cwd={props.gitCwd}
              />
              {props.computerTiming && <ComputerRunTimingSection timing={props.computerTiming} />}
            </>
          ) : null,
          context: null,
        };
        return (
          <>
            <div className="group/details-items">
              {resolveThreadDetailsOrder(order).map((id) => (
                <Fragment key={id}>{sections[id]}</Fragment>
              ))}
              {!props.draftId ? (
                <OmpThreadDetailsSection
                  key={`${props.environmentId}:${props.threadId}`}
                  environmentId={props.environmentId}
                  threadId={props.threadId}
                />
              ) : null}

              {/* Shown only when no section above has content, so an emptied card can be refilled. */}
              <div className="p-2 group-has-[>section>:last-child>*]/details-items:hidden">
                <ThreadDetailsControl
                  size="xs"
                  variant="ghost"
                  part="row"
                  panel
                  onClick={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect();
                    setMenuPosition({ x: rect.left, y: rect.bottom });
                  }}
                >
                  <SlidersHorizontalIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
                  <span className={cn("ml-0.5", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
                    {t("Choose what to show")}
                  </span>
                </ThreadDetailsControl>
              </div>
            </div>

            <Menu
              open={menuPosition !== null}
              onOpenChange={(open) => !open && setMenuPosition(null)}
            >
              <MenuPopup
                anchor={
                  menuPosition
                    ? {
                        getBoundingClientRect: () =>
                          new DOMRect(menuPosition.x, menuPosition.y, 0, 0),
                      }
                    : undefined
                }
                align="start"
                side="bottom"
              >
                <ThreadDetailsItemsMenuItems />
              </MenuPopup>
            </Menu>
          </>
        );
      }}
    </ThreadDetailsCard>
  );
}
