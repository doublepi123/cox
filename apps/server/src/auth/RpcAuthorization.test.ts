import {
  AuthEnvironmentMaintainScope,
  AuthDiagnosticsReadScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  NodeId,
  ORCHESTRATION_V2_WS_METHODS,
  type OmpControlAction,
  ProviderDriverKind,
  ProviderInstanceId,
  ScheduledTaskError,
  SecretProviderId,
  SecretRef,
  ThreadId,
  TurnItemId,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSourceControlWriteScope,
  AuthTerminalReadScope,
  AuthTerminalOperateScope,
  WS_METHODS,
  WsRpcGroup,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as RpcTest from "effect/rpc/RpcTest";

import { RPC_REQUIRED_SCOPES, requiredScopeForRpcMethod } from "./RpcAuthorization.ts";
import * as RpcAuthorization from "./RpcAuthorization.ts";

describe("RPC authorization scopes", () => {
  it("declares exactly one scope for every RPC in the server group", () => {
    expect(new Set(Object.keys(RPC_REQUIRED_SCOPES))).toEqual(new Set(WsRpcGroup.requests.keys()));
  });
  it("requires provider management for model discovery", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.modelServiceDiscover)).toBe(
      AuthProvidersManageScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.modelServicePlugin)).toBe(AuthProvidersManageScope);
    expect(requiredScopeForRpcMethod(WS_METHODS.modelServiceTest)).toBe(AuthProvidersManageScope);
  });
  it.effect("guards composer values and provider references separately", () =>
    Effect.gen(function* () {
      const method = WS_METHODS.secretsStorePasted;
      const group = WsRpcGroup.omit(
        ...[...WsRpcGroup.requests.keys()].filter(
          (key): key is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof method> => key !== method,
        ),
      );
      const handler = group.toLayerHandler(method, () =>
        Effect.succeed({ ref: SecretRef.make("fake-ref") }),
      );
      const client = (...scopes: Parameters<typeof RpcAuthorization.layer>[0]) =>
        RpcTest.makeClient(group).pipe(
          Effect.provide(Layer.merge(handler, RpcAuthorization.layer(scopes))),
        );
      const projectId = ProjectId.make("project");
      const typed = { projectId, value: "fake-value" };
      const reference = {
        projectId,
        reference: { provider: SecretProviderId.make("vault"), reference: "fake://test" },
      };
      const read = yield* client(AuthOrchestrationReadScope);
      expect(yield* read[method](typed).pipe(Effect.flip)).toMatchObject({
        requiredPermission: AuthOrchestrationOperateScope,
      });
      const operate = yield* client(AuthOrchestrationOperateScope);
      yield* operate[method](typed);
      expect(yield* operate[method](reference).pipe(Effect.flip)).toMatchObject({
        requiredPermission: AuthProvidersManageScope,
      });
      const both = yield* client(AuthOrchestrationOperateScope, AuthProvidersManageScope);
      yield* both[method](reference);
    }),
  );

  it.effect("denies model service plugin management without provider management scope", () =>
    Effect.gen(function* () {
      const method = WS_METHODS.modelServicePlugin;
      const group = WsRpcGroup.omit(
        ...[...WsRpcGroup.requests.keys()].filter(
          (key): key is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof method> => key !== method,
        ),
      );
      const denied = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.mergeAll(
            group.toLayerHandler(method, () => Effect.succeed({ plugins: [] })),
            RpcAuthorization.layer([AuthOrchestrationReadScope]),
          ),
        ),
      );
      expect(yield* denied[method]({ action: "list" }).pipe(Effect.flip)).toMatchObject({
        requiredPermission: AuthProvidersManageScope,
      });
      const allowed = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.mergeAll(
            group.toLayerHandler(method, () => Effect.succeed({ plugins: [] })),
            RpcAuthorization.layer([AuthProvidersManageScope]),
          ),
        ),
      );
      expect(yield* allowed[method]({ action: "list" })).toEqual({ plugins: [] });
    }).pipe(Effect.scoped),
  );

  it("keeps webhook delivery logs, which hold request bodies, behind operate scope", () => {
    for (const method of [
      WS_METHODS.scheduledTasksListWebhookDeliveries,
      WS_METHODS.scheduledTasksGetWebhookDelivery,
      WS_METHODS.scheduledTasksRotateWebhookToken,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationOperateScope);
    }
  });

  it("keeps triage, which seeds an agent that reads logs and the database, behind operate scope", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.serverPrepareTriage)).toBe(
      AuthOrchestrationOperateScope,
    );
  });

  it("separates passive terminal observation from operations that can change a shell", () => {
    for (const method of [WS_METHODS.terminalObserve, WS_METHODS.subscribeTerminalMetadata]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthTerminalReadScope);
    }
    for (const method of [
      WS_METHODS.terminalAttach,
      WS_METHODS.terminalOpen,
      WS_METHODS.terminalWrite,
      WS_METHODS.terminalResize,
      WS_METHODS.terminalClear,
      WS_METHODS.terminalClose,
      WS_METHODS.previewStopLocalServer,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthTerminalOperateScope);
    }
  });

  it("lets file readers see a task folder and takes source control to add a repository to it", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.workspaceTaskFolder)).toBe(AuthFilesystemReadScope);
    expect(requiredScopeForRpcMethod(WS_METHODS.workspaceAddTaskFolderRepository)).toBe(
      AuthSourceControlWriteScope,
    );
  });

  it("rejects unknown RPC method names", () => {
    for (const method of ["server.notRegistered", "toString", "constructor"]) {
      expect(() => requiredScopeForRpcMethod(method)).toThrow(
        `RPC method ${method} has no declared authorization scope.`,
      );
    }
  });
});

