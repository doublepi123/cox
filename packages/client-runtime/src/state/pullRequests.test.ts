import * as Data from "effect/Data";
import type { ConnectionCatalogEntry } from "../connection/catalog.ts";

import { vi } from "vite-plus/test";
import {
  EnvironmentId,
  AuthSourceControlWriteScope,
  AuthOrchestrationOperateScope,
  ProjectId,
  PullRequestOperationError,
  SourceControlProviderKind,
  WS_METHODS,
  type AuthSessionState,
  type PullRequestListEntry,
  type PullRequestListInput,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";

import * as Deferred from "effect/Deferred";

import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import { RpcClientError } from "effect/rpc";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";

import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  createLinkedPullRequestSummaryAtomFamily,
  createPullRequestEnvironmentAtoms,
} from "./pullRequests.ts";
import * as PullRequestDiffLoader from "./pullRequestDiffHttp.ts";
import { executeAtomQuery, queryPersistenceKey } from "./runtime.ts";
import { EnvironmentQueryStore } from "./queryPersistence.ts";

class MutationRefused extends Data.TaggedError("MutationRefused") {}

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});

function session(client: WsRpcProtocolClient): RpcSession {
  return {
    client: {
      ...client,
      [WS_METHODS.pullRequestsInvalidate]:
        client[WS_METHODS.pullRequestsInvalidate] ?? (() => Effect.void),
    },
    initialConfig: client[WS_METHODS.serverGetConfig]?.({}).pipe(Effect.orDie) ?? Effect.never,
    subscribeServerConfig: (input) => client.subscribeServerConfig(input),
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    awaitingReply: Effect.succeed(false),
    closed: Effect.never,
  };
}

const makeTestRuntime = Effect.fn("makeTestRuntime")(function* (
  client: WsRpcProtocolClient,
  localClient?: WsRpcProtocolClient,
  localOrigin = false,
  onAnswer: Parameters<typeof createPullRequestEnvironmentAtoms>[1] = {},
  queryStore: typeof EnvironmentQueryStore.Service = null,
) {
  const originTarget = localOrigin
    ? new PrimaryConnectionTarget({
        ...TARGET,
        httpBaseUrl: "http://localhost:3774",
        wsBaseUrl: "ws://localhost:3774",
      })
    : TARGET;
  const connectionState: SupervisorConnectionState = {
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    network: "online",
    phase: "connected",
    attempt: 1,
    generation: 1,
  };
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: originTarget,
    state: yield* SubscriptionRef.make(connectionState),
    session: yield* SubscriptionRef.make(Option.some(session(client))),
    prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  const localTarget = new PrimaryConnectionTarget({
    environmentId: EnvironmentId.make("local-environment"),
    label: "Local environment",
    httpBaseUrl: "http://localhost:3773",
    wsBaseUrl: "ws://localhost:3773",
  });
  const localSupervisor = {
    ...supervisor,
    target: localTarget,
    session: yield* SubscriptionRef.make(Option.some(session(localClient ?? client))),
  };
  const environmentRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
    entries: yield* SubscriptionRef.make<ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>>(
      new Map([
        [
          originTarget.environmentId,
          { target: originTarget, profile: Option.none(), enabled: true },
        ],
        ...(localClient === undefined
          ? []
          : [
              [
                localTarget.environmentId,
                { target: localTarget, profile: Option.none(), enabled: true },
              ] as const,
            ]),
      ]),
    ),
    run: (environmentId, effect) =>
      Effect.provideService(
        effect,
        EnvironmentSupervisor.EnvironmentSupervisor,
        environmentId === localTarget.environmentId ? localSupervisor : supervisor,
      ),
    runStream: (_environmentId, stream) =>
      Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    followStream: (_environmentId, stream) =>
      Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
  } as EnvironmentRegistry.EnvironmentRegistry["Service"]);
  const runtime = Atom.runtime(
    Layer.mergeAll(
      Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
      Layer.succeed(
        PullRequestDiffLoader.PullRequestDiffLoader,
        PullRequestDiffLoader.PullRequestDiffLoader.of({ load: () => Effect.die("unused") }),
      ),
      Layer.succeed(EnvironmentQueryStore, queryStore),
    ),
  );
  const atoms = createPullRequestEnvironmentAtoms(runtime, onAnswer);
  const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (registry) =>
    Effect.sync(() => registry.dispose()),
  );
  return { runtime, atoms, registry, environmentRegistry, supervisor, localSupervisor };
});

it.effect("keeps concurrent diff file reads on different hosts separate", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const release = yield* Latch.make();
      const started = yield* Latch.make();
      const calls: string[] = [];
      const client = {
        [WS_METHODS.pullRequestsDiffFileContents]: (input: { readonly host: string }) =>
          Effect.gen(function* () {
            calls.push(input.host);
            yield* started.open;
            yield* release.await;
            return { oldContents: "", newContents: input.host };
          }),
      } as unknown as WsRpcProtocolClient;
      const { atoms, registry } = yield* makeTestRuntime(client);
      const input = {
        projectId: ProjectId.make("project-1"),
        repository: "acme/web",
        number: 1,
        changeType: "change",
        oldPath: "src/app.ts",
        newPath: "src/app.ts",
      } as const;
      const first = atoms.diffFileContents.run(registry, {
        environmentId: TARGET.environmentId,
        input: { ...input, host: "github.com" },
      });
      yield* started.await;
      const second = atoms.diffFileContents.run(registry, {
        environmentId: TARGET.environmentId,
        input: { ...input, host: "github.example.com" },
      });
      yield* release.open;

      const results = yield* Effect.promise(() => Promise.all([first, second]));
      expect(results).toMatchObject([
        { _tag: "Success", value: { newContents: "github.com" } },
        { _tag: "Success", value: { newContents: "github.example.com" } },
      ]);
      expect(calls).toEqual(["github.com", "github.example.com"]);
    }),
  ),
);

it.effect("resends a diff file read after its connection was lost", () =>
  Effect.gen(function* () {
    let calls = 0;
    const client = {
      [WS_METHODS.pullRequestsDiffFileContents]: () =>
        Effect.gen(function* () {
          calls += 1;
          if (calls > 1) return { oldContents: "", newContents: "file" };
          // The replacement session can arrive before the read fails, while still connected.
          yield* SubscriptionRef.set(supervisor.session, Option.some(session(client)));
          return yield* new RpcClientError.RpcClientError({
            reason: new RpcClientError.RpcClientDefect({
              message: "socket closed",
              cause: new Error("socket closed"),
            }),
          });
        }),
    } as unknown as WsRpcProtocolClient;
    const { atoms, registry, supervisor } = yield* makeTestRuntime(client);

    const result = yield* Effect.promise(() =>
      atoms.diffFileContents.run(registry, {
        environmentId: TARGET.environmentId,
        input: {
          projectId: ProjectId.make("project-1"),
          repository: "acme/web",
          number: 1,
          changeType: "change",
          oldPath: "src/app.ts",
          newPath: "src/app.ts",
        },
      }),
    );

    expect(AsyncResult.isSuccess(result) ? result.value : result).toEqual({
      oldContents: "",
      newContents: "file",
    });
    expect(calls).toBe(2);
  }),
);

