import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentThreadStructure } from "@t3tools/client-runtime/state/models";
import {
  AuthStandardClientScopes,
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  type AuthSessionState,
  type ModelSelection,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { AsyncResult, Atom } from "effect/reactivity";
import { useLayoutEffect } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  runningRun,
  threadWithHistory,
  userItem,
  type FakeThread,
} from "../../../test/fakeEnvironment";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentSession } from "../../state/session";
import { environmentThreadDetails } from "../../state/threads";
import {
  ThreadActionTurnContext,
  useThreadActionTurn,
  type ThreadActionTurn,
  type ThreadActionTurnCommand,
} from "./useThreadActionTurn";

const CODEX = ProviderInstanceId.make("codex");
const CLAUDE = ProviderInstanceId.make("claudeAgent");
const CODEX_MODEL = { instanceId: CODEX, model: "gpt-5.4" } satisfies ModelSelection;
const CLAUDE_MODEL = { instanceId: CLAUDE, model: "claude-opus-4-6" } satisfies ModelSelection;
const AT = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");

type TurnDispatchRequest = Parameters<ThreadActionTurnCommand>[0];

interface ProbeRef {
  current: ThreadActionTurn | null;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function sessionState(): AuthSessionState {
  return {
    authenticated: true,
    scopes: [...AuthStandardClientScopes],
    auth: {
      policy: "loopback-browser",
      loginMode: "local",
      sessionMethods: ["browser-session-cookie"],
      sessionCookieName: "cox_session",
    },
  };
}

function structureOf(
  thread: FakeThread,
  options: {
    readonly modelSelection?: ModelSelection;
    readonly archivedAt?: DateTime.Utc | null;
  } = {},
): EnvironmentThreadStructure {
  const modelSelection = options.modelSelection ?? CODEX_MODEL;
  const archivedAt = options.archivedAt ?? null;
  const visibleTurnItems = thread.items.map((item, position) => ({
    position,
    visibility: "local",
    sourceThreadId: thread.id,
    sourceItemId: item.id,
    item,
  }));
  return {
    environmentId: ENVIRONMENT_ID,
    projection: {
      thread: {
        id: thread.id,
        projectId: PROJECT_ID,
        title: thread.title,
        providerInstanceId: modelSelection.instanceId,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: "main",
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: thread.lineage ?? {
          rootThreadId: thread.id,
          parentThreadId: null,
          relationshipToParent: null,
        },
        forkedFrom: null,
        createdBy: "user",
        creationSource: "web",
        createdAt: AT,
        updatedAt: AT,
        archivedAt,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: AT,
        deletedAt: null,
      },
      runs: [...thread.runs],
      attempts: [],
      nodes: [],
      subagents: [],
      providerSessions: [...(thread.providerSessions ?? [])],
      providerThreads: [...(thread.providerThreads ?? [])],
      providerTurns: [...(thread.providerTurns ?? [])],
      runtimeRequests: [],
      messages: [],
      plans: [],
      turnItems: [...thread.items],
      checkpointScopes: [],
      checkpoints: [],
      contextHandoffs: [],
      contextTransfers: [],
      visibleTurnItems,
      updatedAt: AT,
    },
  } as unknown as EnvironmentThreadStructure;
}

function structureScope(initial: EnvironmentThreadStructure) {
  const atom = Atom.make<EnvironmentThreadStructure>(initial);
  const threadSpy = vi
    .spyOn(environmentThreadDetails, "quietThreadAtom")
    .mockReturnValue(atom as never);
  const sessionSpy = vi
    .spyOn(environmentSession, "sessionStateAtom")
    .mockReturnValue(Atom.make(AsyncResult.success<AuthSessionState>(sessionState())) as never);
  return {
    atom,
    [Symbol.dispose]() {
      threadSpy.mockRestore();
      sessionSpy.mockRestore();
    },
  };
}

function recordingDispatch(respond: (call: number) => Promise<number> = async (call) => call) {
  const sent: TurnDispatchRequest[] = [];
  const dispatch: ThreadActionTurnCommand = async (value) => {
    sent.push(value);
    const sequence = await respond(sent.length);
    return AsyncResult.success<{ sequence: number }>({ sequence });
  };
  return { dispatch, sent };
}

function TurnHarness(props: {
  readonly environmentId: EnvironmentId | null | undefined;
  readonly threadId: ThreadId | null | undefined;
  readonly dispatch: ThreadActionTurnCommand;
  readonly onTurn: (turn: ThreadActionTurn) => void;
}) {
  const turn = useThreadActionTurn(props.environmentId, props.threadId, props.dispatch);
  useLayoutEffect(() => {
    props.onTurn(turn);
  });
  return null;
}

function turnUi(
  environmentId: EnvironmentId | null | undefined,
  threadId: ThreadId | null | undefined,
  dispatch: ThreadActionTurnCommand,
  probe: ProbeRef,
) {
  const onTurn = (turn: ThreadActionTurn) => {
    probe.current = turn;
  };
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <TurnHarness
        environmentId={environmentId}
        threadId={threadId}
        dispatch={dispatch}
        onTurn={onTurn}
      />
    </RegistryContext.Provider>
  );
}