describe("RPC scope middleware", () => {
  const tested = [WS_METHODS.serverProbe, WS_METHODS.serverRetryResourceTelemetry] as const;
  const group = WsRpcGroup.omit(
    ...[...WsRpcGroup.requests.keys()].filter(
      (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, (typeof tested)[number]> =>
        !(tested as ReadonlyArray<string>).includes(tag),
    ),
  );

  it.effect.each([
    { scopes: [AuthOrchestrationReadScope], missing: AuthEnvironmentMaintainScope },
    {
      scopes: [AuthOrchestrationReadScope, AuthEnvironmentMaintainScope],
      missing: AuthDiagnosticsReadScope,
    },
  ])("rejects telemetry retry without $missing before its handler runs", ({ scopes, missing }) =>
    Effect.gen(function* () {
      const handled: Array<string> = [];
      const client = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.mergeAll(
            group.toLayerHandler(WS_METHODS.serverProbe, () => Effect.succeed({})),
            group.toLayerHandler(WS_METHODS.serverRetryResourceTelemetry, () =>
              Effect.sync(() => handled.push("retry")).pipe(Effect.andThen(Effect.never)),
            ),
            RpcAuthorization.layer(scopes),
          ),
        ),
      );

      expect(yield* client[WS_METHODS.serverProbe]({})).toEqual({});
      expect(
        yield* client[WS_METHODS.serverRetryResourceTelemetry]({}).pipe(Effect.flip),
      ).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
        requiredPermission: missing,
      });
      expect(handled).toEqual([]);
    }).pipe(Effect.scoped),
  );
});

it.effect("denies project knowledge to thread operators and prevents read-only edits", () =>
  Effect.gen(function* () {
    const read = WS_METHODS.projectsKnowledgeRead;
    const list = WS_METHODS.projectsTaskList;
    const files = WS_METHODS.projectsPrepareTaskAttachments;
    const write = WS_METHODS.projectsKnowledgeWrite;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          method,
        ): method is Exclude<
          keyof typeof RPC_REQUIRED_SCOPES,
          typeof read | typeof write | typeof list | typeof files
        > => method !== read && method !== write && method !== list && method !== files,
      ),
    );
    const projectId = ProjectId.make("project-1");
    const snapshot = {
      revision: "initial",
      entries: [],
      pins: [],
      memoryEnabled: false,
      repositoryEnabled: false,
      toolsEnabled: true,
    };
    const clientFor = (canRead: boolean) =>
      RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.mergeAll(
            group.toLayerHandler(read, () => Effect.succeed(snapshot)),
            group.toLayerHandler(list, () => Effect.succeed([])),
            group.toLayerHandler(files, () => Effect.succeed([])),
            group.toLayerHandler(write, () => Effect.succeed(snapshot)),
            RpcAuthorization.layer([
              AuthOrchestrationReadScope,
              AuthOrchestrationOperateScope,
              ...(canRead ? [AuthFilesystemReadScope] : []),
            ]),
          ),
        ),
      );
    const threadClient = yield* clientFor(false);
    const selection = {
      projectId,
      taskId: "11111111-1111-4111-8111-111111111111",
      attachmentIds: ["22222222-2222-4222-8222-222222222222"],
    };
    expect(yield* threadClient[files](selection).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthFilesystemReadScope,
    });
    expect(yield* threadClient[list]({ projectId }).pipe(Effect.flip)).toMatchObject({
      _tag: "EnvironmentAuthorizationError",
      requiredPermission: AuthFilesystemReadScope,
    });
    expect(yield* threadClient[read]({ projectId }).pipe(Effect.flip)).toMatchObject({
      _tag: "EnvironmentAuthorizationError",
      requiredPermission: AuthFilesystemReadScope,
    });
    const reader = yield* clientFor(true);
    expect(yield* reader[files](selection)).toEqual([]);
    expect(yield* reader[list]({ projectId })).toEqual([]);
    expect(yield* reader[read]({ projectId })).toEqual(snapshot);
    expect(
      yield* reader[write]({
        projectId,
        revision: snapshot.revision,
        change: { type: "settings", memoryEnabled: true },
      }).pipe(Effect.flip),
    ).toMatchObject({
      _tag: "EnvironmentAuthorizationError",
      requiredPermission: AuthFilesystemWriteScope,
    });
  }).pipe(Effect.scoped),
);

