import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";

import { Provider, Story, Thread } from "../Story.ts";

describe("Spec: Turn Lifecycle, Runtime Requests & Provider Switch", () => {
  const story = Story.make({
    name: "turn-lifecycle",
    providers: {
      codex: { driver: "codex" },
      claude: { driver: "claudeAgent" },
    },
  });
  const { codex, claude } = story.providers;

  it.effect("completes a turn with an approval request round-trip", () => {
    const t1 = Thread.ref("approval-round-trip");
    return story(
      Story.runningTurn(t1, "run tests"),

      // Provider asks for command approval.
      Story.emit(Provider.approvalRequest(t1, { id: "req-1" })),
      Story.projection(t1, (p) => {
        assert.equal(p.runtimeRequests.length, 1);
        assert.equal(p.runtimeRequests[0]?.status, "pending");
      }),

      // User approves; server delivers the decision to the provider.
      Story.when(Thread.respond(t1, "req-1", { decision: "accept" })),
      Story.call(Provider.respondToRuntimeRequest, { threadId: t1, decision: "accept" }),
      Story.succeed(Provider.respondToRuntimeRequest),

      // Provider streams the reply and completes the turn.
      Story.emit(Provider.assistantMessage(t1, "All tests passed.")),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["completed"]),
      Story.projection(t1, (p) => {
        assert.equal(p.runtimeRequests[0]?.status, "resolved");
        assert.equal(p.messages.find((m) => m.role === "assistant")?.text, "All tests passed.");
      }),
    );
  });

  it.effect("routes the next turn to the new provider after provider.switch", () => {
    const t1 = Thread.ref("provider-switch");
    const claudeModel = {
      instanceId: ProviderInstanceId.make("claude"),
      model: "claude-sonnet-4-6",
    };
    return story(
      Story.runningTurn(t1, "start on codex"),
      Story.emit(Provider.assistantMessage(t1, "Codex reply")),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["completed"]),

      // Switch thread to Claude: old Codex thread unloads, then the next turn routes to Claude.
      Story.when(Thread.switchProvider(t1, claudeModel)),
      Story.when(Thread.send(t1, "continue on claude")),
      Story.call(codex.unloadThread, { threadId: t1 }),
      Story.succeed(codex.unloadThread),

      // Specifically assert Claude (and NOT Codex) receives the new turn with handoff context.
      Story.turnStarts(t1, /continue on claude/, { provider: claude, model: "claude-sonnet-4-6" }),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["completed", "completed"]),
    );
  });

  it.effect(
    "[#66816] archiving a thread with a running turn stops it as Stop does and leaves no active turn on unarchive",
    () => {
      const t1 = Thread.ref("archive-running-turn");
      return story(
        Story.runningTurn(t1, "keep working"),
        Story.when(Thread.archive(t1)),
        Story.call(Provider.interruptTurn, { threadId: t1, requestRuntimeRestart: true }),
        Story.succeed(Provider.interruptTurn),
        Story.emit(Provider.turnInterrupted(t1)),
        Story.call(Provider.unloadThread, { threadId: t1 }),
        Story.succeed(Provider.unloadThread),
        Story.runs(t1, ["interrupted"]),
        Story.when(Thread.unarchive(t1)),
        Story.shell(t1, (shell) => assert.isNull(shell.activeRunId)),
      );
    },
  );

  it.effect(
    "[#66816] archiving a thread while its turn is starting never starts the provider turn",
    () => {
      const parent = Thread.ref("archive-starting-parent");
      const fork = Thread.ref("archive-starting-fork");
      return story(
        Story.runningTurn(parent, "seed thread"),
        Story.emit(Provider.turnCompleted(parent)),
        Story.when(Thread.fork(parent, fork)),
        Story.when(Thread.send(fork, "start on fork")),
        Story.call(Provider.forkThread, { threadId: fork }),
        Story.when(Thread.archive(fork)),
        Story.runs(fork, ["interrupted"]),
        Story.when(Thread.unarchive(fork)),
        Story.shell(fork, (shell) => assert.isNull(shell.activeRunId)),
      );
    },
  );
});
