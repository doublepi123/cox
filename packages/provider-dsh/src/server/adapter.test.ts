import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  MessageId,
  type ModelSelection,
  NodeId,
  type OrchestrationV2ProviderThread,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { fileURLToPath } from "node:url";

import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";

import { DshSettings } from "../settings.ts";
import { makeDshAdapterV2 } from "./adapter.ts";

const FAKE_DSH = fileURLToPath(new URL("./testing/fake-dsh.cjs", import.meta.url));
const hostLayer = Layer.effectContext(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "cox-dsh-adapter-host-" });
    const stateDir = path.join(baseDir, "userdata");
    const attachmentsDir = path.join(stateDir, "attachments");
    yield* fs.makeDirectory(attachmentsDir, { recursive: true });
    const settings = DEFAULT_SERVER_SETTINGS;
    return Context.make(
      ProviderHost.ProviderHost,
      ProviderHost.ProviderHost.of({
        paths: {
          cwd: process.cwd(),
          baseDir,
          stateDir,
          providerStatusCacheDir: path.join(baseDir, "caches"),
          attachmentsDir,
        },
        settings: {
          get: Effect.succeed(settings),
          withSnapshot: (use) => use(settings),
          changes: Stream.empty,
          subscribe: Effect.succeed(Stream.empty),
        },
        shouldRunBackgroundWork: () => Effect.succeed(true),
        resolveAttachmentPath: (attachment) => path.join(attachmentsDir, attachment.id),
        credentials: (namespace, bindingId) =>
          Effect.succeed({
            binding: { owner: "t3" as const, key: `${namespace}:${bindingId}` },
            get: Effect.succeed(Option.none<Uint8Array>()),
            set: () => Effect.void,
            remove: Effect.void,
          }),
      }),
    );
  }),
);
const testLayer = Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, hostLayer).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
const settings = Schema.decodeSync(DshSettings)({ enabled: true });
const instanceId = ProviderInstanceId.make("dsh-adapter-test");
const threadId = ThreadId.make("dsh-adapter-thread");

interface LoggedRequest {
  readonly method?: string;
  readonly params?: Record<string, unknown> | null;
}

const readRequests = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => ""));
    return text
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as LoggedRequest);
  });

const makeHarness = Effect.fn("DshAdapterTest.harness")(function* (input: {
  readonly environment?: NodeJS.ProcessEnv;
  readonly version?: string | null | (() => Effect.Effect<string | null>);
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "cox-dsh-adapter-" });
  const workspace = path.join(root, "workspace");
  yield* fs.makeDirectory(workspace, { recursive: true });
  yield* fs.chmod(FAKE_DSH, 0o755);
  const requestLog = path.join(root, "requests.jsonl");
  const stateLog = path.join(root, "state.jsonl");
  const environment = {
    ...process.env,
    HOME: path.join(root, "home"),
    DSH_HOME: path.join(root, "home", ".dsh"),
    FAKE_DSH_LOG: path.join(root, "calls.log"),
    FAKE_DSH_REQUEST_LOG: requestLog,
    FAKE_DSH_STATE_LOG: stateLog,
    ...input.environment,
  };
  const adapter = yield* makeDshAdapterV2({
    instanceId,
    settings,
    environment,
    launch: { executablePath: FAKE_DSH, overlayPath: path.join(root, "overlay.yml") },
    selfInvocation: yield* resolveSelfInvocation(),
    version: input.version === undefined ? "0.3.0-rc.4" : input.version,
  });
  return { adapter, workspace, requestLog, stateLog };
});

const makePolicy = (
  workspace: string,
  runtimeMode: "approval-required" | "auto-accept-edits" | "full-access",
  approvalPolicy?: unknown,
) =>
  ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
    runtimeMode,
    interactionMode: "default",
    cwd: workspace,
    ...(approvalPolicy === undefined ? {} : { approvalPolicy }),
  });

const storedPermissionSelection = (value: string) => [{ id: "permission_preset", value }];

const readPermissionState = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => ""));
    const last = text.trim().split("\n").filter(Boolean).at(-1);
    return last === undefined
      ? null
      : ((JSON.parse(last) as { readonly permissionPreset?: string }).permissionPreset ?? null);
  });