it.effect("requires settings access to change agents shared with other projects", () =>
  Effect.gen(function* () {
    const method = WS_METHODS.projectsAgentDirectoryWrite;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (key): key is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof method> => key !== method,
      ),
    );
    const client = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.mergeAll(
          group.toLayerHandler(method, () =>
            Effect.succeed({ revision: "ok", local: [], globals: [] }),
          ),
          RpcAuthorization.layer([AuthFilesystemReadScope, AuthFilesystemWriteScope]),
        ),
      ),
    );
    const input = {
      projectId: ProjectId.make("project"),
      revision: "a",
      change: { type: "remove", roleId: "025d4351-d4ba-45ef-aa9a-a8e35f909ffe" },
    } as const;
    expect(yield* client[method]({ ...input, scope: "project" })).toMatchObject({ revision: "ok" });
    expect(yield* client[method]({ ...input, scope: "global" }).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthSettingsWriteScope,
    });
  }).pipe(Effect.scoped),
);

it.effect("requires provider access before project memory can be sent for maintenance", () =>
  Effect.gen(function* () {
    const method = WS_METHODS.projectsMemoryMaintenance;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (key): key is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof method> => key !== method,
      ),
    );
    const client = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.mergeAll(
          group.toLayerHandler(method, () => Effect.die("unauthorized handler reached")),
          RpcAuthorization.layer([AuthFilesystemReadScope, AuthFilesystemWriteScope]),
        ),
      ),
    );
    expect(
      yield* client[method]({
        projectId: ProjectId.make("project"),
        revision: "initial",
        action: { type: "run" },
      }).pipe(Effect.flip),
    ).toMatchObject({ requiredPermission: AuthProvidersManageScope });
  }).pipe(Effect.scoped),
);

it.effect(
  "requires orchestration operations before project memory can be sent for maintenance",
  () =>
    Effect.gen(function* () {
      const method = WS_METHODS.projectsMemoryMaintenance;
      const group = WsRpcGroup.omit(
        ...[...WsRpcGroup.requests.keys()].filter(
          (key): key is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof method> => key !== method,
        ),
      );
      const client = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.mergeAll(
            group.toLayerHandler(method, () => Effect.die("unauthorized handler reached")),
            RpcAuthorization.layer([
              AuthFilesystemReadScope,
              AuthFilesystemWriteScope,
              AuthProvidersManageScope,
            ]),
          ),
        ),
      );
      expect(
        yield* client[method]({
          projectId: ProjectId.make("project"),
          revision: "initial",
          action: { type: "run" },
        }).pipe(Effect.flip),
      ).toMatchObject({ requiredPermission: AuthOrchestrationOperateScope });
    }).pipe(Effect.scoped),
);

