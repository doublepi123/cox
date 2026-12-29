import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { planProjectRemoval } from "@t3tools/client-runtime/state/projects";
import { mapAtomCommandResult, settlePromise } from "@t3tools/client-runtime/state/runtime";
import { shellSnapshotSequence } from "@t3tools/client-runtime/state/shell";

import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { useTranslation } from "../i18n";
import { releaseProjectDraftUploads } from "../lib/composerDraftUploads";
import { readLocalApi } from "../localApi";
import { appAtomRegistry } from "../rpc/atomRegistry";
import type { SidebarProjectGroupMember, SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { readThreadShells, waitForProjectRemoval } from "../state/entities";
import { readUnloadedThreadCount } from "../state/olderSettledShelf";
import { projectEnvironment } from "../state/projects";
import { environmentShell } from "../state/shell";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import {
  checkProjectAccess,
  checkProjectConnection,
  reportProjectFailure,
} from "./useProjectGroupUpdate";

/**
 * Confirms, then removes `members` of `group`, which may be one machine's part of `allMembers`.
 * Resolves true once nothing of the project is left.
 */
export function useRemoveProjectMembers() {
  const { t } = useTranslation();
  const deleteProject = useOrchestrationCommand(projectEnvironment.delete, {
    reportFailure: false,
  });

  return async (
    members: ReadonlyArray<SidebarProjectGroupMember>,
    group: Pick<SidebarProjectSnapshot, "displayName" | "memberProjects">,
    allMembers: ReadonlyArray<SidebarProjectGroupMember>,
  ): Promise<boolean> => {
    if (checkProjectAccess(members, t("Failed to remove project"))) return false;
    const api = readLocalApi();
    if (!api) return false;

    const hasOtherMembers = group.memberProjects.length < allMembers.length;
    const threads = readThreadShells();
    const { projectThreads, isWholeGroup, confirmationMessage, confirmedThreads } =
      planProjectRemoval({
        members,
        groupMemberCount: group.memberProjects.length,
        hasOtherMembers,
        displayName: group.displayName,
        threads,
        unloadedThreadCount: readUnloadedThreadCount(members, threads),
        snapshotSequence: (environmentId) =>
          shellSnapshotSequence(
            appAtomRegistry.get(environmentShell.stateValueAtom(environmentId)),
          ),
      });
    const confirmed = await settlePromise(() =>
      api.dialogs.confirm(confirmationMessage, { variant: "destructive" }),
    );
    if (confirmed._tag === "Failure" || !confirmed.value) return false;
    if (checkProjectAccess(members, t("Failed to remove project"))) return false;
    if (checkProjectConnection(members, t("Failed to remove project"))) return false;

    const draftStore = useComposerDraftStore.getState();
    const remainingMember = allMembers.find(
      (candidate) =>
        !members.some(
          (member) =>
            member.environmentId === candidate.environmentId && member.id === candidate.id,
        ),
    );
    for (const member of members) {
      if (checkProjectAccess([member], t("Failed to remove project"))) return false;
      const memberThreads = projectThreads.filter(
        (thread) => thread.environmentId === member.environmentId && thread.projectId === member.id,
      );
      const result = mapAtomCommandResult(
        await deleteProject({
          environmentId: member.environmentId,
          input: {
            projectId: member.id,
            force: true,
            ...confirmedThreads(member),
          },
        }),
        () => undefined,
      );
      if (result._tag === "Failure") {
        reportProjectFailure(t('Failed to remove "{name}"', { name: member.title }), result);
        return false;
      }
      const projectRef = scopeProjectRef(member.environmentId, member.id);
      await waitForProjectRemoval(projectRef);
      const drafts = Object.entries(useComposerDraftStore.getState().draftThreadsByThreadKey);
      for (const [id, draft] of drafts) {
        if (
          draft.environmentId !== member.environmentId ||
          draft.projectId !== member.id ||
          draft.promotedTo
        )
          continue;
        const draftId = DraftId.make(id);
        if (remainingMember) {
          draftStore.setDraftThreadContext(draftId, {
            projectRef: scopeProjectRef(remainingMember.environmentId, remainingMember.id),
          });
        }
      }
      // Move surviving drafts before releasing uploads, so only drafts going with the checkout
      // lose their files.
      releaseProjectDraftUploads(
        projectRef,
        memberThreads.map((thread) => scopeThreadRef(thread.environmentId, thread.id)),
      );
      if (!remainingMember) {
        for (const [id, draft] of drafts) {
          if (
            draft.environmentId !== member.environmentId ||
            draft.projectId !== member.id ||
            draft.promotedTo
          )
            continue;
          draftStore.clearDraftThread(DraftId.make(id));
        }
      }
      draftStore.clearProjectDraftThreadId(projectRef);
    }

    return isWholeGroup && !hasOtherMembers;
  };
}