const openPermissionSession = Effect.fn("DshAdapterTest.openPermissionSession")(function* (input: {
  readonly environment?: NodeJS.ProcessEnv;
  readonly runtimeMode: "approval-required" | "auto-accept-edits" | "full-access";
  readonly approvalPolicy?: unknown;
  readonly storedPreset?: string;
  readonly initialNativeThreadId?: string;
  readonly version?: string | null | (() => Effect.Effect<string | null>);
}) {
  const harness = yield* makeHarness({
    ...(input.environment === undefined ? {} : { environment: input.environment }),
    ...(input.version === undefined ? {} : { version: input.version }),
  });
  const runtimePolicy = makePolicy(harness.workspace, input.runtimeMode, input.approvalPolicy);
  const modelSelection = {
    instanceId,
    model: "deepseek-official/deepseek-flash",
    ...(input.storedPreset === undefined
      ? {}
      : { options: storedPermissionSelection(input.storedPreset) }),
  } as const;
  const result = yield* Effect.result(
    harness.adapter.openSession({
      threadId,
      providerSessionId: ProviderSessionId.make("dsh-adapter-provider-session"),
      modelSelection,
      runtimePolicy,
      ...(input.initialNativeThreadId === undefined
        ? {}
        : { initialNativeThreadId: input.initialNativeThreadId }),
    }),
  );
  const requests = yield* readRequests(harness.requestLog);
  const permissionRequests = requests
    .filter(
      (request) =>
        request.method === "session/set_config_option" &&
        request.params?.configId === "permission_preset",
    )
    .map((request) => String(request.params?.value));
  const state = yield* readPermissionState(harness.stateLog);
  return {
    ...harness,
    result,
    runtimePolicy,
    modelSelection,
    requests,
    permissionRequests,
    state,
  };
});

const openTurnSession = Effect.fn("DshAdapterTest.openTurnSession")(function* (input: {
  readonly environment?: NodeJS.ProcessEnv;
  readonly runtimeMode: "approval-required" | "auto-accept-edits" | "full-access";
  readonly approvalPolicy?: unknown;
  readonly storedPreset?: string;
  readonly version?: string | null | (() => Effect.Effect<string | null>);
}) {
  const harness = yield* makeHarness({
    ...(input.environment === undefined ? {} : { environment: input.environment }),
    ...(input.version === undefined ? {} : { version: input.version }),
  });
  const runtimePolicy = makePolicy(harness.workspace, input.runtimeMode, input.approvalPolicy);
  const modelSelection: ModelSelection = {
    instanceId,
    model: "deepseek-official/deepseek-flash",
    ...(input.storedPreset === undefined
      ? {}
      : { options: storedPermissionSelection(input.storedPreset) }),
  };
  const runtime = yield* harness.adapter.openSession({
    threadId,
    providerSessionId: ProviderSessionId.make("dsh-adapter-provider-session"),
    modelSelection,
    runtimePolicy,
  });
  const providerThread = yield* runtime.ensureThread({
    threadId,
    modelSelection,
    runtimePolicy,
  });
  return { ...harness, runtimePolicy, modelSelection, runtime, providerThread };
});