describe("settings mutation authorization", () => {
  const group = WsRpcGroup.omit(
    ...[...WsRpcGroup.requests.keys()].filter(
      (
        tag,
      ): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof WS_METHODS.serverUpdateSettings> =>
        tag !== WS_METHODS.serverUpdateSettings,
    ),
  );
  const providerInstanceMutation = {
    operation: "remove" as const,
    instanceId: ProviderInstanceId.make("codex_work"),
  };

  it.effect("allows provider-only mutations while denying mixed settings without their grant", () =>
    Effect.gen(function* () {
      let handled = 0;
      const client = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.mergeAll(
            group.toLayerHandler(WS_METHODS.serverUpdateSettings, () =>
              Effect.sync(() => {
                handled++;
                return DEFAULT_SERVER_SETTINGS;
              }),
            ),
            RpcAuthorization.layer([AuthProvidersManageScope]),
          ),
        ),
      );
      yield* client[WS_METHODS.serverUpdateSettings]({ patch: {}, providerInstanceMutation });
      expect(handled).toBe(1);
      yield* client[WS_METHODS.serverUpdateSettings]({
        patch: {},
        providerInstanceMutation: {
          operation: "upsert",
          instanceId: ProviderInstanceId.make("codex_work"),
          instance: {
            driver: ProviderDriverKind.make("codex"),
            environment: [
              {
                name: "OPENAI_API_KEY",
                sensitive: true,
                value: {
                  provider: SecretProviderId.make("personal"),
                  reference: "op://Private/OpenAI/credential",
                },
              },
            ],
          },
        },
      });
      expect(handled).toBe(2);
      expect(
        yield* client[WS_METHODS.serverUpdateSettings]({
          patch: { removeProjectMcpServer: { projectId: ProjectId.make("project"), name: "docs" } },
        }).pipe(Effect.flip),
      ).toMatchObject({ requiredPermission: AuthSettingsWriteScope });
      expect(
        yield* client[WS_METHODS.serverUpdateSettings]({
          patch: { defaultRuntimeMode: "full-access" },
          providerInstanceMutation,
        }).pipe(Effect.flip),
      ).toMatchObject({ requiredPermission: AuthSettingsWriteScope });
      expect(handled).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.effect("saving project scripts needs task operation as well as the settings grant", () =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project-1");
      const scripts = [
        {
          id: "setup",
          name: "Setup",
          command: "pnpm install",
          icon: "play" as const,
          runOnWorktreeCreate: true,
        },
      ];
      const update = (scopes: Parameters<typeof RpcAuthorization.layer>[0]) => {
        let handled = 0;
        return RpcTest.makeClient(group).pipe(
          Effect.provide(
            Layer.mergeAll(
              group.toLayerHandler(WS_METHODS.serverUpdateSettings, () =>
                Effect.sync(() => {
                  handled++;
                  return DEFAULT_SERVER_SETTINGS;
                }),
              ),
              RpcAuthorization.layer(scopes),
            ),
          ),
          Effect.map((client) => ({ client, handled: () => handled })),
        );
      };
      const patches = [
        { defaultProjectScripts: scripts },
        { projectScriptOverrides: { [projectId]: scripts } },
        { projectSettingsOverrides: { [projectId]: { defaultProjectScripts: scripts } } },
      ];

      const settingsOnly = yield* update([AuthSettingsWriteScope]);
      for (const patch of patches) {
        expect(
          yield* settingsOnly.client[WS_METHODS.serverUpdateSettings]({ patch }).pipe(Effect.flip),
        ).toMatchObject({ requiredPermission: AuthOrchestrationOperateScope });
      }
      expect(settingsOnly.handled()).toBe(0);
      // Settings that carry no script stay with the settings grant alone.
      yield* settingsOnly.client[WS_METHODS.serverUpdateSettings]({
        patch: {
          defaultAutoPull: true,
          projectScriptOverrides: { [projectId]: null },
          projectSettingsOverrides: { [projectId]: { defaultAutoPull: true } },
        },
      });
      expect(settingsOnly.handled()).toBe(1);

      const operator = yield* update([AuthSettingsWriteScope, AuthOrchestrationOperateScope]);
      for (const patch of patches) {
        yield* operator.client[WS_METHODS.serverUpdateSettings]({ patch });
      }
      expect(operator.handled()).toBe(patches.length);
    }).pipe(Effect.scoped),
  );

  it.effect("does not let a settings grant create or remove providers or secret providers", () =>
    Effect.gen(function* () {
      let handled = false;
      const client = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.mergeAll(
            group.toLayerHandler(WS_METHODS.serverUpdateSettings, () =>
              Effect.sync(() => {
                handled = true;
                return DEFAULT_SERVER_SETTINGS;
              }),
            ),
            RpcAuthorization.layer([AuthSettingsWriteScope]),
          ),
        ),
      );
      expect(
        yield* client[WS_METHODS.serverUpdateSettings]({
          patch: {},
          providerInstanceMutation,
        }).pipe(Effect.flip),
      ).toMatchObject({ requiredPermission: AuthProvidersManageScope });
      expect(
        yield* client[WS_METHODS.serverUpdateSettings]({
          patch: {
            setProjectMcpServer: {
              projectId: ProjectId.make("project"),
              name: "docs",
              server: {
                enabled: true,
                transport: { type: "stdio", command: "docs-mcp", args: [], env: [] },
              },
            },
          },
        }).pipe(Effect.flip),
      ).toMatchObject({ requiredPermission: AuthProvidersManageScope });
      expect(
        yield* client[WS_METHODS.serverUpdateSettings]({
          patch: { secretProviders: { [SecretProviderId.make("personal")]: null } },
        }).pipe(Effect.flip),
      ).toMatchObject({ requiredPermission: AuthProvidersManageScope });
      expect(handled).toBe(false);
    }).pipe(Effect.scoped),
  );
});