async function waitForCanStart(probe: ProbeRef) {
  await expect.poll(() => probe.current?.canStart, { timeout: 10_000 }).toBe(true);
}

async function waitForThread(probe: ProbeRef) {
  await expect.poll(() => probe.current?.fullAccess, { timeout: 10_000 }).toBe(true);
}

it("starts one guided goal or loop prompt turn through the guarded turn hook", async () => {
  const thread = threadWithHistory("action-turn-guided-loop", 0);
  using _environment = structureScope(structureOf(thread));
  const { dispatch, sent } = recordingDispatch();
  const probe: ProbeRef = { current: null };
  await using _screen = await render(turnUi(ENVIRONMENT_ID, thread.id, dispatch, probe), {
    router: false,
  });
  await waitForCanStart(probe);

  const guidedStarted = await act(() => probe.current!.start("/guided-goal Ship the release"));
  expect(guidedStarted).toBe(true);
  await expect.poll(() => sent.length).toBe(1);
  const guided = sent[0]!;
  expect(guided).toMatchObject({
    environmentId: ENVIRONMENT_ID,
    input: {
      threadId: thread.id,
      message: { role: "user", text: "/guided-goal Ship the release", attachments: [] },
      modelSelection: CODEX_MODEL,
      runtimeMode: "full-access",
      interactionMode: "default",
      dispatchMode: "start",
      resendAfterSocketLoss: false,
    },
  });
  expect(guided.input.message.messageId).toBeTruthy();

  await expect.poll(() => probe.current?.busy).toBe(false);
  await expect.poll(() => probe.current?.canStart).toBe(true);
  const loopStarted = await act(() => probe.current!.start("Continue."));
  expect(loopStarted).toBe(true);
  await expect.poll(() => sent.length).toBe(2);
  const loop = sent[1]!;
  expect(loop).toMatchObject({
    environmentId: ENVIRONMENT_ID,
    input: {
      threadId: thread.id,
      message: { role: "user", text: "Continue." },
      modelSelection: CODEX_MODEL,
      dispatchMode: "start",
    },
  });
  expect(loop.input.message.messageId).not.toBe(guided.input.message.messageId);
});

it("blocks duplicate rapid sends and sends a fresh turn after settling", async () => {
  const thread = threadWithHistory("action-turn-duplicate", 0);
  using _environment = structureScope(structureOf(thread));
  const firstReply = deferred<number>();
  const { dispatch, sent } = recordingDispatch((call) =>
    call === 1 ? firstReply.promise : Promise.resolve(call),
  );
  const probe: ProbeRef = { current: null };
  await using _screen = await render(turnUi(ENVIRONMENT_ID, thread.id, dispatch, probe), {
    router: false,
  });
  await waitForCanStart(probe);

  let first!: Promise<boolean>;
  let second!: Promise<boolean>;
  await act(async () => {
    first = probe.current!.start("/guided-goal Ship the release");
    second = probe.current!.start("/guided-goal Ship the release");
    await Promise.resolve();
  });
  expect(await second).toBe(false);
  await expect.poll(() => sent.length).toBe(1);
  await expect.poll(() => probe.current?.busy).toBe(true);

  firstReply.resolve(1);
  expect(await act(() => first)).toBe(true);
  await expect.poll(() => probe.current?.busy).toBe(false);

  const thirdStarted = await act(() => probe.current!.start("Continue."));
  expect(thirdStarted).toBe(true);
  expect(sent).toHaveLength(2);
  expect(sent[1]!.input.message.text).toBe("Continue.");
  expect(sent[1]!.input.message.messageId).not.toBe(sent[0]!.input.message.messageId);
});

