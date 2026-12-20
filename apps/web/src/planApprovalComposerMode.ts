import {
  PLAN_APPROVAL_APPROVE_VALUE,
  PLAN_APPROVAL_QUESTION_KIND,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useComposerDraftStore } from "./composerDraftStore";

export interface PlanApprovalQuestionMarker {
  readonly id: string;
  readonly kind?: string | undefined;
}

export function planApprovalApproved(
  questions: ReadonlyArray<PlanApprovalQuestionMarker>,
  answers: Readonly<Record<string, unknown>>,
): boolean {
  return questions.some((question) => {
    if (question.kind !== PLAN_APPROVAL_QUESTION_KIND) return false;
    const answer = answers[question.id];
    return (
      answer === PLAN_APPROVAL_APPROVE_VALUE ||
      (Array.isArray(answer) && answer.includes(PLAN_APPROVAL_APPROVE_VALUE))
    );
  });
}

export function switchComposerToDefaultAfterPlanApproval(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly questions: ReadonlyArray<PlanApprovalQuestionMarker>;
  readonly answers: Readonly<Record<string, unknown>>;
}): boolean {
  if (!planApprovalApproved(input.questions, input.answers)) return false;
  useComposerDraftStore
    .getState()
    .setInteractionMode(scopeThreadRef(input.environmentId, input.threadId), "default");
  return true;
}