it.effect("answering a secret request with a reference needs provider management", () =>
  Effect.gen(function* () {
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<
          keyof typeof RPC_REQUIRED_SCOPES,
          typeof WS_METHODS.secretsAnswerRequest
        > => tag !== WS_METHODS.secretsAnswerRequest,
      ),
    );
    const handled: string[] = [];
    const handler = group.toLayerHandler(WS_METHODS.secretsAnswerRequest, ({ answer }) =>
      Effect.sync(() => {
        handled.push(answer.type);
      }),
    );
    const clientWith = (...scopes: Parameters<typeof RpcAuthorization.layer>[0]) =>
      RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.merge(handler, RpcAuthorization.layer(scopes))),
      );
    const request = { threadId: ThreadId.make("thread"), turnItemId: TurnItemId.make("item") };
    const reference = {
      type: "reference" as const,
      reference: {
        provider: SecretProviderId.make("personal"),
        reference: "op://Private/OpenAI/credential",
      },
    };

    const operate = yield* clientWith(AuthOrchestrationOperateScope);
    expect(
      yield* operate[WS_METHODS.secretsAnswerRequest]({ ...request, answer: reference }).pipe(
        Effect.flip,
      ),
    ).toMatchObject({ requiredPermission: AuthProvidersManageScope });
    expect(handled).toEqual([]);
    // Typed values stay with the scope that runs the thread, whatever the fields are called.
    yield* operate[WS_METHODS.secretsAnswerRequest]({
      ...request,
      answer: { type: "save", secret: "typed-value" },
    });
    yield* operate[WS_METHODS.secretsAnswerRequest]({
      ...request,
      answer: { type: "save", values: { provider: "personal", reference: "typed-value" } },
    });
    expect(handled).toEqual(["save", "save"]);

    const manage = yield* clientWith(AuthOrchestrationOperateScope, AuthProvidersManageScope);
    yield* manage[WS_METHODS.secretsAnswerRequest]({ ...request, answer: reference });
    expect(handled).toEqual(["save", "save", "reference"]);
    const manageOnly = yield* clientWith(AuthProvidersManageScope);
    expect(
      yield* manageOnly[WS_METHODS.secretsAnswerRequest]({ ...request, answer: reference }).pipe(
        Effect.flip,
      ),
    ).toMatchObject({ requiredPermission: AuthOrchestrationOperateScope });
  }),
);

it.effect("requires task permission before attaching a prepared worktree to a thread", () =>
  Effect.gen(function* () {
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<
          keyof typeof RPC_REQUIRED_SCOPES,
          typeof WS_METHODS.gitPreparePullRequestThread
        > => tag !== WS_METHODS.gitPreparePullRequestThread,
      ),
    );
    let handled = false;
    const client = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.mergeAll(
          group.toLayerHandler(WS_METHODS.gitPreparePullRequestThread, () =>
            Effect.sync(() => {
              handled = true;
            }).pipe(Effect.andThen(Effect.never)),
          ),
          RpcAuthorization.layer([AuthSourceControlWriteScope]),
        ),
      ),
    );
    expect(
      yield* client[WS_METHODS.gitPreparePullRequestThread]({
        cwd: "/repo",
        reference: "42",
        mode: "worktree",
        threadId: ThreadId.make("thread"),
      }).pipe(Effect.flip),
    ).toMatchObject({ requiredPermission: AuthOrchestrationOperateScope });
    expect(handled).toBe(false);
  }).pipe(Effect.scoped),
);

describe("thread context authorization", () => {
  const group = WsRpcGroup.omit(
    ...[...WsRpcGroup.requests.keys()].filter(
      (
        tag,
      ): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof WS_METHODS.gitRunStackedAction> =>
        tag !== WS_METHODS.gitRunStackedAction,
    ),
  );

  it.effect.each(["commit", "create_pr", "commit_push_pr"] as const)(
    "%s needs thread read permission only when generating a PR from a thread",
    (action) =>
      Effect.gen(function* () {
        const handled: string[] = [];
        const handler = group.toLayerHandler(WS_METHODS.gitRunStackedAction, ({ actionId }) =>
          Stream.fromEffect(Effect.sync(() => handled.push(actionId))).pipe(Stream.drain),
        );
        const client = yield* RpcTest.makeClient(group).pipe(
          Effect.provide(
            Layer.merge(handler, RpcAuthorization.layer([AuthSourceControlWriteScope])),
          ),
        );
        const input = { actionId: "without-thread", cwd: "/repo", action };
        const withThread = { ...input, actionId: "with-thread", threadId: ThreadId.make("thread") };
        yield* Stream.runDrain(client[WS_METHODS.gitRunStackedAction](input));
        if (action === "create_pr" || action === "commit_push_pr") {
          expect(
            yield* Stream.runDrain(client[WS_METHODS.gitRunStackedAction](withThread)).pipe(
              Effect.flip,
            ),
          ).toMatchObject({ requiredPermission: AuthOrchestrationReadScope });
          expect(handled).toEqual(["without-thread"]);
        } else {
          yield* Stream.runDrain(client[WS_METHODS.gitRunStackedAction](withThread));
          expect(handled).toEqual(["without-thread", "with-thread"]);
        }
        const reader = yield* RpcTest.makeClient(group).pipe(
          Effect.provide(
            Layer.merge(
              handler,
              RpcAuthorization.layer([AuthSourceControlWriteScope, AuthOrchestrationReadScope]),
            ),
          ),
        );
        yield* Stream.runDrain(
          reader[WS_METHODS.gitRunStackedAction]({ ...withThread, actionId: "allowed" }),
        );
        expect(handled.at(-1)).toBe("allowed");
      }).pipe(Effect.scoped),
  );
});