it.effect.each(["closed", "draft", "permission", "stack", "method"] as const)(
  "rejects an unsafe quick merge with %s and keeps later actions running",
  (reason) =>
    Effect.scoped(
      Effect.gen(function* () {
        const calls: string[] = [];
        const client = {
          [WS_METHODS.pullRequestsDetail]: () =>
            Effect.succeed({
              state: reason === "closed" ? "closed" : "open",
              isDraft: reason === "draft",
              capabilities: { actions: ["merge"], stackActions: true },
              viewerPermissions: { actions: reason === "permission" ? [] : ["merge"] },
            }),
          [WS_METHODS.pullRequestsStack]: () => Effect.succeed(reason === "stack" ? {} : null),
          [WS_METHODS.pullRequestsRunAction]: (input: { action: string }) =>
            Effect.sync(() => calls.push(input.action)),
        } as unknown as WsRpcProtocolClient;
        const { atoms, registry } = yield* makeTestRuntime(client);
        const target = {
          environmentId: TARGET.environmentId,
          input: { projectId: ProjectId.make("project-1"), repository: "acme/web", number: 1 },
        };
        const merge = atoms.runAction.run(registry, {
          ...target,
          input: {
            ...target.input,
            action: "merge",
            resolveMergeMethod: () => {
              if (reason === "method") throw new Error("No merge method is available.");
              return "squash";
            },
          },
        });
        const close = atoms.runAction.run(registry, {
          ...target,
          input: { ...target.input, action: "close" },
        });
        const results = yield* Effect.promise(() => Promise.all([merge, close]));
        expect(results.map((result) => result._tag)).toEqual(["Failure", "Success"]);
        expect(calls).toEqual(["close"]);
      }),
    ),
);

it.effect("pins a quick merge to the head it judged mergeable unless the caller showed one", () =>
  Effect.gen(function* () {
    const pinned: Array<string | undefined> = [];
    const client = {
      [WS_METHODS.pullRequestsDetail]: () =>
        Effect.succeed({
          state: "open",
          isDraft: false,
          mergeability: "mergeable",
          autoMergeEnabled: false,
          headSha: "checked-head",
          capabilities: {
            actions: ["merge"],
            mergeMethods: ["squash"],
            updateMethods: ["merge"],
          },
          viewerPermissions: { actions: ["merge"], updateMethods: ["merge"] },
          mergeCapabilities: { merge: true, squash: true, rebase: false },
        }),
      [WS_METHODS.pullRequestsRunAction]: (input: { expectedHeadSha?: string }) =>
        Effect.sync(() => void pinned.push(input.expectedHeadSha)),
    } as unknown as WsRpcProtocolClient;
    const { atoms, registry } = yield* makeTestRuntime(client);
    const input = {
      projectId: ProjectId.make("project-1"),
      repository: "acme/web",
      number: 1,
      action: "merge" as const,
      resolveMergeMethod: () => "squash" as const,
    };
    for (const shown of [{}, { expectedHeadSha: "shown-head" }]) {
      yield* Effect.promise(() =>
        atoms.runAction.run(registry, {
          environmentId: TARGET.environmentId,
          input: { ...input, ...shown },
        }),
      );
    }
    expect(pinned).toEqual(["checked-head", "shown-head"]);
  }),
);

it.effect("keeps a close batch ordered and continues after a refused close", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const calls: number[] = [];
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const client = {
        [WS_METHODS.pullRequestsRunAction]: (input: { number: number; action: string }) =>
          Effect.gen(function* () {
            expect(input.action).toBe("close");
            calls.push(input.number);
            if (input.number === 6) {
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
            }
            if (input.number === 5)
              return yield* new PullRequestOperationError({
                operation: "runAction",
                detail: "You cannot close this pull request.",
              });
          }),
      } as unknown as WsRpcProtocolClient;
      const { atoms, registry } = yield* makeTestRuntime(client);
      const batch = [6, 5, 4].map((number) =>
        atoms.runAction.run(registry, {
          environmentId: TARGET.environmentId,
          input: {
            projectId: ProjectId.make("project-1"),
            repository: "acme/web",
            number,
            action: "close",
          },
        }),
      );
      yield* Deferred.await(started);
      expect(calls).toEqual([6]);
      yield* Deferred.succeed(release, undefined);
      const results = yield* Effect.promise(() => Promise.all(batch));
      expect(results.map((result) => result._tag)).toEqual(["Success", "Failure", "Success"]);
      expect(calls).toEqual([6, 5, 4]);
    }),
  ),
);

it.effect("saves description bodies in order and continues after a failed checkbox save", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const calls: string[] = [];
      const firstBody = "- [x] First\n- [ ] Second";
      const lastBody = "- [x] First\n- [x] Second";
      let body = "- [ ] First\n- [ ] Second";
      const client = {
        [WS_METHODS.pullRequestsUpdate]: (input: { body: string }) =>
          Effect.gen(function* () {
            calls.push(input.body);
            if (input.body === firstBody) {
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
              return yield* new PullRequestOperationError({
                operation: "update",
                detail: "The first save failed.",
              });
            }
            body = input.body;
          }),
      } as unknown as WsRpcProtocolClient;
      const { atoms, registry } = yield* makeTestRuntime(client);
      const reference = {
        projectId: ProjectId.make("project-1"),
        repository: "acme/web",
        number: 1,
      };
      const first = atoms.update.run(registry, {
        environmentId: TARGET.environmentId,
        input: { ...reference, body: firstBody },
      });
      yield* Deferred.await(started);
      const last = atoms.update.run(registry, {
        environmentId: TARGET.environmentId,
        input: { ...reference, body: lastBody },
      });
      expect(calls).toEqual([firstBody]);
      yield* Deferred.succeed(release, undefined);
      const results = yield* Effect.promise(() => Promise.all([first, last]));
      expect(results.map((result) => result._tag)).toEqual(["Failure", "Success"]);
      expect(calls).toEqual([firstBody, lastBody]);
      expect(body).toBe(lastBody);
    }),
  ),
);

const actionReference = {
  projectId: ProjectId.make("project-1"),
  host: "github.example.com",
  repository: "acme/web",
  number: 1,
};
const actionReply = {
  ...actionReference,
  provider: "github",
  title: "Ship it",
  url: "https://github.example.com/acme/web/pull/1",
  headBranch: "feature",
  baseBranch: "main",
  state: "merged" as const,
  isDraft: false,
  updatedAt: "2026-10-27T10:00:00Z",
  observedAt: 200,
};
const actionListEntry: PullRequestListEntry = {
  ...actionReply,
  provider: SourceControlProviderKind.make("github"),
  projectTitle: "Web",
  state: "open",
  author: null,
  mergeability: "unknown",
  additions: 0,
  deletions: 0,
  createdAt: actionReply.updatedAt,
  viewerReviewRequested: false,
  labels: [],
};

function actionReplyClient(overrides: Record<string, unknown> = {}) {
  return {
    [WS_METHODS.pullRequestsSubscribeRefreshes]: () => Stream.never,
    [WS_METHODS.pullRequestsRunAction]: () => Effect.succeed(actionReply),
    ...overrides,
  } as unknown as WsRpcProtocolClient;
}

