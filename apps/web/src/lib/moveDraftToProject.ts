import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";

import { draftFanoutSelectionsAtom } from "../components/chat/chatViewSend";
import { hasPendingKeys } from "../components/chat/pendingKeys";
import { countPreparingComposerImages } from "../components/chat/preparingComposerImages";
import {
  composerDraftHasUserContent,
  composerTargetKey,
  type DraftId,
  useComposerDraftStore,
} from "../composerDraftStore";
import { loadRetargetedDraftWorkspace, retargetDraftWorkspace } from "./retargetDraftWorkspace";
import { getClientSettings } from "../hooks/useSettings";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import { hasExplicitComposerModelSelection } from "./chatThreadActions";
import { readEnvironment } from "../state/environments";
import { environmentPresentations } from "../state/presentation";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { resolveProjectDefaultProviderModelSelection } from "../providerInstances";

/**
 * Moves an unsent draft with content or preparing images to `project`. For an empty draft with
 * none of these, the caller should open the project's own draft to avoid replacing it.
 */
export function moveDraftToProject(
  draftId: DraftId,
  project: EnvironmentProject,
  logicalProjectKey?: string,
): boolean {
  const store = useComposerDraftStore.getState();
  const session = store.getDraftSession(draftId);
  const currentDraft = store.getComposerDraft(draftId);
  if (
    session === null ||
    session.promotedTo != null ||
    (session.environmentId !== project.environmentId && hasPendingKeys(draftId)) ||
    ((session.environmentId !== project.environmentId || session.projectId !== project.id) &&
      currentDraft?.prompt.includes("(secretRef: secret-ref:")) ||
    (!composerDraftHasUserContent(currentDraft) &&
      !hasPendingKeys(draftId) &&
      countPreparingComposerImages(composerTargetKey(draftId)) === 0)
  ) {
    return false;
  }
  const projectRef = scopeProjectRef(project.environmentId, project.id);
  if (session.environmentId !== project.environmentId) {
    const previous = scopedThreadKey(scopeThreadRef(session.environmentId, session.threadId));
    const next = scopedThreadKey(scopeThreadRef(project.environmentId, session.threadId));
    appAtomRegistry.set(
      draftFanoutSelectionsAtom(next),
      appAtomRegistry.get(draftFanoutSelectionsAtom(previous)),
    );
  }
  store.setLogicalProjectDraftThreadId(
    logicalProjectKey ??
      deriveLogicalProjectKeyFromSettings(
        project,
        selectProjectGroupingSettings(getClientSettings()),
      ),
    projectRef,
    draftId,
    retargetDraftWorkspace(session, projectRef, project),
  );
  loadRetargetedDraftWorkspace(draftId, projectRef, project);
  const moved = session.environmentId !== project.environmentId || session.projectId !== project.id;
  if (moved && !hasExplicitComposerModelSelection(currentDraft)) {
    store.applyStickyState(draftId);
    const environmentConfig = readEnvironment(project.environmentId)?.serverConfig;
    const providers =
      appAtomRegistry
        .get(environmentPresentations.providersByEnvironmentAtom)
        .get(project.environmentId) ?? [];
    const environmentSettings = environmentConfig?.settings;
    const defaultSelection = environmentSettings
      ? resolveProjectSettings(environmentSettings, project.id, project).settings
          .defaultModelSelection
      : project.defaultModelSelection;
    const fallbackResolution = resolveNewThreadModelSelection({
      defaultSelection:
        defaultSelection ??
        (store.stickyActiveProvider !== null || !environmentSettings
          ? null
          : resolveProjectDefaultProviderModelSelection(
              providers,
              environmentSettings,
              project.id,
            )),
      fallbackSelection: environmentSettings?.fallbackModelSelection ?? null,
      providers,
      ...(environmentSettings ? { settings: environmentSettings } : {}),
      projectId: project.id,
      now: Date.now(),
    });
    const defaultModelSelection = fallbackResolution.fallback
      ? fallbackResolution.selection
      : defaultSelection;
    if (defaultModelSelection) {
      store.setModelSelection(draftId, defaultModelSelection, {
        replaceOptions: true,
      });
    }
  }

  return true;
}