it.effect("separates host file URLs from readable attachment URLs", () =>
  Effect.gen(function* () {
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof WS_METHODS.assetsCreateUrl> =>
          tag !== WS_METHODS.assetsCreateUrl,
      ),
    );
    let handled = 0;
    const client = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.mergeAll(
          group.toLayerHandler(WS_METHODS.assetsCreateUrl, () =>
            Effect.sync(() => {
              handled++;
              return { relativeUrl: "/api/assets/token.sig/file.png", expiresAt: 1 };
            }),
          ),
          RpcAuthorization.layer([AuthOrchestrationReadScope]),
        ),
      ),
    );
    yield* client[WS_METHODS.assetsCreateUrl]({
      resource: { _tag: "attachment", attachmentId: "image" },
    });
    for (const resource of [
      { _tag: "workspace-file", threadId: ThreadId.make("thread"), path: "file.txt" },
      { _tag: "media-file", threadId: ThreadId.make("thread"), path: "/repo/image.png" },
      { _tag: "draft-workspace-file", cwd: "/repo", path: "file.txt" },
      {
        _tag: "task-attachment",
        projectId: ProjectId.make("project"),
        taskId: "11111111-1111-4111-8111-111111111111",
        attachmentId: "22222222-2222-4222-8222-222222222222",
      },
    ] as const) {
      expect(
        yield* client[WS_METHODS.assetsCreateUrl]({ resource }).pipe(Effect.flip),
      ).toMatchObject({
        requiredScope: AuthOrchestrationReadScope,
        requiredPermission: AuthFilesystemReadScope,
      });
    }
    expect(handled).toBe(1);
  }).pipe(Effect.scoped),
);

it.effect("denies manual cleanup before the handler without settings permission", () =>
  Effect.gen(function* () {
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<
          keyof typeof RPC_REQUIRED_SCOPES,
          typeof WS_METHODS.serverRunStorageCleanup
        > => tag !== WS_METHODS.serverRunStorageCleanup,
      ),
    );
    let handled = false;
    const client = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.mergeAll(
          group.toLayerHandler(WS_METHODS.serverRunStorageCleanup, () =>
            Effect.sync(() => {
              handled = true;
              return {
                trigger: "manual" as const,
                startedAt: "2026-10-09T12:00:00.000Z",
                finishedAt: "2026-10-09T12:00:00.000Z",
                entries: [],
                counts: { removed: 0, kept: 0, failed: 0 },
                omittedCount: 0,
                bytesFreed: 0,
              };
            }),
          ),
          RpcAuthorization.layer([AuthOrchestrationReadScope]),
        ),
      ),
    );
    expect(yield* client[WS_METHODS.serverRunStorageCleanup]({}).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthSettingsWriteScope,
    });
    expect(handled).toBe(false);
  }).pipe(Effect.scoped),
);

it("assigns OMO memory and browser RPCs to their intended scopes", () => {
  expect(RPC_REQUIRED_SCOPES[WS_METHODS.omoMemoryList]).toBe(AuthOrchestrationReadScope);
  expect(RPC_REQUIRED_SCOPES[WS_METHODS.omoMemoryRead]).toBe(AuthOrchestrationReadScope);
  expect(RPC_REQUIRED_SCOPES[WS_METHODS.omoMemoryWrite]).toBe(AuthOrchestrationOperateScope);
  expect(RPC_REQUIRED_SCOPES[ORCHESTRATION_V2_WS_METHODS.stopOmoBrowser]).toBe(
    AuthOrchestrationOperateScope,
  );
});

it.effect("denies an OmO subagent mutation before its handler without operate permission", () =>
  Effect.gen(function* () {
    const tag = ORCHESTRATION_V2_WS_METHODS.omoSubagentConsole;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (method): method is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof tag> => method !== tag,
      ),
    );
    let calls = 0;
    const handler = group.toLayerHandler(tag, () =>
      Effect.sync(() => {
        calls++;
        return { canSend: true, canStop: true };
      }),
    );
    const makeClient = (
      scopes: ReadonlyArray<
        typeof AuthOrchestrationReadScope | typeof AuthOrchestrationOperateScope
      >,
    ) =>
      RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.mergeAll(handler, RpcAuthorization.layer(scopes))),
      );
    const request = {
      action: "send" as const,
      threadId: ThreadId.make("thread:omo"),
      subagentId: NodeId.make("node:omo-subagent"),
      message: "Only this subagent",
    };
    const readOnly = yield* makeClient([AuthOrchestrationReadScope]);
    expect(yield* readOnly[tag](request).pipe(Effect.flip)).toMatchObject({
      _tag: "EnvironmentAuthorizationError",
      requiredPermission: AuthOrchestrationOperateScope,
    });
    expect(calls).toEqual(0);
    const operator = yield* makeClient([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]);
    expect(yield* operator[tag](request)).toEqual({ canSend: true, canStop: true });
    expect(calls).toEqual(1);
  }).pipe(Effect.scoped),
);

