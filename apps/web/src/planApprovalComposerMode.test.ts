import {
  EnvironmentId,
  PLAN_APPROVAL_APPROVE_VALUE,
  PLAN_APPROVAL_QUESTION_KIND,
  ThreadId,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { describe, expect, it } from "vite-plus/test";
import { useComposerDraftStore } from "./composerDraftStore";
import {
  planApprovalApproved,
  switchComposerToDefaultAfterPlanApproval,
} from "./planApprovalComposerMode";

describe("plan approval composer mode", () => {
  it("switches a plan-approval Approve answer to default and ignores refine or custom text", () => {
    const environmentId = EnvironmentId.make("plan-mode-environment");
    const threadId = ThreadId.make("plan-mode-thread");
    const threadRef = scopeThreadRef(environmentId, threadId);
    const store = useComposerDraftStore.getState();
    const question = { id: "plan-question", kind: PLAN_APPROVAL_QUESTION_KIND };
    store.setInteractionMode(threadRef, "plan");

    expect(
      switchComposerToDefaultAfterPlanApproval({
        environmentId,
        threadId,
        questions: [question],
        answers: { [question.id]: PLAN_APPROVAL_APPROVE_VALUE },
      }),
    ).toBe(true);
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.interactionMode).toBe(
      "default",
    );

    store.setInteractionMode(threadRef, "plan");
    expect(
      switchComposerToDefaultAfterPlanApproval({
        environmentId,
        threadId,
        questions: [question],
        answers: { [question.id]: "Refine plan" },
      }),
    ).toBe(false);
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.interactionMode).toBe(
      "plan",
    );
    expect(planApprovalApproved([question], { [question.id]: "Make it shorter" })).toBe(false);
    expect(
      planApprovalApproved([{ id: question.id }], {
        [question.id]: PLAN_APPROVAL_APPROVE_VALUE,
      }),
    ).toBe(false);
  });
});
