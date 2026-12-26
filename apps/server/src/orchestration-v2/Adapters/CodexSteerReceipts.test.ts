import { expect, it } from "vite-plus/test";
import { MessageId, ProviderDriverKind, RunId, ThreadId } from "@t3tools/contracts";
import { type CodexSteerUpdate, recordCodexSteers } from "./CodexSteerReceipts.ts";

type SteerContext = Parameters<typeof recordCodexSteers>[0];

const steerContext = (delegatedCompletion: boolean) => {
  const threadId = ThreadId.make("thread:codex-steer");
  const runId = RunId.make("run:codex-steer");
  const messageId = MessageId.make("message:codex-steer");
  const update: CodexSteerUpdate = {
    type: "steer.updated",
    driver: ProviderDriverKind.make("codex"),
    threadId,
    runId,
    messageId,
    status: "pending",
  };
  const context = {
    pendingSteers: new Map([
      [
        "client-steer",
        {
          update,
          message: {
            messageId,
            ...(delegatedCompletion ? { delegatedCompletion: {} } : {}),
          },
        },
      ],
    ]),
    input: { threadId, runId, message: { messageId } },
    subagent: null,
  } as unknown as SteerContext;
  return { context, messageId };
};

it("keeps a delegated completion notice out of the last recorded user steer", () => {
  const completion = steerContext(true);
  expect(recordCodexSteers(completion.context, "client-steer")).toEqual([
    expect.objectContaining({ status: "completed", atPromptStart: true }),
  ]);
  expect(completion.context.lastRecordedSteer).toBeUndefined();

  const user = steerContext(false);
  expect(recordCodexSteers(user.context, "client-steer")).toHaveLength(1);
  expect(user.context.lastRecordedSteer?.messageId).toBe(user.messageId);
});