it.effect("shows an action's reply in loaded readers and moves list rows without reads", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const reads: string[] = [];
      const open = { ...actionReference, state: "open", isDraft: true, observedAt: 100 };
      const read = (name: string) => () =>
        Effect.sync(() => {
          reads.push(name);
          return open;
        });
      const replies: unknown[] = [];
      const listAnswers: unknown[] = [];
      const client = actionReplyClient({
        [WS_METHODS.pullRequestsDetail]: read("detail"),
        [WS_METHODS.pullRequestsPreview]: read("preview"),
        [WS_METHODS.pullRequestsSummary]: read("summary"),
        [WS_METHODS.pullRequestsList]: (input: { readonly state: string }) =>
          Effect.sync(() => {
            reads.push(`list:${input.state}`);
            return {
              entries: input.state === "merged" ? [] : [open],
              viewers: {},
              providers: [],
              errors: [],
              truncated: false,
              nextCursors: {},
            };
          }),
      });
      const saved = new Map<string, string>();
      const { atoms, registry, runtime } = yield* makeTestRuntime(
        client,
        undefined,
        false,
        {
          actionReply: (target, reply) => Effect.sync(() => replies.push({ target, reply })),
          list: (_target, value) => Effect.sync(() => listAnswers.push(value.entries)),
        },
        {
          load: (_environmentId, key) => Effect.sync(() => Option.fromUndefinedOr(saved.get(key))),
          save: (_environmentId, key, payload) => Effect.sync(() => void saved.set(key, payload)),
        },
      );
      const target = { environmentId: TARGET.environmentId, input: actionReference };
      const list = (input: PullRequestListInput) =>
        atoms.list({ environmentId: target.environmentId, input });
      const readers: ReadonlyArray<Atom.Atom<AsyncResult.AsyncResult<object, unknown>>> = [
        atoms.detail(target),
        atoms.preview(target),
        createLinkedPullRequestSummaryAtomFamily(runtime, atoms.refreshes)(target),
      ];
      const all = list({ state: "all" });
      const openDrafts = list({ state: "open", filters: { draft: "only" } });
      const merged = list({ state: "merged" });
      const literal = list({ state: "all", query: "is:draft" });
      for (const atom of [...readers, all, openDrafts, merged, literal]) {
        registry.mount(atom);
        yield* Effect.promise(() => executeAtomQuery(registry, atom));
      }
      reads.length = 0;

      const answer = yield* Effect.promise(() =>
        atoms.runAction.run(registry, { ...target, input: { ...target.input, action: "merge" } }),
      );

      expect(answer).toMatchObject({ _tag: "Success", value: actionReply });
      for (const atom of readers) {
        expect(Option.getOrThrow(AsyncResult.value(registry.get(atom)))).toMatchObject({
          state: "merged",
          isDraft: false,
          title: "Ship it",
        });
      }
      expect(Option.getOrThrow(AsyncResult.value(registry.get(all))).entries).toMatchObject([
        { state: "merged", isDraft: false, observedAt: 100 },
      ]);
      expect(Option.getOrThrow(AsyncResult.value(registry.get(openDrafts))).entries).toEqual([]);
      expect(Option.getOrThrow(AsyncResult.value(registry.get(literal))).entries).toMatchObject([
        { state: "merged", isDraft: false },
      ]);
      expect(replies).toEqual([{ target, reply: actionReply }]);
      const summaryKey = queryPersistenceKey(
        "environment-data:pull-requests:linked-summary",
        actionReference,
      );
      expect(JSON.parse(saved.get(summaryKey) ?? "null")).toMatchObject({ state: "merged" });
      expect(listAnswers).toContainEqual([expect.objectContaining({ state: "merged" })]);
      yield* AtomRegistry.getResult(registry, merged, { suspendOnWaiting: true });
      expect(reads).toEqual(["list:merged"]);
    }),
  ),
);

it.effect("keeps an action's reply when a refresh started before the action answers late", () =>
  Effect.scoped(
    Effect.gen(function* () {
      let state: "open" | "merged" = "open";
      let reads = 0;
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const settled = yield* Deferred.make<void>();
      const client = actionReplyClient({
        [WS_METHODS.pullRequestsDetail]: () =>
          Effect.gen(function* () {
            reads++;
            const snapshot = { ...actionReference, state, isDraft: false, observedAt: 100 };
            if (reads === 2) {
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release).pipe(
                Effect.onExit(() => Deferred.succeed(settled, undefined)),
              );
            }
            return snapshot;
          }),
        [WS_METHODS.pullRequestsRunAction]: () =>
          Effect.sync(() => {
            state = "merged";
            return actionReply;
          }),
      });
      const { atoms, registry } = yield* makeTestRuntime(client);
      const target = { environmentId: TARGET.environmentId, input: actionReference };
      const detail = atoms.detail(target);
      registry.mount(detail);
      yield* AtomRegistry.getResult(registry, detail, { suspendOnWaiting: true });
      registry.refresh(detail);
      yield* Deferred.await(started);

      yield* Effect.promise(() =>
        atoms.runAction.run(registry, {
          ...target,
          input: { ...actionReference, action: "merge" },
        }),
      );
      yield* Deferred.succeed(release, undefined);
      yield* Deferred.await(settled);

      expect(
        (yield* AtomRegistry.getResult(registry, detail, { suspendOnWaiting: true })).state,
      ).toBe("merged");
      expect(Option.getOrThrow(AsyncResult.value(registry.get(detail))).state).toBe("merged");
    }),
  ),
);

it.effect("keeps a list read the server's refresh started before the action replied", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const refreshEvents = yield* PubSub.unbounded<number>();
      let state: "open" | "merged" = "open";
      let reads = 0;
      const actionInputs: unknown[] = [];
      const listWaiting = Latch.makeUnsafe();
      const release = yield* Deferred.make<void>();
      const client = actionReplyClient({
        [WS_METHODS.pullRequestsSubscribeRefreshes]: () => Stream.fromPubSub(refreshEvents),
        [WS_METHODS.pullRequestsList]: () =>
          Effect.gen(function* () {
            reads++;
            const entries = [
              { ...actionReference, state, isDraft: false, updatedAt: actionReply.updatedAt },
            ];
            if (reads === 2) yield* Deferred.await(release);
            return {
              entries,
              viewers: {},
              providers: [],
              errors: [],
              truncated: false,
              nextCursors: {},
            };
          }),
        [WS_METHODS.pullRequestsRunAction]: (input: unknown) =>
          Effect.gen(function* () {
            actionInputs.push(input);
            state = "merged";
            yield* PubSub.publish(refreshEvents, 1);
            yield* listWaiting.await;
            return actionReply;
          }),
      });
      const { atoms, registry } = yield* makeTestRuntime(client);
      const target = { environmentId: TARGET.environmentId, input: actionReference };
      const list = atoms.list({ environmentId: target.environmentId, input: { state: "all" } });
      const unmount = registry.mount(list);
      yield* Effect.addFinalizer(() => Effect.sync(unmount));
      yield* Effect.promise(() => executeAtomQuery(registry, list));
      const stop = registry.subscribe(list, (result) => {
        if (result.waiting) listWaiting.openUnsafe();
      });
      yield* Effect.addFinalizer(() => Effect.sync(stop));

      yield* Effect.promise(() =>
        atoms.runAction.run(registry, {
          ...target,
          input: { ...actionReference, action: "merge" },
        }),
      );
      yield* Deferred.succeed(release, undefined);

      expect(
        (yield* AtomRegistry.getResult(registry, list, { suspendOnWaiting: true })).entries,
      ).toMatchObject([{ state: "merged" }]);
      expect(reads).toBe(2);
      expect(actionInputs).toEqual([expect.objectContaining({ replyWithSummary: true })]);
    }),
  ),
);

