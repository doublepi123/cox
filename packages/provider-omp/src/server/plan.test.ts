// @effect-diagnostics nodeBuiltinImport:off
import { describe, expect, it } from "@effect/vitest";
import { ProviderAdapterV2RuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import { PiRpcError, type PiRpcConnection, type PiRpcRecord } from "@t3tools/provider-pi/server";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import {
  OMP_PLAN_APPROVE_OPTION,
  OMP_PLAN_REFINE_OPTION,
  applyOmpRuntimePolicy,
  isOmpPlanApproval,
  ompPlanApproval,
  readContainedOmpPlanFile,
} from "./plan.ts";

const policy = (interactionMode: "default" | "plan") =>
  ProviderAdapterV2RuntimePolicy.make({
    runtimeMode: "full-access",
    interactionMode,
    cwd: null,
  });

const makeConnection = Effect.fnUntraced(function* (input: {
  readonly state: PiRpcRecord;
  readonly requests: Array<PiRpcRecord>;
  readonly onPrompt?: (message: string) => Promise<void> | void;
}) {
  const events = yield* Queue.unbounded<PiRpcRecord, PiRpcError>();
  const connection: PiRpcConnection = {
    send: () => Effect.void,
    request: (record) =>
      Effect.gen(function* () {
        input.requests.push(record);
        if (record.type === "get_state") return { ...input.state };
        if (record.type === "prompt") {
          yield* Effect.promise(async () => input.onPrompt?.(String(record.message)));
          return { agentInvoked: false };
        }
        return {};
      }),
    events,
    exited: Effect.succeed(0),
    terminate: Effect.void,
  };
  return connection;
});

const planEvent = (
  planFilePath: string,
  title = 'Approve plan "Ship it" and start implementation?\n\n# Plan\n\nPreview',
) => ({
  id: "plan-request",
  method: "select",
  approval: true,
  title,
  options: [OMP_PLAN_APPROVE_OPTION, OMP_PLAN_REFINE_OPTION],
  planFilePath,
});

describe("OMP plan approval detection and reading", () => {
  it.effect("reads only regular files contained in the session local root", () =>
    Effect.gen(function* () {
      const base = yield* Effect.promise(() =>
        mkdtemp(NodePath.join(NodeOs.tmpdir(), "cox-omp-plan-")),
      );
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => rm(base, { recursive: true, force: true })),
      );
      const localRoot = NodePath.join(base, "session", "local");
      yield* Effect.promise(() => mkdir(localRoot, { recursive: true }));
      const sessionFile = NodePath.join(base, "session.jsonl");
      yield* Effect.promise(() => writeFile(sessionFile, "{}\n"));
      const planFile = NodePath.join(localRoot, "PLAN.md");
      yield* Effect.promise(() => writeFile(planFile, "# Plan\n\nShip it"));
      const outside = NodePath.join(base, "outside.md");
      yield* Effect.promise(() => writeFile(outside, "secret"));
      const link = NodePath.join(localRoot, "LINK.md");
      yield* Effect.promise(() => symlink(outside, link));
      const large = NodePath.join(localRoot, "LARGE.md");
      yield* Effect.promise(() => writeFile(large, "x".repeat(256 * 1024 + 1)));
      const input = { sessionFile, cwd: null };

      expect(yield* Effect.promise(() => readContainedOmpPlanFile(planFile, input))).toBe(
        "# Plan\n\nShip it",
      );
      expect(yield* Effect.promise(() => readContainedOmpPlanFile(outside, input))).toBeUndefined();
      expect(yield* Effect.promise(() => readContainedOmpPlanFile(link, input))).toBeUndefined();
      expect(yield* Effect.promise(() => readContainedOmpPlanFile(large, input))).toBeUndefined();
      expect(
        yield* Effect.promise(() =>
          readContainedOmpPlanFile(NodePath.join(localRoot, "..", "outside.md"), input),
        ),
      ).toBeUndefined();
    }),
  );

  it.effect("rejects symlinked local roots and replaced plan paths", () =>
    Effect.gen(function* () {
      const base = yield* Effect.promise(() =>
        mkdtemp(NodePath.join(NodeOs.tmpdir(), "cox-omp-plan-escaped-")),
      );
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => rm(base, { recursive: true, force: true })),
      );
      const outside = NodePath.join(base, "outside.md");
      yield* Effect.promise(() => writeFile(outside, "secret"));

      const sessionDir = NodePath.join(base, "session");
      const otherDir = NodePath.join(base, "elsewhere");
      yield* Effect.promise(() => mkdir(sessionDir, { recursive: true }));
      yield* Effect.promise(() => mkdir(otherDir, { recursive: true }));
      const sessionFile = NodePath.join(base, "session.jsonl");
      yield* Effect.promise(() => writeFile(sessionFile, "{}\n"));
      const elsewherePlan = NodePath.join(otherDir, "PLAN.md");
      yield* Effect.promise(() => writeFile(elsewherePlan, "outside root"));
      yield* Effect.promise(() => symlink(otherDir, NodePath.join(sessionDir, "local")));
      expect(
        yield* Effect.promise(() =>
          readContainedOmpPlanFile(elsewherePlan, { sessionFile, cwd: null }),
        ),
      ).toBeUndefined();

      const insideDir = NodePath.join(sessionDir, "inside");
      yield* Effect.promise(() => mkdir(insideDir, { recursive: true }));
      yield* Effect.promise(() => rm(NodePath.join(sessionDir, "local")));
      const insidePlan = NodePath.join(insideDir, "PLAN.md");
      yield* Effect.promise(() => writeFile(insidePlan, "inside root"));
      yield* Effect.promise(() => symlink(insideDir, NodePath.join(sessionDir, "local")));
      expect(
        yield* Effect.promise(() =>
          readContainedOmpPlanFile(insidePlan, { sessionFile, cwd: null }),
        ),
      ).toBeUndefined();

      const replacedSessionDir = NodePath.join(base, "replaced");
      const replacedLocal = NodePath.join(replacedSessionDir, "local");
      yield* Effect.promise(() => mkdir(replacedLocal, { recursive: true }));
      const replacedSession = NodePath.join(base, "replaced.jsonl");
      yield* Effect.promise(() => writeFile(replacedSession, "{}\n"));
      const replacedPlan = NodePath.join(replacedLocal, "PLAN.md");
      yield* Effect.promise(() => writeFile(replacedPlan, "original plan"));
      yield* Effect.promise(() => rm(replacedPlan));
      yield* Effect.promise(() => symlink(outside, replacedPlan));
      expect(
        yield* Effect.promise(() =>
          readContainedOmpPlanFile(replacedPlan, {
            sessionFile: replacedSession,
            cwd: null,
          }),
        ),
      ).toBeUndefined();
      const preview = yield* ompPlanApproval(planEvent(replacedPlan), {
        cwd: null,
        sessionFile: replacedSession,
      });
      expect(preview).toEqual({ title: "Ship it", markdown: "# Plan\n\nPreview" });
    }),
  );

  it.effect("rejects a parent directory swapped for a symlink between validation and open", () =>
    Effect.gen(function* () {
      const base = yield* Effect.promise(() =>
        mkdtemp(NodePath.join(NodeOs.tmpdir(), "cox-omp-plan-swap-")),
      );
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => rm(base, { recursive: true, force: true })),
      );
      const sessionDir = NodePath.join(base, "session");
      const localRoot = NodePath.join(sessionDir, "local");
      yield* Effect.promise(() => mkdir(localRoot, { recursive: true }));
      const sessionFile = NodePath.join(base, "session.jsonl");
      yield* Effect.promise(() => writeFile(sessionFile, "{}\n"));
      const planFile = NodePath.join(localRoot, "PLAN.md");
      yield* Effect.promise(() => writeFile(planFile, "inside plan"));
      const outsideDir = NodePath.join(base, "outside-dir");
      yield* Effect.promise(() => mkdir(outsideDir, { recursive: true }));
      yield* Effect.promise(() => writeFile(NodePath.join(outsideDir, "PLAN.md"), "outside plan"));
      const movedLocal = NodePath.join(sessionDir, "local-moved");
      const read = readContainedOmpPlanFile(planFile, {
        sessionFile,
        cwd: null,
        beforeOpen: async () => {
          await rename(localRoot, movedLocal);
          await symlink(outsideDir, localRoot);
        },
      });
      expect(yield* Effect.promise(() => read)).toBeUndefined();
    }),
  );

  it.effect("falls back to the title preview when the plan path is rejected", () =>
    Effect.gen(function* () {
      const preview = yield* ompPlanApproval(planEvent("/outside/PLAN.md"), {
        cwd: null,
        sessionFile: "/sessions/session.jsonl",
      });
      expect(preview).toEqual({ title: "Ship it", markdown: "# Plan\n\nPreview" });
      expect(isOmpPlanApproval(planEvent("/sessions/session/local/PLAN.md"))).toBe(true);
      expect(
        isOmpPlanApproval({
          id: "plan",
          method: "select",
          approval: true,
          options: [OMP_PLAN_APPROVE_OPTION, OMP_PLAN_REFINE_OPTION],
        }),
      ).toBe(false);
    }),
  );
});