it("disables starts while a run is active and re-enables them when it finishes", async () => {
  const base = threadWithHistory("action-turn-running", 0);
  const activeRun = runningRun(base.id, "run-action-active", 1, "message-action-active");
  const thread: FakeThread = {
    ...base,
    runs: [activeRun],
    items: [userItem(base.id, activeRun.id, "message-action-active", 0, "Work")],
  };
  const environment = structureScope(structureOf(thread));
  using _environment = environment;
  const { dispatch, sent } = recordingDispatch();
  const probe: ProbeRef = { current: null };
  await using _screen = await render(turnUi(ENVIRONMENT_ID, thread.id, dispatch, probe), {
    router: false,
  });
  await waitForThread(probe);
  expect(probe.current?.canStart).toBe(false);
  expect(await act(() => probe.current!.start("Continue."))).toBe(false);
  expect(sent).toHaveLength(0);

  await act(() => {
    appAtomRegistry.set(
      environment.atom,
      structureOf({
        ...thread,
        runs: [{ ...activeRun, status: "completed", completedAt: AT }],
      }),
    );
  });
  await waitForCanStart(probe);
  expect(await act(() => probe.current!.start("Continue."))).toBe(true);
  expect(sent).toHaveLength(1);
});

it("disables archived threads", async () => {
  const thread = threadWithHistory("action-turn-archived", 0);
  const environment = structureScope(structureOf(thread));
  using _environment = environment;
  const { dispatch, sent } = recordingDispatch();
  const probe: ProbeRef = { current: null };
  await using _screen = await render(turnUi(ENVIRONMENT_ID, thread.id, dispatch, probe), {
    router: false,
  });
  await waitForCanStart(probe);
  await act(() => {
    appAtomRegistry.set(environment.atom, structureOf(thread, { archivedAt: AT }));
  });
  await expect.poll(() => probe.current?.canStart).toBe(false);
  expect(await act(() => probe.current!.start("Continue."))).toBe(false);
  expect(sent).toHaveLength(0);
});

it("does not send with a stale provider after the thread provider changes", async () => {
  const thread = threadWithHistory("action-turn-provider", 0);
  const environment = structureScope(structureOf(thread));
  using _environment = environment;
  const { dispatch, sent } = recordingDispatch();
  const probe: ProbeRef = { current: null };
  await using _screen = await render(turnUi(ENVIRONMENT_ID, thread.id, dispatch, probe), {
    router: false,
  });
  await waitForCanStart(probe);
  const staleStart = probe.current!.start;
  await act(() => {
    appAtomRegistry.set(environment.atom, structureOf(thread, { modelSelection: CLAUDE_MODEL }));
  });

  expect(await act(() => staleStart("/guided-goal Switch providers"))).toBe(true);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    environmentId: ENVIRONMENT_ID,
    input: {
      threadId: thread.id,
      message: { text: "/guided-goal Switch providers" },
      modelSelection: CLAUDE_MODEL,
    },
  });
});

it("preserves an explicit ThreadActionTurnContext override", async () => {
  const override: ThreadActionTurn = {
    start: async () => true,
    busy: true,
    canStart: false,
    error: "Overridden error",
    fullAccess: true,
  };
  const dispatch: ThreadActionTurnCommand = async () =>
    AsyncResult.success<{ sequence: number }>({ sequence: 1 });
  const probe: ProbeRef = { current: null };
  await using _screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <ThreadActionTurnContext.Provider value={override}>
        <TurnHarness
          environmentId={null}
          threadId={null}
          dispatch={dispatch}
          onTurn={(turn) => {
            probe.current = turn;
          }}
        />
      </ThreadActionTurnContext.Provider>
    </RegistryContext.Provider>,
    { router: false },
  );
  expect(probe.current).toBe(override);
});