it.effect("restarts a list page read sent while the action was in flight", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const refreshEvents = yield* PubSub.unbounded<number>();
      let state: "open" | "closed" = "open";
      let pageReads = 0;
      const actionSent = yield* Deferred.make<void>();
      const pageStarted = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const settled = yield* Deferred.make<void>();
      const listResult = (entries: ReadonlyArray<object>) => ({
        entries,
        viewers: {},
        providers: [],
        errors: [],
        truncated: false,
        nextCursors: {},
      });
      const client = actionReplyClient({
        [WS_METHODS.pullRequestsSubscribeRefreshes]: () => Stream.fromPubSub(refreshEvents),
        [WS_METHODS.pullRequestsList]: (input: PullRequestListInput) =>
          Effect.gen(function* () {
            const entries =
              state === "open"
                ? [{ ...actionReference, state, isDraft: false, updatedAt: "2026-10-27T09:00:00Z" }]
                : [];
            if (input.cursors !== undefined && ++pageReads === 2) {
              yield* Deferred.succeed(pageStarted, undefined);
              yield* Deferred.await(release).pipe(
                Effect.onExit(() => Deferred.succeed(settled, undefined)),
              );
            }
            return listResult(input.cursors === undefined ? [] : entries);
          }),
        [WS_METHODS.pullRequestsRunAction]: () =>
          Effect.gen(function* () {
            yield* Deferred.succeed(actionSent, undefined);
            yield* Deferred.await(pageStarted);
            state = "closed";
            yield* PubSub.publish(refreshEvents, 1);
            return { ...actionReply, state: "closed" };
          }),
      });
      const { atoms, registry } = yield* makeTestRuntime(client);
      const target = { environmentId: TARGET.environmentId, input: actionReference };
      const listInput = { state: "open" } as const;
      const head = atoms.list({ environmentId: target.environmentId, input: listInput });
      const page = atoms.list({
        environmentId: target.environmentId,
        input: { ...listInput, cursors: { "github.example.com": "page-2" } },
      });
      for (const atom of [head, page]) {
        const unmount = registry.mount(atom);
        yield* Effect.addFinalizer(() => Effect.sync(unmount));
        yield* Effect.promise(() => executeAtomQuery(registry, atom));
      }

      const action = yield* Effect.promise(() =>
        atoms.runAction.run(registry, {
          ...target,
          input: { ...actionReference, action: "close" },
        }),
      ).pipe(Effect.forkScoped);
      yield* Deferred.await(actionSent);
      registry.refresh(page);
      yield* Fiber.join(action);
      yield* Deferred.succeed(release, undefined);
      yield* Deferred.await(settled);

      expect(
        (yield* AtomRegistry.getResult(registry, page, { suspendOnWaiting: true })).entries,
      ).toEqual([]);
    }),
  ),
);

it.effect("shows a reopen reply at once and re-reads the fields it lacks", () =>
  Effect.scoped(
    Effect.gen(function* () {
      let reads = 0;
      const release = yield* Deferred.make<void>();
      const client = actionReplyClient({
        [WS_METHODS.pullRequestsDetail]: () =>
          Effect.gen(function* () {
            reads++;
            if (reads === 1) return { ...actionReference, state: "closed", observedAt: 100 };
            yield* Deferred.await(release);
            return { ...actionReference, state: "open", observedAt: 300 };
          }),
        [WS_METHODS.pullRequestsRunAction]: () => Effect.succeed({ ...actionReply, state: "open" }),
      });
      const { atoms, registry } = yield* makeTestRuntime(client);
      const target = { environmentId: TARGET.environmentId, input: actionReference };
      const detail = atoms.detail(target);
      registry.mount(detail);
      yield* AtomRegistry.getResult(registry, detail, { suspendOnWaiting: true });

      yield* Effect.promise(() =>
        atoms.runAction.run(registry, {
          ...target,
          input: { ...actionReference, action: "reopen" },
        }),
      );

      expect(Option.getOrThrow(AsyncResult.value(registry.get(detail))).state).toBe("open");
      expect(reads).toBe(2);
      yield* Deferred.succeed(release, undefined);
      expect(
        (yield* AtomRegistry.getResult(registry, detail, { suspendOnWaiting: true })).observedAt,
      ).toBe(300);
    }),
  ),
);

it.effect("keeps each reader's read time when a reply leaves its checks as they were", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const shown = {
        ...actionReference,
        state: "open",
        isDraft: true,
        updatedAt: "2026-10-27T09:00:00Z",
        observedAt: 100,
        checks: [{ status: "success" }],
        checksState: "passing",
      };
      const client = actionReplyClient({
        [WS_METHODS.pullRequestsDetail]: () => Effect.succeed(shown),
        [WS_METHODS.pullRequestsSummary]: () => Effect.succeed(shown),
        [WS_METHODS.pullRequestsList]: () =>
          Effect.succeed({
            entries: [shown],
            viewers: {},
            providers: [],
            errors: [],
            truncated: false,
            nextCursors: {},
          }),
        [WS_METHODS.pullRequestsRunAction]: () =>
          Effect.succeed({ ...actionReply, state: "open", observedAt: 300 }),
      });
      const answeredAt: Array<number | undefined> = [];
      const { atoms, registry, runtime } = yield* makeTestRuntime(client, undefined, false, {
        detail: (_target, value) => Effect.sync(() => answeredAt.push(value.observedAt)),
      });
      const target = { environmentId: TARGET.environmentId, input: actionReference };
      const readers: ReadonlyArray<Atom.Atom<AsyncResult.AsyncResult<object, unknown>>> = [
        atoms.detail(target),
        createLinkedPullRequestSummaryAtomFamily(runtime, atoms.refreshes)(target),
      ];
      const list = atoms.list({ environmentId: target.environmentId, input: { state: "all" } });
      for (const atom of [...readers, list]) {
        registry.mount(atom);
        yield* Effect.promise(() => executeAtomQuery(registry, atom));
      }

      yield* Effect.promise(() =>
        atoms.runAction.run(registry, {
          ...target,
          input: { ...actionReference, action: "ready" },
        }),
      );

      for (const atom of readers) {
        expect(Option.getOrThrow(AsyncResult.value(registry.get(atom)))).toMatchObject({
          isDraft: false,
          observedAt: 100,
        });
      }
      expect(Option.getOrThrow(AsyncResult.value(registry.get(list))).entries).toMatchObject([
        { isDraft: false, checksState: "passing", observedAt: 100 },
      ]);
      expect(answeredAt).toEqual([100, 100]);
    }),
  ),
);

it.effect("shows a detail read's merge verdict in loaded list rows of the same branches", () =>
  Effect.gen(function* () {
    let detail: PullRequestListEntry = {
      ...actionListEntry,
      mergeability: "conflicting",
      observedAt: 300,
    };
    const client = actionReplyClient({
      [WS_METHODS.pullRequestsDetail]: () => Effect.sync(() => detail),
      [WS_METHODS.pullRequestsList]: () =>
        Effect.succeed({
          entries: [{ ...actionListEntry, observedAt: 100 }],
          viewers: {},
          providers: [],
          errors: [],
          truncated: false,
          nextCursors: {},
        }),
    });
    const { atoms, registry } = yield* makeTestRuntime(client, undefined, false);
    const list = atoms.list({ environmentId: TARGET.environmentId, input: { state: "open" } });
    const detailAtom = atoms.detail({
      environmentId: TARGET.environmentId,
      input: actionReference,
    });
    registry.mount(list);
    registry.mount(detailAtom);
    yield* Effect.promise(() => executeAtomQuery(registry, list));
    const mergeability = () =>
      Option.getOrThrow(AsyncResult.value(registry.get(list))).entries[0]?.mergeability;

    yield* Effect.promise(() => executeAtomQuery(registry, detailAtom));
    expect(mergeability()).toBe("conflicting");

    // A retargeted pull request's verdict is not this row's.
    detail = { ...detail, baseBranch: "release", mergeability: "mergeable", observedAt: 400 };
    yield* Effect.promise(() => executeAtomQuery(registry, detailAtom, { refresh: true }));
    expect(mergeability()).toBe("conflicting");
  }),
);

