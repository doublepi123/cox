import { assert, describe, it } from "@effect/vitest";
import { ScheduledTaskId } from "@t3tools/contracts";

import { Provider, Story, Thread } from "../Story.ts";

/**
 * High-consequence regression guards migrated from legacy SteeringCompletion / ThreadStop suites.
 * Each test names the exact user-visible symptom it guards against.
 */
describe("Regressions: Steering & Stop Safety", () => {
  const story = Story.make({
    name: "steering-stop-regressions",
    providers: { codex: { prefersMessageReferences: true } },
  });

  const caller = Thread.ref("launcher");
  const launchNotice = (outcome: "completed" | "failed" | "cancelled") =>
    Thread.queue(caller, `launch ${outcome}`, {
      createdBy: "agent",
      creationSource: "server",
      notification: {
        source: { kind: "system", launchedThreadId: Thread.ref("launched") },
        outcome,
        summary: `Launched thread ${outcome}`,
      },
    });

  const receipts = Story.make({
    name: "launch-receipts",
    providers: { codex: { driver: "codex", reportsSteerAcceptance: true } },
  });

  it.effect("[#59277] steers launch completions while other system notices stay queued", () =>
    receipts(
      Story.runningTurn(caller, "coordinate"),
      Story.when(
        Thread.queue(caller, "other notice", {
          createdBy: "agent",
          creationSource: "server",
          notification: { source: { kind: "system" }, outcome: "completed", summary: "Done" },
        }),
        launchNotice("completed"),
      ),
      Story.call(Provider.steerTurn, {
        threadId: caller,
        text: "launch completed",
        requeuedIfUnread: true,
      }),
      Story.succeed(Provider.steerTurn),
      Story.emit(Provider.steerUpdated(caller, { status: "completed" })),
      Story.emit(Provider.turnCompleted(caller)),
      Story.turnStarts(caller, "other notice"),
      Story.emit(Provider.turnCompleted(caller)),
      Story.runs(caller, ["completed", "completed"]),
    ),
  );

  it.effect("queues a launch notice for a provider without steer receipts", () =>
    story(
      Story.runningTurn(caller, "coordinate"),
      Story.when(launchNotice("completed")),
      Story.runs(caller, ["running", "queued"]),
    ),
  );

  it.effect("sends a launch notice the provider refused as the next turn, once", () =>
    receipts(
      Story.runningTurn(caller, "coordinate"),
      Story.when(launchNotice("failed")),
      Story.call(Provider.steerTurn, { threadId: caller, text: "launch failed" }),
      Story.emit(Provider.steerUpdated(caller, { status: "cancelled" })),
      Story.fail(Provider.steerTurn, Provider.steerError("delivery failed")),
      Story.projection(caller, (p) => {
        assert.equal(p.turnItems.find((item) => item.type === "notification")?.status, "pending");
      }),
      Story.emit(Provider.turnCompleted(caller)),
      Story.advance("1 second"),
      Story.turnStarts(caller, "launch failed"),
      Story.emit(Provider.turnCompleted(caller)),
      Story.runs(caller, ["completed", "completed"]),
      Story.projection(caller, (p) => {
        assert.lengthOf(
          p.messages.filter((message) => message.notification !== undefined),
          1,
        );
        assert.equal(p.turnItems.find((item) => item.type === "notification")?.outcome, "failed");
      }),
    ),
  );

  for (const receipt of ["pending", "cancelled"] as const) {
    it.effect(`holds a launch notice the provider reported ${receipt} across Stop`, () =>
      receipts(
        Story.runningTurn(caller, "coordinate"),
        Story.when(launchNotice("completed")),
        Story.call(Provider.steerTurn, { threadId: caller }),
        Story.emit(Provider.steerUpdated(caller, { status: "pending" })),
        Story.succeed(Provider.steerTurn),
        Story.emit(Provider.steerUpdated(caller, { status: receipt })),
        Story.projection(caller, (p) => {
          assert.equal(p.turnItems.find((item) => item.type === "notification")?.status, "pending");
        }),
        Story.when(Thread.stop(caller)),
        Story.turnInterrupts(caller),
        Story.runs(caller, ["interrupted", "queued:held"]),
        Story.when(Thread.resumeQueue(caller)),
        Story.turnStarts(caller, "launch completed"),
        Story.emit(Provider.turnCompleted(caller)),
        Story.runs(caller, ["interrupted", "completed"]),
      ),
    );
  }

  it.effect("never interrupts tools to report a launch completion", () => {
    const interrupting = Story.make({
      name: "interrupting-steer",
      providers: {
        codex: {
          driver: "codex",
          reportsSteerAcceptance: true,
          capabilities: { turns: { activeSteeringInterruptsTools: true } },
        },
      },
    });
    return interrupting(
      Story.runningTurn(caller, "coordinate"),
      Story.when(launchNotice("completed")),
      Story.runs(caller, ["running", "queued"]),
    );
  });

  it.effect(
    "a restart delivers pending agent steers once and leaves the sender free to continue",
    () => {
      const t = Thread.ref("restart-steers");
      const sender = {
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId: Thread.ref("worker"),
        deliveryIntent: "auto",
      } as const;
      const steer = (text: string, expected: RegExp) => [
        Story.when(Thread.send(t, text, sender)),
        Story.call(Provider.steerTurn, { threadId: t, text: expected }),
        Story.succeed(Provider.steerTurn),
        Story.emit(Provider.steerUpdated(t, { status: "pending" })),
      ];
      return story(
        Story.runningTurn(t, "first"),
        ...steer("update one", /update one$/),
        ...steer("long update ".repeat(200), /cox_thread_read .*"itemId":"turn-item:message:/),
        Story.when(Thread.restart(t, "replacement")),
        Story.turnInterrupts(t),
        Story.turnStarts(
          t,
          /Cox's tools[^\n]*\n\nupdate one\n\n[^\n]*Cox's tools[^\n]*\n\n[^\n]*cox_thread_read [^\n]*\n\nUser message:\nreplacement$/,
        ),
        Story.emit(Provider.restartPromptRecorded(t)),
        Story.emit(Provider.turnCompleted(t)),
        Story.runs(t, ["completed"]),
        Story.when(Thread.send(t, "next", sender)),
        Story.turnStarts(t, /next$/),
        Story.runs(t, ["completed", "running"]),
      );
    },
  );

  it.effect("requeues an unread steer when the replacement drops its prompt", () => {
    const t = Thread.ref("dropped-restart");
    return story(
      Story.runningTurn(t, "first"),
      Story.when(Thread.steer(t, "update")),
      Story.call(Provider.steerTurn, { threadId: t }),
      Story.succeed(Provider.steerTurn),
      Story.emit(Provider.steerUpdated(t, { status: "pending" })),
      Story.when(Thread.restart(t, "replacement")),
      Story.turnInterrupts(t),
      Story.turnStarts(t, "update\n\nreplacement"),
      Story.emit(Provider.turnInterrupted(t, { promptDropped: true })),
      Story.turnStarts(t, /update$/),
      Story.runs(t, ["interrupted", "running"]),
    );
  });

  it.effect("[PR #16926] refuses a steer after Stop so a stopped run is never resurrected", () => {
    const t1 = Thread.ref("no-steer-after-stop");
    return story(
      Story.runningTurn(t1, "first"),
      Story.when(Thread.stop(t1)),
      Story.call(Provider.interruptTurn, { threadId: t1 }),

      // Stop is already committed (interrupt in flight); steering the stopped run must be refused.
      Story.when(Thread.steer(t1, "too late")),
      Story.rejected("OrchestratorDispatchError", /is stopping and cannot be steered/),

      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnInterrupted(t1)),
      Story.runs(t1, ["interrupted"]),
    );
  });

  it.effect(
    "[PR #52085] refuses an agent steer into a turn waiting on a live user question",
    () => {
      const t1 = Thread.ref("no-agent-steer-on-question");
      return story(
        Story.runningTurn(t1, "ask user"),
        Story.emit(Provider.userInputRequest(t1, { id: "q-live" })),

        Story.when(
          Thread.steer(t1, "agent nudge", {
            createdBy: "agent",
            creationSource: "mcp",
          }),
        ),
        Story.rejected("OrchestratorSteerBlockedByQuestionError"),

        Story.emit(Provider.turnCompleted(t1)),
        Story.runs(t1, ["completed"]),
      );
    },
  );

  it.effect(
    "[#32891] starts a restart_active as a fresh run when the target turn finishes before interrupt",
    () => {
      const t1 = Thread.ref("restart-missed-turn");
      return story(
        Story.runningTurn(t1, "first"),

        // Turn 1 finishes right as restart_active is dispatched targeting run 1.
        Story.emit(Provider.turnCompleted(t1)),
        Story.when(Thread.restart(t1, "fresh replacement")),

        Story.turnStarts(t1, "fresh replacement"),
        Story.runs(t1, ["completed", "running"]),
      );
    },
  );

  it.effect(
    "[PR #16926] queues a plain send behind a stopped queue and releases the hold without dropping items",
    () => {
      const t1 = Thread.ref("plain-send-releases-stopped-queue");
      return story(
        Story.runningTurn(t1, "first"),
        Story.when(Thread.queue(t1, "held-first")),
        Story.when(Thread.stop(t1)),
        Story.turnInterrupts(t1),
        Story.runs(t1, ["interrupted", "queued:held"]),

        // Plain user send runs immediately, releases the hold, and held-first runs right after.
        Story.when(Thread.send(t1, "second-after-stop")),
        Story.turnStarts(t1, "second-after-stop"),
        Story.runs(t1, ["interrupted", "queued", "running"]),

        Story.emit(Provider.turnCompleted(t1)),
        Story.turnStarts(t1, "held-first"),
        Story.runs(t1, ["interrupted", "completed", "running"]),
      );
    },
  );

  it.effect(
    "[#49789] keeps a scheduled steer queued behind a request that lands after the scheduler's check",
    () => {
      const t1 = Thread.ref("scheduled-steer-waits-on-request");
      return story(
        Story.runningTurn(t1, "coordinate"),
        Story.emit(Provider.approvalRequest(t1, { id: "approval" })),

        Story.when(
          Thread.steer(t1, "check on the subagents", {
            scheduledTaskId: ScheduledTaskId.make("task:watchdog"),
            deliveryIntent: "auto",
            creationSource: "mcp",
          }),
        ),
        Story.runs(t1, ["running", "queued"]),

        Story.when(Thread.promoteQueued(t1, 0, { unattended: true })),
        Story.rejected("OrchestratorDispatchError", /stays queued/),
        Story.runs(t1, ["running", "queued"]),

        Story.when(Thread.promoteQueued(t1, 0)),
        Story.call(Provider.steerTurn, { threadId: t1 }),
        Story.succeed(Provider.steerTurn),
      );
    },
  );
});
