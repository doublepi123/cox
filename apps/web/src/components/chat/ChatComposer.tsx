import { ProviderWorkflowStarter } from "./ProviderWorkflowStarter";
import { translateCurrent, useTranslation } from "../../i18n";
import { useComposerTypingGuard } from "./useComposerTypingGuard";
import { insertAttachmentReferencesForDraft } from "./composerAttachmentReferences";
import { useAtomValue } from "@effect/atom-react";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { AddSecretDialog, PastedSecretChips } from "./PastedSecretChips";
import { hasPendingKeys, stagePastedKeys, usePendingKeys } from "./pendingKeys";
import type { ComposerAttachmentInsertion } from "../composerAttachmentInsertion";
import { BackgroundThreadContext } from "./backgroundThread";
import { useLocation } from "@tanstack/react-router";
import { isAppModalPage } from "../sidebar/mainAppLocation";
import {
  draftRuntimeModeLimitsInstance,
  draftSupportedRuntimeModes,
  resolveCompatibleRuntimeMode,
  resolveRuntimeModeOptions,
} from "./runtimeModeConfig";
import {
  RuntimeModeLimitsTargetContext,
  runtimeModeLimitsTarget,
  useProviderRuntimeModeLimits,
} from "../../state/runtimeModeLimits";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { importPastedComposerText, readPastedComposerContext } from "../composerInlineTokenPaste";
import {
  questionAttachmentDraftId,
  trackOpenQuestionAttachmentDraft,
  useQuestionAttachmentPreparation,
} from "../../questionAttachments";
import type {
  KeybindingCommand,
  AssistantCitation,
  ComposerContextId,
  ChatAttachment as ContractChatAttachment,
  ChatFileAttachment,
  EnvironmentId,
  ModelSelection,
  OrchestrationV2Run,
  ProjectId,
  PreviewAnnotationPayload,
  ThreadContextRecord,
  EnvironmentContextRecord,
  ProviderInteractionMode,
  ResolvedKeybindingsConfig,
  RuntimeMode,
  RuntimeRequestId,
  ScopedThreadRef,
  ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import {
  EnvironmentRequestInvalidError,
  AuthOrchestrationOperateScope,
  AuthProvidersManageScope,
  ProviderDriverKind,
  ProviderInstanceId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@t3tools/contracts";
import type {
  EnvironmentConnectionPresentation,
  IndirectUploadRoute,
} from "@t3tools/client-runtime/connection";
import {
  executeAtomQuery,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { projectEnvironment } from "../../state/projects";
import * as Schema from "effect/Schema";
import { isPasteAsTextShortcut } from "@t3tools/client-runtime/text-paste";
import { isTriggerAtPromptStart, serializeComposerFileLink } from "@t3tools/shared/composerTrigger";
import { folderDropTarget, resolveDroppedFolderPath } from "./folderDrop";
import { splitTransferredFiles } from "./workspaceFileDrop";
import { createModelSelection, normalizeModelSlug } from "@t3tools/shared/model";
import { USAGE_LIMITS_COMMAND } from "@t3tools/shared/usageLimits";
import {
  lazy,
  memo,
  Suspense,
  use,
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import {
  clampCollapsedComposerCursor,
  type ComposerTrigger,
  type ComposerSubmissionIntent,
  collapseExpandedComposerCursor,
  composerKeyShortcutContexts,
  composerRequiresModifier,
  composerStateAtPromptEnd,
  sendAndNextChordMeanings,
  detectComposerTrigger,
  expandCollapsedComposerCursor,
  formatAssistantCitationForComposer,
  isComposerMenuShown,
  isPathSuggestionCurrent,
  extendReplacementRangeForTrailingSpace,
  parseSideChatCommand,
  replaceTextRange,
} from "../../composer-logic";
import { DEFAULT_COMPOSER_PLACEHOLDER } from "../../composerPlaceholder";
import {
  deriveComposerSendState,
  getAntigravitySendBlockReason,
  resolveComposerInteractionMode,
  threadShellHasStarted,
} from "../ChatView.logic";
import {
  dataTransferHasComposerMention,
  makeComposerMentionDragHandlers,
} from "./composerMentionDrag";
import { serializeComposerImages } from "./composerImagePersistence";
import {
  isInsideCollapsedComposerControls,
  isInsideRestingComposerControlScope,
  markOpenToEffort,
  markOpenToPermissions,
} from "./composerEventScope";
import {
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type DraftId,
  composerFileNeedsReattach,
  composerDraftHasNonPromptContent,
  composerDraftHasUserContent,
  composerTargetKey,
  isFollowUpDraft,
  markFollowUpDraft,
  useComposerDraftStore,
  useComposerThreadDraft,
} from "../../composerDraftStore";
import { ComposerStashBadge } from "./ComposerStashBadge";
import { ComposerStashMenu } from "./ComposerStashMenu";
import { useComposerTriggerState } from "./useComposerTriggerState";
import { formatComposerModelMention } from "@t3tools/client-runtime/composer-model-mentions";
import { useComposerMenuItems } from "./useComposerMenuItems";
import { useComposerMultilinePrompt } from "./useComposerMultilinePrompt";
import {
  type QueuedAttachmentContextBinding,
  reconcileAttachmentContextReferences,
  useRetainedContextPayloads,
} from "./composerContextUndo";
import type { ThreadSyncPhase } from "../../threadSync";
import { ComposerBanner } from "./ComposerBanner";
import { ComposerTaskTarget } from "../knowledge/ComposerTaskTarget";
import { useTeamChat } from "./TeamChat";
import { routesToTeam, teamMention } from "./teamChat.logic";
import { composerMainSurfaceClassName } from "./ComposerSurface";
import { ComposerBannerStack, type ComposerBannerStackItem } from "./ComposerBannerStack";
import {
  attachmentsToReleaseOnUploadCapabilityLoss,
  classifyComposerAttachmentFile,
  composerOtherFilesForPresentation,
  fileAttachmentCapabilityBlockReason,
  fileAttachmentStagingLimit,
  fileFitsUploadLimit,
  isPreviewableComposerVideo,
  clipboardHtmlImageContent,
  imagesToAttachBesidePastedText,
  shouldHandleComposerAttachmentPaste,
} from "./composerAttachmentFiles";
import { readResizeImageAttachments } from "../../hooks/useResizeImageAttachments";
import { prepareImageForAttachment } from "../../lib/imageCompression";
import {
  releaseAttachmentUpload,
  releaseDraftAttachment,
  retryAttachmentUpload,
  startAttachmentUpload,
  useAttachmentUploadStore,
} from "../../lib/attachmentUploadQueue";
import { attachmentUploadBlockReason } from "../../lib/attachmentUploadState";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import { shortcutLabelForCommand } from "../../keybindings";
import {
  type TerminalContextDraft,
  type TerminalContextSelection,
} from "../../lib/terminalContext";
import {
  threadContextRecord,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import {
  shouldUseCompactComposerPrimaryActions,
  shouldUseCompactComposerFooter,
} from "../composerFooterLayout";
import {
  type ComposerCitationCommentRequest,
  type ComposerPromptEditorHandle,
  ComposerPromptEditorTiptap as ComposerPromptEditor,
} from "../ComposerPromptEditorTiptap";
import {
  ComposerContextActionsContext,
  composerContextRecordsFromDraft,
} from "../composerContextPresentation";
import { useOpenPrLink } from "~/lib/openPullRequestLink";
import {
  collectInlineContextIds,
  type ComposerContextReference,
  ensureInlineContextReferences,
  formatInlineContextReference,
  insertInlineContextReference,
  inlineContextReferenceReplacement,
  leadingBoundary,
} from "~/lib/composerContextReferences";
import { endsWithDividerOrClosedCodeBlock } from "~/composer-rich-text-doc";
import {
  attachmentContextRecord,
  copyableAttachmentContextRecord,
  previewAnnotationContextId,
  previewAnnotationContextRecord,
  reviewCommentContextId,
  reviewCommentContextReference,
  reviewCommentContextRecord,
  terminalContextReference,
  terminalContextRecord,
  threadContextReference,
  environmentContextRecord,
  environmentContextReference,
} from "~/lib/composerContextRecords";
import { rememberCopiedComposerAttachments } from "~/lib/copiedComposerAttachments";
import { useThreadContextDrop, threadContextDropTargetProps } from "./threadContextDrag";
import { readThreadShell } from "~/state/entities";
import { encodeComposerContextFragment } from "@t3tools/shared/composerContextClipboard";
import type { ComposerContextRecord, ThreadPullRequestLink } from "@t3tools/contracts";
import { threadContextAttachment } from "~/lib/threadContextAttachment";
import {
  type ComposerCommandItem,
  ComposerCommandMenu,
  composerSuggestionOptionId,
} from "./ComposerCommandMenu";
import {
  ComposerAttachButton,
  ComposerFolderPicker,
  ComposerAttachmentFileList,
  ComposerAttachmentMediaRow,
  ComposerFilePreviewDialog,
  ComposerQueuedAttachmentRow,
  ComposerRestingImagePreviews,
} from "./ComposerAttachmentStrip";
import { ComposerWindowHandoff } from "./ComposerWindowHandoff";
import { Button } from "../ui/button";
import { closeOpenPopups } from "../ui/open-popups";
import { ComposerPrimaryActions, StopGenerationButton } from "./ComposerPrimaryActions";
import { ComposerFooterPrimaryActions } from "./ComposerFooterControls";
import { ComposerPendingUserInputPanel } from "./ComposerPendingUserInputPanel";
import { ComposerPlanFollowUpBanner } from "./ComposerPlanFollowUpBanner";
import {
  resolveComposerMenuActiveItemId,
  shouldKeepComposerMenuHighlight,
} from "./composerMenuHighlight";
import { buildPullRequestReferenceContext } from "../pullRequest/pullRequestDetail.logic";
import { getComposerPromptInjectionState, getComposerReasoningStep } from "./composerProviderState";
import { readPromptUltrathink } from "./TraitsPicker";
import {
  providerSupportsManualCompaction,
  resolveContextWindowModelDisplayName,
  shouldReserveContextWindowMeter,
} from "./ContextWindowMeter.logic";
import {
  buildAttachmentVideoPreview,
  buildExpandedImagePreview,
  type ExpandedImagePreview,
} from "./ExpandedImagePreview";
import { cn, isMacPlatform, randomUUID } from "~/lib/utils";
import {
  getComposerPromptLengthValidationMessage,
  getComposerSubmissionValidationMessage,
  submitComposerDraft,
} from "./composerSubmission";
import { ComposerPromptLengthValidation } from "./ComposerPromptLengthValidation";
import { notifyIfDraftWorkPending, pendingDraftWork } from "./pendingDraftWork";
import { importComposerThreadAttachment } from "./composerThreadImport";
import { observeResize } from "~/lib/observeResize";
const isEnvironmentRequestInvalidError = Schema.is(EnvironmentRequestInvalidError);
import { toastManager } from "../ui/toast";
import { PlayIcon } from "lucide-react";
import { proposedPlanTitle } from "@t3tools/shared/proposedPlanText";
import { hasProviderSetup } from "./ProviderStatusBanner";
import { type AppModelOption, getAppModelOptionsForInstance } from "../../modelSelection";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import { isVideoAttachment, type SessionPhase, type Thread, type ThreadShell } from "../../types";
import {
  type ComposerPromptHistory,
  type ComposerPromptHistoryPosition,
} from "./composerPromptHistory";
import type { PendingUserInputDraftAnswer } from "@t3tools/client-runtime/state/pending-user-input";
import type {
  LatestProposedPlanState,
  PendingApproval,
  PendingUserInput,
} from "../../session-logic";
import {
  composerRunsDraftLocally,
  resolveComposerDispatchMode,
  type ComposerDispatchMode,
  type ForkLatest,
} from "@t3tools/client-runtime/state/composer-dispatch";
import type { AttachmentAddition } from "@t3tools/client-runtime/state/attachments";
import type { ContextWindowSnapshot } from "../../lib/contextWindow";
import {
  providerSkillHasFile,
  providerSkillInstructions,
  resolveProviderSkillsForCwd,
  resolveProviderSlashCommandsForCwd,
} from "@t3tools/client-runtime/providerSkills";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useIsCompactPhoneViewport } from "../../mobile/mobileShellBridge";
import {
  useHasSoftwareKeyboard,
  useSoftwareKeyboardOpen,
} from "../../hooks/useSoftwareKeyboardOpen";
import { useStableCallback } from "../../hooks/useStableCallback";
import type { TimelineScrollKey } from "./pageScrollController";
import { usePanelAnimationSettings } from "../../panelAnimations";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import type { ReviewCommentContext } from "../../reviewCommentContext";
import { useComposerRestingTransition } from "./useComposerRestingTransition";
import {
  ComposerCommandMenuLayer,
  DeferredComposerCommandMenuLayer,
} from "./ComposerCommandMenuLayer";
import { useRestingComposerControlsLayout } from "./useRestingComposerControlsLayout";
import { useProviderWorkspaceSnapshotRefresh } from "./useProviderWorkspaceSnapshotRefresh";
import { useComposerProviderModel } from "./useComposerProviderModel";
import { standaloneComposerImages } from "./useComposerImageGroups";
import { type QueuedMessageStashMove, useComposerStash } from "./useComposerStash";
import { useComposerContextImport } from "./useComposerContextImport";
import { useComposerAttachmentIntake } from "./useComposerAttachmentIntake";
import { isQueuedFileAttachment, isQueuedImageAttachment } from "./queuedMessageEdit";
import {
  cancelHeldComposerSend,
  countPreparingComposerImages,
  useComposerSendHeld,
  usePreparingComposerImages,
} from "./preparingComposerImages";
import { ComposerControlsBar } from "./ComposerControlsBar";
import { focusAfterComposerAttachmentPick } from "./composerAttachmentFocus";
import { composerCommandKeyHandler } from "./composerCommandKey";
import { promptSuggestionToAccept, usePromptSuggestion } from "./usePromptSuggestion";
import { Kbd } from "../ui/kbd";
function consumePasteAsTextShortcut(deadline: { current: number }): boolean {
  const armed = Date.now() <= deadline.current;
  deadline.current = 0;
  return armed;
}
export interface ChatComposerHandle {
  openTeam?: () => void;
  ownerDocument?: () => Document;
  isRightPanelOpen?: () => boolean;
  focusAtEnd: () => void;
  focusAt: (cursor: number) => void;
  addDroppedFiles: (files: File[]) => void;
  /**
   * Stages files only when this composer belongs to `threadRef`: null for another thread, else
   * whether intake staged any of them (it reports its own rejections).
   */
  attachFilesToThread: (
    threadRef: ScopedThreadRef,
    files: File[],
    options?: { readonly focus?: boolean },
  ) => Promise<boolean> | null;
  getAttachmentTargetKey: () => string;
  attachmentLimitFor: (
    threadRef: ScopedThreadRef,
    file: Pick<File, "name" | "type">,
  ) =>
    | { readonly maxBytes: number; readonly indirectRoute: IndirectUploadRoute | null }
    | { readonly error: string }
    | null;
  attachCapture?: (thread: ScopedThreadRef, file: File) => Promise<boolean> | null;
  addDroppedFolders: (folders: File[]) => void;
  hasPendingAttachments: () => boolean;
  insertTextAtEnd: (
    text: string,
    options?: {
      ensureLeadingBoundary?: boolean;
      clipboardData?: DataTransfer;
    },
  ) => boolean;
  pasteTextAtEnd: (
    clipboardData: DataTransfer,
    options?: {
      bypassAutoAttachment?: boolean;
    },
  ) => boolean;
  citeAssistantText: (
    citation: AssistantCitation,
    sourceAnchor?: AssistantCitationSourceAnchor,
  ) => boolean;
  openModelPicker: () => void;
  stepReasoningEffort: (direction: 1 | -1) => void;
  toggleModelPicker: () => void;
  openControl: (command: KeybindingCommand) => void;
  isModelPickerOpen: () => boolean;
  isCaretAtStart: () => boolean;
  compactContext: () => void;
  readSnapshot: () => {
    value: string;
    cursor: number;
    expandedCursor: number;
    contextIds: string[];
  };
  resetCursorState: (options?: {
    cursor?: number;
    prompt?: string;
    detectTrigger?: boolean;
  }) => void;
  addTerminalContext: (selection: TerminalContextSelection) => void;
  getSendContext: () => {
    answeringPendingUserInput: boolean;
    prompt: string;
    images: ComposerImageAttachment[];
    files: ComposerFileAttachment[];
    terminalContexts: TerminalContextDraft[];
    previewAnnotations: PreviewAnnotationPayload[];
    reviewComments: ReviewCommentContext[];
    threadContexts: ThreadContextRecord[];
    environmentContexts: EnvironmentContextRecord[];
    selectedPromptEffort: string | null;
    selectedModelSelection: ModelSelection;
    multipleModelSelections: ReadonlyArray<ModelSelection> | null;
    providerAvailable: boolean;
    selectedProvider: ProviderDriverKind;
    selectedModel: string;
    selectedProviderModels: ReadonlyArray<ServerProvider["models"][number]>;
    interactionMode: ProviderInteractionMode;
    interactionModeEnabled: boolean;
    shownPendingApprovalIds: ReadonlyArray<RuntimeRequestId>;
  };
  validateProviderInput: (providerInput: string) => boolean;
  setMultipleModelSelections: (selections: ReadonlyArray<ModelSelection>) => void;
}
export interface ChatComposerProps {
  composerDraftTarget: ScopedThreadRef | DraftId;
  environmentId: EnvironmentId;
  canOperateThread: boolean;
  attachmentUploadsCapabilityKnown: boolean;
  supportsAttachmentUploads: boolean;
  supportsQuestionAttachments: boolean;
  maxFileAttachmentBytes: number | null;
  indirectUploadRoute: IndirectUploadRoute | null;
  routeKind: "server" | "draft";
  routeThreadRef: ScopedThreadRef;
  draftId: DraftId | null;
  multipleModelSelections: ReadonlyArray<ModelSelection> | null;
  supportsMultipleModels: boolean;
  onMultipleModelSelectionsChange: React.Dispatch<
    React.SetStateAction<ReadonlyArray<ModelSelection> | null>
  >;
  activeThreadId: ThreadId | null;
  activeThread: Thread | undefined;
  activeThreadShell: ThreadShell | null;
  threadRuns?: ReadonlyArray<OrchestrationV2Run> | undefined;
  readPromptHistory: () => ComposerPromptHistory;
  forceExpandedOnMobile: boolean;
  projectSelectionRequired: boolean;
  phase: SessionPhase;
  canInterrupt: boolean;
  isSendBusy: boolean;
  canResume: boolean;
  isRevertingCheckpoint?: boolean;
  sendDisabledReason: string | null;
  isPreparingWorktree: boolean;
  isCompacting: boolean;
  canSteer: boolean;
  bannerItems: readonly ComposerBannerStackItem[];
  resumeCompactionTokens: number | null;
  keepFullHistory: boolean;
  onToggleKeepFullHistory: () => void;
  onUsageLimitsCommand?: (() => void) | undefined;
  sideChatAvailable?: boolean;
  computerTaskAvailable?: boolean;
  sideChatDisabledReason?: string | null;

  onForkLatest?: ForkLatest | undefined;
  onFreshSession?: (() => void) | undefined;
  environmentUnavailable: {
    readonly label: string;
    readonly connection: EnvironmentConnectionPresentation;
  } | null;
  activePendingApproval: PendingApproval | null;
  pendingApprovals: PendingApproval[];
  onHeldRequestIdsChange: (requestIds: ReadonlySet<string>) => void;
  pendingUserInputs: PendingUserInput[];
  activePendingProgress: {
    questionIndex: number;
    isLastQuestion: boolean;
    canAdvance: boolean;
    customAnswer: string;
    activeQuestion: {
      id: string;
      initialAnswer?: string | undefined;
      multiSelect?: boolean | undefined;
      allowCustomAnswer?: boolean | undefined;
    } | null;
  } | null;
  activePendingResolvedAnswers: Record<string, unknown> | null;
  activePendingIsResponding: boolean;
  activePendingDraftAnswers: Record<string, PendingUserInputDraftAnswer>;
  activePendingQuestionIndex: number;
  respondingRequestIds: RuntimeRequestId[];
  showPlanFollowUpPrompt: boolean;
  activeProposedPlan: LatestProposedPlanState | null;
  threadSyncPhase: ThreadSyncPhase | null;
  runtimeMode: RuntimeMode;
  defaultRuntimeMode?: RuntimeMode;
  interactionMode: ProviderInteractionMode;
  lockedProvider: ProviderDriverKind | null;
  providerStatuses: ServerProvider[];
  providerCatalogKnown: boolean;
  activeProjectDefaultModelSelection: ModelSelection | null | undefined;
  activeThreadModelSelection: ModelSelection | null | undefined;
  reportedModelSelection?: ModelSelection | null;
  activeProjectId: ProjectId | null;
  activeContextWindow: ContextWindowSnapshot | null;
  compactThreadUnavailable: boolean;
  compactDisabled: boolean;
  compactDisabledReason: string | null;
  resolvedTheme: "light" | "dark";
  settings: UnifiedSettings;
  keybindings: ResolvedKeybindingsConfig;
  terminalOpen: boolean;
  gitCwd: string | null;
  pullRequestProjectId: ProjectId | null;
  pullRequestRepository: string | null;
  threadPullRequests: ReadonlyArray<ThreadPullRequestLink> | undefined;
  onComposerOverlayHeightChange: (height: number) => void;
  /** The new-thread strip names the permissions, so the controls row hides its chip. */
  permissionsShownInStrip: boolean;
  promptRef: React.RefObject<string>;
  composerImagesRef: React.RefObject<ComposerImageAttachment[]>;
  composerFilesRef: React.RefObject<ComposerFileAttachment[]>;
  composerTerminalContextsRef: React.RefObject<TerminalContextDraft[]>;
  composerRef: React.RefObject<ChatComposerHandle | null>;
  onPageScrollKeyDown: (key: TimelineScrollKey, repeat: boolean) => boolean;
  onPageScrollKeyUp: (key: string) => void;
  onPageScrollRelease: () => void;
  editingQueuedAttachments: ReadonlyArray<{
    readonly attachment: ContractChatAttachment;
    readonly url: string | null;
    readonly contextIds?: ReadonlyArray<ComposerContextId> | undefined;
  }> | null;
  removedEditingQueuedAttachments?: ReadonlyArray<QueuedAttachmentContextBinding> | undefined;
  onRemoveEditingQueuedAttachment: (attachmentId: string) => void;
  onRestoreEditingQueuedAttachment?: ((attachment: ContractChatAttachment) => void) | undefined;
  canMoveEditingQueuedMessageToStash?: boolean | undefined;
  onMoveEditingQueuedMessageToStash?:
    | ((move: QueuedMessageStashMove) => Promise<boolean>)
    | undefined;

  onCompactContext: () => void;
  onSend: (
    e?: {
      preventDefault: () => void;
    },
    dispatchMode?: ComposerDispatchMode,
    submissionIntent?: ComposerSubmissionIntent,
  ) => void;
  onSteerNextQueuedMessage?: (() => boolean) | undefined;
  /** Queued messages, or background work the thread waits on. */
  threadOwesWork?: (() => boolean) | undefined;
  onResume: () => void;
  onInterrupt: () => void;
  onImplementPlanInNewThread: () => void;
  onSelectActivePendingUserInputOption: (questionId: string, optionValue: string) => boolean;
  onAdvanceActivePendingUserInput: () => void;
  onDismissActivePendingUserInput: (requestId: RuntimeRequestId) => void;
  onPreviousActivePendingUserInputQuestion: () => void;
  onChangeActivePendingUserInputCustomAnswer: (
    questionId: string,
    value: string,
    nextCursor: number,
    expandedCursor: number,
    cursorAdjacentToMention: boolean,
  ) => void;
  onProviderModelSelect: (
    instanceId: ProviderInstanceId,
    model: string,
    options?: {
      focusComposer?: boolean;
    },
  ) => void;
  onOpenProviderSetup: (instanceId: ProviderInstanceId) => void;
  getModelDisabledReason: (instanceId: ProviderInstanceId, model: string) => string | null;
  toggleInteractionMode: () => void;
  handleRuntimeModeChange: (mode: RuntimeMode) => void;
  handleInteractionModeChange: (mode: ProviderInteractionMode) => void;
  focusComposer: () => void;
  scheduleComposerFocus: () => void;
  setThreadError: (threadId: ThreadId | null, error: string | null) => void;
  onExpandImage: (preview: ExpandedImagePreview) => void;
  onFileOpen: (attachment: ChatFileAttachment) => void;
}
const LazyComposerAddProviderDialog = lazy(() =>
  import("./ComposerAddProviderDialog").then((module) => ({
    default: module.ComposerAddProviderDialog,
  })),
);

const NO_PROVIDER_SKILLS: ServerProvider["skills"] = [];
const NO_PROVIDER_SLASH_COMMANDS: ServerProvider["slashCommands"] = [];

// Component-local cursor clamp cache: avoids re-tokenizing unchanged prompts on caret moves
// and reuses already-bounded selections emitted by the Tiptap editor on edits.
function createPromptCursorClamper() {
  let cachedPrompt: string | undefined;
  let cachedCollapsedLength = 0;
  let boundedEditorPrompt: string | undefined;
  let boundedEditorCursor = -1;
  return {
    markEditorCursor(prompt: string, cursor: number) {
      boundedEditorPrompt = prompt;
      boundedEditorCursor = cursor;
    },
    clamp(prompt: string, cursor: number): number {
      if (prompt === boundedEditorPrompt && cursor === boundedEditorCursor) {
        return cursor;
      }
      if (prompt !== cachedPrompt) {
        cachedCollapsedLength = clampCollapsedComposerCursor(prompt, Number.POSITIVE_INFINITY);
        cachedPrompt = prompt;
      }
      if (!Number.isFinite(cursor)) return cachedCollapsedLength;
      return Math.max(0, Math.min(cachedCollapsedLength, Math.floor(cursor)));
    },
  };
}

export const ChatComposer = memo(function ChatComposer(props: ChatComposerProps) {
  const { t, language } = useTranslation();
  const teamChat = useTeamChat();
  const zh = language === "zh";
  const {
    composerDraftTarget,
    environmentId,
    canOperateThread,
    attachmentUploadsCapabilityKnown,
    supportsAttachmentUploads,
    supportsQuestionAttachments: serverSupportsQuestionAttachments,
    maxFileAttachmentBytes,
    indirectUploadRoute,
    routeKind,
    routeThreadRef,
    draftId,
    multipleModelSelections,
    supportsMultipleModels,
    onMultipleModelSelectionsChange: setMultipleModelSelections,
    activeThreadId,
    activeThread,
    readPromptHistory,
    projectSelectionRequired,
    phase,
    canInterrupt,
    isSendBusy,
    canResume,
    isRevertingCheckpoint = false,
    sendDisabledReason: externalSendDisabledReason,
    isPreparingWorktree,
    isCompacting,
    canSteer,
    environmentUnavailable,
    activePendingApproval: incomingPendingApproval,
    pendingApprovals,
    onHeldRequestIdsChange,
    pendingUserInputs: incomingPendingUserInputs,
    activePendingProgress: incomingPendingProgress,
    activePendingResolvedAnswers,
    activePendingIsResponding: incomingPendingIsResponding,
    activePendingDraftAnswers,
    activePendingQuestionIndex,
    respondingRequestIds,
    showPlanFollowUpPrompt,
    activeProposedPlan,
    runtimeMode,
    interactionMode: requestedInteractionMode,
    lockedProvider,
    providerStatuses,
    providerCatalogKnown,
    activeProjectDefaultModelSelection,
    activeThreadModelSelection,
    reportedModelSelection,
    activeProjectId,
    activeContextWindow,
    compactThreadUnavailable,
    compactDisabled,
    compactDisabledReason,
    resolvedTheme,
    settings,
    keybindings,
    terminalOpen,
    gitCwd,
    pullRequestProjectId,
    pullRequestRepository,
    threadPullRequests,
    onComposerOverlayHeightChange,
    promptRef,
    composerRef,
    composerImagesRef,
    composerFilesRef,
    composerTerminalContextsRef,
    onPageScrollKeyDown,
    onPageScrollKeyUp,
    onPageScrollRelease,
    onCompactContext,
    onSend,
    onSteerNextQueuedMessage,
    threadOwesWork,
    onResume,
    onInterrupt,
    onImplementPlanInNewThread,
    onSelectActivePendingUserInputOption,
    onAdvanceActivePendingUserInput,
    onDismissActivePendingUserInput,
    onPreviousActivePendingUserInputQuestion,
    onChangeActivePendingUserInputCustomAnswer,
    onProviderModelSelect,
    onOpenProviderSetup,
    getModelDisabledReason,
    toggleInteractionMode,
    handleRuntimeModeChange,
    handleInteractionModeChange,
    focusComposer,
    scheduleComposerFocus,
    setThreadError,
    onExpandImage,
    onFileOpen,
    editingQueuedAttachments,
    removedEditingQueuedAttachments,
    onRemoveEditingQueuedAttachment,
    onRestoreEditingQueuedAttachment,
    canMoveEditingQueuedMessageToStash,
    onMoveEditingQueuedMessageToStash,
  } = props;
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const [addProviderRequest, setAddProviderRequest] = useState<{
    environmentId: EnvironmentId;
  } | null>(null);
  const openAddProvider = useStableCallback(() => setAddProviderRequest({ environmentId }));
  const canAddProvider = canManageProviders;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const composerDraftTargetKey = composerTargetKey(composerDraftTarget);
  const {
    heldRequestIds,
    onDraftChange: onTypingGuardDraftChange,
    onFocus: onTypingGuardFocus,
    onBlur: onTypingGuardBlur,
    onSend: onTypingGuardSend,
  } = useComposerTypingGuard(composerDraftTargetKey, [
    ...pendingApprovals.map((request) => request.requestId),
    ...incomingPendingUserInputs.map((request) => request.requestId),
  ]);
  // A layout effect so the timeline never paints a held approval as answerable.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes held requests to the timeline without lifting per-keystroke typing state
  useLayoutEffect(() => {
    onHeldRequestIdsChange(heldRequestIds);
  }, [heldRequestIds, onHeldRequestIdsChange]);
  const activePendingApproval =
    incomingPendingApproval && !heldRequestIds.has(incomingPendingApproval.requestId)
      ? incomingPendingApproval
      : null;
  const holdingUserInput = incomingPendingUserInputs[0]
    ? heldRequestIds.has(incomingPendingUserInputs[0].requestId)
    : false;
  const pendingUserInputs = holdingUserInput ? [] : incomingPendingUserInputs;
  const activePendingProgress = holdingUserInput ? null : incomingPendingProgress;
  const activePendingIsResponding = !holdingUserInput && incomingPendingIsResponding;
  const ompFormField = activePendingProgress
    ? pendingUserInputs[0]?.questions[activePendingProgress.questionIndex]?.ompFormField
    : undefined;
  const supportsQuestionAttachments =
    serverSupportsQuestionAttachments && (ompFormField === undefined || ompFormField === "text");
  const isLiteralPendingAnswer =
    ompFormField !== undefined ||
    activePendingProgress?.activeQuestion?.initialAnswer !== undefined;
  const isEditingQueuedMessage = editingQueuedAttachments !== null;
  const composerDraft = useComposerThreadDraft(composerDraftTarget);
  const composerDraftTargetKeyRef = useRef("");
  const committedComposerDraftTargetRef = useRef(composerDraftTarget);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the committed draft target key to a ref read by async handlers
  useLayoutEffect(() => {
    composerDraftTargetKeyRef.current = composerDraftTargetKey;
    committedComposerDraftTargetRef.current = composerDraftTarget;
    return () => {
      composerDraftTargetKeyRef.current = "";
    };
  }, [composerDraftTarget, composerDraftTargetKey]);
  const questionAttachmentTarget =
    pendingUserInputs[0] && activePendingProgress?.activeQuestion
      ? questionAttachmentDraftId(
          environmentId,
          activeThreadId!,
          pendingUserInputs[0].requestId,
          activePendingProgress.activeQuestion.id,
        )
      : null;
  const queuedEditOwnsComposer =
    questionAttachmentTarget === null && pendingUserInputs.length === 0;
  const activeEditingQueuedAttachments = queuedEditOwnsComposer ? editingQueuedAttachments : null;
  const activeRemovedEditingQueuedAttachments = queuedEditOwnsComposer
    ? removedEditingQueuedAttachments
    : undefined;
  const attachmentDraftTarget = questionAttachmentTarget ?? composerDraftTarget;
  const attachmentDraft = useComposerThreadDraft(attachmentDraftTarget);
  const questionTakesSnapShots =
    supportsQuestionAttachments &&
    activePendingProgress?.activeQuestion?.allowCustomAnswer !== false &&
    !activePendingIsResponding;
  const questionRequest = pendingUserInputs[0];
  // Publish eligibility before async captures can observe a question the UI has already closed.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the open question's attachment draft in the module tracker before async captures read it
  useLayoutEffect(() => {
    if (!questionAttachmentTarget || !questionRequest || !questionTakesSnapShots) return;
    return trackOpenQuestionAttachmentDraft(routeThreadRef, {
      draftId: questionAttachmentTarget,
      requestKeys: questionRequest.questions.map((question) =>
        questionAttachmentDraftId(
          environmentId,
          activeThreadId!,
          questionRequest.requestId,
          question.id,
        ),
      ),
    });
  }, [
    activeThreadId,
    environmentId,
    questionAttachmentTarget,
    questionRequest,
    questionTakesSnapShots,
    routeThreadRef,
  ]);
  const attachmentTargetKey = composerTargetKey(attachmentDraftTarget);
  const supportsSecrets = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.pastedSecretRefs === true,
  );
  const permitted = useAtomValue(serverEnvironment.storePastedSecret.permissionAtom(environmentId));
  const saveSecret = useAtomCommand(serverEnvironment.storePastedSecret, {
    label: "secure composer secret",
    reportFailure: false,
    reportDefect: false,
  });
  const canSecure = supportsSecrets && permitted && canOperateThread && activeProjectId !== null;
  const secretAvailable = canSecure && !activePendingProgress;
  const pendingKeys = usePendingKeys(attachmentTargetKey);
  const [secretTarget, setSecretTarget] = useState<string | null>(null);
  if (secretTarget !== null && secretTarget !== attachmentTargetKey) setSecretTarget(null);
  // Reject async imports after a draft switch.
  const attachmentTargetKeyRef = useRef(attachmentTargetKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the committed attachment target key to a ref so async imports reject after a draft switch
  useLayoutEffect(() => {
    attachmentTargetKeyRef.current = attachmentTargetKey;
  });
  const questionPreparations = useQuestionAttachmentPreparation((state) => state.counts);
  const prompt = composerDraft.prompt;
  const composerImages = attachmentDraft.images;
  const composerFiles = attachmentDraft.files;
  const inlineFileIdSet = (() => {
    if (questionAttachmentTarget || composerFiles.length === 0) return new Set<string>();
    const contextIds = new Set(collectInlineContextIds(prompt));
    return new Set(
      composerFiles
        .filter((file) => contextIds.has(toKindScopedComposerContextId("file", file.id)))
        .map((file) => file.id),
    );
  })();
  const composerVideos = composerFiles.filter((file) =>
    isPreviewableComposerVideo(file, environmentId),
  );
  const composerOtherFiles = composerOtherFilesForPresentation(
    composerFiles,
    environmentId,
    inlineFileIdSet,
  );
  const composerTerminalContexts = composerDraft.terminalContexts;
  const composerPreviewAnnotations = composerDraft.previewAnnotations;
  const composerReviewComments = composerDraft.reviewComments;
  const composerThreadContexts = attachmentDraft.threadContexts;
  const composerEnvironmentContexts = composerDraft.environmentContexts;
  const standaloneImages = standaloneComposerImages(composerImages, composerPreviewAnnotations);
  const preparingComposerImages = usePreparingComposerImages(attachmentTargetKey);
  const composerSendHeld = useComposerSendHeld(attachmentTargetKey);
  const nonPersistedComposerImageIds = attachmentDraft.nonPersistedImageIds;
  const uploadsByImageId = useAttachmentUploadStore((state) => state.uploadsByImageId);
  const openPrLink = useOpenPrLink(routeThreadRef);
  const [previewFileId, setPreviewFileId] = useState<string | null>(null);
  const previewFile = composerFiles.find((file) => file.id === previewFileId);
  const expandComposerImage = (imageId: string) => {
    const preview =
      buildExpandedImagePreview(composerImages, imageId, saveComposerImageEditStable) ??
      buildExpandedImagePreview(
        (activeEditingQueuedAttachments ?? []).flatMap(({ attachment, url }) =>
          isQueuedImageAttachment(attachment) && url ? [{ ...attachment, previewUrl: url }] : [],
        ),
        imageId,
      );
    if (preview) onExpandImage(preview);
  };
  const composerContextActionsBase = {
    environmentId,
    cwd: gitCwd ?? undefined,
    openFile: (fileId: string) => {
      if (composerFiles.some((file) => file.id === fileId)) {
        setPreviewFileId(fileId);
        return;
      }
      const queuedFile = activeEditingQueuedAttachments?.find(
        ({ attachment }) => isQueuedFileAttachment(attachment) && attachment.id === fileId,
      )?.attachment;
      if (queuedFile && isQueuedFileAttachment(queuedFile)) onFileOpen(queuedFile);
    },
    // Without it a failed file's name keeps opening its preview, as it did before the retry.
    ...(canOperateThread
      ? {
          retryFileUpload: (fileId: string) => {
            const file = composerFiles.find((candidate) => candidate.id === fileId);
            if (!file) return;
            retryAttachmentUpload({
              environmentId,
              image: file,
              draftTarget: attachmentDraftTarget,
            });
          },
        }
      : {}),
    openMention: (path: string) => useRightPanelStore.getState().openFile(routeThreadRef, path),
    expandVideo: (fileId: string) => {
      const file = composerFiles.find((candidate) => candidate.id === fileId);
      if (file && isVideoAttachment(file)) {
        const localPreview = buildExpandedImagePreview([file], file.id);
        if (localPreview) {
          onExpandImage(localPreview);
          return;
        }
        if (file.uploadedAttachmentId === undefined || file.uploadEnvironmentId !== environmentId) {
          return;
        }
        const persistedPreview = buildAttachmentVideoPreview(environmentId, {
          type: "file",
          id: file.uploadedAttachmentId,
          name: file.name,
          mimeType: file.mimeType,
          sizeBytes: file.sizeBytes,
        });
        if (persistedPreview) onExpandImage(persistedPreview);
        return;
      }
      const queuedFile = activeEditingQueuedAttachments?.find(
        ({ attachment }) => isQueuedFileAttachment(attachment) && attachment.id === fileId,
      )?.attachment;
      if (!queuedFile || !isQueuedFileAttachment(queuedFile) || !isVideoAttachment(queuedFile)) {
        return;
      }
      const persistedPreview = buildAttachmentVideoPreview(environmentId, queuedFile);
      if (persistedPreview) onExpandImage(persistedPreview);
    },
    openPullRequest: (event: React.MouseEvent<HTMLElement>, url: string) => {
      openPrLink(event, url);
    },
  };
  const composerContextRecords = composerContextRecordsFromDraft({
    terminalContexts: composerTerminalContexts,
    reviewComments: composerReviewComments,
    previewAnnotations: composerPreviewAnnotations,
    threadContexts: composerThreadContexts,
    environmentContexts: composerEnvironmentContexts,
    images: composerImages,
    files: composerFiles,
    existingAttachments: activeEditingQueuedAttachments ?? undefined,
    environmentId,
    uploadsByImageId,
  });
  const needsReattachFileCount = composerFiles.filter(composerFileNeedsReattach).length;
  const fileStagingLimit = fileAttachmentStagingLimit({
    attachmentUploadsCapabilityKnown,
    supportsAttachmentUploads,
    maxFileAttachmentBytes,
    indirectRoute: indirectUploadRoute,
  });
  const fileCapabilityBlockReason = fileAttachmentCapabilityBlockReason({
    environmentId,
    files: composerFiles,
    attachmentUploadsCapabilityKnown,
    supportsAttachmentUploads,
    maxFileAttachmentBytes,
    indirectRoute: indirectUploadRoute,
  });
  const attachmentBlockReason =
    (questionAttachmentTarget &&
    !supportsQuestionAttachments &&
    (composerImages.length > 0 || composerFiles.length > 0)
      ? ompFormField !== undefined && ompFormField !== "text"
        ? t("Remove attachments to submit this OMP field.")
        : t("Update this server to send files with question answers")
      : null) ??
    fileCapabilityBlockReason ??
    (supportsAttachmentUploads
      ? needsReattachFileCount > 0
        ? needsReattachFileCount === 1
          ? t("Attach the interrupted file again or remove it")
          : t("Attach the interrupted files again or remove them")
        : // A plain send waits for its uploads. Answers and approval redirects need them first.
          questionAttachmentTarget ||
            pendingApprovals.some((approval) => !heldRequestIds.has(approval.requestId))
          ? attachmentUploadBlockReason({
              imageIds: [...composerImages, ...composerFiles].map((attachment) => attachment.id),
              uploadsByImageId,
              environmentId,
            })
          : null
      : null);
  const setComposerDraftPrompt = useComposerDraftStore((store) => store.setPrompt);
  const setNativeWorkflow = useComposerDraftStore((store) => store.setNativeWorkflow);
  const addComposerDraftImages = useComposerDraftStore((store) => store.addImages);
  const removeComposerDraftImage = useComposerDraftStore((store) => store.removeImage);
  const replaceComposerDraftImageFile = useComposerDraftStore((store) => store.replaceImageFile);
  const addComposerDraftFiles = useComposerDraftStore((store) => store.addFiles);
  const removeComposerDraftFile = useComposerDraftStore((store) => store.removeFile);
  const insertComposerDraftTerminalContext = useComposerDraftStore(
    (store) => store.insertTerminalContext,
  );
  const setComposerDraftTerminalContexts = useComposerDraftStore(
    (store) => store.setTerminalContexts,
  );
  const removeComposerDraftPreviewAnnotation = useComposerDraftStore(
    (store) => store.removePreviewAnnotation,
  );
  const removeComposerDraftReviewComment = useComposerDraftStore(
    (store) => store.removeReviewComment,
  );
  const clearComposerDraftPersistedAttachments = useComposerDraftStore(
    (store) => store.clearPersistedAttachments,
  );
  const syncComposerDraftPersistedAttachments = useComposerDraftStore(
    (store) => store.syncPersistedAttachments,
  );
  const getComposerDraft = useComposerDraftStore((store) => store.getComposerDraft);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts or releases server attachment uploads as upload capability, limits and draft attachments change
  useEffect(() => {
    if (!attachmentUploadsCapabilityKnown) {
      return;
    }
    if (!supportsAttachmentUploads) {
      // Reconnect or version skew can hide upload support; retain hydrated uploads.
      for (const attachment of attachmentsToReleaseOnUploadCapabilityLoss([
        ...composerImages,
        ...composerFiles,
      ])) {
        releaseAttachmentUpload(attachment.id);
      }
      return;
    }
    if (!canOperateThread) return;
    const fitsLimit = (file: ComposerFileAttachment) =>
      fileFitsUploadLimit(file, maxFileAttachmentBytes, environmentId);
    const invalidFiles = composerFiles.filter((file) => !fitsLimit(file));
    for (const attachment of attachmentsToReleaseOnUploadCapabilityLoss(invalidFiles)) {
      releaseAttachmentUpload(attachment.id);
    }
    const uploadableFiles = composerFiles.filter(fitsLimit);
    const uploadableAttachments = [...composerImages, ...uploadableFiles];
    for (const attachment of uploadableAttachments) {
      if (attachment.type === "file" && composerFileNeedsReattach(attachment)) {
        continue;
      }
      startAttachmentUpload({
        environmentId,
        image: attachment,
        draftTarget: attachmentDraftTarget,
      });
    }
  }, [
    attachmentUploadsCapabilityKnown,
    attachmentDraftTarget,
    canOperateThread,
    composerFiles,
    composerImages,
    environmentId,
    maxFileAttachmentBytes,
    supportsAttachmentUploads,
  ]);
  const {
    providerInstanceEntries,
    selectedProviderEntry,
    lockedContinuationGroupKey,
    unavailableProviderInstanceId,
    selectedInstanceId,
    selectedProvider,
    selectedProviderModels,
    composerModelOptions,
    selectedModel,
    composerProviderState,
  } = useComposerProviderModel({
    providerStatuses,
    settings,
    activeProjectId,
    threadRef: composerDraftTarget,
    threadModelSelection: activeThreadModelSelection,
    threadStarted: threadShellHasStarted(props.activeThreadShell),
    projectModelSelection: activeProjectDefaultModelSelection,
    promptInjectionState: getComposerPromptInjectionState(prompt),
    cwd: gitCwd,
    candidateInstanceIds: [
      composerDraft.activeProvider ?? null,
      activeThread?.runtime?.providerInstanceId,
      activeThreadModelSelection?.instanceId,
      activeProjectDefaultModelSelection?.instanceId,
    ],
    lockedProvider,
    lockedInstanceId:
      activeThread?.runtime?.providerInstanceId ?? activeThreadModelSelection?.instanceId,
  });
  const noProviderAvailable =
    selectedProviderEntry === undefined && multipleModelSelections === null;
  const providerCatalogPending = noProviderAvailable && !providerCatalogKnown;
  const showProviderUnavailable = noProviderAvailable && !providerCatalogPending;
  const providerSetupInstanceId = noProviderAvailable
    ? (unavailableProviderInstanceId ??
      (lockedProvider === null
        ? providerInstanceEntries.find((entry) => hasProviderSetup(entry.snapshot))?.instanceId
        : undefined))
    : undefined;
  const resolvedCompactDisabledReason =
    compactDisabledReason ??
    (noProviderAvailable ? t("Compacting is unavailable right now") : null);
  const { modes: compatibleRuntimeModes, mode: compatibleRuntimeMode } =
    resolveCompatibleRuntimeMode(
      runtimeMode,
      draftSupportedRuntimeModes(
        selectedProviderEntry?.snapshot.supportedRuntimeModes,
        multipleModelSelections,
        providerStatuses,
      ),
    );
  const runtimeModeLimitsFor = runtimeModeLimitsTarget(
    environmentId,
    draftRuntimeModeLimitsInstance(selectedInstanceId, multipleModelSelections),
    gitCwd,
  );
  const compatibleRuntimeModeOptions = resolveRuntimeModeOptions(
    compatibleRuntimeModes,
    useProviderRuntimeModeLimits(runtimeModeLimitsFor),
  );
  const providerSendBlockReason = getAntigravitySendBlockReason(
    selectedProviderEntry?.snapshot,
    selectedModel,
  );
  const sendDisabledReason =
    (pendingKeys.length ? t("Secure or remove pending secrets before sending.") : null) ??
    externalSendDisabledReason ??
    (multipleModelSelections?.length === 0 ? t("Select at least one model.") : null) ??
    (activePendingProgress
      ? attachmentBlockReason
      : (attachmentBlockReason ??
        (multipleModelSelections === null ? providerSendBlockReason : null)));
  const isSendDisabled = sendDisabledReason !== null;
  const unavailableReason = projectSelectionRequired
    ? t("Choose a project above to start a thread")
    : providerCatalogPending
      ? t("Checking provider status")
      : noProviderAvailable
        ? t("No provider available")
        : null;
  const providerHint = providerSetupInstanceId
    ? t("Open provider settings")
    : canAddProvider
      ? t("Add provider")
      : t("No provider available");
  const selectedProviderStatus = selectedProviderEntry?.snapshot ?? null;
  const compactCommandAvailable = providerSupportsManualCompaction(selectedProviderEntry);
  const selectedProviderSkills = selectedProviderStatus
    ? resolveProviderSkillsForCwd(selectedProviderStatus, gitCwd)
    : NO_PROVIDER_SKILLS;
  const selectedProviderSlashCommands = selectedProviderStatus
    ? resolveProviderSlashCommandsForCwd(selectedProviderStatus, gitCwd)
    : NO_PROVIDER_SLASH_COMMANDS;
  const refreshWorkspaceSnapshotOnTyping = useProviderWorkspaceSnapshotRefresh({
    environmentId,
    gitCwd,
    instanceId: selectedProviderEntry?.instanceId,
  });
  const selectedPromptEffort = composerProviderState.promptEffort;
  const selectedModelOptionsForDispatch = composerProviderState.modelOptionsForDispatch;
  const { enabled: planModeUiEnabled, interactionMode } = resolveComposerInteractionMode({
    planModeEnabled: settings.planModeEnabled,
    provider: selectedProviderStatus,
    interactionMode: requestedInteractionMode,
  });
  const selectedModelSelection: ModelSelection = createModelSelection(
    selectedInstanceId,
    selectedModel,
    selectedModelOptionsForDispatch,
  );
  const selectedModelForPicker = selectedModel;
  const modelOptionsByInstance = new Map<ProviderInstanceId, ReadonlyArray<AppModelOption>>();
  for (const entry of providerInstanceEntries) {
    modelOptionsByInstance.set(
      entry.instanceId,
      getAppModelOptionsForInstance(
        settings,
        entry,
        entry.instanceId === selectedInstanceId ? selectedModelForPicker : null,
        // The composer only resolves to a hidden model when a started thread keeps its own.
        { keepHiddenSelection: threadShellHasStarted(props.activeThreadShell) },
      ),
    );
  }
  const selectedModelForPickerWithCustomFallback = (() => {
    const currentOptions = modelOptionsByInstance.get(selectedInstanceId) ?? [];
    return currentOptions.some((option) => option.slug === selectedModelForPicker)
      ? selectedModelForPicker
      : (normalizeModelSlug(selectedModelForPicker, selectedProvider) ?? selectedModelForPicker);
  })();
  const activeThreadModelDisplayName = resolveContextWindowModelDisplayName(
    activeThreadModelSelection,
    modelOptionsByInstance,
  );
  const reserveContextWindowMeter = shouldReserveContextWindowMeter({
    meterEnabled: settings.contextWindowMeterEnabled,
    detailLoading: props.threadSyncPhase === "loading",
    threadStarted: threadShellHasStarted(props.activeThreadShell),
    providerReportsContextWindow: selectedProviderStatus
      ? selectedProviderStatus.reportsContextWindow === true
      : null,
  });
  const [composerCursor, setComposerCursor] = useState(() => {
    const value = isLiteralPendingAnswer ? (activePendingProgress?.customAnswer ?? prompt) : prompt;
    return collapseExpandedComposerCursor(value, value.length, isLiteralPendingAnswer);
  });
  const [promptCursorClamper] = useState(createPromptCursorClamper);
  const {
    trigger: rawComposerTrigger,
    setTrigger: setComposerTrigger,
    editTrigger: editComposerTrigger,
    followCaret: followComposerCaret,
    resolveTrigger: resolveComposerTrigger,
    settleTrigger: settleComposerTrigger,
    dismissTrigger: dismissComposerTrigger,
    resetTrigger: resetComposerTrigger,
  } = useComposerTriggerState(() =>
    isLiteralPendingAnswer ? null : detectComposerTrigger(prompt, prompt.length),
  );
  const canDispatchTeam =
    teamChat && !activePendingProgress && !activePendingApproval && !isEditingQueuedMessage;
  const mention = canDispatchTeam ? teamMention(prompt) : null;
  const composerTrigger =
    mention &&
    rawComposerTrigger?.kind === "path" &&
    !/^(team|member|团队|成员)$/iu.test(rawComposerTrigger.query) &&
    isTriggerAtPromptStart(prompt, rawComposerTrigger)
      ? null
      : rawComposerTrigger;
  const [composerHighlightedItemId, setComposerHighlightedItemId] = useState<string | null>(null);
  const composerSuggestionId = useId();
  const composerSuggestionListId = `${composerSuggestionId}-${encodeURIComponent(draftId ?? activeThreadId ?? "new")}-suggestions`;
  const promptHistoryPositionRef = useRef<{
    targetKey: string;
    position: ComposerPromptHistoryPosition;
  } | null>(null);
  const pendingPromptHistoryRef = useRef<{ targetKey: string } | null>(null);
  const [composerHighlightedSearchKey, setComposerHighlightedSearchKey] = useState<string | null>(
    null,
  );
  const [isDragOverComposer, setIsDragOverComposer] = useState(false);
  const [isComposerPrimaryActionsCompact, setIsComposerPrimaryActionsCompact] = useState(false);
  const [isComposerModelPickerOpen, setIsComposerModelPickerOpen] = useState(false);
  const isMobileViewport = useMediaQuery("max-sm");
  const compactPhone = useIsCompactPhoneViewport();
  const isSoftwareKeyboardOpen = useSoftwareKeyboardOpen();
  const hasSoftwareKeyboard = useHasSoftwareKeyboard();
  const [, setIsComposerFocused] = useState(false);
  const [composerSubmissionError, setComposerSubmissionError] = useState<string | null>(null);
  const [providerInputSubmissionError, setProviderInputSubmissionError] = useState<string | null>(
    null,
  );
  const [composerMenuAnchor, setComposerMenuAnchor] = useState<HTMLDivElement | null>(null);
  const [, observeWrappedPrompt] = useComposerMultilinePrompt();
  // Stay on the full composer after the keyboard closes. The collapsed strip
  // drops the attach button, shortens the placeholder, and folds the model
  // controls into one chip, so dismissing the keyboard looks like the box shrank.
  const isComposerCollapsedMobile = false;
  const composerEditorRef = useRef<ComposerPromptEditorHandle>(null);
  const pasteAsTextShortcutUntilRef = useRef(0);
  const composerFormRef = useRef<HTMLFormElement>(null);
  const composerSurfaceRef = useRef<HTMLDivElement>(null);
  const providerInputRejectedRef = useRef(false);
  const composerSelectLockRef = useRef(false);
  const composerMenuItemsRef = useRef<ComposerCommandItem[]>([]);
  const activeComposerMenuItemRef = useRef<ComposerCommandItem | null>(null);
  const composerBlurFrameRef = useRef<number | null>(null);
  const mobileComposerExpandFrameRef = useRef<number | null>(null);
  const mobileComposerExpandReleaseFrameRef = useRef<number | null>(null);
  const mobileComposerExpandInFlightRef = useRef(false);
  const pendingThreadImportsRef = useRef<Map<string, number>>(new Map());
  const isRevertingCheckpointRef = useRef(isRevertingCheckpoint);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the committed checkpoint revert flag to a ref read by async handlers
  useLayoutEffect(() => {
    isRevertingCheckpointRef.current = isRevertingCheckpoint;
  });
  const backgroundThread = use(BackgroundThreadContext);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to keydown, window blur to arm plain-text paste
  useEffect(() => {
    // A background composer listens on its own form, so it never hears the main composer's keys.
    const target: EventTarget | null = backgroundThread ? composerFormRef.current : window;
    if (target === null) return;
    const armPasteAsTextShortcut = () => {
      pasteAsTextShortcutUntilRef.current = Date.now() + 1000;
    };
    const onKeyDown = (event: Event) => {
      if (
        event instanceof KeyboardEvent &&
        event.target instanceof Node &&
        composerFormRef.current?.contains(event.target) &&
        isPasteAsTextShortcut(event, isMacPlatform(navigator.platform))
      ) {
        armPasteAsTextShortcut();
      }
    };
    const onBlur = () => {
      pasteAsTextShortcutUntilRef.current = 0;
    };
    target.addEventListener("keydown", onKeyDown, true);
    // An arm lasts a second, so a background composer can skip the window blur reset.
    if (!backgroundThread) window.addEventListener("blur", onBlur);
    return () => {
      target.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [backgroundThread]);
  const composerSendState = deriveComposerSendState({
    prompt,
    imageCount: composerImages.length + composerFiles.length,
    existingAttachmentCount: editingQueuedAttachments?.length ?? 0,
    terminalContexts: composerTerminalContexts,
    elementContextCount: composerPreviewAnnotations.length + composerReviewComments.length,
  });
  const draftRunsLocally =
    !isEditingQueuedMessage &&
    (((props.sideChatAvailable === true || (props.sideChatDisabledReason ?? null) !== null) &&
      parseSideChatCommand(prompt) !== null) ||
      composerRunsDraftLocally({
        text: prompt,
        commandText: composerSendState.trimmedPrompt,
        holdsOnlyText:
          composerImages.length + composerFiles.length + preparingComposerImages.length === 0 &&
          composerSendState.sendableTerminalContexts.length === 0 &&
          composerPreviewAnnotations.length === 0 &&
          composerReviewComments.length === 0 &&
          composerThreadContexts.length === 0 &&
          composerEnvironmentContexts.length === 0,
        usageLimits:
          props.onUsageLimitsCommand !== undefined &&
          !composerDraftHasNonPromptContent(composerDraft),
        codexFeedback: selectedProvider === "codex" && multipleModelSelections === null,
        fork:
          !isEditingQueuedMessage &&
          pendingApprovals.length === 0 &&
          incomingPendingUserInputs.length === 0 &&
          !composerDraftHasNonPromptContent(composerDraft),
        freshSession: props.onFreshSession !== undefined,
      }));
  const composerTriggerKind = composerTrigger?.kind ?? null;
  const slashCommandAtPromptStart =
    composerTrigger?.kind === "slash-command" &&
    isTriggerAtPromptStart(
      activePendingProgress ? activePendingProgress.customAnswer : prompt,
      composerTrigger,
    );
  const compactSlashCommandAvailable =
    composerTrigger?.kind === "slash-command" &&
    !compactThreadUnavailable &&
    prompt.slice(composerTrigger.rangeEnd).trim() === "" &&
    composerImages.length + composerFiles.length === 0 &&
    composerDraft.persistedAttachments.length === 0 &&
    composerTerminalContexts.length === 0 &&
    composerPreviewAnnotations.length === 0 &&
    composerReviewComments.length === 0;

  const {
    items: composerMenuItems,
    settledTrigger: settledComposerTrigger,
    isLoading: isComposerMenuLoading,
    emptyState: composerMenuEmptyState,
  } = useComposerMenuItems({
    composerTrigger,
    dispatchProjectId:
      canDispatchTeam && !prompt.trimStart().startsWith("/") ? activeProjectId : null,
    environmentId,

    gitCwd,
    activeThreadId,
    pullRequestProjectId,
    pullRequestRepository,
    threadPullRequests,
    planModeUiEnabled,
    sideChatAvailable: props.sideChatAvailable === true,
    computerTaskAvailable: props.computerTaskAvailable === true,
    sideChatDisabledReason: props.sideChatDisabledReason ?? null,
    forkAvailable: props.onForkLatest !== undefined,
    freshSessionAvailable: props.onFreshSession !== undefined,
    secretAvailable,
    compactSlashCommandAvailable,
    slashCommandAtPromptStart,
    selectedProvider,
    selectedProviderSkills:
      composerTrigger &&
      (activePendingProgress?.customAnswer ?? prompt)[composerTrigger.rangeStart] === ":"
        ? selectedProviderSkills.filter(providerSkillHasFile)
        : selectedProviderSkills,
    selectedProviderSlashCommands,
    showSkillsInSlashMenu: settings.showSkillsInSlashMenu,
    questionAttachmentTarget,
    modelMentions: {
      instanceEntries: providerInstanceEntries,
      modelOptionsByInstance,
    },
  });
  useLayoutEffect(() => {
    if (settledComposerTrigger !== composerTrigger) {
      settleComposerTrigger(composerTrigger, settledComposerTrigger);
    }
  });
  const composerMenuOpen = isComposerMenuShown(composerTrigger, composerMenuItems.length);
  const composerMenuSearchKey = composerTrigger
    ? `${composerSuggestionListId}:${composerTrigger.kind}:${composerTrigger.query.trim().toLowerCase()}`
    : null;
  const activeComposerMenuItemId = resolveComposerMenuActiveItemId({
    items: composerMenuItems,
    highlightedItemId: composerHighlightedItemId,
    currentSearchKey: composerMenuSearchKey,
    highlightedSearchKey: composerHighlightedSearchKey,
  });
  const activeComposerMenuItem =
    composerMenuItems.find((item) => item.id === activeComposerMenuItemId) ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes committed composer menu state to refs read by editor key handlers
  useLayoutEffect(() => {
    composerMenuItemsRef.current = composerMenuItems;
    activeComposerMenuItemRef.current = activeComposerMenuItem;
  });
  const isComposerApprovalState = activePendingApproval !== null;
  // A send declines the approvals shown here to redirect the agent, so it steers the waiting
  // turn instead of queueing behind it. Approvals the typing guard holds stay unseen and pending.
  const followUpBehavior = pendingApprovals.some(
    (approval) => !heldRequestIds.has(approval.requestId),
  )
    ? "steer"
    : settings.followUpBehavior;
  const composerSuggestionsVisible = composerMenuOpen;
  const composerSuggestionListVisible = composerSuggestionsVisible && composerMenuItems.length > 0;
  const activePendingUserInput = pendingUserInputs[0] ?? null;
  const isChoiceOnlyPendingQuestion =
    activePendingProgress?.activeQuestion?.allowCustomAnswer === false;
  const showComposerTopDrawer =
    pendingUserInputs.length > 0 ||
    (!isComposerCollapsedMobile && showPlanFollowUpPrompt && activeProposedPlan !== null);
  const showCollapsedMobilePromptRow = isComposerCollapsedMobile;
  const showComposerAttachAction =
    fileStagingLimit !== null &&
    (!activePendingProgress ||
      (supportsQuestionAttachments &&
        activePendingProgress.activeQuestion?.allowCustomAnswer !== false));
  const composerFooterHasWideActions = showPlanFollowUpPrompt || activePendingProgress !== null;
  const editPromptFromTraits = (edit: (prompt: string) => string) => {
    const currentPrompt = getComposerDraft(composerDraftTarget)?.prompt ?? "";
    const nextPrompt = edit(currentPrompt);
    if (nextPrompt === currentPrompt) return;
    if (nextPrompt === promptRef.current) {
      scheduleComposerFocus();
      return;
    }
    promptRef.current = nextPrompt;
    setComposerDraftPrompt(composerDraftTarget, nextPrompt);
    const nextCursor = collapseExpandedComposerCursor(nextPrompt, nextPrompt.length);
    setComposerCursor(nextCursor);
    setComposerTrigger(detectComposerTrigger(nextPrompt, nextPrompt.length));
    scheduleComposerFocus();
  };
  const editPromptFromTraitsStable = useStableCallback(editPromptFromTraits);
  const promptUltrathink = readPromptUltrathink(prompt);
  const [inlineRestingControlsHost, setInlineRestingControlsHost] = useState<HTMLDivElement | null>(
    null,
  );
  const {
    controlsRef: restingComposerControlsRef,
    attachControls: attachRestingComposerControls,
    hiddenBlockCount: restingControlsHiddenBlockCount,
    iconOnlyBlockCount: restingControlsIconOnlyBlockCount,
    controlsVisible: restingControlsVisible,
  } = useRestingComposerControlsLayout(inlineRestingControlsHost);
  const {
    attachControls: attachExpandedComposerControls,
    hiddenBlockCount: expandedControlsHiddenBlockCount,
    iconOnlyBlockCount: expandedControlsIconOnlyBlockCount,
  } = useRestingComposerControlsLayout(null, true);
  const pendingPrimaryAction = activePendingProgress
    ? {
        questionIndex: activePendingProgress.questionIndex,
        isLastQuestion: activePendingProgress.isLastQuestion,
        canAdvance:
          activePendingProgress.canAdvance &&
          !attachmentBlockReason &&
          !(questionPreparations[attachmentTargetKey] ?? 0),
        isResponding: activePendingIsResponding,
        isComplete: Boolean(activePendingResolvedAnswers),
      }
    : null;
  const showResumeAction =
    canResume && !composerDraftHasUserContent(composerDraft) && !isEditingQueuedMessage;
  const collapsedComposerPrimaryActionDisabled =
    composerSendHeld ||
    phase === "running" ||
    isSendBusy ||
    isSendDisabled ||
    noProviderAvailable ||
    projectSelectionRequired ||
    environmentUnavailable !== null ||
    (!composerSendState.hasSendableContent &&
      preparingComposerImages.length === 0 &&
      !showResumeAction);
  const collapsedComposerPrimaryActionLabel = composerSendHeld
    ? t("Sending when ready")
    : environmentUnavailable !== null
      ? t("Environment disconnected")
      : (unavailableReason ??
        sendDisabledReason ??
        (showResumeAction
          ? t("Resume thread")
          : props.resumeCompactionTokens !== null && !props.keepFullHistory
            ? t("Open composer to compact and send")
            : t("Send message")));
  const showCollapsedComposerStopAction =
    canInterrupt && !composerSendState.hasSendableContent && !isEditingQueuedMessage;
  const showMobilePendingAnswerActions =
    isMobileViewport && !isComposerCollapsedMobile && pendingPrimaryAction !== null;
  const setPrompt = (nextPrompt: string) => {
    setComposerDraftPrompt(composerDraftTarget, nextPrompt);
  };
  const addComposerImage = (image: ComposerImageAttachment, addition?: AttachmentAddition) =>
    addComposerDraftImages(attachmentDraftTarget, [image], addition ? { addition } : undefined);
  const addComposerImagesToDraft = (
    images: ComposerImageAttachment[],
    addition?: AttachmentAddition,
  ) => addComposerDraftImages(attachmentDraftTarget, images, addition ? { addition } : undefined);
  const addComposerFilesToDraft = (
    files: ComposerFileAttachment[],
    options?: { readonly allowDuplicates?: boolean; readonly addition?: AttachmentAddition },
  ) =>
    addComposerDraftFiles(attachmentDraftTarget, files, {
      appendReference: questionAttachmentTarget === null,
      ...options,
    });
  const removeComposerImageFromDraft = (imageId: string) => {
    if (questionAttachmentTarget && activePendingIsResponding) return;
    releaseAttachmentUpload(imageId);
    removeComposerDraftImage(attachmentDraftTarget, imageId);
  };
  const removeComposerFileFromDraft = (fileId: string) => {
    if (questionAttachmentTarget && activePendingIsResponding) return;
    // Hydrated uploads use persisted attachment ids, not queue keys.
    const file = composerFilesRef.current.find((candidate) => candidate.id === fileId);
    if (file) {
      releaseDraftAttachment(file);
    } else {
      releaseAttachmentUpload(fileId);
    }
    removeComposerDraftFile(attachmentDraftTarget, fileId);
  };
  const addComposerDraftReviewComment = useComposerDraftStore((store) => store.addReviewComment);
  const addComposerDraftPreviewAnnotation = useComposerDraftStore(
    (store) => store.addPreviewAnnotation,
  );
  const addComposerDraftThreadContexts = useComposerDraftStore((store) => store.addThreadContexts);
  const setComposerDraftThreadContexts = useComposerDraftStore((store) => store.setThreadContexts);
  const addComposerDraftEnvironmentContexts = useComposerDraftStore(
    (store) => store.addEnvironmentContexts,
  );
  const setComposerDraftEnvironmentContexts = useComposerDraftStore(
    (store) => store.setEnvironmentContexts,
  );
  const buildContextClipboardFragment = (contextIds: ReadonlyArray<string>): string | null => {
    const wanted = new Set(contextIds);
    const copiedFiles = new Map<string, File>();
    for (const annotation of composerPreviewAnnotations) {
      if (
        wanted.has(previewAnnotationContextId(annotation.id)) &&
        composerImages.some((image) => image.id === annotation.id)
      ) {
        wanted.add(toKindScopedComposerContextId("image", annotation.id));
      }
    }
    const records: ComposerContextRecord[] = [
      ...composerTerminalContexts
        .filter((c) => wanted.has(terminalContextReference(c).contextId))
        .map(terminalContextRecord),
      ...composerThreadContexts.filter((record) => wanted.has(record.contextId)),
      ...composerEnvironmentContexts.filter((record) => wanted.has(record.contextId)),
      ...composerReviewComments
        .filter((c) => wanted.has(reviewCommentContextId(c.id)))
        .map(reviewCommentContextRecord),
      ...composerPreviewAnnotations
        .filter((a) => wanted.has(previewAnnotationContextId(a.id)))
        .map((annotation) =>
          previewAnnotationContextRecord(annotation, {
            screenshotContextId: composerImages.some((image) => image.id === annotation.id)
              ? annotation.id
              : undefined,
          }),
        ),
      ...[...composerImages, ...composerFiles]
        .filter((attachment) =>
          wanted.has(toKindScopedComposerContextId(attachment.type, attachment.id)),
        )
        .flatMap((attachment) => {
          const record = copyableAttachmentContextRecord(
            attachment,
            uploadsByImageId[attachment.id],
          );
          if (!record) return [];
          if (attachment.file) copiedFiles.set(record.attachmentId, attachment.file);
          return [record];
        }),
      ...(activeEditingQueuedAttachments ?? []).flatMap(({ attachment, contextIds }) => {
        if (!isQueuedImageAttachment(attachment) && !isQueuedFileAttachment(attachment)) return [];
        return (contextIds ?? [])
          .filter((contextId) => wanted.has(contextId))
          .map((contextId) =>
            attachmentContextRecord({
              attachment,
              attachmentId: attachment.id,
              contextId,
            }),
          );
      }),
    ];
    if (records.length === 0) return null;
    const fragment = encodeComposerContextFragment({
      version: 1,
      source: { environmentId, ...(activeThread ? { threadId: activeThread.id } : {}) },
      records,
    });
    if (fragment) rememberCopiedComposerAttachments(environmentId, copiedFiles);
    return fragment;
  };
  const saveComposerImageEdit = async (imageId: string, file: File) => {
    if (questionAttachmentTarget && activePendingIsResponding) return null;
    const prepared = await prepareImageForAttachment(file, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES, {
      resize: readResizeImageAttachments(),
    }).catch(() => null);
    if (!prepared?.ok) return null;
    // The edited bytes replace the old ones under the same id, so its finished upload is stale.
    releaseAttachmentUpload(imageId);
    if (!replaceComposerDraftImageFile(attachmentDraftTarget, imageId, prepared.file)) return null;
    const stored = getComposerDraft(attachmentDraftTarget)?.images.find(
      (image) => image.id === imageId,
    );
    return stored ? { src: stored.previewUrl, file: stored.file } : null;
  };
  const saveComposerImageEditStable = useStableCallback(saveComposerImageEdit);
  const expandImageStable = useStableCallback(expandComposerImage);
  const composerContextActions = { ...composerContextActionsBase, expandImage: expandImageStable };
  const buildContextClipboardFragmentStable = useStableCallback(buildContextClipboardFragment);
  const {
    loadThreadTranscript,
    countReservedAttachments,
    countReservedAttachmentsStable,
    importContextRecords,
    importContextFragment,
    importContextFragmentStable,
  } = useComposerContextImport({
    environmentId,

    activeThread,
    activeThreadId,
    composerDraftTarget,
    attachmentDraftTarget,
    attachmentTargetKey,
    questionAttachmentTarget,
    pendingUserInputs,
    composerContextRecords,
    composerImages,
    pendingThreadImportsRef,
    addComposerFilesToDraft,
    removedQueuedAttachments: activeRemovedEditingQueuedAttachments,
    onRestoreQueuedAttachment: onRestoreEditingQueuedAttachment,
  });
  const answeringPendingQuestion = activePendingProgress !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the shared prompt ref in step with the committed draft prompt for imperative handlers
  useEffect(() => {
    if (isLiteralPendingAnswer) return;
    if (!answeringPendingQuestion && promptRef.current === "" && prompt !== "") {
      const { cursor, trigger } = composerStateAtPromptEnd(prompt);
      setComposerCursor(cursor);
      resetComposerTrigger(trigger);
    }
    promptRef.current = prompt;
  }, [answeringPendingQuestion, isLiteralPendingAnswer, prompt, promptRef, resetComposerTrigger]);
  if (!activePendingProgress) {
    const boundedCursor = promptCursorClamper.clamp(prompt, composerCursor);
    if (boundedCursor !== composerCursor) setComposerCursor(boundedCursor);
  }
  if (composerSubmissionError !== null) {
    const nextError = getComposerPromptLengthValidationMessage(prompt);
    if (nextError !== composerSubmissionError) {
      setComposerSubmissionError(nextError);
    }
  }
  const providerInputInputs = [
    composerPreviewAnnotations,
    composerReviewComments,
    composerTerminalContexts,
    prompt,
    selectedModel,
    selectedPromptEffort,
    selectedProvider,
  ] as const;
  const [providerInputValidatedFor, setProviderInputValidatedFor] = useState(providerInputInputs);
  if (providerInputInputs.some((value, index) => value !== providerInputValidatedFor[index])) {
    setProviderInputValidatedFor(providerInputInputs);
    setProviderInputSubmissionError(null);
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the shared images ref in step with committed draft images for async handlers
  useEffect(() => {
    composerImagesRef.current = composerImages;
  }, [composerImages, composerImagesRef]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the shared files ref in step with committed draft files for async handlers
  useEffect(() => {
    composerFilesRef.current = composerFiles;
  }, [composerFiles, composerFilesRef]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the shared terminal contexts ref in step with committed draft contexts for async handlers
  useEffect(() => {
    composerTerminalContextsRef.current = composerTerminalContexts;
  }, [composerTerminalContexts, composerTerminalContextsRef]);
  const keepComposerHighlight = shouldKeepComposerMenuHighlight({
    highlightedItemId: composerHighlightedItemId,
    currentSearchKey: composerMenuSearchKey,
    highlightedSearchKey: composerHighlightedSearchKey,
    activeItemId: activeComposerMenuItemId,
  });
  if (
    !keepComposerHighlight &&
    (composerHighlightedItemId !== null || composerHighlightedSearchKey !== null)
  ) {
    setComposerHighlightedItemId(null);
    setComposerHighlightedSearchKey(null);
  }
  const lastSyncedPendingInputRef = useRef<{
    requestId: string | null;
    questionId: string | null;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves the prompt ref and caret to the end when the pending question or its answer changes externally
  useEffect(() => {
    const nextCustomAnswer = activePendingProgress?.customAnswer;
    if (typeof nextCustomAnswer !== "string") {
      if (lastSyncedPendingInputRef.current !== null) {
        promptRef.current = prompt;
        const { cursor, trigger } = composerStateAtPromptEnd(prompt);
        setComposerCursor(cursor);
        resetComposerTrigger(trigger);
      }
      lastSyncedPendingInputRef.current = null;
      return;
    }
    const nextRequestId = activePendingUserInput?.requestId ?? null;
    const nextQuestionId = activePendingProgress?.activeQuestion?.id ?? null;
    const questionChanged =
      lastSyncedPendingInputRef.current?.requestId !== nextRequestId ||
      lastSyncedPendingInputRef.current?.questionId !== nextQuestionId;
    const textChangedExternally = promptRef.current !== nextCustomAnswer;
    lastSyncedPendingInputRef.current = {
      requestId: nextRequestId,
      questionId: nextQuestionId,
    };
    if (!questionChanged && !textChangedExternally) {
      return;
    }
    promptRef.current = nextCustomAnswer;
    const { cursor, trigger } = composerStateAtPromptEnd(nextCustomAnswer, isLiteralPendingAnswer);
    setComposerCursor(cursor);
    resetComposerTrigger(trigger);
    setComposerHighlightedItemId(null);
  }, [
    activePendingProgress?.customAnswer,
    activePendingProgress?.activeQuestion?.id,
    isLiteralPendingAnswer,
    activePendingUserInput?.requestId,
    prompt,
    promptRef,
    resetComposerTrigger,
  ]);
  const composerSessionKey = `${draftId ?? ""}:${activeThreadId ?? ""}:${isLiteralPendingAnswer}`;
  const [shownComposerSessionKey, setShownComposerSessionKey] = useState(composerSessionKey);
  if (shownComposerSessionKey !== composerSessionKey) {
    setShownComposerSessionKey(composerSessionKey);
    setComposerHighlightedItemId(null);
    setComposerHighlightedSearchKey(null);
    setComposerSubmissionError(null);
    setProviderInputSubmissionError(null);
    const pendingAnswer = activePendingProgress?.customAnswer;
    const { cursor, trigger } = composerStateAtPromptEnd(
      typeof pendingAnswer === "string" ? pendingAnswer : prompt,
      isLiteralPendingAnswer,
    );
    setComposerCursor(cursor);
    resetComposerTrigger(trigger);
    setIsDragOverComposer(false);
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes composer form resizes to switch the footer and primary actions between compact layouts
  useLayoutEffect(() => {
    const composerForm = composerFormRef.current;
    if (!composerForm) return;
    const measurePrimaryActionsCompact = () => {
      const composerFormWidth = composerForm.clientWidth;
      const options = { hasWideActions: composerFooterHasWideActions };
      return (
        shouldUseCompactComposerFooter(composerFormWidth, options) &&
        shouldUseCompactComposerPrimaryActions(composerFormWidth, options)
      );
    };
    setIsComposerPrimaryActionsCompact(measurePrimaryActionsCompact());
    return observeResize(composerForm, () => {
      setIsComposerPrimaryActionsCompact(measurePrimaryActionsCompact());
    });
  }, [composerFooterHasWideActions]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads draft images as data URLs and persists them to the draft store, dropping stale results on cleanup
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (composerImages.length === 0) {
        clearComposerDraftPersistedAttachments(attachmentDraftTarget);
        return;
      }
      const getPersistedAttachmentsForThread = () =>
        getComposerDraft(attachmentDraftTarget)?.persistedAttachments ?? [];
      try {
        const currentPersistedAttachments = getPersistedAttachmentsForThread();
        const serialized = await serializeComposerImages(
          composerImages,
          currentPersistedAttachments,
        );
        if (cancelled) return;
        syncComposerDraftPersistedAttachments(attachmentDraftTarget, serialized);
      } catch {
        const currentImageIds = new Set(composerImages.map((image) => image.id));
        const fallbackPersistedAttachments = getPersistedAttachmentsForThread();
        const fallbackPersistedIds: Array<string> = [];
        for (const attachment of fallbackPersistedAttachments) {
          if (currentImageIds.has(attachment.id)) {
            fallbackPersistedIds.push(attachment.id);
          }
        }
        const fallbackPersistedIdSet = new Set(fallbackPersistedIds);
        const fallbackAttachments = fallbackPersistedAttachments.filter((attachment) =>
          fallbackPersistedIdSet.has(attachment.id),
        );
        if (cancelled) return;
        syncComposerDraftPersistedAttachments(attachmentDraftTarget, fallbackAttachments);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    attachmentDraftTarget,
    clearComposerDraftPersistedAttachments,
    composerImages,
    getComposerDraft,
    syncComposerDraftPersistedAttachments,
  ]);
  const retainedContextPayloads = useRetainedContextPayloads(composerDraftTargetKey);
  const onPromptChange = (
    nextPrompt: string,
    nextCursor: number,
    expandedCursor: number,
    cursorAdjacentToMention: boolean,
    contextIds: string[],
    textChanged: boolean,
    fromHistory = false,
  ) => {
    refreshWorkspaceSnapshotOnTyping();
    const updateTrigger = () => {
      if (textChanged) {
        editComposerTrigger(nextPrompt, expandedCursor, cursorAdjacentToMention);
      } else {
        followComposerCaret(nextPrompt, expandedCursor, cursorAdjacentToMention);
      }
    };
    if (activePendingProgress?.activeQuestion && pendingUserInputs.length > 0) {
      if (activePendingProgress.activeQuestion.allowCustomAnswer === false) return;
      setComposerCursor(nextCursor);
      updateTrigger();
      onChangeActivePendingUserInputCustomAnswer(
        activePendingProgress.activeQuestion.id,
        nextPrompt,
        nextCursor,
        expandedCursor,
        cursorAdjacentToMention,
      );
      return;
    }
    onTypingGuardDraftChange();
    if (textChanged) pendingPromptHistoryRef.current = null;
    promptRef.current = nextPrompt;
    setPrompt(nextPrompt);
    if (promptHistoryPositionRef.current?.position.recalled !== nextPrompt) {
      promptHistoryPositionRef.current = null;
    }
    if (!isLiteralPendingAnswer) {
      promptCursorClamper.markEditorCursor(nextPrompt, nextCursor);
    }
    setComposerCursor(nextCursor);
    updateTrigger();
    if (contextIds.length === 0 && composerContextRecords.size === 0) return;
    const referenced = new Set(contextIds);
    const retained = retainedContextPayloads;
    const liveTerminalIds = new Set<string>(
      composerTerminalContexts.map((context) => terminalContextReference(context).contextId),
    );
    const restoredTerminals = [...referenced].flatMap((contextId) => {
      if (liveTerminalIds.has(contextId)) return [];
      const context = retained.terminals.get(contextId);
      return context ? [context] : [];
    });
    const nextTerminals = [
      ...composerTerminalContexts.filter((context) =>
        referenced.has(terminalContextReference(context).contextId),
      ),
      ...restoredTerminals,
    ];
    for (const context of composerTerminalContexts) {
      const contextId = terminalContextReference(context).contextId;
      if (!referenced.has(contextId)) retained.terminals.set(contextId, context);
    }
    if (nextTerminals.length !== composerTerminalContexts.length || restoredTerminals.length > 0) {
      setComposerDraftTerminalContexts(composerDraftTarget, nextTerminals);
    }
    const liveThreadIds = new Set<string>(composerThreadContexts.map((record) => record.contextId));
    const restoredThreads = [...referenced].flatMap((contextId) => {
      if (liveThreadIds.has(contextId)) return [];
      const record = retained.threads.get(contextId);
      return record ? [record] : [];
    });
    const nextThreads = [
      ...composerThreadContexts.filter((record) => referenced.has(record.contextId)),
      ...restoredThreads,
    ];
    for (const record of composerThreadContexts) {
      if (!referenced.has(record.contextId)) retained.threads.set(record.contextId, record);
    }
    if (nextThreads.length !== composerThreadContexts.length || restoredThreads.length > 0) {
      setComposerDraftThreadContexts(composerDraftTarget, nextThreads);
    }
    const liveEnvironmentIds = new Set<string>(
      composerEnvironmentContexts.map((record) => record.contextId),
    );
    const restoredEnvironments = [...referenced].flatMap((contextId) => {
      if (liveEnvironmentIds.has(contextId)) return [];
      const record = retained.environments.get(contextId);
      return record ? [record] : [];
    });
    const nextEnvironments = [
      ...composerEnvironmentContexts.filter((record) => referenced.has(record.contextId)),
      ...restoredEnvironments,
    ];
    for (const record of composerEnvironmentContexts) {
      if (!referenced.has(record.contextId)) retained.environments.set(record.contextId, record);
    }
    if (
      nextEnvironments.length !== composerEnvironmentContexts.length ||
      restoredEnvironments.length > 0
    ) {
      setComposerDraftEnvironmentContexts(composerDraftTarget, nextEnvironments);
    }
    for (const comment of composerReviewComments) {
      const contextId = reviewCommentContextId(comment.id);
      if (!referenced.has(contextId)) {
        retained.reviewComments.set(contextId, comment);
        removeComposerDraftReviewComment(composerDraftTarget, comment.id);
      }
    }
    const liveReviewIds = new Set<string>(
      composerReviewComments.map((comment) => reviewCommentContextId(comment.id)),
    );
    for (const contextId of referenced) {
      if (liveReviewIds.has(contextId)) continue;
      const comment = retained.reviewComments.get(contextId);
      if (comment) {
        addComposerDraftReviewComment(composerDraftTarget, comment, { appendReference: false });
      }
    }
    const attachmentChanges = reconcileAttachmentContextReferences({
      referencedContextIds: referenced,
      files: composerFiles,
      queuedAttachments: (activeEditingQueuedAttachments ?? []).map(
        ({ attachment, contextIds }) => ({
          attachment,
          contextIds: contextIds ?? [],
        }),
      ),
      removedQueuedAttachments: activeRemovedEditingQueuedAttachments ?? [],
      fromHistory,
      images: composerImages,
      previewAnnotations: composerPreviewAnnotations,
      retained: retainedContextPayloads,
    });
    for (const annotationId of attachmentChanges.annotationIdsToRemove) {
      removeComposerDraftPreviewAnnotation(composerDraftTarget, annotationId);
    }
    for (const restored of attachmentChanges.annotationsToRestore) {
      if (restored.image) addComposerDraftImages(attachmentDraftTarget, [restored.image]);
      addComposerDraftPreviewAnnotation(composerDraftTarget, restored.annotation, {
        appendReference: false,
      });
    }
    for (const fileId of attachmentChanges.filesToRemove) {
      removeComposerDraftFile(attachmentDraftTarget, fileId);
    }
    if (attachmentChanges.filesToRestore.length > 0) {
      addComposerDraftFiles(attachmentDraftTarget, attachmentChanges.filesToRestore);
    }
    for (const attachmentId of attachmentChanges.queuedAttachmentIdsToRemove) {
      onRemoveEditingQueuedAttachment(attachmentId);
    }
    for (const attachment of attachmentChanges.queuedAttachmentsToRestore) {
      onRestoreEditingQueuedAttachment?.(attachment);
    }
  };
  const onPromptChangeStable = useStableCallback(onPromptChange);

  const pendingPromptCursorRef = useRef<{
    targetKey: string;
    prompt: string;
    expandedCursor: number;
  } | null>(null);

  const applyPromptReplacement = (
    rangeStart: number,
    rangeEnd: number,
    replacement: string,
    options?: {
      expectedText?: string;
      expandedCursorAfterReplace?: number;
      focusEditorAfterReplace?: boolean;
      citationComment?: {
        start: number;
        sourceAnchor: AssistantCitationSourceAnchor;
        insertedSpaces: ComposerCitationCommentRequest["insertedSpaces"];
      };
    },
  ): boolean => {
    if (
      activePendingUserInput &&
      activePendingProgress?.activeQuestion?.allowCustomAnswer === false
    ) {
      return false;
    }
    const currentText = promptRef.current;
    const safeStart = Math.max(0, Math.min(currentText.length, rangeStart));
    const safeEnd = Math.max(safeStart, Math.min(currentText.length, rangeEnd));
    if (
      options?.expectedText !== undefined &&
      currentText.slice(safeStart, safeEnd) !== options.expectedText
    ) {
      return false;
    }
    const next = replaceTextRange(promptRef.current, rangeStart, rangeEnd, replacement);
    const nextCursor = collapseExpandedComposerCursor(
      next.text,
      options?.expandedCursorAfterReplace ?? next.cursor,
      isLiteralPendingAnswer,
    );
    const nextExpandedCursor = expandCollapsedComposerCursor(
      next.text,
      nextCursor,
      isLiteralPendingAnswer,
    );
    if (options?.citationComment) {
      composerEditorRef.current?.requestCitationComment({
        previousValue: currentText,
        value: next.text,
        citationStart: options.citationComment.start,
        sourceAnchor: options.citationComment.sourceAnchor,
        insertedSpaces: options.citationComment.insertedSpaces,
      });
    }
    promptRef.current = next.text;
    pendingPromptCursorRef.current = {
      targetKey: attachmentTargetKeyRef.current,
      prompt: next.text,
      expandedCursor: nextExpandedCursor,
    };
    const activePendingQuestion = activePendingProgress?.activeQuestion;
    if (activePendingQuestion && activePendingUserInput) {
      onChangeActivePendingUserInputCustomAnswer(
        activePendingQuestion.id,
        next.text,
        nextCursor,
        nextExpandedCursor,
        isLiteralPendingAnswer,
      );
    } else {
      setPrompt(next.text);
      onTypingGuardDraftChange();
    }
    setComposerCursor(nextCursor);
    setComposerTrigger(
      isLiteralPendingAnswer ? null : detectComposerTrigger(next.text, nextExpandedCursor),
    );
    if (options?.focusEditorAfterReplace !== false) {
      window.requestAnimationFrame(() => {
        if (promptRef.current !== next.text) return;
        composerEditorRef.current?.focusAt(nextCursor);
      });
    }
    return true;
  };
  const applyPromptReplacementStable = useStableCallback(applyPromptReplacement);
  const readComposerSnapshot = (): {
    value: string;
    cursor: number;
    expandedCursor: number;
    contextIds: string[];
  } => {
    const editorSnapshot = composerEditorRef.current?.readSnapshot();
    if (editorSnapshot) {
      return editorSnapshot;
    }
    return {
      value: promptRef.current,
      cursor: composerCursor,
      expandedCursor: expandCollapsedComposerCursor(
        promptRef.current,
        composerCursor,
        isLiteralPendingAnswer,
      ),
      contextIds: isLiteralPendingAnswer ? [] : collectInlineContextIds(promptRef.current),
    };
  };
  const readComposerSnapshotStable = useStableCallback(readComposerSnapshot);
  const resolveActiveComposerTrigger = (): {
    snapshot: {
      value: string;
      cursor: number;
      expandedCursor: number;
    };
    trigger: ComposerTrigger | null;
  } => {
    const snapshot = readComposerSnapshot();
    return {
      snapshot,
      trigger: isLiteralPendingAnswer
        ? null
        : resolveComposerTrigger(snapshot.value, snapshot.expandedCursor),
    };
  };
  const { onUsageLimitsCommand } = props;
  const insertSkillText = useStableCallback(
    (input: {
      sessionKey: string;
      targetKey: string;
      prompt: string;
      trigger: ComposerTrigger;
      instructions: string | null;
    }) => {
      if (
        !composerEditorRef.current ||
        input.sessionKey !== `${environmentId}:${gitCwd}:${composerSessionKey}` ||
        input.targetKey !== attachmentTargetKey ||
        promptRef.current !== input.prompt
      )
        return;
      const selection = composerEditorRef.current.readSelectionRange();
      if (selection.start !== input.trigger.rangeEnd || selection.end !== input.trigger.rangeEnd)
        return;
      if (input.instructions === null) {
        toastManager.add({
          type: "error",
          title: translateCurrent(
            "Couldn't insert skill instructions. Choose a complete, readable local skill file.",
          ),
        });
        return;
      }
      const lengthError = answeringPendingQuestion
        ? null
        : getComposerPromptLengthValidationMessage(
            `${input.prompt.slice(0, input.trigger.rangeStart)}${input.instructions}\n${input.prompt.slice(input.trigger.rangeEnd)}`,
          );
      if (lengthError !== null) {
        toastManager.add({ type: "error", title: lengthError });
        return;
      }
      if (
        applyPromptReplacement(
          input.trigger.rangeStart,
          input.trigger.rangeEnd,
          `${input.instructions}\n`,
          {
            expectedText: input.prompt.slice(input.trigger.rangeStart, input.trigger.rangeEnd),
          },
        )
      )
        setComposerHighlightedItemId(null);
    },
  );
  const openTeam = (replacement?: string, target?: string) => {
    if (!teamChat || !canDispatchTeam || notifyIfDraftWorkPending(attachmentTargetKey)) return;
    const draft = getComposerDraft(composerDraftTarget);
    const original = promptRef.current;
    const execution = draft?.knowledgeExecution;
    const taskId =
      execution?.environmentId === environmentId &&
      execution.projectId === activeProjectId &&
      execution.threadId === activeThreadId
        ? execution.taskId
        : undefined;
    const blocked =
      hasPendingKeys(attachmentTargetKey) ||
      composerDraftHasNonPromptContent(draft) ||
      countPreparingComposerImages(attachmentTargetKey) > 0 ||
      !!draft?.nativeWorkflow;
    teamChat.open({
      prompt: blocked ? "" : (replacement ?? original),
      ...(target ? { target } : {}),
      ...(taskId ? { taskId } : {}),
      ...(blocked
        ? {
            blocked: zh
              ? "请先移除附件、待处理密钥、上下文或原生工作流。团队派发只支持文字。"
              : "Remove attachments, pending secrets, context chips or native workflows first. Team dispatch accepts text only.",
          }
        : {}),
      sent: () => {
        const store = useComposerDraftStore.getState();
        if (draft && store.getComposerDraft(composerDraftTarget) === draft)
          store.setPrompt(composerDraftTarget, "");
      },
    });
  };
  const openTeamStable = useStableCallback(() => openTeam());
  const onSelectComposerItem = (item: ComposerCommandItem) => {
    if (composerSelectLockRef.current) return;
    composerSelectLockRef.current = true;
    window.requestAnimationFrame(() => {
      composerSelectLockRef.current = false;
    });
    const { snapshot, trigger } = resolveActiveComposerTrigger();
    if (!trigger) return;
    if (item.type === "dispatch") {
      if (trigger.kind !== "path" || !canDispatchTeam) return;
      dismissComposerTrigger(trigger);
      const before = snapshot.value.slice(0, trigger.rangeStart);
      const after = snapshot.value.slice(trigger.rangeEnd);
      const rest = `${before}${after}`.trim();
      openTeam(item.target ? rest : `${item.label} ${rest}`, item.target);
      return;
    }
    if (item.type === "path") {
      if (!isPathSuggestionCurrent(item.searchTarget, trigger, environmentId, gitCwd)) return;
      const replacement = `${serializeComposerFileLink(item.path)} `;
      const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
        snapshot.value,
        trigger.rangeEnd,
        replacement,
      );
      const applied = applyPromptReplacement(trigger.rangeStart, replacementRangeEnd, replacement, {
        expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
      });
      if (applied) {
        setComposerHighlightedItemId(null);
      }
      return;
    }
    if (item.type === "slash-command") {
      if (item.command === "model" || item.command === "secret") {
        const applied = applyPromptReplacement(trigger.rangeStart, trigger.rangeEnd, "", {
          expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd),
          focusEditorAfterReplace: false,
        });
        if (applied) {
          setComposerHighlightedItemId(null);
          if (item.command === "secret") setSecretTarget(attachmentTargetKey);
          else setIsComposerModelPickerOpen(true);
        }
        return;
      }
      if (item.command === "clear" || item.command === "fork") {
        const clearCommand = () => {
          if (
            composerDraftTargetKeyRef.current !== composerDraftTargetKey ||
            promptRef.current !== snapshot.value
          )
            return false;
          if (item.command === "fork") {
            const draft = getComposerDraft(composerDraftTarget);
            if (
              (draft && composerDraftHasNonPromptContent(draft)) ||
              countPreparingComposerImages(composerDraftTargetKey) > 0
            )
              return false;
          }
          const applied = applyPromptReplacement(trigger.rangeStart, trigger.rangeEnd, "", {
            expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd),
          });
          if (applied) setComposerHighlightedItemId(null);
          return applied;
        };
        if (item.command === "fork") void props.onForkLatest?.(clearCommand);
        else if (clearCommand()) props.onFreshSession?.();
        return;
      }
      if (item.command === "side" || item.command === "btw" || item.command === "computer") {
        if (props.sideChatDisabledReason) return;
        const applied = applyPromptReplacement(
          trigger.rangeStart,
          trigger.rangeEnd,
          `/${item.command} `,
          { expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd) },
        );
        if (applied) setComposerHighlightedItemId(null);
        return;
      }
      if (!planModeUiEnabled) return;
      void handleInteractionModeChange(item.command === "plan" ? "plan" : "default");
      const applied = applyPromptReplacement(trigger.rangeStart, trigger.rangeEnd, "", {
        expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd),
      });
      if (applied) {
        setComposerHighlightedItemId(null);
      }
      return;
    }
    if (item.type === "provider-slash-command") {
      if (
        item.command.name === USAGE_LIMITS_COMMAND.name &&
        onUsageLimitsCommand &&
        !composerDraftHasNonPromptContent(getComposerDraft(composerDraftTarget))
      ) {
        const applied = applyPromptReplacement(trigger.rangeStart, trigger.rangeEnd, "", {
          expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd),
          focusEditorAfterReplace: false,
        });
        if (applied) {
          setComposerHighlightedItemId(null);
          onUsageLimitsCommand();
        }
        return;
      }
      const replacement = `/${item.command.name} `;
      const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
        snapshot.value,
        trigger.rangeEnd,
        replacement,
      );
      const applied = applyPromptReplacement(trigger.rangeStart, replacementRangeEnd, replacement, {
        expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
      });
      if (applied) {
        setComposerHighlightedItemId(null);
        if ((item.command.subcommands?.length ?? 0) === 0) setComposerTrigger(null);
      }
      return;
    }
    if (item.type === "skill") {
      if (snapshot.value[trigger.rangeStart] === ":") {
        if (!environmentId || !gitCwd) return;
        const workKey = attachmentTargetKey;
        if (pendingDraftWork.has(workKey)) return;
        void pendingDraftWork.readSkillText(workKey, async () => {
          const result = await executeAtomQuery(
            appAtomRegistry,
            projectEnvironment.readFile({
              environmentId,
              input: { cwd: gitCwd, relativePath: item.skill.path },
            }),
            { refresh: true, signal: AbortSignal.timeout(15_000) },
          );
          insertSkillText({
            sessionKey: `${environmentId}:${gitCwd}:${composerSessionKey}`,
            targetKey: workKey,
            prompt: snapshot.value,
            trigger,
            instructions:
              result._tag === "Success" ? providerSkillInstructions(result.value) : null,
          });
        });
        return;
      }
      const replacement = `$${item.skill.name} `;
      const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
        snapshot.value,
        trigger.rangeEnd,
        replacement,
      );
      const applied = applyPromptReplacement(trigger.rangeStart, replacementRangeEnd, replacement, {
        expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
      });
      if (applied) {
        setComposerHighlightedItemId(null);
      }
      return;
    }
    if (item.type === "model") {
      if (trigger.kind !== "path") return;
      const replacement = `${formatComposerModelMention(item.instanceId, item.model)} `;
      const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
        snapshot.value,
        trigger.rangeEnd,
        replacement,
      );
      const applied = applyPromptReplacement(trigger.rangeStart, replacementRangeEnd, replacement, {
        expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
      });
      if (applied) {
        setComposerHighlightedItemId(null);
      }
      return;
    }

    if (item.type === "pull-request") {
      if (
        trigger.kind !== "pull-request" ||
        !composerMenuItemsRef.current.some((candidate) => candidate.id === item.id)
      ) {
        return;
      }
      const comment = buildPullRequestReferenceContext(item.pullRequest);
      const replacement = `${formatInlineContextReference(reviewCommentContextReference(comment))} `;
      const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
        snapshot.value,
        trigger.rangeEnd,
        replacement,
      );
      const applied = applyPromptReplacement(trigger.rangeStart, replacementRangeEnd, replacement, {
        expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
      });
      if (applied) {
        addComposerDraftReviewComment(composerDraftTarget, comment, {
          appendReference: false,
        });
        setComposerHighlightedItemId(null);
      }
      return;
    }
    if (item.type === "thread") {
      if (trigger.kind !== "path") return;
      const shell = readThreadShell(item.thread);
      if (!shell) return;
      const record = threadContextRecord(item.thread, shell.title);
      const replacement = `${formatInlineContextReference(threadContextReference(record))} `;
      const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
        snapshot.value,
        trigger.rangeEnd,
        replacement,
      );
      const applied = applyPromptReplacement(trigger.rangeStart, replacementRangeEnd, replacement, {
        expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
      });
      if (applied) {
        addComposerDraftThreadContexts(attachmentDraftTarget, [record], {
          appendReference: false,
        });
        setComposerHighlightedItemId(null);
      }
      return;
    }
    if (item.type === "environment") {
      if (trigger.kind !== "path") return;
      const record = environmentContextRecord(item.environmentId, item.label);
      const replacement = `${formatInlineContextReference(environmentContextReference(record))} `;
      const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
        snapshot.value,
        trigger.rangeEnd,
        replacement,
      );
      const applied = applyPromptReplacement(trigger.rangeStart, replacementRangeEnd, replacement, {
        expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
      });
      if (applied) {
        addComposerDraftEnvironmentContexts(composerDraftTarget, [record], {
          appendReference: false,
        });
        setComposerHighlightedItemId(null);
      }
      return;
    }
  };
  const onSelectComposerItemStable = useStableCallback(onSelectComposerItem);
  const onComposerMenuItemHighlighted = (itemId: string | null) => {
    setComposerHighlightedItemId(itemId);
    setComposerHighlightedSearchKey(composerMenuSearchKey);
  };
  const onComposerMenuItemHighlightedStable = useStableCallback(onComposerMenuItemHighlighted);
  const onDismissComposerMenuStable = useStableCallback(() => {
    dismissComposerTrigger(composerTrigger);
  });
  const nudgeComposerMenuHighlight = (key: "ArrowDown" | "ArrowUp") => {
    if (composerMenuItems.length === 0) return;
    const highlightedIndex = composerMenuItems.findIndex(
      (item) => item.id === activeComposerMenuItemId,
    );
    const normalizedIndex = highlightedIndex >= 0 ? highlightedIndex : key === "ArrowDown" ? -1 : 0;
    const offset = key === "ArrowDown" ? 1 : -1;
    const nextIndex =
      (normalizedIndex + offset + composerMenuItems.length) % composerMenuItems.length;
    const nextItem = composerMenuItems[nextIndex];
    setComposerHighlightedItemId(nextItem?.id ?? null);
    setComposerHighlightedSearchKey(composerMenuSearchKey);
  };
  const blurMobileComposerAfterSend = () => {
    if (!isSoftwareKeyboardOpen) return;
    if (composerBlurFrameRef.current !== null) {
      window.cancelAnimationFrame(composerBlurFrameRef.current);
      composerBlurFrameRef.current = null;
    }
    const activeElement = document.activeElement;
    if (activeElement instanceof HTMLElement) {
      activeElement.blur();
    }
    setIsComposerFocused(false);
  };
  const shouldBlurMobileComposerOnSubmit = () => {
    if (!isSoftwareKeyboardOpen) return false;
    if (
      isSendBusy ||
      isSendDisabled ||
      noProviderAvailable ||
      environmentUnavailable !== null ||
      phase === "running"
    ) {
      return false;
    }
    if (activePendingProgress) {
      return activePendingProgress.isLastQuestion && Boolean(activePendingResolvedAnswers);
    }
    return (
      showPlanFollowUpPrompt ||
      composerSendState.hasSendableContent ||
      preparingComposerImages.length > 0
    );
  };
  const turnActive = phase === "running" || phase === "connecting";
  const draftHasContent = composerDraftHasUserContent(composerDraft);
  useLayoutEffect(() => {
    if (turnActive && draftHasContent) markFollowUpDraft(composerDraftTarget);
  }, [turnActive, draftHasContent, composerDraftTarget]);
  // Send-and-next shares its default chord with steer/queue and Send now. While the thread still
  // looks like it means those, the chord must not leave it.
  const readSendAndNextChord = (event: KeyboardEvent) => {
    const { sendsQueuedMessage, followsUp } = sendAndNextChordMeanings({
      event,
      keybindings,
      context: () => composerKeyShortcutContexts.get(event) ?? {},
      isSoftwareKeyboardOpen,
      hasSoftwareKeyboard,
      isDraftThread: routeKind === "draft",
      sendShortcut: settings.sendShortcut,
      prompt: promptRef.current,
    });
    return {
      sendsQueuedMessage,
      staysInThread:
        followsUp && (isFollowUpDraft(composerDraftTarget) || threadOwesWork?.() === true),
    };
  };
  const submitComposer = (
    event?: {
      preventDefault: () => void;
    },
    dispatchMode?: ComposerDispatchMode,
    submissionIntent?: ComposerSubmissionIntent,
    options?: {
      readonly fromShortcut?: boolean;
      readonly sendsQueuedMessage?: boolean;
      readonly staysInThread?: boolean;
    },
  ) => {
    const sendIntent = options?.staysInThread ? "foreground" : submissionIntent;
    if (
      hasPendingKeys(attachmentTargetKey) ||
      noProviderAvailable ||
      isSendDisabled ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    ) {
      event?.preventDefault();
      return false;
    }
    if (
      composerSendHeld ||
      (activePendingProgress && countPreparingComposerImages(attachmentTargetKey) > 0)
    ) {
      event?.preventDefault();
      return false;
    }
    if (notifyIfDraftWorkPending(attachmentTargetKey)) {
      event?.preventDefault();
      return false;
    }
    if (canDispatchTeam && routesToTeam(promptRef.current, teamChat.pinned)) {
      event?.preventDefault();
      openTeam();
      return false;
    }
    if (
      options?.sendsQueuedMessage &&
      !activePendingProgress &&
      !isEditingQueuedMessage &&
      onSteerNextQueuedMessage?.()
    ) {
      return true;
    }
    if (
      options?.fromShortcut &&
      submissionIntent === "alternate" &&
      dispatchMode === "steer" &&
      !activePendingProgress &&
      !isEditingQueuedMessage &&
      promptRef.current.trim().length === 0 &&
      !composerDraftHasUserContent(getComposerDraft(composerDraftTarget)) &&
      countPreparingComposerImages(attachmentTargetKey) === 0 &&
      onSteerNextQueuedMessage?.()
    ) {
      event?.preventDefault();
      return true;
    }
    const submission = submitComposerDraft({
      prompt: promptRef.current,
      supportsImages: selectedProviderModels.find((model) => model.slug === selectedModel)
        ?.capabilities?.supportsImages,
      imageCount:
        composerImagesRef.current.length + countPreparingComposerImages(attachmentTargetKey),
      submissionTarget: activePendingProgress ? "pending-user-input" : "provider-turn",
      event,
      onSend: (sendEvent) => {
        providerInputRejectedRef.current = false;
        onSend(
          sendEvent,
          dispatchMode ??
            resolveComposerDispatchMode({
              running: phase === "running",
              alternateModifier: false,
              activeTurnDefault: followUpBehavior,
              canSteer,
            }),
          sendIntent,
        );
        return !providerInputRejectedRef.current;
      },
    });
    setComposerSubmissionError(submission.validationMessage);
    if (!submission.didDispatch) return false;
    onTypingGuardSend();
    if (shouldBlurMobileComposerOnSubmit()) {
      blurMobileComposerAfterSend();
    }
    return true;
  };
  const submitComposerStable = useStableCallback(submitComposer);
  const handleSubmitMessage = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    const alternateModifier = isMacPlatform(navigator.platform) ? event.metaKey : event.ctrlKey;
    submitComposer(
      event,
      resolveComposerDispatchMode({
        running: phase === "running",
        alternateModifier,
        activeTurnDefault: followUpBehavior,
        canSteer,
      }),
      phase === "running" && alternateModifier ? "alternate" : undefined,
    );
  };
  const handleSubmitMessageStable = useStableCallback(handleSubmitMessage);
  const handleDispatchMessageStable = useStableCallback((mode: "queue" | "steer") => {
    submitComposer(
      undefined,
      resolveComposerDispatchMode({
        running: phase === "running",
        alternateModifier: false,
        activeTurnDefault: mode,
        canSteer,
      }),
    );
  });
  const submitCitationAndSend = () => {
    return submitComposer(
      undefined,
      resolveComposerDispatchMode({
        running: phase === "running",
        alternateModifier: false,
        activeTurnDefault: followUpBehavior,
        canSteer,
      }),
    );
  };
  const submitCitationAndSendStable = useStableCallback(submitCitationAndSend);
  // A question took the editor while a citation comment was
  // unsaved. Keep the comment in the prompt that comes back afterward.
  const saveCitationDraftToPrompt = (
    replacedValue: string,
    savedValue: string,
    draftKey: string,
  ) => {
    if (draftKey === composerDraftTargetKey && replacedValue === prompt) {
      if (promptRef.current === replacedValue) promptRef.current = savedValue;
      setPrompt(savedValue);
      return;
    }
    const previousTarget = committedComposerDraftTargetRef.current;
    if (composerTargetKey(previousTarget) !== draftKey) return;
    const store = useComposerDraftStore.getState();
    if (store.getComposerDraft(previousTarget)?.prompt === replacedValue) {
      store.setPrompt(previousTarget, savedValue);
    }
  };
  const saveCitationDraftToPromptStable = useStableCallback(saveCitationDraftToPrompt);
  const compactThreadContext = () => {
    if (
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope) ||
      compactDisabled ||
      noProviderAvailable ||
      activePendingApproval !== null ||
      pendingUserInputs.length > 0 ||
      phase === "running" ||
      isSendBusy ||
      !activeThreadId
    ) {
      return;
    }
    onCompactContext();
  };
  const compactThreadContextStable = useStableCallback(compactThreadContext);
  const expandMobileComposer = () => {
    if (composerBlurFrameRef.current !== null) {
      window.cancelAnimationFrame(composerBlurFrameRef.current);
      composerBlurFrameRef.current = null;
    }
    if (mobileComposerExpandFrameRef.current !== null) {
      window.cancelAnimationFrame(mobileComposerExpandFrameRef.current);
    }
    if (mobileComposerExpandReleaseFrameRef.current !== null) {
      window.cancelAnimationFrame(mobileComposerExpandReleaseFrameRef.current);
    }
    mobileComposerExpandInFlightRef.current = true;
    setIsComposerFocused(true);
    mobileComposerExpandFrameRef.current = window.requestAnimationFrame(() => {
      mobileComposerExpandFrameRef.current = null;
      composerEditorRef.current?.focusAtEnd();
      mobileComposerExpandReleaseFrameRef.current = window.requestAnimationFrame(() => {
        mobileComposerExpandReleaseFrameRef.current = null;
        mobileComposerExpandInFlightRef.current = false;
      });
    });
  };
  const expandMobileComposerStable = useStableCallback(expandMobileComposer);
  const { suggestion: promptSuggestion, dismiss: dismissPromptSuggestion } = usePromptSuggestion(
    environmentId,
    activeThread,
    props.threadRuns ?? [],
  );
  const offeredPromptSuggestion =
    phase !== "running" &&
    !isSendBusy &&
    composerContextRecords.size === 0 &&
    !isComposerApprovalState &&
    !(showPlanFollowUpPrompt && activeProposedPlan) &&
    !activePendingProgress &&
    environmentUnavailable === null &&
    unavailableReason === null
      ? promptSuggestion
      : null;

  const canRecallPromptHistory = useStableCallback(
    (targetKey: string, edge: "start" | "end") =>
      composerDraftTargetKey === targetKey &&
      pendingUserInputs.length === 0 &&
      composerImagesRef.current.length === 0 &&
      composerFilesRef.current.length === 0 &&
      composerTerminalContextsRef.current.length === 0 &&
      composerPreviewAnnotations.length === 0 &&
      composerReviewComments.length === 0 &&
      composerEditorRef.current?.isCaretOnVisualEdge(edge) === true,
  );

  const onComposerCommandKey = (key: string, event: KeyboardEvent, isTaskItem?: boolean) => {
    const acceptedPromptSuggestion = promptSuggestionToAccept(
      offeredPromptSuggestion,
      promptRef.current,
    );
    if (
      key === " " &&
      acceptedPromptSuggestion !== null &&
      resolveActiveComposerTrigger().trigger === null &&
      !event.shiftKey &&
      !event.altKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.isComposing &&
      event.keyCode !== 229 &&
      !event.repeat &&
      applyPromptReplacement(0, 0, acceptedPromptSuggestion)
    ) {
      return true;
    }
    return composerCommandKeyHandler({
      keybindings,
      sendShortcut: settings.sendShortcut,
      composerRichTextEnabled: settings.composerRichTextEnabled,
      routeKind,
      phase,
      isCompacting,
      followUpBehavior,
      isSoftwareKeyboardOpen,
      hasSoftwareKeyboard,
      planModeUiEnabled,
      isLiteralPendingAnswer,
      readPromptHistory,
      canRecallPromptHistory,
      pendingPromptHistoryRef,
      promptHistoryPositionRef,
      composerDraftTarget,
      promptRef,
      composerEditorRef,
      composerMenuItemsRef,
      activeComposerMenuItemRef,
      setComposerDraftPrompt,
      setComposerDraftThreadContexts,
      setComposerDraftEnvironmentContexts,
      setComposerCursor,
      setComposerTrigger,
      setComposerHighlightedItemId,
      dismissComposerTrigger,
      toggleInteractionMode,
      nudgeComposerMenuHighlight,
      onSelectComposerItem,
      resolveActiveComposerTrigger,
      readComposerSnapshot,
      applyPromptReplacement,
      submitComposer: (submitEvent, mode, intent) =>
        submitComposer(submitEvent, mode, intent, {
          fromShortcut: true,
          ...(intent === "next" ? readSendAndNextChord(event) : {}),
        }),
      promptSuggestion: offeredPromptSuggestion,
      dismissPromptSuggestion,
    })(key, event, isTaskItem);
  };
  const {
    stashQueue,
    isStashMenuOpen,
    closeStashMenu,
    stashPulseKey,
    restoreStashEntryStable,
    deleteStashEntryStable,
    toggleStashMenuStable,
  } = useComposerStash({
    environmentId,
    composerDraftTarget,
    promptRef,
    readAttachmentDraft: () => ({
      images: composerImagesRef.current,
      files: composerFilesRef.current,
    }),
    readTerminalContexts: () => composerTerminalContextsRef.current,
    routeThreadRef,
    projectSelectionRequired,
    pendingUserInputs,
    activePendingProgress,
    prompt,
    composerMenuOpen,
    isComposerCollapsedMobile,
    composerPreviewAnnotations,
    composerReviewComments,
    composerThreadContexts,
    attachmentTargetKey,
    isComposerDraftTargetOpen: (key) => composerDraftTargetKeyRef.current === key,
    composerEditorRef,
    isRevertingCheckpoint: () => isRevertingCheckpointRef.current,
    pendingThreadImportsRef,
    setComposerCursor,
    setComposerTrigger,
    importContextRecords,
    expandMobileComposer: expandMobileComposerStable,
    editingQueuedMessage:
      activeEditingQueuedAttachments !== null && onMoveEditingQueuedMessageToStash
        ? {
            canMoveToStash: canMoveEditingQueuedMessageToStash === true,
            onMovedToStash: onMoveEditingQueuedMessageToStash,
          }
        : null,
  });
  const hasBlockingComposerTopDrawer = pendingUserInputs.length > 0;
  const composerControlsCollapsed = isComposerCollapsedMobile;
  // The collapsed mobile web composer keeps a second controls row inside the card.
  const showInlineRestingControls = isComposerCollapsedMobile;
  const appModalOpen = useLocation({ select: (location) => isAppModalPage(location.pathname) });
  const composerControlsHidden =
    appModalOpen || (showInlineRestingControls && !restingControlsVisible);
  if (composerControlsHidden && isComposerModelPickerOpen) {
    setIsComposerModelPickerOpen(false);
  }
  const collapsedComposerImagePreviews =
    standaloneImages.length > 0 ? (
      <ComposerRestingImagePreviews
        images={standaloneImages}
        allImages={composerImages}
        resolvedTheme={resolvedTheme}
        onExpandImage={onExpandImage}
        onSaveImageEdit={saveComposerImageEditStable}
        onShowMore={expandMobileComposer}
      />
    ) : null;
  const { active: panelAnimationsActive, durationMs: panelAnimationDurationMs } =
    usePanelAnimationSettings();
  const composerMainSurfaceRef = useComposerRestingTransition(
    composerControlsCollapsed,
    restingComposerControlsRef,
    onComposerOverlayHeightChange,
    panelAnimationsActive,
    panelAnimationDurationMs,
  );
  const restingHiddenBlockCount = showInlineRestingControls
    ? restingControlsHiddenBlockCount
    : composerControlsCollapsed
      ? 0
      : expandedControlsHiddenBlockCount;
  const iconOnlyBlockCount = showInlineRestingControls
    ? restingControlsIconOnlyBlockCount
    : composerControlsCollapsed
      ? 0
      : expandedControlsIconOnlyBlockCount;
  const composerControls = (
    <RuntimeModeLimitsTargetContext value={runtimeModeLimitsFor}>
      <ComposerControlsBar
        environmentId={environmentId}
        routeKind={routeKind}
        routeThreadRef={routeThreadRef}
        draftId={draftId}
        selectedProvider={selectedProvider}
        selectedInstanceId={selectedInstanceId}
        selectedModel={selectedModel}
        selectedProviderModels={selectedProviderModels}
        composerModelOptions={composerModelOptions}
        reportedModelSelection={reportedModelSelection}
        promptUltrathink={promptUltrathink}
        onPromptEdit={editPromptFromTraitsStable}
        planModeEnabled={settings.planModeEnabled}
        planModeUiEnabled={planModeUiEnabled}
        interactionMode={interactionMode}
        compatibleRuntimeMode={compatibleRuntimeMode}
        defaultRuntimeMode={props.defaultRuntimeMode}
        compatibleRuntimeModeOptions={compatibleRuntimeModeOptions}
        toggleInteractionMode={toggleInteractionMode}
        handleRuntimeModeChange={handleRuntimeModeChange}
        composerControlsCollapsed={composerControlsCollapsed}
        effortDisplay={settings.effortDisplay}
        permissionsShownInStrip={props.permissionsShownInStrip}
        composerControlsHidden={composerControlsHidden}
        restingHiddenBlockCount={restingHiddenBlockCount}
        iconOnlyBlockCount={iconOnlyBlockCount}
        showProviderUnavailable={showProviderUnavailable}
        providerSetupInstanceId={providerSetupInstanceId}
        onOpenProviderSetup={onOpenProviderSetup}
        onAddProvider={canAddProvider ? openAddProvider : undefined}
        providerCatalogPending={providerCatalogPending}
        isSendBusy={isSendBusy}
        multipleModelsEnabled={routeKind === "draft" && supportsMultipleModels}
        multipleModelSelections={multipleModelSelections}
        onMultipleModelSelectionsChange={setMultipleModelSelections}
        selectedModelSelection={selectedModelSelection}
        onProviderModelSelect={onProviderModelSelect}
        activeThreadModelSelection={activeThreadModelSelection}
        selectedModelForPickerWithCustomFallback={selectedModelForPickerWithCustomFallback}
        lockedProvider={lockedProvider}
        lockedContinuationGroupKey={lockedContinuationGroupKey}
        providerInstanceEntries={providerInstanceEntries}
        keybindings={keybindings}
        modelOptionsByInstance={modelOptionsByInstance}
        terminalOpen={terminalOpen}
        modelPickerOpen={isComposerModelPickerOpen}
        onModelPickerOpenChange={setIsComposerModelPickerOpen}
        modelPickerIconClassName={composerProviderState.modelPickerIconClassName}
        getModelDisabledReason={getModelDisabledReason}
      />
    </RuntimeModeLimitsTargetContext>
  );
  // An open question owns the space above the composer. Only a machine problem,
  // which is why an answer could not go through, stays beside it.
  const shelfItems = hasBlockingComposerTopDrawer
    ? props.bannerItems.filter(
        (item) =>
          item.group === "environment" && (item.variant === "error" || item.variant === "warning"),
      )
    : props.bannerItems;
  const insertComposerText = (
    text: string,
    position: "cursor" | "end",
    options?: {
      ensureLeadingBoundary?: boolean;
      citationCommentAnchor?: AssistantCitationSourceAnchor;
      clipboardData?: DataTransfer;
      focus?: boolean;
    },
  ): boolean => {
    if (
      text.length === 0 ||
      activePendingIsResponding ||
      (pendingUserInputs.length > 0 && !activePendingProgress?.activeQuestion) ||
      projectSelectionRequired ||
      (options?.citationCommentAnchor && !composerEditorRef.current)
    ) {
      return false;
    }
    if (options?.clipboardData) {
      text = importPastedComposerText(options.clipboardData, importContextFragment);
    }
    const prompt = promptRef.current;
    const cursor = position === "cursor" ? readComposerSnapshot().expandedCursor : prompt.length;
    const continuesOnNewLine =
      cursor === prompt.length &&
      settings.composerRichTextEnabled &&
      !isLiteralPendingAnswer &&
      !/^\r?\n/.test(text) &&
      endsWithDividerOrClosedCodeBlock(prompt);
    const boundary = options?.ensureLeadingBoundary
      ? leadingBoundary(prompt, cursor)
      : continuesOnNewLine
        ? "\n"
        : "";
    const rangeEnd = extendReplacementRangeForTrailingSpace(prompt, cursor, text);
    return applyPromptReplacement(
      cursor,
      rangeEnd,
      `${boundary}${text}`,
      options?.citationCommentAnchor
        ? {
            citationComment: {
              start: cursor + boundary.length,
              sourceAnchor: options.citationCommentAnchor,
              insertedSpaces: { before: boundary !== "", after: rangeEnd === cursor },
            },
            focusEditorAfterReplace: false,
          }
        : options?.focus === false
          ? { focusEditorAfterReplace: false }
          : undefined,
    );
  };
  const insertComposerTextStable = useStableCallback(insertComposerText);
  const insertAttachmentReferences = (
    references: ReadonlyArray<ComposerContextReference>,
    selection?: {
      start: number;
      end: number;
    },
    pendingInsertion?: ComposerAttachmentInsertion,
    focus = true,
  ): boolean => {
    if (references.length === 0) return false;
    // Question answers carry attachments beside the answer, never as chips. Falling back to
    // the thread prompt here would hide the file behind a reference the question never shows.
    if (questionAttachmentTarget) return false;
    return insertAttachmentReferencesForDraft({
      target: composerDraftTarget,
      liveAttachmentTargetKey: attachmentTargetKeyRef.current,
      references,
      insertReferences: () => {
        if (pendingInsertion?.insert(references)) return true;
        if (selection) {
          const edit = inlineContextReferenceReplacement(promptRef.current, selection, references);
          return applyPromptReplacementStable(edit.start, edit.end, edit.text, {
            focusEditorAfterReplace: focus,
          });
        }
        const text = references.map(formatInlineContextReference).join(" ");
        const inserted = insertComposerTextStable(`${text} `, "cursor", {
          ensureLeadingBoundary: true,
          focus,
        });
        if (!inserted) {
          setPrompt(ensureInlineContextReferences(promptRef.current, references));
        }
        return true;
      },
    });
  };
  const { addComposerAttachments, stageComposerAttachments, removeComposerImage, foldPastedText } =
    useComposerAttachmentIntake({
      activeThreadId,
      activePendingProgress,
      activePendingIsResponding,
      pendingUserInputs,
      supportsQuestionAttachments,
      isLiteralPendingAnswer,
      projectSelectionRequired,
      questionAttachmentTarget,
      attachmentTargetKey,
      attachmentDraftTarget,
      fileStagingLimit,
      indirectUploadRoute,
      existingAttachmentNames: activeEditingQueuedAttachments?.map(
        ({ attachment }) => attachment.name,
      ),
      promptRef,
      composerImagesRef,
      composerFilesRef,
      composerEditorRef,
      isRevertingCheckpointRef,
      setThreadError,
      countReservedAttachments,
      addComposerImage,
      addComposerImagesToDraft,
      addComposerFilesToDraft,
      removeComposerImageFromDraft,
      insertAttachmentReferences,
    });
  const addComposerAttachmentsAndFocus = (files: File[]) => {
    const draftKey = attachmentTargetKeyRef.current;
    focusAfterComposerAttachmentPick({
      add: () => addComposerAttachments(files),
      targetKey: draftKey,
      currentTargetKey: () => attachmentTargetKeyRef.current,
      isMounted: () => composerFormRef.current !== null,
      focus: focusComposer,
    });
  };
  const onComposerCommandKeyStable = useStableCallback(onComposerCommandKey);
  const isPathQueryActiveStable = useStableCallback(
    () => resolveActiveComposerTrigger().trigger?.kind === "path",
  );
  const insertComposerTextAtEnd: ChatComposerHandle["insertTextAtEnd"] = (text, options) => {
    const inserted = insertComposerText(text, "end", options);
    if (inserted && isComposerCollapsedMobile) {
      // Reveal the mobile editor before its focus frame.
      expandMobileComposer();
    }
    return inserted;
  };
  const insertComposerTextAtEndStable = useStableCallback(insertComposerTextAtEnd);
  const [folderPickerTarget, setFolderPickerTarget] = useState<string | null>(null);
  const [windowHandoffTarget, setWindowHandoffTarget] = useState<string | null>(null);
  if (windowHandoffTarget !== null && windowHandoffTarget !== attachmentTargetKey)
    setWindowHandoffTarget(null);
  const isLocalFolderTarget = folderDropTarget({ environmentId, primaryEnvironmentId }) === "local";
  const addComposerFolderPath = (path: string) => {
    const inserted = insertComposerTextAtEndStable(`${serializeComposerFileLink(path)} `, {
      ensureLeadingBoundary: true,
    });
    if (!inserted) {
      toastManager.add({
        type: "error",
        title: translateCurrent("Unable to add folder"),
        description: translateCurrent("The composer is busy; try again once it is ready."),
      });
    }
    return inserted;
  };
  const addComposerFolders = (folders: File[]) => {
    const target = folderDropTarget({
      environmentId,
      primaryEnvironmentId,
    });
    if (target === "remote") {
      toastManager.add({
        type: "error",
        title: translateCurrent("Folders must be referenced by their local filesystem path"),
      });
      return;
    }
    let insertedAny = false;
    for (const folder of folders) {
      const path = resolveDroppedFolderPath(folder, window.coxDesktop?.getPathForFile);
      if (path === null) {
        toastManager.add({
          type: "error",
          title: translateCurrent('Couldn\'t get the path of "{name}"', { name: folder.name }),
          description: translateCurrent("Type the folder path with @ instead."),
        });
        continue;
      }
      if (!addComposerFolderPath(path)) break;
      insertedAny = true;
    }
    if (!insertedAny) focusComposer();
  };
  const addComposerFoldersStable = useStableCallback(addComposerFolders);
  const interceptSecretPaste = (clipboard: DataTransfer, plain: string, literal: boolean) => {
    const remaining = stagePastedKeys(attachmentTargetKey, plain, promptRef.current);
    if (remaining !== null || literal || !clipboard.types.includes("text/html")) return remaining;
    const restored = importPastedComposerText(clipboard);
    return restored === plain
      ? null
      : stagePastedKeys(attachmentTargetKey, restored, promptRef.current);
  };
  const onComposerPaste = (event: React.ClipboardEvent<HTMLElement>, inCodeBlock: boolean) => {
    const { files, folders } = splitTransferredFiles(event.clipboardData);
    const plainText = event.clipboardData.getData("text/plain");
    const bypassAutoAttachment = consumePasteAsTextShortcut(pasteAsTextShortcutUntilRef);
    const plainTextOnly = bypassAutoAttachment || inCodeBlock || isLiteralPendingAnswer;
    const remaining = interceptSecretPaste(event.clipboardData, plainText, plainTextOnly);
    if (remaining !== null) {
      event.preventDefault();
      event.stopPropagation();
      if (remaining) insertComposerText(remaining, "cursor");
      return;
    }
    const pastedContextFragment = !plainTextOnly
      ? readPastedComposerContext(event.clipboardData)
      : null;
    const pastedContext = (pastedContextFragment?.records.length ?? 0) > 0;
    const pastedContextHasFiles = Boolean(
      pastedContextFragment?.records.some(
        (record) => record.kind === "image" || record.kind === "file",
      ),
    );
    const canAttachFiles = !pastedContextHasFiles && activeThreadId !== null && files.length > 0;
    const htmlImageContent =
      canAttachFiles && plainText.length > 0
        ? clipboardHtmlImageContent(event.clipboardData.getData("text/html"))
        : "none";
    if (
      folders.length > 0 ||
      (canAttachFiles &&
        !pastedContext &&
        shouldHandleComposerAttachmentPaste({
          files,
          plainText,
          bypassAutoAttachment,
          htmlIsOnlyImage: htmlImageContent === "only-image",
        }))
    ) {
      event.preventDefault();
      event.stopPropagation();
      if (folders.length > 0) addComposerFoldersStable(folders);
      if (files.length > 0) {
        void addComposerAttachments(files, { skipImageInlineChip: bypassAutoAttachment });
      }
      return;
    }
    const imagesBesideText = imagesToAttachBesidePastedText({
      files: pastedContextHasFiles ? [] : files,
      plainText,
      bypassAutoAttachment,
      htmlHasImageAndText:
        htmlImageContent === "image-and-text" ||
        (pastedContext && htmlImageContent === "only-image"),
    });
    if (imagesBesideText.length > 0) void addComposerAttachments(imagesBesideText);
    if (pastedContext) {
      if (files.length > 0) {
        const text = importPastedComposerText(event.clipboardData, importContextFragmentStable);
        if (!foldPastedText(text, bypassAutoAttachment)) insertComposerText(text, "cursor");
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    const text = plainTextOnly ? plainText : importPastedComposerText(event.clipboardData);
    if (inCodeBlock || !foldPastedText(text, bypassAutoAttachment)) {
      return plainTextOnly;
    }
    event.preventDefault();
    event.stopPropagation();
  };
  // The editor is memoized; fresh closures here re-render it on every parent
  // render, which during a stream is every delta.
  const onComposerPasteStable = useStableCallback(onComposerPaste);
  const insertContextReferencesAtCaret = (
    references: ReadonlyArray<ComposerContextReference>,
  ): boolean =>
    insertComposerText(`${references.map(formatInlineContextReference).join(" ")} `, "cursor", {
      ensureLeadingBoundary: true,
    });
  const insertContextReferencesAtCaretStable = useStableCallback(insertContextReferencesAtCaret);
  const setContextInsertionHandler = useComposerDraftStore(
    (store) => store.setContextInsertionHandler,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this composer's context insertion handler in the draft store for the current target
  useEffect(() => {
    return setContextInsertionHandler(composerDraftTarget, insertContextReferencesAtCaretStable);
  }, [composerDraftTarget, insertContextReferencesAtCaretStable, setContextInsertionHandler]);
  // Capture drops before the editor; mention handlers own native propagation and moves.
  const composerMentionDragHandlers = makeComposerMentionDragHandlers({
    insertMentionAtEnd: (text) =>
      insertComposerTextAtEndStable(text, { ensureLeadingBoundary: true }),
    insertPullRequestAtEnd: (pullRequest) => {
      const comment = buildPullRequestReferenceContext(pullRequest);
      const inserted = insertComposerTextAtEndStable(
        `${formatInlineContextReference(reviewCommentContextReference(comment))} `,
        { ensureLeadingBoundary: true },
      );
      if (inserted) {
        addComposerDraftReviewComment(composerDraftTarget, comment, { appendReference: false });
      }
      return inserted;
    },
    setDragActive: setIsDragOverComposer,
    onInsertRejected: () => {
      toastManager.add({
        type: "error",
        title: translateCurrent("Unable to add to chat"),
        description: translateCurrent("The composer is busy; try again once it is ready."),
      });
    },
  });
  const attachDroppedThreadFile = useEffectEvent((file: File) => addComposerAttachments([file]));
  const importDroppedThread = useEffectEvent(
    async (ref: ScopedThreadRef, isActive: () => boolean) => {
      const targetKey = attachmentTargetKey;
      pendingDraftWork.begin(targetKey);
      const loadingToast = toastManager.add({
        type: "loading",
        title: translateCurrent("Loading thread context…"),
        timeout: 0,
        data: { threadRef: routeThreadRef, hideCopyButton: true },
      });
      const importResult = await settlePromise(() =>
        importComposerThreadAttachment({
          targetKey,
          pendingImports: pendingThreadImportsRef.current,
          countReservedAttachments: countReservedAttachmentsStable,
          load: async () => {
            const result = await loadThreadTranscript({
              environmentId: ref.environmentId,
              input: { threadId: ref.threadId },
            });
            if (result._tag !== "Success") {
              throw squashAtomCommandFailure(result);
            }
            return threadContextAttachment(ref.environmentId, result.value);
          },
          isActive,
          attach: attachDroppedThreadFile,
          onLimitReached: () => {
            if (activeThreadId) {
              setThreadError(
                activeThreadId,
                translateCurrent("You can attach up to {count} files per message.", {
                  count: PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
                }),
              );
            }
          },
        }),
      );
      if (importResult._tag === "Failure" && isActive()) {
        const error = squashAtomCommandFailure(importResult);
        toastManager.add({
          type: "error",
          title: translateCurrent("Unable to read the dropped thread"),
          description:
            isEnvironmentRequestInvalidError(error) &&
            error.reason === "thread_transcript_too_large"
              ? translateCurrent(
                  "This thread exceeds the attachment size limit. Try a shorter thread.",
                )
              : translateCurrent(
                  "Check that its environment is connected and up to date, then try again.",
                ),
        });
      }
      toastManager.close(loadingToast);
      pendingDraftWork.end(targetKey);
    },
  );
  useThreadContextDrop(composerFormRef, environmentId, attachmentTargetKey, (refs, isActive) => {
    const records = refs.flatMap((ref) => {
      if (ref.environmentId !== environmentId) {
        void importDroppedThread(
          ref,
          () => isActive() && attachmentTargetKeyRef.current === attachmentTargetKey,
        );
        return [];
      }
      const shell = readThreadShell(ref);
      return shell ? [threadContextRecord(ref, shell.title)] : [];
    });
    if (records.length === 0) return;
    if (questionAttachmentTarget !== null) {
      const canAnswer =
        canOperateThread &&
        !activePendingIsResponding &&
        activePendingProgress?.activeQuestion?.allowCustomAnswer !== false;
      const text = `${records
        .map((record) => formatInlineContextReference(threadContextReference(record)))
        .join(" ")} `;
      const snapshot = readComposerSnapshotStable();
      const cursor = snapshot.expandedCursor;

      const inserted =
        canAnswer &&
        applyPromptReplacementStable(
          cursor,
          extendReplacementRangeForTrailingSpace(snapshot.value, cursor, text),
          `${leadingBoundary(snapshot.value, cursor)}${text}`,
        );
      if (!inserted) {
        toastManager.add({
          type: "error",
          title: translateCurrent("Unable to add thread"),
          description: translateCurrent("The composer is busy; try again once it is ready."),
        });
        return;
      }
      addComposerDraftThreadContexts(questionAttachmentTarget, records, {
        appendReference: false,
      });
      if (isComposerCollapsedMobile) expandMobileComposerStable();
    } else {
      addComposerDraftThreadContexts(composerDraftTarget, records);
    }
  });
  const onComposerMentionDragLeaveCapture = (event: React.DragEvent<HTMLFormElement>) => {
    if (!dataTransferHasComposerMention(event.dataTransfer.types)) return;
    event.stopPropagation();
    const nextTarget = event.relatedTarget;
    if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) return;
    setIsDragOverComposer(false);
  };
  // Escape can cancel without dragleave; clear highlights on bubbling dragend.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window dragend listener clears the drop highlight when a drag is cancelled without dragleave
  useEffect(() => {
    if (!isDragOverComposer) return;
    const onWindowDragEnd = () => {
      setIsDragOverComposer(false);
    };
    window.addEventListener("dragend", onWindowDragEnd);
    return () => window.removeEventListener("dragend", onWindowDragEnd);
  }, [isDragOverComposer]);
  const handleInterruptPrimaryAction = () => {
    void onInterrupt();
  };
  const handleInterruptPrimaryActionStable = useStableCallback(handleInterruptPrimaryAction);
  const handleImplementPlanInNewThreadPrimaryAction = () => {
    void onImplementPlanInNewThread();
  };
  const handleImplementPlanInNewThreadPrimaryActionStable = useStableCallback(
    handleImplementPlanInNewThreadPrimaryAction,
  );
  const scheduleComposerCollapseCheck = () => {
    if (!isMobileViewport || mobileComposerExpandInFlightRef.current) {
      return;
    }
    if (composerBlurFrameRef.current !== null) {
      window.cancelAnimationFrame(composerBlurFrameRef.current);
    }
    composerBlurFrameRef.current = window.requestAnimationFrame(() => {
      composerBlurFrameRef.current = null;
      if (mobileComposerExpandInFlightRef.current) {
        return;
      }
      const composerSurface = composerSurfaceRef.current;
      const composerForm = composerFormRef.current;
      const activeElement = document.activeElement;
      if (isInsideRestingComposerControlScope(activeElement)) {
        return;
      }
      if (
        activeElement instanceof Node &&
        ((composerSurface && composerSurface.contains(activeElement)) ||
          (composerForm && composerForm.contains(activeElement)))
      ) {
        return;
      }
      setIsComposerFocused(false);
    });
  };
  const scheduleComposerCollapseCheckStable = useStableCallback(scheduleComposerCollapseCheck);
  // Question dismissal unmounts focused controls without firing blur.
  const activePendingUserInputRequestId = activePendingUserInput?.requestId ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- schedules the collapse check after a dismissed question unmounts focused controls without a blur
  useEffect(() => {
    if (activePendingUserInputRequestId !== null) return;
    scheduleComposerCollapseCheckStable();
  }, [activePendingUserInputRequestId, scheduleComposerCollapseCheckStable]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels pending blur and mobile expand animation frames when the composer unmounts
  useEffect(() => {
    return () => {
      if (composerBlurFrameRef.current !== null) {
        window.cancelAnimationFrame(composerBlurFrameRef.current);
      }
      if (mobileComposerExpandFrameRef.current !== null) {
        window.cancelAnimationFrame(mobileComposerExpandFrameRef.current);
      }
      if (mobileComposerExpandReleaseFrameRef.current !== null) {
        window.cancelAnimationFrame(mobileComposerExpandReleaseFrameRef.current);
      }
    };
  }, []);
  const openModelPicker = () => {
    if (composerControlsHidden) {
      if (composerBlurFrameRef.current !== null) {
        window.cancelAnimationFrame(composerBlurFrameRef.current);
        composerBlurFrameRef.current = null;
      }
      setIsComposerFocused(true);
    }
    setIsComposerModelPickerOpen(true);
  };
  const openModelPickerStable = useStableCallback(openModelPicker);
  const composerBelongsToThread = (threadRef: ScopedThreadRef) =>
    threadRef.environmentId === environmentId && threadRef.threadId === activeThreadId;
  useImperativeHandle(
    composerRef,
    () => ({
      openTeam: openTeamStable,
      ownerDocument: () => composerFormRef.current?.ownerDocument ?? document,
      focusAtEnd: () => {
        composerEditorRef.current?.focusAtEnd();
      },
      focusAt: (cursor: number) => {
        composerEditorRef.current?.focusAt(cursor);
      },
      addDroppedFiles: addComposerAttachmentsAndFocus,
      attachFilesToThread: (threadRef, files, options) => {
        if (!composerBelongsToThread(threadRef)) return null;
        const draftKey = attachmentTargetKeyRef.current;
        return stageComposerAttachments(files, options).then(({ inserted, staged }) => {
          // Intake can finish after a switch to another chat; leave that chat's caret alone.
          const sameDraft = attachmentTargetKeyRef.current === draftKey;
          if (!inserted && sameDraft && options?.focus !== false) focusComposer();
          return staged > 0;
        });
      },
      getAttachmentTargetKey: () => attachmentTargetKeyRef.current,
      attachmentLimitFor: (threadRef, file) => {
        if (!composerBelongsToThread(threadRef)) return null;
        // Images are compressed during intake, so only the app ceiling applies before reading.
        if (classifyComposerAttachmentFile(file) !== "file") {
          return { maxBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES, indirectRoute: null };
        }
        return fileStagingLimit === null
          ? { error: t("This server does not support file attachments.") }
          : { maxBytes: fileStagingLimit, indirectRoute: indirectUploadRoute };
      },
      addDroppedFolders: addComposerFoldersStable,
      hasPendingAttachments: () =>
        countPreparingComposerImages(attachmentTargetKey) > 0 ||
        pendingDraftWork.has(attachmentTargetKey),
      insertTextAtEnd: insertComposerTextAtEndStable,
      pasteTextAtEnd: (clipboardData, options) => {
        if (activePendingIsResponding || isChoiceOnlyPendingQuestion || projectSelectionRequired)
          return false;
        const shortcutArmed = consumePasteAsTextShortcut(pasteAsTextShortcutUntilRef);
        const bypassAutoAttachment = options?.bypassAutoAttachment === true || shortcutArmed;
        const plain = clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");
        const remaining = interceptSecretPaste(
          clipboardData,
          plain,
          bypassAutoAttachment || isLiteralPendingAnswer,
        );
        if (remaining !== null) {
          if (remaining) insertComposerTextAtEndStable(remaining);
          return true;
        }
        if (composerEditorRef.current?.pasteAtCodeBlockEnd(plain)) return true;
        if (
          !bypassAutoAttachment &&
          !isLiteralPendingAnswer &&
          readPastedComposerContext(clipboardData)?.records.length
        ) {
          return insertComposerTextAtEndStable(plain, { clipboardData });
        }
        const text =
          bypassAutoAttachment || isLiteralPendingAnswer
            ? plain
            : importPastedComposerText(clipboardData);
        const promptLength = promptRef.current.length;
        if (
          !foldPastedText(text, bypassAutoAttachment, {
            start: promptLength,
            end: promptLength,
          })
        ) {
          return insertComposerTextAtEndStable(text);
        }
        focusComposer();
        return true;
      },
      citeAssistantText: (citation, sourceAnchor) =>
        insertComposerTextStable(
          formatAssistantCitationForComposer(citation, citation.comment),
          "cursor",
          {
            ensureLeadingBoundary: true,
            ...(sourceAnchor ? { citationCommentAnchor: sourceAnchor } : {}),
          },
        ),
      openModelPicker: openModelPickerStable,
      stepReasoningEffort: (direction) => {
        if (noProviderAvailable || pendingUserInputs.length > 0 || isEditingQueuedMessage) {
          return;
        }
        const change = getComposerReasoningStep({
          provider: selectedProvider,
          instanceId: selectedInstanceId,
          model: selectedModel,
          models: selectedProviderModels,
          modelOptions: composerModelOptions?.[selectedInstanceId],
          reportedModelSelection,
          prompt: promptRef.current,
          cursor: readComposerSnapshotStable().expandedCursor,
          planModeEnabled: settings.planModeEnabled,
          direction,
        });
        if (!change) return;
        useComposerDraftStore
          .getState()
          .setProviderModelOptions(composerDraftTarget, selectedProvider, change.modelOptions, {
            instanceId: selectedInstanceId,
            model: selectedModel,
            persistSticky: true,
          });
        if (change.prompt !== promptRef.current) {
          applyPromptReplacementStable(0, promptRef.current.length, change.prompt, {
            expandedCursorAfterReplace: change.cursor,
          });
        }
      },
      toggleModelPicker: () => {
        if (isComposerModelPickerOpen) {
          setIsComposerModelPickerOpen(false);
        } else {
          openModelPickerStable();
        }
      },
      openControl: (command) => {
        if (composerBlurFrameRef.current !== null) {
          window.cancelAnimationFrame(composerBlurFrameRef.current);
          composerBlurFrameRef.current = null;
        }
        flushSync(() => setIsComposerFocused(true));
        const shell = composerFormRef.current?.closest('[data-slot="composer-shell"]');
        const trigger = Array.from(
          shell?.querySelectorAll<HTMLButtonElement>(
            `button[data-composer-shortcut~="${command}"]:not(:disabled)`,
          ) ?? [],
        ).find(
          (element) =>
            !element.closest("[inert]") && element.checkVisibility({ visibilityProperty: true }),
        );
        if (!trigger) return;
        if (trigger.getAttribute("aria-expanded") !== "true") closeOpenPopups();
        trigger.focus({ preventScroll: true });
        if (command === "composer.mode") markOpenToPermissions(trigger);
        if (command === "composer.effort") markOpenToEffort(trigger);
        trigger.click();
      },
      compactContext: compactThreadContextStable,
      isModelPickerOpen: () => isComposerModelPickerOpen,
      isRightPanelOpen: () =>
        selectThreadRightPanelState(
          useRightPanelStore.getState().byThreadKey,
          activeThreadId ? { environmentId, threadId: activeThreadId } : null,
        ).isOpen,
      isCaretAtStart: () => {
        const range = composerEditorRef.current?.readSelectionRange();
        return range !== undefined && range.start === 0 && range.end === 0;
      },
      readSnapshot: () => {
        return readComposerSnapshotStable();
      },
      resetCursorState: (options?: {
        cursor?: number;
        prompt?: string;
        detectTrigger?: boolean;
      }) => {
        const promptForState = options?.prompt ?? promptRef.current;
        const cursor = clampCollapsedComposerCursor(
          promptForState,
          options?.cursor ?? 0,
          isLiteralPendingAnswer,
        );
        setComposerHighlightedItemId(null);
        setComposerCursor(cursor);
        resetComposerTrigger(
          options?.detectTrigger && !isLiteralPendingAnswer
            ? detectComposerTrigger(
                promptForState,
                expandCollapsedComposerCursor(promptForState, cursor),
              )
            : null,
        );
      },
      addTerminalContext: (selection: TerminalContextSelection) => {
        if (!activeThread || isChoiceOnlyPendingQuestion || isLiteralPendingAnswer) return;
        const snapshot = readComposerSnapshotStable();
        const context = {
          id: randomUUID(),
          threadId: activeThread.id,
          createdAt: new Date().toISOString(),
          ...selection,
        };
        const insertion = insertInlineContextReference(
          snapshot.value,
          snapshot.expandedCursor,
          terminalContextReference(context),
        );
        const nextCollapsedCursor = collapseExpandedComposerCursor(
          insertion.prompt,
          insertion.cursor,
        );
        const inserted = insertComposerDraftTerminalContext(
          composerDraftTarget,
          insertion.prompt,
          context,
          composerTerminalContexts.length,
        );
        if (!inserted) return;
        promptRef.current = insertion.prompt;
        setComposerCursor(nextCollapsedCursor);
        setComposerTrigger(detectComposerTrigger(insertion.prompt, insertion.cursor));
        window.requestAnimationFrame(() => {
          composerEditorRef.current?.focusAt(nextCollapsedCursor);
        });
      },
      getSendContext: () => ({
        answeringPendingUserInput: activePendingProgress !== null,
        shownPendingApprovalIds: pendingApprovals
          .map((approval) => approval.requestId)
          .filter((requestId) => !heldRequestIds.has(requestId)),
        prompt: promptRef.current,
        images: getComposerDraft(attachmentDraftTarget)?.images ?? composerImagesRef.current,
        files: getComposerDraft(attachmentDraftTarget)?.files ?? composerFilesRef.current,
        terminalContexts: composerTerminalContextsRef.current,
        previewAnnotations: composerPreviewAnnotations,
        reviewComments: composerReviewComments,
        threadContexts: composerThreadContexts,
        environmentContexts: composerEnvironmentContexts,
        selectedPromptEffort,
        selectedModelSelection,
        multipleModelSelections:
          routeKind === "draft" && multipleModelSelections !== null
            ? multipleModelSelections.map((selection) =>
                selection.instanceId === selectedModelSelection.instanceId &&
                selection.model === selectedModelSelection.model
                  ? selectedModelSelection
                  : selection,
              )
            : null,
        providerAvailable:
          multipleModelSelections !== null ||
          (!noProviderAvailable && providerSendBlockReason === null),
        selectedProvider,
        selectedModel,
        selectedProviderModels,
        interactionMode,
        interactionModeEnabled: planModeUiEnabled,
      }),
      setMultipleModelSelections,
      validateProviderInput: (providerInput: string) => {
        const validationMessage = getComposerSubmissionValidationMessage({
          prompt: promptRef.current,
          supportsImages: selectedProviderModels.find((model) => model.slug === selectedModel)
            ?.capabilities?.supportsImages,
          imageCount: composerImagesRef.current.length,
          providerInput,
          submissionTarget: "provider-turn",
        });
        providerInputRejectedRef.current = validationMessage !== null;
        setProviderInputSubmissionError(validationMessage);
        return validationMessage === null;
      },
    }),
    [
      activeThread,
      addComposerAttachments,
      addComposerFoldersStable,
      foldPastedText,
      attachmentDraftTarget,
      composerDraftTarget,
      getComposerDraft,
      composerModelOptions,
      isEditingQueuedMessage,
      composerCursor,
      activePendingProgress,
      pendingApprovals,
      heldRequestIds,
      composerTerminalContexts,
      insertComposerDraftTerminalContext,
      insertComposerTextStable,
      insertComposerTextAtEndStable,
      promptRef,
      composerImagesRef,
      composerFilesRef,
      composerTerminalContextsRef,
      composerPreviewAnnotations,
      composerReviewComments,
      composerThreadContexts,
      composerEnvironmentContexts,
      focusComposer,
      environmentId,
      primaryEnvironmentId,
      isChoiceOnlyPendingQuestion,
      isLiteralPendingAnswer,
      pendingUserInputs.length,
      projectSelectionRequired,
      applyPromptReplacementStable,
      isComposerModelPickerOpen,
      openModelPickerStable,
      openTeamStable,
      readComposerSnapshotStable,
      resetComposerTrigger,
      setComposerTrigger,
      selectedModel,
      selectedInstanceId,
      reportedModelSelection,
      settings.planModeEnabled,
      indirectUploadRoute,
      selectedModelSelection,
      multipleModelSelections,
      setMultipleModelSelections,
      routeKind,
      noProviderAvailable,
      providerSendBlockReason,
      selectedPromptEffort,
      selectedProvider,
      selectedProviderModels,
      interactionMode,
      planModeUiEnabled,
      compactThreadContextStable,
    ],
  );
  // Built outside the form's JSX so typing, which rebuilds that JSX, leaves them cached.
  const composerAttachmentMediaRow =
    !isComposerCollapsedMobile &&
    (composerVideos.length > 0 ||
      standaloneImages.length > 0 ||
      preparingComposerImages.length > 0) ? (
      <ComposerAttachmentMediaRow
        images={composerImages}
        expandedImages={standaloneImages}
        preparingImages={preparingComposerImages}
        videos={composerVideos}
        nonPersistedImageIds={nonPersistedComposerImageIds}
        supportsAttachmentUploads={supportsAttachmentUploads}
        maxFileAttachmentBytes={maxFileAttachmentBytes}
        environmentId={environmentId}
        attachmentDraftTarget={attachmentDraftTarget}
        canOperateThread={canOperateThread}
        onSaveImageEdit={saveComposerImageEditStable}
        onExpandImage={onExpandImage}
        onFileOpen={onFileOpen}
        onRemoveImage={removeComposerImage}
        onRemoveFile={removeComposerFileFromDraft}
      />
    ) : null;
  const composerAttachmentFileList =
    !isComposerCollapsedMobile && composerOtherFiles.length > 0 ? (
      <ComposerAttachmentFileList
        files={composerOtherFiles}
        resolvedTheme={resolvedTheme}
        supportsAttachmentUploads={supportsAttachmentUploads}
        maxFileAttachmentBytes={maxFileAttachmentBytes}
        fileStagingLimit={fileStagingLimit}
        environmentId={environmentId}
        attachmentDraftTarget={attachmentDraftTarget}
        canOperateThread={canOperateThread}
        onPreviewFile={setPreviewFileId}
        onRemoveFile={removeComposerFileFromDraft}
      />
    ) : null;
  const listComputerHandoffWindows = isLocalFolderTarget
    ? window.coxDesktop?.listComputerHandoffWindows
    : undefined;
  const previewComputerHandoffWindow = isLocalFolderTarget
    ? window.coxDesktop?.previewComputerHandoffWindow
    : undefined;
  const composerAttachButton = showComposerAttachAction ? (
    <>
      <ComposerAttachButton
        onDispatchTeam={canDispatchTeam ? () => openTeam() : undefined}
        onAddSecret={secretAvailable ? () => setSecretTarget(attachmentTargetKey) : undefined}
        onPickFiles={addComposerAttachmentsAndFocus}
        onPickFolder={
          isLocalFolderTarget ? () => setFolderPickerTarget(attachmentTargetKey) : undefined
        }
        onPickWindow={
          listComputerHandoffWindows && previewComputerHandoffWindow
            ? () => setWindowHandoffTarget(attachmentTargetKey)
            : undefined
        }
      />
      {listComputerHandoffWindows &&
      previewComputerHandoffWindow &&
      windowHandoffTarget === attachmentTargetKey ? (
        <ComposerWindowHandoff
          key={attachmentTargetKey}
          bridge={{ listComputerHandoffWindows, previewComputerHandoffWindow }}
          onClose={() => setWindowHandoffTarget(null)}
          onAttach={async (file) => {
            if (windowHandoffTarget !== attachmentTargetKeyRef.current) return false;
            return addComposerAttachments([file]);
          }}
        />
      ) : null}
      {isLocalFolderTarget && folderPickerTarget === attachmentTargetKey ? (
        <ComposerFolderPicker
          environmentId={environmentId}
          cwd={gitCwd}
          onClose={() => setFolderPickerTarget(null)}
          onPick={(path) => {
            if (folderPickerTarget !== attachmentTargetKeyRef.current) return;
            if (addComposerFolderPath(path)) setFolderPickerTarget(null);
          }}
        />
      ) : null}
    </>
  ) : null;
  // Resolved outside the footer's JSX: inline, the prompt becomes a dependency of the whole footer and every typed character rebuilds it.
  const alternateSendShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "composer.sendAlternate",
    {
      context: {
        composerFocus: true,
        draftThreadRoute: routeKind === "draft",
        turnRunning: true,
        composerRequiresModifier: composerRequiresModifier(settings.sendShortcut, prompt),
      },
    },
  );
  const stopShortcutLabel = backgroundThread
    ? null
    : shortcutLabelForCommand(keybindings, "thread.stop", {
        context: { composerEmpty: true, turnRunning: true },
      });
  // Keep wide plan and history actions in the footer so they don't squeeze the editor.
  const inlinePhoneActions =
    compactPhone && !composerFooterHasWideActions && props.resumeCompactionTokens === null;
  const primaryActions = (
    <ComposerFooterPrimaryActions
      compact={isComposerPrimaryActionsCompact}
      canOperateThread={canOperateThread}
      activeContextWindow={settings.contextWindowMeterEnabled ? activeContextWindow : null}
      reserveContextWindowMeter={reserveContextWindowMeter}
      activeThreadModelDisplayName={activeThreadModelDisplayName}
      pendingAction={pendingPrimaryAction}
      isRunning={(phase === "running" || phase === "connecting") && !draftRunsLocally}
      canInterrupt={canInterrupt}
      followUpBehavior={followUpBehavior}
      canSteer={canSteer}
      alternateShortcutLabel={alternateSendShortcutLabel}
      stopShortcutLabel={stopShortcutLabel}
      showPlanFollowUpPrompt={pendingUserInputs.length === 0 && showPlanFollowUpPrompt}
      promptHasText={prompt.trim().length > 0}
      isSendBusy={isSendBusy}
      isSendHeld={composerSendHeld}
      sendDisabledReason={unavailableReason ?? sendDisabledReason}
      isEnvironmentUnavailable={environmentUnavailable !== null}
      isPreparingWorktree={isPreparingWorktree}
      hasSendableContent={
        composerSendState.hasSendableContent || preparingComposerImages.length > 0
      }
      canResume={showResumeAction}
      preserveComposerFocusOnPointerDown={isMobileViewport}
      isEditingQueuedMessage={isEditingQueuedMessage}
      onSubmitMessage={handleSubmitMessageStable}
      onDispatchMessage={handleDispatchMessageStable}
      onResume={onResume}
      onPreviousPendingQuestion={onPreviousActivePendingUserInputQuestion}
      onInterrupt={handleInterruptPrimaryActionStable}
      onImplementPlanInNewThread={handleImplementPlanInNewThreadPrimaryActionStable}
      compactBeforeSendTokens={props.resumeCompactionTokens}
      keepFullHistory={props.keepFullHistory}
      onToggleKeepFullHistory={props.onToggleKeepFullHistory}
      compactDisabled={compactDisabled || noProviderAvailable || isSendBusy}
      compactDisabledReason={resolvedCompactDisabledReason}
      {...(compactCommandAvailable ? { onCompactContext: compactThreadContextStable } : {})}
    />
  );
  const composerForm = (
    <form
      ref={composerFormRef}
      onKeyDownCapture={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing || !composerSendHeld) return;
        event.preventDefault();
        event.stopPropagation();
        cancelHeldComposerSend(attachmentTargetKey);
      }}
      onSubmit={submitComposerStable}
      onFocusCapture={(event) => {
        const activeElement = event.target;
        if (
          activeElement instanceof Element &&
          activeElement.closest('[data-testid="composer-editor"]')
        ) {
          onTypingGuardFocus();
        }
        if (composerControlsCollapsed && isInsideRestingComposerControlScope(activeElement)) {
          return;
        }
        if (isInsideCollapsedComposerControls(activeElement)) {
          return;
        }
        if (composerBlurFrameRef.current !== null) {
          window.cancelAnimationFrame(composerBlurFrameRef.current);
          composerBlurFrameRef.current = null;
        }
        setIsComposerFocused(true);
      }}
      onBlurCapture={(event) => {
        if (
          event.target instanceof Element &&
          event.target.closest('[data-testid="composer-editor"]')
        ) {
          pendingPromptHistoryRef.current = null;
          onTypingGuardBlur();
        }
        scheduleComposerCollapseCheck();
      }}
      onDragEnterCapture={(event) => {
        if (isInsideRestingComposerControlScope(event.target)) return;
        composerMentionDragHandlers.onDragEnter(event);
      }}
      onDragOverCapture={(event) => {
        if (isInsideRestingComposerControlScope(event.target)) return;
        composerMentionDragHandlers.onDragOver(event);
      }}
      onDragLeaveCapture={(event) => {
        if (isInsideRestingComposerControlScope(event.target)) return;
        onComposerMentionDragLeaveCapture(event);
      }}
      onDropCapture={(event) => {
        if (isInsideRestingComposerControlScope(event.target)) return;
        composerMentionDragHandlers.onDrop(event);
      }}
      className="mx-auto w-full min-w-0 max-w-(--chat-content-max-width)"
      data-chat-composer-form="true"
      {...threadContextDropTargetProps()}
    >
      <ComposerBanner.Dock>
        <ComposerBanner.Column>
          {composerSendHeld && (
            <div
              role="status"
              className="flex items-center justify-between gap-2 px-3 py-2 text-sm"
            >
              <span>
                {preparingComposerImages.length > 1
                  ? t("Sending once {count} images are ready", {
                      count: preparingComposerImages.length,
                    })
                  : t("Sending once image is ready")}
              </span>
              <Button
                type="button"
                variant="ghost"
                onClick={() => cancelHeldComposerSend(attachmentTargetKey)}
              >
                {t("Cancel send")}
              </Button>
            </div>
          )}
          <ComposerBannerStack items={shelfItems} />
          {showComposerTopDrawer ? (
            <ComposerBanner.Attachment>
              <ComposerBanner.Root data-chat-composer-top-drawer="true" variant="info">
                {pendingUserInputs.length > 0 ? (
                  <ComposerPendingUserInputPanel
                    pendingUserInputs={pendingUserInputs}
                    cwd={gitCwd ?? undefined}
                    threadRef={routeThreadRef}
                    disabled={!canOperateThread}
                    respondingRequestIds={
                      activePendingIsResponding && activePendingUserInput
                        ? [...respondingRequestIds, activePendingUserInput.requestId]
                        : respondingRequestIds
                    }
                    answers={activePendingDraftAnswers}
                    questionIndex={activePendingQuestionIndex}
                    onToggleOption={onSelectActivePendingUserInputOption}
                    onAdvance={onAdvanceActivePendingUserInput}
                    onDismiss={onDismissActivePendingUserInput}
                  />
                ) : !isComposerCollapsedMobile && showPlanFollowUpPrompt && activeProposedPlan ? (
                  <ComposerPlanFollowUpBanner
                    key={activeProposedPlan.id}
                    planTitle={proposedPlanTitle(activeProposedPlan.planMarkdown) ?? null}
                  />
                ) : null}
              </ComposerBanner.Root>
            </ComposerBanner.Attachment>
          ) : null}
        </ComposerBanner.Column>
        <ComposerStashBadge
          count={stashQueue.length}
          menuOpen={isStashMenuOpen}
          pulseKey={stashPulseKey}
          onToggleMenu={toggleStashMenuStable}
        />
      </ComposerBanner.Dock>
      <div className="relative">
        <div
          data-chat-composer-main-surface="true"
          className={composerMainSurfaceClassName(composerProviderState.composerFrameClassName)}
          ref={composerMainSurfaceRef}
          data-inline-resting-controls="true"
        >
          <div
            ref={composerSurfaceRef}
            data-chat-composer-surface="true"
            data-chat-composer-mobile-collapsed={isComposerCollapsedMobile ? "true" : "false"}
            className={cn(
              "rounded-2xl transition-[background-color] duration-200",
              "in-data-[thread-context-over]:bg-accent/45 in-data-[thread-context-over]:ring-1 in-data-[thread-context-over]:ring-inset in-data-[thread-context-over]:ring-primary/70",
              isDragOverComposer ? "bg-accent/45 ring-1 ring-inset ring-primary/70" : null,
              projectSelectionRequired ? "opacity-75" : null,
              composerProviderState.composerSurfaceClassName,
            )}
          >
            {showCollapsedMobilePromptRow ? (
              <div className="flex items-center justify-between gap-2 px-3 py-2">
                <button
                  type="button"
                  data-chat-composer-transition-prompt="true"
                  className={cn(
                    "relative min-w-0 flex-1 bg-transparent p-0 text-left text-sm focus:outline-none after:absolute after:-inset-y-3.5 after:-start-3 after:end-0",
                    prompt.trim() ? "text-foreground" : "text-placeholder",
                  )}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={expandMobileComposerStable}
                  aria-label={t("Expand composer")}
                >
                  <span className="block truncate">
                    {prompt.trim() ||
                      (showProviderUnavailable
                        ? providerHint
                        : (unavailableReason ?? t("Ask anything...")))}
                  </span>
                </button>
                {collapsedComposerImagePreviews}
                {showCollapsedComposerStopAction ? (
                  <StopGenerationButton
                    data-chat-composer-transition-actions="true"
                    className="size-8"
                    disabled={!canOperateThread}
                    onPointerDown={(event) => event.preventDefault()}
                    onStop={handleInterruptPrimaryActionStable}
                  />
                ) : (
                  <button
                    type="button"
                    data-chat-composer-transition-actions="true"
                    className="flex size-8 shrink-0 items-center justify-center rounded-full bg-message-action text-message-action-foreground hover:bg-message-action-hover disabled:opacity-64"
                    disabled={collapsedComposerPrimaryActionDisabled}
                    aria-busy={composerSendHeld || undefined}
                    aria-label={collapsedComposerPrimaryActionLabel}
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={(event) => {
                      event.stopPropagation();
                      if (showResumeAction) onResume();
                      else if (props.resumeCompactionTokens !== null && !props.keepFullHistory)
                        expandMobileComposer();
                      else submitComposer();
                    }}
                  >
                    {showResumeAction ? (
                      <PlayIcon className="size-4 fill-current" aria-hidden="true" />
                    ) : (
                      <svg
                        width="16"
                        height="16"
                        viewBox="0 0 16 16"
                        fill="none"
                        aria-hidden="true"
                      >
                        <path
                          d="M8 3L8 13M8 3L4 7M8 3L12 7"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    )}
                  </button>
                )}
              </div>
            ) : null}

            <div
              ref={(node) => {
                setComposerMenuAnchor(node);
                const stopObserving = observeWrappedPrompt(node);
                return () => {
                  setComposerMenuAnchor(null);
                  stopObserving?.();
                };
              }}
              data-chat-composer-body="true"
              className={cn(
                "relative px-4 pb-2",
                "pt-3.5 sm:pt-4",
                isComposerCollapsedMobile && "hidden",
              )}
            >
              {isStashMenuOpen && !composerMenuOpen && (
                <ComposerCommandMenuLayer anchor={composerMenuAnchor} canOverflowTop>
                  <ComposerStashMenu
                    environmentId={environmentId}
                    composerFormRef={composerFormRef}
                    entries={stashQueue}
                    stashShortcutLabel={shortcutLabelForCommand(keybindings, "composer.stash", {
                      context: {
                        terminalFocus: false,
                        terminalOpen,
                        modelPickerOpen: false,
                      },
                    })}
                    onRestore={restoreStashEntryStable}
                    onDelete={deleteStashEntryStable}
                    onClose={closeStashMenu}
                  />
                </ComposerCommandMenuLayer>
              )}

              <div role="status" aria-atomic="true" className="sr-only">
                {composerSuggestionsVisible && composerMenuItems.length === 0
                  ? isComposerMenuLoading
                    ? composerTriggerKind === "pull-request"
                      ? t("Finding pull request...")
                      : composerTriggerKind === "skill" || composerTriggerKind === "slash-command"
                        ? t("Searching workspace skills...")
                        : t("Searching workspace files...")
                    : composerMenuEmptyState
                  : ""}
              </div>
              <DeferredComposerCommandMenuLayer
                open={composerSuggestionsVisible}
                anchor={composerMenuAnchor}
              >
                <ComposerCommandMenu
                  listId={composerSuggestionListId}
                  composerFormRef={composerFormRef}
                  items={composerMenuItems}
                  resolvedTheme={resolvedTheme}
                  isLoading={isComposerMenuLoading}
                  triggerKind={composerTriggerKind}
                  emptyStateText={composerMenuEmptyState}
                  activeItemId={activeComposerMenuItem?.id ?? null}
                  onHighlightedItemChange={onComposerMenuItemHighlightedStable}
                  onSelect={onSelectComposerItemStable}
                  onDismiss={onDismissComposerMenuStable}
                />
              </DeferredComposerCommandMenuLayer>

              {!isComposerCollapsedMobile &&
                activeEditingQueuedAttachments !== null &&
                activeEditingQueuedAttachments.length > 0 && (
                  <ComposerQueuedAttachmentRow
                    attachments={activeEditingQueuedAttachments}
                    onRemove={onRemoveEditingQueuedAttachment}
                  />
                )}

              {composerAttachmentMediaRow}

              {composerAttachmentFileList}
              {pendingKeys.length > 0 && (
                <PastedSecretChips
                  key={JSON.stringify([environmentId, activeProjectId, attachmentTargetKey])}
                  owner={attachmentTargetKey}
                  save={
                    canSecure
                      ? async (source) => {
                          const result = await saveSecret({
                            environmentId,
                            input: { projectId: activeProjectId, ...source },
                          });
                          return result._tag === "Success" ? result.value.ref : null;
                        }
                      : null
                  }
                  insert={(text) =>
                    insertComposerTextAtEndStable(text, { ensureLeadingBoundary: true })
                  }
                />
              )}

              {(selectedProvider === "omo" || selectedProvider === "omp") &&
              multipleModelSelections === null &&
              canOperateThread &&
              !isComposerCollapsedMobile &&
              !isEditingQueuedMessage &&
              !isComposerApprovalState &&
              !activePendingProgress ? (
                <div
                  data-composer-workflows=""
                  className={`flex flex-wrap ${compactPhone ? "gap-2" : "gap-1.5 pb-1.5"}`}
                >
                  <ProviderWorkflowStarter
                    provider={selectedProvider === "omp" ? "omp" : "omo"}
                    value={composerDraft.nativeWorkflow}
                    disabled={prompt.trimStart().startsWith("/")}
                    compactPhone={compactPhone}
                    onChange={(value) => {
                      setNativeWorkflow(composerDraftTarget, value);
                      scheduleComposerFocus();
                    }}
                  />
                </div>
              ) : null}
              {canDispatchTeam && (mention || teamChat.pinned) && (
                <div className="flex min-w-0 items-center gap-2 px-2 text-xs text-muted-foreground">
                  <button
                    type="button"
                    className="min-h-7 truncate font-medium hover:text-foreground max-sm:min-h-11"
                    onClick={() => openTeam()}
                  >
                    {mention?.kind === "member" ||
                    (!mention && teamChat.pinned.startsWith("member:"))
                      ? zh
                        ? "选择成员…"
                        : "Choose member…"
                      : zh
                        ? "选择团队…"
                        : "Choose team…"}
                  </button>
                  {teamChat.pinned && (
                    <button
                      type="button"
                      className="min-h-7 hover:underline max-sm:min-h-11"
                      onClick={teamChat.unpin}
                    >
                      {zh ? "恢复普通聊天" : "Return to normal chat"}
                    </button>
                  )}
                </div>
              )}
              {prompt.trim() &&
              activeProjectId &&
              activeThread &&
              activeThread.environmentId === environmentId &&
              activeThread.projectId === activeProjectId &&
              !activePendingProgress &&
              !isComposerApprovalState &&
              !isEditingQueuedMessage ? (
                <ComposerTaskTarget
                  scope={{ environmentId, projectId: activeProjectId, threadId: activeThread.id }}
                  execution={composerDraft.knowledgeExecution}
                  target={composerDraftTarget}
                />
              ) : null}
              <div data-composer-entry="" className="relative">
                {compactPhone && !showMobilePendingAnswerActions && composerAttachButton ? (
                  <div data-composer-attach="">{composerAttachButton}</div>
                ) : null}
                {previewFile ? (
                  <ComposerFilePreviewDialog
                    file={previewFile}
                    onRemove={removeComposerFileFromDraft}
                    onPreviewFileIdChange={setPreviewFileId}
                  />
                ) : null}
                <ComposerContextActionsContext value={composerContextActions}>
                  <ComposerPromptEditor
                    draftKey={composerDraftTargetKey}
                    answeringQuestion={activePendingProgress !== null}
                    // Switching threads lands focus here, so the label names the thread.
                    ariaLabel={
                      activeThread
                        ? t("Message {title}", {
                            title:
                              routeKind === "draft" && activeThread.title === "New thread"
                                ? t("New thread")
                                : activeThread.title,
                          })
                        : t("Message")
                    }
                    suggestionListId={composerSuggestionListId}
                    activeSuggestionId={
                      composerSuggestionListVisible && activeComposerMenuItem
                        ? composerSuggestionOptionId(
                            composerSuggestionListId,
                            activeComposerMenuItem.id,
                          )
                        : undefined
                    }
                    editorRef={composerEditorRef}
                    richTextEnabled={settings.composerRichTextEnabled}
                    literalText={isLiteralPendingAnswer}
                    isPathQueryActive={isPathQueryActiveStable}
                    value={activePendingProgress ? activePendingProgress.customAnswer : prompt}
                    cursor={composerCursor}
                    contextRecords={composerContextRecords}
                    buildContextClipboardFragment={buildContextClipboardFragmentStable}
                    importContextFragment={importContextFragmentStable}
                    skills={selectedProviderSkills}
                    onChange={onPromptChangeStable}
                    onCommandKeyDown={onComposerCommandKeyStable}
                    onPageScrollKeyDown={onPageScrollKeyDown}
                    onPageScrollKeyUp={onPageScrollKeyUp}
                    onPageScrollRelease={onPageScrollRelease}
                    onCitationSubmitAndSend={submitCitationAndSendStable}
                    onCitationDraftSave={saveCitationDraftToPromptStable}
                    onPaste={onComposerPasteStable}
                    containerClassName="in-data-compact-phone:min-w-0 in-data-compact-phone:flex-1"
                    placeholderClassName="max-sm:line-clamp-2"
                    placeholder={
                      isComposerApprovalState
                        ? activePendingApproval?.supportsFeedback
                          ? t("Send feedback to decline this request")
                          : t("Send a message to decline and redirect the agent")
                        : activePendingProgress
                          ? ompFormField === "text" || ompFormField === "input"
                            ? t("Type an answer or leave blank")
                            : isChoiceOnlyPendingQuestion
                              ? t("Choose an option above")
                              : ompFormField === "choice" &&
                                  activePendingProgress.activeQuestion?.multiSelect
                                ? t("Add another answer alongside your selections")
                                : t(
                                    "Type your own answer, or leave this blank to use the selected option",
                                  )
                          : showPlanFollowUpPrompt && activeProposedPlan
                            ? t(
                                "Add feedback to refine the plan, or leave this blank to implement it",
                              )
                            : environmentUnavailable !== null
                              ? t("Environment disconnected")
                              : (unavailableReason ??
                                offeredPromptSuggestion ??
                                (compactPhone
                                  ? t("Ask anything...")
                                  : t(DEFAULT_COMPOSER_PLACEHOLDER)))
                    }
                    placeholderSuffix={
                      offeredPromptSuggestion !== null ? (
                        <button
                          type="button"
                          tabIndex={-1}
                          aria-label={t("Use suggested prompt")}
                          className="pointer-events-auto ml-2 -top-px inline-flex cursor-pointer rounded [&:hover_kbd]:text-foreground"
                          onPointerDown={(event) => event.preventDefault()}
                          onClick={() => {
                            const accepted = promptSuggestionToAccept(
                              offeredPromptSuggestion,
                              promptRef.current,
                            );
                            if (accepted !== null) applyPromptReplacementStable(0, 0, accepted);
                          }}
                        >
                          <Kbd>⇥ Tab</Kbd>
                        </button>
                      ) : undefined
                    }
                    disabled={
                      projectSelectionRequired ||
                      isChoiceOnlyPendingQuestion ||
                      activePendingIsResponding
                    }
                    workspaceUnavailable={isChoiceOnlyPendingQuestion}
                  />
                </ComposerContextActionsContext>
                {inlinePhoneActions ? (
                  <div data-composer-entry-actions="">{primaryActions}</div>
                ) : null}
              </div>
              {showMobilePendingAnswerActions ? (
                <div
                  data-chat-composer-mobile-pending-actions="true"
                  className="flex min-h-11 items-center justify-end gap-2 pt-1.5 [&_button]:min-h-11"
                >
                  {composerAttachButton ? (
                    <div className="me-auto">{composerAttachButton}</div>
                  ) : null}
                  {canInterrupt ? (
                    <StopGenerationButton
                      className="me-auto size-8"
                      disabled={!canOperateThread}
                      onPointerDown={(event) => event.preventDefault()}
                      onStop={handleInterruptPrimaryActionStable}
                    />
                  ) : null}
                  <ComposerPrimaryActions
                    compact
                    canOperateThread={canOperateThread}
                    pendingAction={pendingPrimaryAction}
                    isRunning={false}
                    canInterrupt={false}
                    showPlanFollowUpPrompt={false}
                    promptHasText={false}
                    isSendBusy={isSendBusy}
                    sendDisabledReason={unavailableReason ?? sendDisabledReason}
                    isEnvironmentUnavailable={environmentUnavailable !== null}
                    isPreparingWorktree={false}
                    hasSendableContent={false}
                    preserveComposerFocusOnPointerDown
                    onPreviousPendingQuestion={onPreviousActivePendingUserInputQuestion}
                    onInterrupt={handleInterruptPrimaryActionStable}
                    onImplementPlanInNewThread={handleImplementPlanInNewThreadPrimaryActionStable}
                  />
                </div>
              ) : null}
            </div>

            <ComposerPromptLengthValidation
              message={providerInputSubmissionError ?? composerSubmissionError}
            />

            {isComposerCollapsedMobile ? null : (
              <div
                data-chat-composer-footer="true"
                className={cn(
                  "flex min-w-0 flex-nowrap items-center overflow-visible px-2 pb-2",
                  pendingUserInputs.length > 0 && "pt-2",
                  showMobilePendingAnswerActions && "hidden sm:flex",
                )}
              >
                {!compactPhone && !showMobilePendingAnswerActions && composerAttachButton ? (
                  <div className="me-2">{composerAttachButton}</div>
                ) : null}
                <div
                  data-chat-composer-actions="right"
                  data-chat-composer-transition-actions="true"
                  data-chat-composer-primary-actions-compact={
                    isComposerPrimaryActionsCompact ? "true" : "false"
                  }
                  className="flex min-w-0 flex-1 flex-nowrap items-center justify-end gap-2"
                >
                  <div
                    ref={attachExpandedComposerControls}
                    data-chat-composer-controls="footer"
                    data-chat-composer-footer-controls="true"
                    className="relative flex min-w-0 flex-1 items-center justify-end gap-0.5"
                  >
                    {composerControls}
                  </div>
                  {inlinePhoneActions ? null : primaryActions}
                </div>
              </div>
            )}
            {showInlineRestingControls ? (
              <div className="h-8">
                <div
                  ref={setInlineRestingControlsHost}
                  className="absolute bottom-2 inset-x-4 min-w-0"
                >
                  <div
                    ref={attachRestingComposerControls}
                    data-chat-composer-resting-controls="true"
                    aria-hidden={restingControlsVisible ? undefined : true}
                    inert={restingControlsVisible ? undefined : true}
                    className={cn(
                      "relative flex w-max min-w-0 max-w-full items-center gap-1 text-muted-foreground/70 [&_button]:text-xs!",
                      !restingControlsVisible && "invisible",
                    )}
                  >
                    {composerControls}
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </form>
  );
  // Outside the form: React events bubble through portals into the composer's form handlers.
  return (
    <>
      {composerForm}
      {secretAvailable && secretTarget === attachmentTargetKey && (
        <AddSecretDialog
          environmentId={environmentId}
          owner={attachmentTargetKey}
          prompt={prompt}
          close={() => setSecretTarget(null)}
        />
      )}
      {addProviderRequest ? (
        <Suspense fallback={null}>
          <LazyComposerAddProviderDialog
            environmentId={addProviderRequest.environmentId}
            onClose={() =>
              setAddProviderRequest((current) => (current === addProviderRequest ? null : current))
            }
          />
        </Suspense>
      ) : null}
    </>
  );
});