it.effect("re-reads an unstamped preview rather than order a reply against it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      let reads = 0;
      const client = actionReplyClient({
        [WS_METHODS.pullRequestsPreview]: () =>
          Effect.sync(() => {
            reads++;
            return {
              ...actionReference,
              title: "Reopened elsewhere",
              url: actionReply.url,
              author: null,
              state: "open",
              isDraft: false,
              createdAt: "2026-10-27T08:00:00Z",
            };
          }),
        [WS_METHODS.pullRequestsRunAction]: () =>
          Effect.succeed({ ...actionReply, state: "closed" }),
      });
      const { atoms, registry } = yield* makeTestRuntime(client);
      const target = { environmentId: TARGET.environmentId, input: actionReference };
      const preview = atoms.preview(target);
      registry.mount(preview);
      yield* AtomRegistry.getResult(registry, preview, { suspendOnWaiting: true });

      yield* Effect.promise(() =>
        atoms.runAction.run(registry, {
          ...target,
          input: { ...actionReference, action: "close" },
        }),
      );

      expect(Option.getOrThrow(AsyncResult.value(registry.get(preview))).state).toBe("open");
      expect(
        (yield* AtomRegistry.getResult(registry, preview, { suspendOnWaiting: true })).state,
      ).toBe("open");
      expect(reads).toBe(2);
    }),
  ),
);

it.effect("leaves a loaded list page alone when the reply concerns none of its rows", () =>
  Effect.scoped(
    Effect.gen(function* () {
      let pageReads = 0;
      const client = actionReplyClient({
        [WS_METHODS.pullRequestsList]: () =>
          Effect.sync(() => {
            pageReads++;
            return {
              entries: [
                {
                  ...actionReference,
                  number: 2,
                  state: "open",
                  isDraft: false,
                  updatedAt: "2026-10-27T09:00:00Z",
                },
              ],
              viewers: {},
              providers: [],
              errors: [],
              truncated: false,
              nextCursors: {},
            };
          }),
        [WS_METHODS.pullRequestsRunAction]: () => Effect.succeed({ ...actionReply, state: "open" }),
      });
      const { atoms, registry } = yield* makeTestRuntime(client);
      const target = { environmentId: TARGET.environmentId, input: actionReference };
      const page = atoms.list({
        environmentId: target.environmentId,
        input: { state: "open", cursors: { "github.example.com": "page-2" } },
      });
      const unmount = registry.mount(page);
      yield* Effect.addFinalizer(() => Effect.sync(unmount));
      yield* Effect.promise(() => executeAtomQuery(registry, page));

      yield* Effect.promise(() =>
        atoms.runAction.run(registry, {
          ...target,
          input: { ...actionReference, action: "ready" },
        }),
      );

      yield* AtomRegistry.getResult(registry, page, { suspendOnWaiting: true });
      expect(pageReads).toBe(1);
    }),
  ),
);

it.effect("keeps the server's post-commit read when a reopen reply lacks fields", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const refreshEvents = yield* PubSub.unbounded<number>();
      let reads = 0;
      const detailWaiting = Latch.makeUnsafe();
      const release = yield* Deferred.make<void>();
      const client = actionReplyClient({
        [WS_METHODS.pullRequestsSubscribeRefreshes]: () => Stream.fromPubSub(refreshEvents),
        [WS_METHODS.pullRequestsDetail]: () =>
          Effect.gen(function* () {
            reads++;
            if (reads === 1) return { ...actionReference, state: "closed", observedAt: 100 };
            yield* Deferred.await(release);
            return { ...actionReference, state: "open", observedAt: 300 };
          }),
        [WS_METHODS.pullRequestsRunAction]: () =>
          Effect.gen(function* () {
            yield* PubSub.publish(refreshEvents, 1);
            yield* detailWaiting.await;
            return { ...actionReply, state: "open" };
          }),
      });
      const { atoms, registry } = yield* makeTestRuntime(client);
      const target = { environmentId: TARGET.environmentId, input: actionReference };
      const detail = atoms.detail(target);
      const unmount = registry.mount(detail);
      yield* Effect.addFinalizer(() => Effect.sync(unmount));
      yield* AtomRegistry.getResult(registry, detail, { suspendOnWaiting: true });
      const stop = registry.subscribe(detail, (result) => {
        if (result.waiting) detailWaiting.openUnsafe();
      });
      yield* Effect.addFinalizer(() => Effect.sync(stop));

      yield* Effect.promise(() =>
        atoms.runAction.run(registry, {
          ...target,
          input: { ...actionReference, action: "reopen" },
        }),
      );
      expect(Option.getOrThrow(AsyncResult.value(registry.get(detail))).state).toBe("open");
      yield* Deferred.succeed(release, undefined);

      expect(
        (yield* AtomRegistry.getResult(registry, detail, { suspendOnWaiting: true })).observedAt,
      ).toBe(300);
      expect(reads).toBe(2);
    }),
  ),
);

it.effect.each([
  ["a newer update", "open", "2026-10-27T10:00:01Z", 100, "open"],
  ["a merge", "merged", "2026-10-27T09:00:00Z", 100, "open"],
] as const)(
  "keeps %s when an older or reverting action reply arrives",
  ([, shownState, updatedAt, observedAt, replyState]) =>
    Effect.scoped(
      Effect.gen(function* () {
        const shown = {
          ...actionReference,
          state: shownState,
          isDraft: true,
          updatedAt,
          observedAt,
        };
        const client = actionReplyClient({
          [WS_METHODS.pullRequestsDetail]: () => Effect.succeed(shown),
          [WS_METHODS.pullRequestsPreview]: () => Effect.succeed(shown),
          [WS_METHODS.pullRequestsRunAction]: () =>
            Effect.succeed({ ...actionReply, state: replyState }),
        });
        const { atoms, registry } = yield* makeTestRuntime(client);
        const target = { environmentId: TARGET.environmentId, input: actionReference };
        const readers = [atoms.detail(target), atoms.preview(target), atoms.previewCard(target)];
        for (const reader of readers) {
          registry.mount(reader);
          yield* AtomRegistry.getResult(registry, reader, { suspendOnWaiting: true });
        }

        yield* Effect.promise(() =>
          atoms.runAction.run(registry, {
            ...target,
            input: { ...actionReference, action: "ready" },
          }),
        );
        for (const reader of readers) {
          expect(Option.getOrThrow(AsyncResult.value(registry.get(reader)))).toMatchObject({
            state: shownState,
            isDraft: true,
          });
        }
      }),
    ),
);

