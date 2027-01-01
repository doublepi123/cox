import { assert, it } from "@effect/vitest";
import { RunId, ThreadId, TurnItemId, type OrchestrationV2TurnItem } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { repeatedCommand } from "./RepeatedCommand.ts";

const owner = RunId.make("owner");
const item = (ordinal: number, output = "cactus-42\n", at = ordinal * 4000) => {
  const timestamp = DateTime.makeUnsafe(at);
  return {
    id: TurnItemId.make("item-" + ordinal),
    threadId: ThreadId.make("thread"),
    runId: owner,
    ordinal,
    providerThreadId: null,
    providerTurnId: null,
    parentItemId: null,
    nodeId: null,
    nativeItemRef: null,
    startedAt: timestamp,
    completedAt: timestamp,
    updatedAt: timestamp,
    type: "command_execution",
    title: null,
    status: "completed",
    input: "cat a.txt",
    output,
    exitCode: 0,
  } satisfies OrchestrationV2TurnItem;
};

it("detects a burst of identical reads once per completed command on the owned run", () => {
  const stalled = repeatedCommand(owner);
  for (let i = 0; i < 4; i++) {
    assert.isFalse(stalled(item(i)));
    assert.isFalse(stalled(item(i)));
    assert.isFalse(stalled({ ...item(i + 100), runId: RunId.make("other") }));
  }
  assert.isTrue(stalled(item(4)));
});

it("keeps active work, monitoring, progress with changing output and slow checks alive", () => {
  for (const change of [
    { ...item(4), monitor: true },
    { ...item(4), input: "cat b.txt" },
    { ...item(4), outputOmitted: true },
    item(4, "new"),
    item(4, "cactus-42\n", 90000),
  ]) {
    const stalled = repeatedCommand(owner);
    for (let i = 0; i < 4; i++) assert.isFalse(stalled(item(i)));
    assert.isFalse(stalled(change));
  }
});

it("stops repeated shell no-ops without treating silent real actions as no-ops", () => {
  for (const input of [
    "/bin/bash -lc true",
    "/bin/bash -lc ''",
    "true",
    ":",
    "npm run build",
    "git add -- file",
  ]) {
    const stalled = repeatedCommand(owner);
    const run = (i: number) => stalled({ ...item(i), input, output: undefined });
    for (let i = 0; i < 4; i++) assert.isFalse(run(i));
    assert.equal(run(4), !input.startsWith("npm") && !input.startsWith("git"), input);
  }
});