it.effect("requires orchestration operations and provider management for OMP control actions", () =>
  Effect.gen(function* () {
    const tag = ORCHESTRATION_V2_WS_METHODS.ompControl;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (method): method is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof tag> => method !== tag,
      ),
    );
    let calls = 0;
    const handler = group.toLayerHandler(tag, () =>
      Effect.sync(() => {
        calls++;
        return { goal: null, queue: null, goalSupported: true };
      }),
    );
    const clientFor = (
      scopes: ReadonlyArray<
        | typeof AuthOrchestrationReadScope
        | typeof AuthOrchestrationOperateScope
        | typeof AuthProvidersManageScope
        | typeof AuthTerminalOperateScope
      >,
    ) =>
      RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.mergeAll(handler, RpcAuthorization.layer(scopes))),
      );
    const request = (action: OmpControlAction) => ({
      threadId: ThreadId.make("thread:omp"),
      action,
    });
    const inspect = request({ type: "inspect" });
    const goalGet = request({ type: "goal", op: "get" });
    const goalCreate = request({ type: "goal", op: "create", objective: "Finish the task" });
    const goalBudget = request({ type: "goalBudget", expectedId: "goal-1", tokenBudget: null });
    const memorySearch = request({ type: "memorySearch", query: "preferences" });
    const memorySave = request({ type: "memorySave", content: "Prefers concise replies" });
    const localMemoryRead = request({ type: "localMemoryRead" });
    const localMemoryEdit = request({
      type: "localMemoryEdit",
      revision: "rev-1",
      index: 0,
      content: null,
    });
    const textToolsStatus = request({
      type: "textTools",
      op: "status",
      expectedModel: "provider/model",
    });
    const textToolsOn = request({
      type: "textTools",
      op: "on",
      expectedModel: "provider/model",
    });
    const textToolsReset = request({
      type: "textTools",
      op: "reset",
      expectedModel: "provider/model",
    });
    const loopStart = request({
      type: "loopStart",
      limit: { kind: "iterations", iterations: 3 },
    });
    const loopStartDuration = request({
      type: "loopStart",
      limit: { kind: "duration", seconds: 60 },
    });
    const loopStartCondition = request({
      type: "loopStart",
      limit: { kind: "iterations", iterations: 3 },
      condition: { command: "npm test", until: true },
    });
    const loopPause = request({ type: "loopPause" });
    const loopOff = request({ type: "loopOff" });
    const remove = request({ type: "remove", queue: "steering", message: "old message" });

    const readOnly = yield* clientFor([AuthOrchestrationReadScope]);
    expect(yield* readOnly[tag](inspect)).toMatchObject({ goalSupported: true });
    expect(yield* readOnly[tag](goalGet)).toMatchObject({ goalSupported: true });
    expect(yield* readOnly[tag](memorySearch).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthProvidersManageScope,
    });
    expect(yield* readOnly[tag](memorySave).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthOrchestrationOperateScope,
    });
    expect(yield* readOnly[tag](remove).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthOrchestrationOperateScope,
    });
    expect(yield* readOnly[tag](localMemoryRead).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthProvidersManageScope,
    });
    expect(yield* readOnly[tag](localMemoryEdit).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthOrchestrationOperateScope,
    });
    expect(yield* readOnly[tag](textToolsStatus).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthProvidersManageScope,
    });
    expect(yield* readOnly[tag](textToolsOn).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthOrchestrationOperateScope,
    });
    expect(yield* readOnly[tag](textToolsReset).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthOrchestrationOperateScope,
    });
    expect(yield* readOnly[tag](loopStartCondition).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthOrchestrationOperateScope,
    });
    expect(yield* readOnly[tag](loopStart).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthOrchestrationOperateScope,
    });
    expect(yield* readOnly[tag](goalBudget).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthOrchestrationOperateScope,
    });
    expect(yield* readOnly[tag](loopPause).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthOrchestrationOperateScope,
    });
    expect(yield* readOnly[tag](loopOff).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthOrchestrationOperateScope,
    });

    const operator = yield* clientFor([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]);
    expect(yield* operator[tag](remove)).toMatchObject({ goalSupported: true });
    expect(yield* operator[tag](goalCreate)).toMatchObject({ goalSupported: true });
    expect(yield* operator[tag](memorySearch).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthProvidersManageScope,
    });
    expect(yield* operator[tag](memorySave).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthProvidersManageScope,
    });
    expect(yield* operator[tag](localMemoryRead).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthProvidersManageScope,
    });
    expect(yield* operator[tag](localMemoryEdit).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthProvidersManageScope,
    });
    expect(yield* operator[tag](textToolsStatus).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthProvidersManageScope,
    });
    expect(yield* operator[tag](textToolsOn).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthProvidersManageScope,
    });
    expect(yield* operator[tag](loopStart)).toMatchObject({ goalSupported: true });
    expect(yield* operator[tag](loopStartDuration)).toMatchObject({ goalSupported: true });
    expect(yield* operator[tag](loopStartCondition).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthTerminalOperateScope,
    });
    expect(yield* operator[tag](goalBudget)).toMatchObject({ goalSupported: true });
    expect(yield* operator[tag](loopOff)).toMatchObject({ goalSupported: true });
    expect(yield* operator[tag](loopPause)).toMatchObject({ goalSupported: true });

    const manageOnly = yield* clientFor([AuthProvidersManageScope]);
    expect(yield* manageOnly[tag](memorySearch).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthOrchestrationReadScope,
    });
    expect(yield* manageOnly[tag](memorySave).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthOrchestrationOperateScope,
    });
    expect(yield* manageOnly[tag](localMemoryRead).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthOrchestrationReadScope,
    });
    expect(yield* manageOnly[tag](localMemoryEdit).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthOrchestrationOperateScope,
    });
    expect(yield* manageOnly[tag](textToolsStatus).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthOrchestrationReadScope,
    });
    expect(yield* manageOnly[tag](textToolsOn).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthOrchestrationOperateScope,
    });
    expect(yield* manageOnly[tag](loopStartCondition).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthOrchestrationOperateScope,
    });
    expect(yield* manageOnly[tag](goalBudget).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthOrchestrationOperateScope,
    });

    const operatorWithManage = yield* clientFor([
      AuthOrchestrationReadScope,
      AuthOrchestrationOperateScope,
      AuthProvidersManageScope,
    ]);
    expect(yield* operatorWithManage[tag](localMemoryRead)).toMatchObject({ goalSupported: true });
    expect(yield* operatorWithManage[tag](localMemoryEdit)).toMatchObject({ goalSupported: true });
    expect(yield* operatorWithManage[tag](textToolsStatus)).toMatchObject({ goalSupported: true });
    expect(yield* operatorWithManage[tag](textToolsOn)).toMatchObject({ goalSupported: true });
    expect(yield* operatorWithManage[tag](goalBudget)).toMatchObject({ goalSupported: true });
    expect(yield* operatorWithManage[tag](loopStartCondition).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthTerminalOperateScope,
    });
    expect(yield* operatorWithManage[tag](loopStart)).toMatchObject({ goalSupported: true });

    const full = yield* clientFor([
      AuthOrchestrationReadScope,
      AuthOrchestrationOperateScope,
      AuthProvidersManageScope,
      AuthTerminalOperateScope,
    ]);
    expect(yield* full[tag](textToolsReset)).toMatchObject({ goalSupported: true });
    expect(yield* full[tag](loopStartCondition)).toMatchObject({ goalSupported: true });
    expect(calls).toBe(17);
  }).pipe(Effect.scoped),
);