it.effect("keeps hover previews fresh after edits and turns", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const refreshEvents = yield* PubSub.unbounded<number>();
      let title = "Original title";
      let reads = 0;
      const read = (input: unknown) =>
        Effect.sync(() => {
          expect(input).toEqual(reference);
          reads++;
          return { ...reference, title };
        });
      const reference = {
        projectId: ProjectId.make("project-1"),
        repository: "acme/web",
        number: 1,
        host: "github.example.com",
      };
      const client = {
        [WS_METHODS.pullRequestsSubscribeRefreshes]: () => Stream.fromPubSub(refreshEvents),
        [WS_METHODS.pullRequestsPreview]: read,
        [WS_METHODS.pullRequestsDetail]: read,
        [WS_METHODS.pullRequestsUpdate]: (input: { title: string }) =>
          Effect.sync(() => {
            title = input.title;
          }),
        [WS_METHODS.pullRequestsRunAction]: () =>
          Effect.sync(() => {
            title = "Closed";
          }),
        [WS_METHODS.pullRequestsInvalidate]: () => Effect.void,
      } as unknown as WsRpcProtocolClient;
      const { atoms, registry } = yield* makeTestRuntime(client);
      const target = { environmentId: TARGET.environmentId, input: reference };
      const preview = atoms.preview(target);
      const unmount = registry.mount(preview);
      yield* Effect.addFinalizer(() => Effect.sync(unmount));
      expect(
        (yield* AtomRegistry.getResult(registry, preview, { suspendOnWaiting: true })).title,
      ).toBe(title);
      yield* Effect.promise(() => executeAtomQuery(registry, preview));
      expect(reads).toBe(1);
      const edited = yield* Effect.promise(() =>
        atoms.update.run(registry, { ...target, input: { ...reference, title: "Edited" } }),
      );
      expect(AsyncResult.isSuccess(edited)).toBe(true);
      expect(
        (yield* AtomRegistry.getResult(registry, preview, { suspendOnWaiting: true })).title,
      ).toBe("Edited");
      yield* Effect.promise(() =>
        atoms.runAction.run(registry, { ...target, input: { ...reference, action: "close" } }),
      );
      expect(
        (yield* AtomRegistry.getResult(registry, preview, { suspendOnWaiting: true })).title,
      ).toBe("Closed");
      title = "Refreshed";
      yield* Effect.promise(() =>
        atoms.invalidate.run(registry, {
          environmentId: target.environmentId,
          input: { reference },
        }),
      );
      expect(
        (yield* AtomRegistry.getResult(registry, preview, { suspendOnWaiting: true })).title,
      ).toBe("Refreshed");
      const refreshed = Latch.makeUnsafe();
      const stop = registry.subscribe(preview, (result) => {
        if (AsyncResult.isSuccess(result) && result.value.title === "After turn")
          refreshed.openUnsafe();
      });
      yield* Effect.addFinalizer(() => Effect.sync(stop));
      title = "After turn";
      yield* PubSub.publish(refreshEvents, 1);
      yield* refreshed.await;
    }),
  ),
);

it.effect("shares one refresh stream between independently created pull request readers", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const revision = yield* SubscriptionRef.make(0);
      let subscriptions = 0;
      let title = "Original title";
      const client = {
        [WS_METHODS.pullRequestsSubscribeRefreshes]: () =>
          Stream.unwrap(
            Effect.sync(() => {
              subscriptions++;
              return SubscriptionRef.changes(revision);
            }),
          ),
        [WS_METHODS.pullRequestsSummary]: () => Effect.sync(() => ({ title, state: "open" })),
        [WS_METHODS.pullRequestsDetail]: () => Effect.sync(() => ({ title, state: "open" })),
      } as unknown as WsRpcProtocolClient;
      const { runtime, atoms, registry } = yield* makeTestRuntime(client);
      const target = {
        environmentId: TARGET.environmentId,
        input: { projectId: ProjectId.make("project-1"), repository: "acme/web", number: 1 },
      };
      const summary = createLinkedPullRequestSummaryAtomFamily(runtime)(target);
      const detail = atoms.detail(target);
      for (const atom of [summary, detail]) {
        const unmount = registry.mount(atom);
        yield* Effect.addFinalizer(() => Effect.sync(unmount));
        expect((yield* AtomRegistry.getResult(registry, atom)).title).toBe(title);
      }
      yield* AtomRegistry.getResult(
        registry,
        atoms.refreshes({ environmentId: target.environmentId, input: {} }),
      );
      expect(subscriptions).toBe(1);

      const changed = [summary, detail].map((atom) => {
        const ready = Latch.makeUnsafe();
        const stop = registry.subscribe(atom, (result) => {
          if (AsyncResult.isSuccess(result) && result.value.title === "Updated title") {
            ready.openUnsafe();
          }
        });
        return { ready, stop };
      });
      yield* Effect.addFinalizer(() => Effect.sync(() => changed.forEach(({ stop }) => stop())));
      title = "Updated title";
      yield* SubscriptionRef.update(revision, (value) => value + 1);
      for (const { ready } of changed) yield* ready.await;
      expect(subscriptions).toBe(1);
    }),
  ),
);

it.effect("shows an open detail a description edited on the host, of a merged PR too", () =>
  Effect.gen(function* () {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));
    let body = "Old description";
    let reads = 0;
    const client = {
      [WS_METHODS.pullRequestsSubscribeRefreshes]: () => Stream.never,
      [WS_METHODS.pullRequestsDetail]: () =>
        Effect.sync(() => {
          reads++;
          return { body, state: "merged" };
        }),
    } as unknown as WsRpcProtocolClient;
    const { atoms, registry } = yield* makeTestRuntime(client);
    const detail = atoms.detail({
      environmentId: TARGET.environmentId,
      input: { projectId: ProjectId.make("project-1"), repository: "acme/web", number: 1 },
    });
    const unmount = registry.mount(detail);
    yield* Effect.addFinalizer(() => Effect.sync(unmount));
    expect((yield* AtomRegistry.getResult(registry, detail)).body).toBe("Old description");

    const changed = Latch.makeUnsafe();
    const stop = registry.subscribe(detail, (result) => {
      if (AsyncResult.isSuccess(result) && result.value.body === "New description") {
        changed.openUnsafe();
      }
    });
    yield* Effect.addFinalizer(() => Effect.sync(stop));
    body = "New description";
    // Not at 60 s, where the re-read would race the server's detail cache expiring.
    vi.advanceTimersByTime(60_000);
    expect(reads).toBe(1);
    vi.advanceTimersByTime(5_000);
    yield* changed.await;
    expect(reads).toBe(2);
  }),
);