describe("applyOmpRuntimePolicy", () => {
  it.effect("toggles plan mode with an awaited command prompt and re-reads state", () =>
    Effect.gen(function* () {
      const requests: Array<PiRpcRecord> = [];
      const state: PiRpcRecord = { planModeEnabled: false, isStreaming: false };
      const connection = yield* makeConnection({
        state,
        requests,
        onPrompt: (message) => {
          if (message === "/plan on") state.planModeEnabled = true;
        },
      });
      yield* applyOmpRuntimePolicy(connection, policy("plan"));
      expect(requests.map((record) => record.type)).toEqual(["get_state", "prompt", "get_state"]);
      expect(requests[1]?.message).toBe("/plan on");
      expect(state.planModeEnabled).toBe(true);

      const offRequests: Array<PiRpcRecord> = [];
      const onState: PiRpcRecord = { planModeEnabled: true, isStreaming: false };
      const offConnection = yield* makeConnection({
        state: onState,
        requests: offRequests,
        onPrompt: (message) => {
          if (message === "/plan off") onState.planModeEnabled = false;
        },
      });
      yield* applyOmpRuntimePolicy(offConnection, policy("default"));
      expect(offRequests[1]?.message).toBe("/plan off");
      expect(onState.planModeEnabled).toBe(false);
    }),
  );

  it.effect("skips continuation wakes and busy sessions", () =>
    Effect.gen(function* () {
      const requests: Array<PiRpcRecord> = [];
      const connection = yield* makeConnection({
        state: { planModeEnabled: false, isStreaming: false },
        requests,
      });
      yield* applyOmpRuntimePolicy(connection, policy("plan"), { continuation: true });
      expect(requests).toEqual([]);
      const busy = yield* makeConnection({
        state: { planModeEnabled: false, isStreaming: true },
        requests,
      });
      const busyError = yield* applyOmpRuntimePolicy(busy, policy("plan")).pipe(Effect.flip);
      expect(busyError._tag === "PiRpcError" ? busyError.detail : undefined).toContain("busy");
      const busyRequests: Array<PiRpcRecord> = [];
      const busyMatching = yield* makeConnection({
        state: { planModeEnabled: true, isStreaming: true },
        requests: busyRequests,
      });
      yield* applyOmpRuntimePolicy(busyMatching, policy("plan"));
      expect(busyRequests.map((record) => record.type)).toEqual(["get_state"]);
    }),
  );

  it.effect("fails closed when the prompt is not a command or state does not change", () =>
    Effect.gen(function* () {
      const requests: Array<PiRpcRecord> = [];
      const events = yield* Queue.unbounded<PiRpcRecord, PiRpcError>();
      const nonCommand: PiRpcConnection = {
        send: () => Effect.void,
        request: (record) =>
          Effect.succeed(
            record.type === "get_state"
              ? { planModeEnabled: false, isStreaming: false }
              : { agentInvoked: true },
          ),
        events,
        exited: Effect.succeed(0),
        terminate: Effect.void,
      };
      const nonCommandError = yield* applyOmpRuntimePolicy(nonCommand, policy("plan")).pipe(
        Effect.flip,
      );
      expect(nonCommandError._tag === "PiRpcError" ? nonCommandError.detail : undefined).toContain(
        "command",
      );

      const stalled = yield* makeConnection({
        state: { planModeEnabled: false, isStreaming: false },
        requests,
      });
      const stalledError = yield* applyOmpRuntimePolicy(stalled, policy("plan")).pipe(Effect.flip);
      expect(stalledError._tag === "PiRpcError" ? stalledError.detail : undefined).toContain(
        "requested plan mode",
      );

      const unsupported = yield* makeConnection({ state: {}, requests });
      const unsupportedError = yield* applyOmpRuntimePolicy(unsupported, policy("plan")).pipe(
        Effect.flip,
      );
      expect(
        unsupportedError._tag === "PiRpcError" ? unsupportedError.detail : undefined,
      ).toContain("does not support dedicated Plan mode");
      yield* applyOmpRuntimePolicy(unsupported, policy("default"));
    }),
  );
});