it.effect("requires terminal access to set or clear a scheduled gate", () =>
  Effect.gen(function* () {
    const tag = WS_METHODS.scheduledTasksUpsert;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (method): method is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof tag> => method !== tag,
      ),
    );
    const calls: Array<string | null | undefined> = [];
    const handler = group.toLayerHandler(tag, (input) =>
      Effect.sync(() => calls.push(input.gateScript)).pipe(
        Effect.andThen(Effect.fail(new ScheduledTaskError({ message: "handler reached" }))),
      ),
    );
    const client = (
      scopes: ReadonlyArray<typeof AuthOrchestrationOperateScope | typeof AuthTerminalOperateScope>,
    ) =>
      RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.mergeAll(handler, RpcAuthorization.layer(scopes))),
      );
    const ordinary = yield* client([AuthOrchestrationOperateScope]);
    const operator = yield* client([AuthOrchestrationOperateScope, AuthTerminalOperateScope]);
    const request = {
      title: "Check queue",
      prompt: "Check queue",
      enabled: true,
      schedule: { type: "interval", everyMs: 60000 },
      projectId: ProjectId.make("local"),
      workspaceStrategy: { type: "root" },
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "fixture" },
      runtimeMode: "approval-required",
      interactionMode: "default",
    } as const;
    for (const gateScript of ["exit 0", null]) {
      expect(yield* ordinary[tag]({ ...request, gateScript }).pipe(Effect.flip)).toMatchObject({
        requiredPermission: AuthTerminalOperateScope,
      });
      expect(yield* operator[tag]({ ...request, gateScript }).pipe(Effect.flip)).toMatchObject({
        _tag: "ScheduledTaskError",
      });
    }
    expect(yield* ordinary[tag](request).pipe(Effect.flip)).toMatchObject({
      _tag: "ScheduledTaskError",
    });
    expect(calls).toEqual(["exit 0", null, undefined]);
  }).pipe(Effect.scoped),
);