it.effect("shares close, reopen, and merge with an untouched client's mounted PR readers", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const revision = yield* SubscriptionRef.make(0);
      let state: "open" | "closed" | "merged" = "open";
      const client = {
        [WS_METHODS.pullRequestsSubscribeRefreshes]: () => SubscriptionRef.changes(revision),
        [WS_METHODS.pullRequestsSummary]: () => Effect.sync(() => ({ state })),
        [WS_METHODS.pullRequestsDetail]: () => Effect.sync(() => ({ state })),
        [WS_METHODS.pullRequestsList]: () =>
          Effect.sync(() => ({ entries: [{ number: 1, state }] })),
        [WS_METHODS.pullRequestsRunAction]: (input: {
          readonly action: "close" | "reopen" | "merge";
        }) =>
          Effect.gen(function* () {
            state =
              input.action === "close" ? "closed" : input.action === "merge" ? "merged" : "open";
            yield* SubscriptionRef.update(revision, (value) => value + 1);
          }),
      } as unknown as WsRpcProtocolClient;
      const writer = yield* makeTestRuntime(client);
      const reader = yield* makeTestRuntime(client);
      const target = {
        environmentId: TARGET.environmentId,
        input: {
          projectId: ProjectId.make("project-1"),
          host: "github.example.com",
          repository: "acme/web",
          number: 1,
        },
      };
      const detail = reader.atoms.detail(target);
      const summary = createLinkedPullRequestSummaryAtomFamily(
        reader.runtime,
        reader.atoms.refreshes,
      )(target);
      const list = reader.atoms.list({
        environmentId: TARGET.environmentId,
        input: { state: "all" },
      });
      const unmountDetail = reader.registry.mount(detail);
      const unmountSummary = reader.registry.mount(summary);
      const unmountList = reader.registry.mount(list);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          unmountDetail();
          unmountSummary();
          unmountList();
        }),
      );
      expect((yield* AtomRegistry.getResult(reader.registry, detail)).state).toBe("open");
      expect((yield* AtomRegistry.getResult(reader.registry, summary)).state).toBe("open");
      expect((yield* AtomRegistry.getResult(reader.registry, list)).entries[0]?.state).toBe("open");

      for (const [action, expected] of [
        ["close", "closed"],
        ["reopen", "open"],
        ["merge", "merged"],
      ] as const) {
        const detailChanged = Latch.makeUnsafe();
        const summaryChanged = Latch.makeUnsafe();
        const listChanged = Latch.makeUnsafe();
        const stops = [
          reader.registry.subscribe(detail, (result) => {
            if (AsyncResult.isSuccess(result) && result.value.state === expected) {
              detailChanged.openUnsafe();
            }
          }),
          reader.registry.subscribe(summary, (result) => {
            if (AsyncResult.isSuccess(result) && result.value.state === expected) {
              summaryChanged.openUnsafe();
            }
          }),
          reader.registry.subscribe(list, (result) => {
            if (AsyncResult.isSuccess(result) && result.value.entries[0]?.state === expected) {
              listChanged.openUnsafe();
            }
          }),
        ];
        yield* Effect.addFinalizer(() => Effect.sync(() => stops.forEach((stop) => stop())));
        const result = yield* Effect.promise(() =>
          writer.atoms.runAction.run(writer.registry, {
            ...target,
            input: { ...target.input, action },
          }),
        );
        expect(AsyncResult.isSuccess(result)).toBe(true);
        yield* detailChanged.await;
        yield* summaryChanged.await;
        yield* listChanged.await;
        expect((yield* AtomRegistry.getResult(reader.registry, detail)).state).toBe(expected);
        expect((yield* AtomRegistry.getResult(reader.registry, summary)).state).toBe(expected);
        expect((yield* AtomRegistry.getResult(reader.registry, list)).entries[0]?.state).toBe(
          expected,
        );
        stops.forEach((stop) => stop());
      }
    }),
  ),
);

it.effect("shares checks reads across reference property order", () =>
  Effect.scoped(
    Effect.gen(function* () {
      let reads = 0;
      const client = {
        [WS_METHODS.pullRequestsSubscribeRefreshes]: () => Stream.never,
        [WS_METHODS.pullRequestsChecks]: () =>
          Effect.sync(() => {
            reads += 1;
            return { state: "open", checks: [], observedAt: 1_000 };
          }),
      } as unknown as WsRpcProtocolClient;
      const { atoms, registry } = yield* makeTestRuntime(client);
      const projectId = ProjectId.make("project-1");
      const row = atoms.checks({
        environmentId: TARGET.environmentId,
        input: { host: "github.com", repository: "acme/web", number: 1, projectId },
      });
      const panel = atoms.checks({
        environmentId: TARGET.environmentId,
        input: { projectId, host: "github.com", repository: "acme/web", number: 1 },
      });
      yield* AtomRegistry.getResult(registry, row);
      yield* AtomRegistry.getResult(registry, panel);
      expect(reads).toBe(1);
    }),
  ),
);

it.effect("keeps live detail reads separate from reads that allow stale data", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const client = {
        [WS_METHODS.pullRequestsSubscribeRefreshes]: () => Stream.never,
        [WS_METHODS.pullRequestsDetail]: (input: { allowStale?: boolean }) =>
          Effect.succeed({ title: input.allowStale === false ? "latest checks" : "cached checks" }),
      } as unknown as WsRpcProtocolClient;
      const { atoms, registry } = yield* makeTestRuntime(client);
      const target = {
        environmentId: TARGET.environmentId,
        input: { projectId: ProjectId.make("project-1"), repository: "acme/web", number: 1 },
      };
      const cached = atoms.detail(target);
      const live = atoms.detail({ ...target, input: { ...target.input, allowStale: false } });
      expect((yield* AtomRegistry.getResult(registry, cached)).title).toBe("cached checks");
      expect((yield* AtomRegistry.getResult(registry, live)).title).toBe("latest checks");
    }),
  ),
);

it.effect("updates cached labels after successful edits without rereading the host", () =>
  Effect.scoped(
    Effect.gen(function* () {
      let detailReads = 0;
      let candidateReads = 0;
      let refuse = false;
      let failDetail = false;
      const applied = new Set(["existing"]);
      const existing = { name: "existing", color: "111111" };
      const addedLabel = { name: "new", color: "abcdef" };
      const detailRefreshStarted = yield* Latch.make();
      const releaseDetailRefresh = yield* Latch.make();
      const client = {
        [WS_METHODS.pullRequestsSubscribeRefreshes]: () => Stream.never,
        [WS_METHODS.pullRequestsDetail]: () =>
          Effect.gen(function* () {
            detailReads++;
            if (failDetail) {
              yield* detailRefreshStarted.open;
              yield* releaseDetailRefresh.await;
              return yield* new MutationRefused();
            }
            return { title: "keep this title", labels: [existing] };
          }),
        [WS_METHODS.pullRequestsLabelCandidates]: () =>
          Effect.sync(() => {
            candidateReads++;
            return {
              candidates: [
                { ...existing, description: null, isApplied: applied.has("existing") },
                { ...addedLabel, description: "description", isApplied: applied.has("new") },
              ],
              truncated: false,
            };
          }),
        [WS_METHODS.pullRequestsSetLabels]: (input: {
          readonly labels: ReadonlyArray<string>;
          readonly applied: boolean;
        }) =>
          Effect.sync(() => {
            for (const name of input.labels) {
              if (input.applied) applied.add(name);
              else applied.delete(name);
            }
          }).pipe(
            Effect.andThen(() => (refuse ? Effect.fail(new MutationRefused()) : Effect.void)),
          ),
      } as unknown as WsRpcProtocolClient;
      const { atoms, registry } = yield* makeTestRuntime(client);
      const target = {
        environmentId: TARGET.environmentId,
        input: {
          projectId: ProjectId.make("project-1"),
          repository: "acme/web",
          number: 1,
          host: "github.example.com",
        },
      };
      const detail = atoms.detail({ ...target, input: { ...target.input, allowStale: false } });
      const candidates = atoms.labelCandidates(target);
      registry.mount(detail);
      const unmountCandidates = registry.mount(candidates);
      yield* AtomRegistry.getResult(registry, detail, { suspendOnWaiting: true });
      yield* AtomRegistry.getResult(registry, candidates, { suspendOnWaiting: true });

      const added = yield* Effect.promise(() =>
        atoms.setLabels.run(registry, {
          ...target,
          input: {
            host: target.input.host,
            projectId: target.input.projectId,
            repository: target.input.repository,
            number: target.input.number,
            labels: ["new"],
            applied: true,
          },
        }),
      );
      expect(AsyncResult.isSuccess(added)).toBe(true);
      expect(yield* AtomRegistry.getResult(registry, detail)).toEqual({
        title: "keep this title",
        labels: [existing, addedLabel],
      });
      unmountCandidates();
      registry.mount(atoms.labelCandidates(target));
      expect((yield* AtomRegistry.getResult(registry, candidates)).candidates[1]).toEqual({
        ...addedLabel,
        description: "description",
        isApplied: true,
      });

      for (const name of ["existing", "new"]) {
        refuse = name === "new";
        const result = yield* Effect.promise(() =>
          atoms.setLabels.run(registry, {
            ...target,
            input: { ...target.input, labels: [name], applied: false },
          }),
        );
        expect(result._tag).toBe(refuse ? "Failure" : "Success");
        expect((yield* AtomRegistry.getResult(registry, detail)).labels).toEqual([addedLabel]);
        expect(
          (yield* AtomRegistry.getResult(registry, candidates, { suspendOnWaiting: true }))
            .candidates,
        ).toMatchObject([
          { name: "existing", isApplied: false },
          { name: "new", isApplied: !refuse },
        ]);
      }
      expect(detailReads).toBe(1);
      expect(candidateReads).toBe(2);

      failDetail = true;
      registry.refresh(detail);
      yield* detailRefreshStarted.await;
      expect(registry.get(detail).waiting).toBe(true);
      expect(AsyncResult.getOrThrow(registry.get(detail)).labels).toEqual([addedLabel]);
      yield* releaseDetailRefresh.open;
      yield* Effect.exit(AtomRegistry.getResult(registry, detail, { suspendOnWaiting: true }));
      expect(AsyncResult.isFailure(registry.get(detail))).toBe(true);
      expect(AsyncResult.getOrThrow(registry.get(detail)).labels).toEqual([addedLabel]);
      failDetail = false;
      registry.refresh(detail);
      expect(
        (yield* AtomRegistry.getResult(registry, detail, { suspendOnWaiting: true })).labels,
      ).toEqual([existing]);
      expect(detailReads).toBe(3);
    }),
  ),
);

