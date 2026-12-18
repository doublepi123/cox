import { expect, it } from "@effect/vitest";
import { MessageId, ThreadId } from "@t3tools/contracts";

import { OrchestratorToolkit } from "../mcp/toolkits/orchestrator/tools.ts";
import { handoffCoverage } from "@t3tools/provider-core/server/handoffBudget";
import { delegatedCompletionText, withMessageReferences } from "./NotificationMailbox.ts";

it("uses registered Cox tool names in thread message references and handoff guidance", () => {
  const tools = Object.keys(OrchestratorToolkit.tools);
  expect(tools).toContain("cox_thread_read");
  expect(tools).toContain("task_status");
  expect(tools).not.toContain("t3_thread_read");

  const referenced = withMessageReferences(
    {
      id: MessageId.make("message:guidance"),
      threadId: ThreadId.make("thread:target"),
      text: "x".repeat(500),
      createdBy: "agent",
      creationSource: "agent",
      senderThreadId: ThreadId.make("thread:sender"),
    } as never,
    { prefersMessageReferences: true } as never,
    false,
  ) as { readonly text: string };
  expect(referenced.text).toContain("Read the message with cox_thread_read ");
  expect(referenced.text).not.toContain("t3_thread_read");

  const coverage = handoffCoverage({
    threadId: "thread:target",
    coveredRunOrdinals: { from: 1, to: 2 },
    items: [],
  });
  expect(coverage).toContain("with cox_thread_read(");
  expect(coverage).not.toContain("t3_thread_read");
  expect(delegatedCompletionText(["task:1"])).toContain("task_status ");
});