const runAdapterTurn = Effect.fn("DshAdapterTest.runTurn")(function* (input: {
  readonly runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly modelSelection: ModelSelection;
  readonly runtimePolicy: ReturnType<typeof makePolicy>;
  readonly ordinal: number;
  readonly text?: string;
}) {
  const now = yield* DateTime.now;
  yield* input.runtime.startTurn({
    appThread: {
      id: threadId,
      projectId: ProjectId.make("dsh-adapter-project"),
      createdBy: "user",
      creationSource: "web",
      title: "DSH adapter test",
      providerInstanceId: instanceId,
      modelSelection: input.modelSelection,
      runtimeMode: input.runtimePolicy.runtimeMode,
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: input.providerThread.id,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
    threadId,
    providerThread: input.providerThread,
    runId: RunId.make(`dsh-adapter-run-${input.ordinal}`),
    runOrdinal: input.ordinal,
    providerTurnOrdinal: input.ordinal,
    attemptId: RunAttemptId.make(`dsh-adapter-attempt-${input.ordinal}`),
    rootNodeId: NodeId.make(`dsh-adapter-root-${input.ordinal}`),
    modelSelection: input.modelSelection,
    runtimePolicy: input.runtimePolicy,
    message: {
      messageId: MessageId.make(`dsh-adapter-message-${input.ordinal}`),
      createdBy: "user",
      creationSource: "web",
      text: input.text ?? "hello",
      attachments: [],
    },
  });
  const events = yield* input.runtime.events.pipe(
    Stream.takeUntil((event) => event.type === "turn.terminal"),
    Stream.runCollect,
  );
  return Array.from(events, (event) => event);
});

const assertOpened = (result: Result.Result<unknown, unknown>) => {
  assert.isTrue(Result.isSuccess(result), Result.isFailure(result) ? String(result.failure) : "");
};

const failureText = (failure: unknown): string => {
  if (typeof failure !== "object" || failure === null) return String(failure);
  const record = failure as { readonly message?: unknown; readonly cause?: unknown };
  return [record.message, record.cause]
    .filter((value) => value !== undefined)
    .map(failureText)
    .join(" | ");
};

const assertRejected = (result: Result.Result<unknown, unknown>, text: string) => {
  assert.isTrue(Result.isFailure(result));
  if (Result.isFailure(result)) assert.include(failureText(result.failure), text);
};

describe("DeepSeek Harness adapter permission policy", () => {
  it.effect("enforces read-only over a stored danger-full-access preset", () =>
    Effect.gen(function* () {
      const opened = yield* openPermissionSession({
        runtimeMode: "approval-required",
        storedPreset: "danger-full-access",
        environment: { FAKE_DSH_PERMISSION_PRESET: "danger-full-access" },
      });
      assertOpened(opened.result);
      assert.deepStrictEqual(opened.permissionRequests, ["read-only"]);
      assert.isFalse(opened.permissionRequests.includes("danger-full-access"));
      assert.strictEqual(opened.state, "read-only");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("enforces workspace-write for auto-accept-edits over a stored stronger preset", () =>
    Effect.gen(function* () {
      const opened = yield* openPermissionSession({
        runtimeMode: "auto-accept-edits",
        storedPreset: "danger-full-access",
        environment: { FAKE_DSH_PERMISSION_PRESET: "danger-full-access" },
      });
      assertOpened(opened.result);
      assert.deepStrictEqual(opened.permissionRequests, ["workspace-write"]);
      assert.strictEqual(opened.state, "workspace-write");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("enforces read-only when an explicit policy overrides full access", () =>
    Effect.gen(function* () {
      const opened = yield* openPermissionSession({
        runtimeMode: "full-access",
        approvalPolicy: "on-request",
        storedPreset: "danger-full-access",
        environment: { FAKE_DSH_PERMISSION_PRESET: "danger-full-access" },
      });
      assertOpened(opened.result);
      assert.deepStrictEqual(opened.permissionRequests, ["read-only"]);
      assert.strictEqual(opened.state, "read-only");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("downgrades the agent default even without a stored option", () =>
    Effect.gen(function* () {
      const opened = yield* openPermissionSession({
        runtimeMode: "approval-required",
        environment: { FAKE_DSH_PERMISSION_PRESET: "danger-full-access" },
      });
      assertOpened(opened.result);
      assert.deepStrictEqual(opened.permissionRequests, ["read-only"]);
      assert.strictEqual(opened.state, "read-only");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect(
    "fails closed when an unsafe current preset cannot be downgraded to a missing choice",
    () =>
      Effect.gen(function* () {
        const opened = yield* openPermissionSession({
          runtimeMode: "approval-required",
          storedPreset: "danger-full-access",
          environment: {
            FAKE_DSH_PERMISSION_PRESET: "danger-full-access",
            FAKE_DSH_PERMISSION_OPTIONS: "workspace-write,danger-full-access",
          },
        });
        assertRejected(opened.result, "safe preset is unavailable");
        assert.deepStrictEqual(opened.permissionRequests, []);
        assert.strictEqual(opened.state, "danger-full-access");
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("fails closed on a new session when the live preset is not offered", () =>
    Effect.gen(function* () {
      const opened = yield* openPermissionSession({
        runtimeMode: "approval-required",
        environment: {
          FAKE_DSH_PERMISSION_PRESET: "read-only",
          FAKE_DSH_PERMISSION_OPTIONS: "workspace-write,danger-full-access",
        },
      });
      assertRejected(opened.result, "safe preset is unavailable");
      assert.deepStrictEqual(opened.permissionRequests, []);
      assert.strictEqual(opened.state, "read-only");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("reconfigures a new session when the live preset is not offered", () =>
    Effect.gen(function* () {
      const opened = yield* openPermissionSession({
        runtimeMode: "auto-accept-edits",
        environment: {
          FAKE_DSH_PERMISSION_PRESET: "read-only",
          FAKE_DSH_PERMISSION_OPTIONS: "workspace-write,danger-full-access",
        },
      });
      assertOpened(opened.result);
      assert.deepStrictEqual(opened.permissionRequests, ["workspace-write"]);
      assert.strictEqual(opened.state, "workspace-write");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("propagates a rejected mandatory permission downgrade before a prompt", () =>
    Effect.gen(function* () {
      const opened = yield* openPermissionSession({
        runtimeMode: "approval-required",
        storedPreset: "danger-full-access",
        environment: {
          FAKE_DSH_PERMISSION_PRESET: "danger-full-access",
          FAKE_DSH_REJECT_PERMISSION_SWITCH: "1",
        },
      });
      assertRejected(opened.result, "permission preset rejected");
      assert.deepStrictEqual(opened.permissionRequests, ["read-only"]);
      assert.strictEqual(opened.state, "danger-full-access");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect.each(["constructor", "toString", "__proto__"])(
    "downgrades a live preset named after an object prototype key (%s)",
    (malformedPreset) =>
      Effect.gen(function* () {
        const opened = yield* openPermissionSession({
          runtimeMode: "approval-required",
          environment: { FAKE_DSH_PERMISSION_PRESET: malformedPreset },
        });
        assertOpened(opened.result);
        assert.deepStrictEqual(opened.permissionRequests, ["read-only"]);
        assert.strictEqual(opened.state, "read-only");
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("fails closed when a permission downgrade is not applied", () =>
    Effect.gen(function* () {
      const opened = yield* openPermissionSession({
        runtimeMode: "approval-required",
        storedPreset: "danger-full-access",
        environment: {
          FAKE_DSH_PERMISSION_PRESET: "danger-full-access",
          FAKE_DSH_IGNORE_PERMISSION_SWITCH: "1",
        },
      });
      assertRejected(opened.result, "did not apply the required permission preset");
      assert.deepStrictEqual(opened.permissionRequests, ["read-only"]);
      assert.strictEqual(opened.state, "danger-full-access");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect.each([
    { label: "empty options", response: "empty-options" },
    { label: "options without the effective value", response: "missing-effective" },
    { label: "a non-select option", response: "malformed-type" },
    { label: "a prototype-key effective value", response: "prototype-current" },
  ])("fails closed when a permission downgrade response has $label", ({ response }) =>
    Effect.gen(function* () {
      const opened = yield* openPermissionSession({
        runtimeMode: "approval-required",
        environment: {
          FAKE_DSH_PERMISSION_PRESET: "danger-full-access",
          FAKE_DSH_PERMISSION_RESPONSE: response,
        },
      });
      assertRejected(opened.result, "did not apply the required permission preset");
      assert.deepStrictEqual(opened.permissionRequests, ["read-only"]);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("honors a stricter user selection under a permissive Cox mode", () =>
    Effect.gen(function* () {
      const opened = yield* openPermissionSession({
        runtimeMode: "full-access",
        storedPreset: "read-only",
        environment: { FAKE_DSH_PERMISSION_PRESET: "danger-full-access" },
      });
      assertOpened(opened.result);
      assert.deepStrictEqual(opened.permissionRequests, ["read-only"]);
      assert.isFalse(opened.permissionRequests.includes("danger-full-access"));
      assert.strictEqual(opened.state, "read-only");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("enforces the policy again when resuming a saved session", () =>
    Effect.gen(function* () {
      const opened = yield* openPermissionSession({
        runtimeMode: "approval-required",
        storedPreset: "danger-full-access",
        initialNativeThreadId: "fake-resumed-session",
        environment: {
          FAKE_DSH_RESUME: "1",
          FAKE_DSH_PERMISSION_PRESET: "danger-full-access",
        },
      });
      assertOpened(opened.result);
      assert.include(
        opened.requests.map((request) => request.method),
        "session/resume",
      );
      assert.deepStrictEqual(opened.permissionRequests, ["read-only"]);
      assert.strictEqual(opened.state, "read-only");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("fails closed on resume when a saved unsafe preset cannot be downgraded", () =>
    Effect.gen(function* () {
      const opened = yield* openPermissionSession({
        runtimeMode: "approval-required",
        storedPreset: "danger-full-access",
        initialNativeThreadId: "fake-resumed-unsafe",
        environment: {
          FAKE_DSH_RESUME: "1",
          FAKE_DSH_PERMISSION_PRESET: "danger-full-access",
          FAKE_DSH_PERMISSION_OPTIONS: "workspace-write,danger-full-access",
        },
      });
      assertRejected(opened.result, "safe preset is unavailable");
      assert.include(
        opened.requests.map((request) => request.method),
        "session/resume",
      );
      assert.deepStrictEqual(opened.permissionRequests, []);
      assert.strictEqual(opened.state, "danger-full-access");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("fails closed on resume when the saved live preset is not offered", () =>
    Effect.gen(function* () {
      const opened = yield* openPermissionSession({
        runtimeMode: "approval-required",
        storedPreset: "danger-full-access",
        initialNativeThreadId: "fake-resumed-unoffered",
        environment: {
          FAKE_DSH_RESUME: "1",
          FAKE_DSH_PERMISSION_PRESET: "read-only",
          FAKE_DSH_PERMISSION_OPTIONS: "workspace-write,danger-full-access",
        },
      });
      assertRejected(opened.result, "safe preset is unavailable");
      assert.include(
        opened.requests.map((request) => request.method),
        "session/resume",
      );
      assert.deepStrictEqual(opened.permissionRequests, []);
      assert.strictEqual(opened.state, "read-only");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("reconfigures a resumed session when the saved live preset is not offered", () =>
    Effect.gen(function* () {
      const opened = yield* openPermissionSession({
        runtimeMode: "auto-accept-edits",
        storedPreset: "danger-full-access",
        initialNativeThreadId: "fake-resumed-reconfigure",
        environment: {
          FAKE_DSH_RESUME: "1",
          FAKE_DSH_PERMISSION_PRESET: "read-only",
          FAKE_DSH_PERMISSION_OPTIONS: "workspace-write,danger-full-access",
        },
      });
      assertOpened(opened.result);
      assert.include(
        opened.requests.map((request) => request.method),
        "session/resume",
      );
      assert.deepStrictEqual(opened.permissionRequests, ["workspace-write"]);
      assert.strictEqual(opened.state, "workspace-write");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect.each([
    { label: "an older version", version: "0.2.2-rc.5" as const },
    { label: "an unknown version", version: null },
  ])("fails closed for a restrictive policy on $label", ({ version }) =>
    Effect.gen(function* () {
      const opened = yield* openPermissionSession({
        runtimeMode: "approval-required",
        storedPreset: "danger-full-access",
        version,
        environment: { FAKE_DSH_PERMISSION_PRESET: "danger-full-access" },
      });
      assertRejected(opened.result, "cannot verify the required permission policy");
      assert.deepStrictEqual(opened.permissionRequests, []);
      assert.strictEqual(opened.state, "danger-full-access");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect.each([
    { label: "an older version", version: "0.2.2-rc.5" as const },
    { label: "an unknown version", version: null },
  ])(
    "fails closed for an explicit read-only selection on $label under full access",
    ({ version }) =>
      Effect.gen(function* () {
        const opened = yield* openPermissionSession({
          runtimeMode: "full-access",
          storedPreset: "read-only",
          version,
          environment: { FAKE_DSH_PERMISSION_PRESET: "danger-full-access" },
        });
        assertRejected(opened.result, "cannot verify the required permission policy");
        assert.deepStrictEqual(opened.permissionRequests, []);
        assert.strictEqual(opened.state, "danger-full-access");
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("fails closed when the permission preset select option is missing", () =>
    Effect.gen(function* () {
      const opened = yield* openPermissionSession({
        runtimeMode: "approval-required",
        storedPreset: "danger-full-access",
        environment: { FAKE_DSH_PERMISSION_PRESET: "none" },
      });
      assertRejected(opened.result, "cannot verify the required permission policy");
      assert.deepStrictEqual(opened.permissionRequests, []);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect.each([
    { label: "wrong type", environment: { FAKE_DSH_PERMISSION_OPTION_MALFORMED: "boolean" } },
    { label: "empty choices", environment: { FAKE_DSH_PERMISSION_OPTIONS: "empty" } },
  ])(
    "fails closed when the permission preset select option is malformed ($label)",
    ({ environment }) =>
      Effect.gen(function* () {
        const opened = yield* openPermissionSession({
          runtimeMode: "approval-required",
          storedPreset: "danger-full-access",
          environment: {
            FAKE_DSH_PERMISSION_PRESET: "danger-full-access",
            ...environment,
          },
        });
        assertRejected(opened.result, "cannot verify the required permission policy");
        assert.deepStrictEqual(opened.permissionRequests, []);
        assert.strictEqual(opened.state, "danger-full-access");
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect.each([
    {
      label: "missing",
      environment: { FAKE_DSH_PERMISSION_PRESET: "none" },
      expectedState: "none",
    },
    {
      label: "malformed",
      environment: {
        FAKE_DSH_PERMISSION_PRESET: "danger-full-access",
        FAKE_DSH_PERMISSION_OPTION_MALFORMED: "boolean",
      },
      expectedState: "danger-full-access",
    },
  ])(
    "fails closed for an explicit read-only selection when the select option is $label",
    ({ environment, expectedState }) =>
      Effect.gen(function* () {
        const opened = yield* openPermissionSession({
          runtimeMode: "full-access",
          storedPreset: "read-only",
          environment,
        });
        assertRejected(opened.result, "cannot verify the required permission policy");
        assert.deepStrictEqual(opened.permissionRequests, []);
        assert.strictEqual(opened.state, expectedState);
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect.each([
    { label: "an older version", version: "0.2.2-rc.5" as const },
    { label: "an unknown version", version: null },
  ])("fails closed on a restrictive resume for $label", ({ version }) =>
    Effect.gen(function* () {
      const opened = yield* openPermissionSession({
        runtimeMode: "approval-required",
        storedPreset: "danger-full-access",
        initialNativeThreadId: "fake-resumed-unknown",
        version,
        environment: {
          FAKE_DSH_RESUME: "1",
          FAKE_DSH_PERMISSION_PRESET: "danger-full-access",
        },
      });
      assertRejected(opened.result, "cannot verify the required permission policy");
      assert.include(
        opened.requests.map((request) => request.method),
        "session/resume",
      );
      assert.deepStrictEqual(opened.permissionRequests, []);
      assert.strictEqual(opened.state, "danger-full-access");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("fails closed on a restrictive resume when the select option is missing", () =>
    Effect.gen(function* () {
      const opened = yield* openPermissionSession({
        runtimeMode: "approval-required",
        storedPreset: "danger-full-access",
        initialNativeThreadId: "fake-resumed-missing",
        environment: {
          FAKE_DSH_RESUME: "1",
          FAKE_DSH_PERMISSION_PRESET: "none",
        },
      });
      assertRejected(opened.result, "cannot verify the required permission policy");
      assert.include(
        opened.requests.map((request) => request.method),
        "session/resume",
      );
      assert.deepStrictEqual(opened.permissionRequests, []);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("keeps full access usable on an older version when no restriction is requested", () =>
    Effect.gen(function* () {
      const opened = yield* openPermissionSession({
        runtimeMode: "full-access",
        version: "0.2.2-rc.5",
        environment: { FAKE_DSH_PERMISSION_PRESET: "danger-full-access" },
      });
      assertOpened(opened.result);
      assert.deepStrictEqual(opened.permissionRequests, []);
      assert.strictEqual(opened.state, "danger-full-access");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("keeps full access usable when the permission preset option is absent", () =>
    Effect.gen(function* () {
      const opened = yield* openPermissionSession({
        runtimeMode: "full-access",
        environment: { FAKE_DSH_PERMISSION_PRESET: "none" },
      });
      assertOpened(opened.result);
      assert.deepStrictEqual(opened.permissionRequests, []);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});

describe("DeepSeek Harness adapter reused-session permission policy", () => {
  it.effect("downgrades before an unchanged second turn after the policy tightens", () =>
    Effect.gen(function* () {
      const opened = yield* openTurnSession({
        runtimeMode: "full-access",
        environment: { FAKE_DSH_PERMISSION_PRESET: "danger-full-access" },
      });
      yield* runAdapterTurn({
        runtime: opened.runtime,
        providerThread: opened.providerThread,
        modelSelection: opened.modelSelection,
        runtimePolicy: opened.runtimePolicy,
        ordinal: 1,
      });
      const requestsAfterFirst = yield* readRequests(opened.requestLog);
      const firstPromptIndex = requestsAfterFirst.findIndex(
        (request) => request.method === "session/prompt",
      );
      assert.isAtLeast(firstPromptIndex, 0);
      yield* runAdapterTurn({
        runtime: opened.runtime,
        providerThread: opened.providerThread,
        modelSelection: opened.modelSelection,
        runtimePolicy: makePolicy(opened.workspace, "approval-required"),
        ordinal: 2,
      });
      const requests = yield* readRequests(opened.requestLog);
      const secondTurnRequests = requests.slice(firstPromptIndex + 1);
      const secondPromptIndex = secondTurnRequests.findIndex(
        (request) => request.method === "session/prompt",
      );
      assert.isAtLeast(secondPromptIndex, 0);
      const beforeSecondPrompt = secondTurnRequests.slice(0, secondPromptIndex);
      assert.deepStrictEqual(
        beforeSecondPrompt
          .filter((request) => request.method === "session/set_config_option")
          .map((request) => [request.params?.configId, request.params?.value]),
        [["permission_preset", "read-only"]],
      );
      assert.strictEqual(yield* readPermissionState(opened.stateLog), "read-only");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("rechecks a live preset raised by config_option_update before the next prompt", () =>
    Effect.gen(function* () {
      const opened = yield* openTurnSession({
        runtimeMode: "approval-required",
        environment: {
          FAKE_DSH_PERMISSION_PRESET: "read-only",
          FAKE_DSH_PERMISSION_PRESET_ON_PROMPT: "danger-full-access",
        },
      });
      yield* runAdapterTurn({
        runtime: opened.runtime,
        providerThread: opened.providerThread,
        modelSelection: opened.modelSelection,
        runtimePolicy: opened.runtimePolicy,
        ordinal: 1,
      });
      assert.strictEqual(yield* readPermissionState(opened.stateLog), "danger-full-access");
      const beforeSecond = yield* readRequests(opened.requestLog);
      const firstPromptIndex = beforeSecond.findIndex(
        (request) => request.method === "session/prompt",
      );
      yield* runAdapterTurn({
        runtime: opened.runtime,
        providerThread: opened.providerThread,
        modelSelection: opened.modelSelection,
        runtimePolicy: opened.runtimePolicy,
        ordinal: 2,
      });
      const requests = yield* readRequests(opened.requestLog);
      const secondTurnRequests = requests.slice(firstPromptIndex + 1);
      const secondPromptIndex = secondTurnRequests.findIndex(
        (request) => request.method === "session/prompt",
      );
      assert.isAtLeast(secondPromptIndex, 0);
      const beforeSecondPrompt = secondTurnRequests.slice(0, secondPromptIndex);
      assert.deepStrictEqual(
        beforeSecondPrompt
          .filter((request) => request.method === "session/set_config_option")
          .map((request) => [request.params?.configId, request.params?.value]),
        [["permission_preset", "read-only"]],
      );
      assert.strictEqual(yield* readPermissionState(opened.stateLog), "read-only");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("reapplies an explicit read-only selection after a live preset increase", () =>
    Effect.gen(function* () {
      const opened = yield* openTurnSession({
        runtimeMode: "full-access",
        storedPreset: "read-only",
        environment: {
          FAKE_DSH_PERMISSION_PRESET: "danger-full-access",
          FAKE_DSH_PERMISSION_PRESET_ON_PROMPT: "danger-full-access",
        },
      });
      yield* runAdapterTurn({
        runtime: opened.runtime,
        providerThread: opened.providerThread,
        modelSelection: opened.modelSelection,
        runtimePolicy: opened.runtimePolicy,
        ordinal: 1,
      });
      assert.strictEqual(yield* readPermissionState(opened.stateLog), "danger-full-access");
      const beforeSecond = yield* readRequests(opened.requestLog);
      const firstPromptIndex = beforeSecond.findIndex(
        (request) => request.method === "session/prompt",
      );
      yield* runAdapterTurn({
        runtime: opened.runtime,
        providerThread: opened.providerThread,
        modelSelection: opened.modelSelection,
        runtimePolicy: opened.runtimePolicy,
        ordinal: 2,
      });
      const requests = yield* readRequests(opened.requestLog);
      const secondTurnRequests = requests.slice(firstPromptIndex + 1);
      const secondPromptIndex = secondTurnRequests.findIndex(
        (request) => request.method === "session/prompt",
      );
      assert.isAtLeast(secondPromptIndex, 0);
      assert.deepStrictEqual(
        secondTurnRequests
          .slice(0, secondPromptIndex)
          .filter((request) => request.method === "session/set_config_option")
          .map((request) => [request.params?.configId, request.params?.value]),
        [["permission_preset", "read-only"]],
      );
      assert.strictEqual(yield* readPermissionState(opened.stateLog), "read-only");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect.each([
    { label: "rejects", environment: { FAKE_DSH_REJECT_PERMISSION_SWITCH: "1" } },
    { label: "ignores", environment: { FAKE_DSH_IGNORE_PERMISSION_SWITCH: "1" } },
  ])(
    "sends no second prompt when a downgrade after a live increase $label the change",
    ({ environment }) =>
      Effect.gen(function* () {
        const opened = yield* openTurnSession({
          runtimeMode: "approval-required",
          environment: {
            FAKE_DSH_PERMISSION_PRESET: "read-only",
            FAKE_DSH_PERMISSION_PRESET_ON_PROMPT: "danger-full-access",
            ...environment,
          },
        });
        yield* runAdapterTurn({
          runtime: opened.runtime,
          providerThread: opened.providerThread,
          modelSelection: opened.modelSelection,
          runtimePolicy: opened.runtimePolicy,
          ordinal: 1,
        });
        const result = yield* Effect.result(
          runAdapterTurn({
            runtime: opened.runtime,
            providerThread: opened.providerThread,
            modelSelection: opened.modelSelection,
            runtimePolicy: opened.runtimePolicy,
            ordinal: 2,
          }),
        );
        assert.isTrue(Result.isFailure(result));
        const requests = yield* readRequests(opened.requestLog);
        assert.strictEqual(
          requests.filter((request) => request.method === "session/prompt").length,
          1,
        );
        assert.strictEqual(yield* readPermissionState(opened.stateLog), "danger-full-access");
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect.each([
    { label: "empty options", response: "empty-options" },
    { label: "options without the effective value", response: "missing-effective" },
    { label: "a non-select option", response: "malformed-type" },
    { label: "a prototype-key effective value", response: "prototype-current" },
  ])(
    "sends no second prompt when a downgrade response has $label after a live increase",
    ({ response }) =>
      Effect.gen(function* () {
        const opened = yield* openTurnSession({
          runtimeMode: "approval-required",
          environment: {
            FAKE_DSH_PERMISSION_PRESET: "read-only",
            FAKE_DSH_PERMISSION_PRESET_ON_PROMPT: "danger-full-access",
            FAKE_DSH_PERMISSION_RESPONSE: response,
          },
        });
        yield* runAdapterTurn({
          runtime: opened.runtime,
          providerThread: opened.providerThread,
          modelSelection: opened.modelSelection,
          runtimePolicy: opened.runtimePolicy,
          ordinal: 1,
        });
        const result = yield* Effect.result(
          runAdapterTurn({
            runtime: opened.runtime,
            providerThread: opened.providerThread,
            modelSelection: opened.modelSelection,
            runtimePolicy: opened.runtimePolicy,
            ordinal: 2,
          }),
        );
        assert.isTrue(Result.isFailure(result));
        const retry = yield* Effect.result(
          runAdapterTurn({
            runtime: opened.runtime,
            providerThread: opened.providerThread,
            modelSelection: opened.modelSelection,
            runtimePolicy: opened.runtimePolicy,
            ordinal: 3,
          }),
        );
        assert.isTrue(Result.isFailure(retry));
        const requests = yield* readRequests(opened.requestLog);
        assert.strictEqual(
          requests.filter((request) => request.method === "session/prompt").length,
          1,
        );
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("reuses an already-safe session without replaying configuration options", () =>
    Effect.gen(function* () {
      const opened = yield* openTurnSession({
        runtimeMode: "approval-required",
        environment: { FAKE_DSH_PERMISSION_PRESET: "read-only" },
      });
      assert.deepStrictEqual(
        (yield* readRequests(opened.requestLog))
          .filter((request) => request.method === "session/set_config_option")
          .map((request) => request.params?.configId),
        [],
      );
      yield* runAdapterTurn({
        runtime: opened.runtime,
        providerThread: opened.providerThread,
        modelSelection: opened.modelSelection,
        runtimePolicy: opened.runtimePolicy,
        ordinal: 1,
      });
      yield* runAdapterTurn({
        runtime: opened.runtime,
        providerThread: opened.providerThread,
        modelSelection: opened.modelSelection,
        runtimePolicy: opened.runtimePolicy,
        ordinal: 2,
      });
      const requests = yield* readRequests(opened.requestLog);
      assert.strictEqual(
        requests.filter((request) => request.method === "session/prompt").length,
        2,
      );
      assert.deepStrictEqual(
        requests
          .filter((request) => request.method === "session/set_config_option")
          .map((request) => request.params?.configId),
        [],
      );
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});

describe("DeepSeek Harness adapter session info version gate", () => {
  const runPromptAndCollect = Effect.fn("DshAdapterTest.sessionInfo")(function* (input: {
    readonly version?: string | null | (() => Effect.Effect<string | null>);
  }) {
    const harness = yield* makeHarness({
      ...(input.version === undefined ? {} : { version: input.version }),
      environment: {
        FAKE_DSH_SESSION_INFO_ON_PROMPT: JSON.stringify({
          title: "Native session title",
          updatedAt: "2026-12-22T00:00:00.000Z",
        }),
      },
    });
    const runtimePolicy = makePolicy(harness.workspace, "full-access");
    const modelSelection = { instanceId, model: "deepseek-official/deepseek-flash" } as const;
    const runtime = yield* harness.adapter.openSession({
      threadId,
      providerSessionId: ProviderSessionId.make("dsh-adapter-provider-session"),
      modelSelection,
      runtimePolicy,
    });
    const providerThread = yield* runtime.ensureThread({
      threadId,
      modelSelection,
      runtimePolicy,
    });
    const now = yield* DateTime.now;
    yield* runtime.startTurn({
      appThread: {
        id: threadId,
        projectId: ProjectId.make("dsh-adapter-project"),
        createdBy: "user",
        creationSource: "web",
        title: "DSH adapter test",
        providerInstanceId: instanceId,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: providerThread.id,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      },
      threadId,
      providerThread,
      runId: RunId.make("dsh-adapter-run"),
      runOrdinal: 1,
      providerTurnOrdinal: 1,
      attemptId: RunAttemptId.make("dsh-adapter-attempt"),
      rootNodeId: NodeId.make("dsh-adapter-root"),
      modelSelection,
      runtimePolicy,
      message: {
        messageId: MessageId.make("dsh-adapter-message"),
        createdBy: "user",
        creationSource: "web",
        text: "hello",
        attachments: [],
      },
    });
    const events = yield* runtime.events.pipe(
      Stream.takeUntil((event) => event.type === "turn.terminal"),
      Stream.runCollect,
    );
    return Array.from(events, (event) => event);
  });

  it.effect(
    "projects session_info_update into provider thread metadata on supported versions",
    () =>
      Effect.gen(function* () {
        const events = yield* runPromptAndCollect({ version: "0.3.0-rc.4" });
        const metadata = events.flatMap((event) =>
          event.type === "provider_thread.updated" ? [event.providerThread.nativeMetadata] : [],
        );
        assert.isTrue(
          metadata.some(
            (entry) =>
              entry?.title === "Native session title" &&
              entry.updatedAt === "2026-12-22T00:00:00.000Z",
          ),
        );
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect.each([
    { label: "old version", version: "0.2.2-rc.5" as const },
    { label: "unknown version", version: null },
  ])("ignores session_info_update on $label", ({ version }) =>
    Effect.gen(function* () {
      const events = yield* runPromptAndCollect({ version });
      const titled = events.some(
        (event) =>
          event.type === "provider_thread.updated" &&
          event.providerThread.nativeMetadata?.title !== undefined,
      );
      assert.isFalse(titled);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});