vi.mock("./session.ts", () => ({
  createEnvironmentSessionAtoms: () => ({ sessionStateAtom: grantedSessions }),
}));
const grantedSessions = Atom.family((_id: EnvironmentId) =>
  Atom.make<AsyncResult.AsyncResult<AuthSessionState>>(
    AsyncResult.success({
      authenticated: true,
      auth: {
        policy: "remote-reachable" as const,
        loginMode: "local" as const,
        sessionMethods: [],
        sessionCookieName: "test",
      },
      scopes: [AuthSourceControlWriteScope],
    }),
  ),
);

it.effect("publishes the accepted guide run before the follow-up read finishes", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const accepted = {
        guide: null,
        currentHeadSha: "head",
        run: { _tag: "Running" as const, headSha: "head", startedAt: "2026-10-11T00:00:00.000Z" },
      };
      let reads = 0;
      const refreshStarted = yield* Latch.make();
      const client = {
        [WS_METHODS.pullRequestsSubscribeRefreshes]: () => Stream.never,
        [WS_METHODS.pullRequestsReviewGuide]: () =>
          Effect.gen(function* () {
            if (++reads > 1) {
              yield* refreshStarted.open;
              return yield* Effect.never;
            }
            return { guide: null, run: null, currentHeadSha: "head" };
          }),
        [WS_METHODS.pullRequestsGenerateReviewGuide]: () => Effect.succeed(accepted),
      } as unknown as WsRpcProtocolClient;
      const { atoms, registry } = yield* makeTestRuntime(client);
      const target = {
        environmentId: TARGET.environmentId,
        input: { projectId: ProjectId.make("project-1"), repository: "acme/web", number: 1 },
      };
      registry.update(
        grantedSessions(target.environmentId),
        AsyncResult.map((session) => ({
          ...session,
          scopes: [...(session.scopes ?? []), AuthOrchestrationOperateScope],
        })),
      );
      const query = atoms.reviewGuide(target);
      registry.mount(query);
      yield* AtomRegistry.getResult(registry, query, { suspendOnWaiting: true });
      const result = yield* Effect.promise(() => atoms.generateReviewGuide.run(registry, target));
      expect(result._tag).toBe("Success");
      yield* refreshStarted.await;
      expect(AsyncResult.getOrElse(registry.get(query), () => null)).toEqual(accepted);
    }),
  ),
);

it.effect("waits for a fresh check status before clearing a workflow approval", () =>
  Effect.gen(function* () {
    const afterApproval = yield* Deferred.make<void>();
    const checksStarted = yield* Deferred.make<void>();
    const staleReadStarted = yield* Deferred.make<void>();
    const approvalStarted = yield* Deferred.make<void>();
    const commitApproval = yield* Deferred.make<void>();
    let reads = 0;
    let approved = false;
    const client = actionReplyClient({
      [WS_METHODS.pullRequestsRunAction]: () =>
        Effect.gen(function* () {
          yield* Deferred.succeed(approvalStarted, undefined);
          yield* Deferred.await(commitApproval);
          approved = true;
        }),
      [WS_METHODS.pullRequestsChecks]: () =>
        Effect.gen(function* () {
          if (++reads === 1) return { state: "open", checks: [], workflowApprovalsRequired: 1 };
          if (!approved) {
            yield* Deferred.succeed(staleReadStarted, undefined);
            return yield* Effect.never;
          }
          yield* Deferred.succeed(checksStarted, undefined);
          yield* Deferred.await(afterApproval);
          return { state: "open", checks: [], workflowApprovalsRequired: 0 };
        }),
    });
    const { atoms, registry } = yield* makeTestRuntime(client);
    const target = { environmentId: TARGET.environmentId, input: actionReference };
    const checks = atoms.checks(target);
    yield* AtomRegistry.mount(registry, checks);
    yield* AtomRegistry.getResult(registry, checks);
    const action = yield* Effect.promise(() =>
      atoms.runAction.run(registry, {
        ...target,
        input: { ...actionReference, action: "approve-workflows" },
      }),
    ).pipe(Effect.forkChild);
    yield* Deferred.await(approvalStarted);
    registry.refresh(checks);
    yield* Deferred.await(staleReadStarted);
    yield* Deferred.succeed(commitApproval, undefined);
    yield* Effect.raceFirst(
      Deferred.await(checksStarted),
      Fiber.join(action).pipe(
        Effect.andThen(Effect.die("Approval finished before refreshing the checks")),
      ),
    );
    yield* Deferred.succeed(afterApproval, undefined);
    yield* Fiber.join(action);
    expect(Option.getOrThrow(AsyncResult.value(registry.get(checks)))).toMatchObject({
      workflowApprovalsRequired: 0,
    });
  }),
);

it.effect("reads viewed files through one query whatever the reference's field order", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { atoms } = yield* makeTestRuntime({} as WsRpcProtocolClient);
      const reordered = {
        number: actionReference.number,
        repository: actionReference.repository,
        host: actionReference.host,
        projectId: actionReference.projectId,
      };
      expect(atoms.filesViewed({ environmentId: TARGET.environmentId, input: reordered })).toBe(
        atoms.filesViewed({ environmentId: TARGET.environmentId, input: actionReference }),
      );
    }),
  ),
);
