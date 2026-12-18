import { RegistryContext } from "@effect/atom-react";
import {
  AuthProvidersManageScope,
  type AuthSessionState,
  EnvironmentId,
  ProviderDriverKind,
  type ProviderInstallState,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";

const state = vi.hoisted(() => ({
  environments: [] as {
    environmentId: EnvironmentId;
    label: string;
    connection: { phase: "connected" | "disconnected" };
  }[],
  providers: new Map<EnvironmentId, ReadonlyArray<ServerProvider>>(),
  requests: [] as EnvironmentId[],
  installRequests: [] as { environmentId: EnvironmentId; instanceId: ProviderInstanceId }[],
  installStates: new Map<string, Atom.Writable<AsyncResult.AsyncResult<ProviderInstallState>>>(),
  sessions: new Map<EnvironmentId, Atom.Writable<AsyncResult.AsyncResult<AuthSessionState>>>(),
}));

vi.mock(import("~/state/environments"), () => ({
  useEnvironments: (() => ({ environments: state.environments })) as never,
  useEnvironmentProvidersIgnoringCheckedAt: () => state.providers,
}));
vi.mock(import("@t3tools/client-runtime/state/session"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    createEnvironmentSessionAtoms: ((
      ...args: Parameters<typeof actual.createEnvironmentSessionAtoms>
    ) => ({
      ...actual.createEnvironmentSessionAtoms(...args),
      sessionStateAtom: (id: EnvironmentId) => state.sessions.get(id)!,
    })) as typeof actual.createEnvironmentSessionAtoms,
  };
});
vi.mock(import("~/state/server"), () => ({
  serverEnvironment: {
    updateProvider: { label: "update" },
    startProviderInstall: { label: "install" },
    providerInstallState: ({
      environmentId,
      input,
    }: {
      environmentId: EnvironmentId;
      input: { instanceId: ProviderInstanceId };
    }) => {
      const key = `${environmentId}:${input.instanceId}`;
      let atom = state.installStates.get(key);
      if (!atom) {
        atom = Atom.make<AsyncResult.AsyncResult<ProviderInstallState>>(
          AsyncResult.initial<ProviderInstallState>(),
        );
        state.installStates.set(key, atom);
      }
      return atom;
    },
  } as never,
}));
vi.mock(import("~/state/use-atom-command"), () => ({
  useAtomCommand: ((command: { label?: string }) =>
    command.label === "install"
      ? async ({
          environmentId,
          input,
        }: {
          environmentId: EnvironmentId;
          input: { instanceId: ProviderInstanceId };
        }) => {
          state.installRequests.push({ environmentId, instanceId: input.instanceId });
          return AsyncResult.success(undefined);
        }
      : async ({ environmentId }: { environmentId: EnvironmentId }) => {
          state.requests.push(environmentId);
          return AsyncResult.success(undefined);
        }) as never,
}));

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useProviderUpdates } from "./ProviderUpdatesAction";

const provider: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-10-21T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  versionAdvisory: {
    status: "behind_latest",
    currentVersion: "1.0.0",
    latestVersion: "1.1.0",
    updateCommand: "npm install -g @openai/codex",
    canUpdate: true,
    checkedAt: "2026-10-21T00:00:00.000Z",
    message: "Update available.",
  },
};

function session(
  scopes: NonNullable<AuthSessionState["scopes"]>,
): AsyncResult.AsyncResult<AuthSessionState> {
  return AsyncResult.success<AuthSessionState>({
    authenticated: true,
    scopes,
    auth: {
      policy: "remote-reachable",
      loginMode: "password",
      sessionMethods: ["bearer-access-token"],
      sessionCookieName: "t3_session",
    },
  });
}

function setup() {
  state.environments = [
    { environmentId: EnvironmentId.make("read-only"), label: "Read only" },
    { environmentId: EnvironmentId.make("writable"), label: "Writable" },
    { environmentId: EnvironmentId.make("unresolved"), label: "Unresolved" },
  ].map((environment) => ({ ...environment, connection: { phase: "connected" } }));
  state.providers = new Map(
    state.environments.map(({ environmentId }) => [environmentId, [provider]]),
  );
  state.requests = [];
  state.installRequests = [];
  state.installStates.clear();
  const sessions = new Map<EnvironmentId, Atom.Writable<AsyncResult.AsyncResult<AuthSessionState>>>(
    [
      [state.environments[0]!.environmentId, Atom.make(session(["orchestration:read"]))],
      [state.environments[1]!.environmentId, Atom.make(session([AuthProvidersManageScope]))],
      [
        state.environments[2]!.environmentId,
        Atom.make<AsyncResult.AsyncResult<AuthSessionState>>(
          AsyncResult.initial<AuthSessionState>(),
        ),
      ],
    ],
  );
  state.sessions = sessions;
  return { sessions };
}

it("bulk provider updates exclude connections without a confirmed management grant", async () => {
  const fixture = setup();
  let updates!: ReturnType<typeof useProviderUpdates>;
  function Probe() {
    const nextUpdates = useProviderUpdates();
    useEffect(() => {
      updates = nextUpdates;
    }, [nextUpdates]);
    return null;
  }
  await using _screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <Probe />
    </RegistryContext.Provider>,
  );

  const writableId = state.environments[1]!.environmentId;
  expect(updates.machines.map(({ environmentId }) => environmentId)).toEqual([writableId]);
  await act(async () => {
    await updates.updateAll({ quiet: true });
  });
  expect(state.requests).toEqual([writableId]);

  await act(() => {
    appAtomRegistry.set(fixture.sessions.get(writableId)!, session(["orchestration:read"]));
  });
  expect(updates.machines).toEqual([]);
  state.requests = [];
  await act(async () => {
    await updates.updateAll({ quiet: true });
  });
  expect(state.requests).toEqual([]);
});

it("includes eligible Cox-managed runtimes in bulk provider updates", async () => {
  setup();
  const writableId = state.environments[1]!.environmentId;
  const managedCodex: ServerProvider = {
    ...provider,
    setup: { canInstall: true, canAuthenticate: true },
    versionAdvisory: {
      ...provider.versionAdvisory!,
      canUpdate: false,
      updateCommand: null,
    },
  };
  const siblingCodex: ServerProvider = {
    ...managedCodex,
    instanceId: ProviderInstanceId.make("codex_2"),
    setup: { canInstall: true, canAuthenticate: false },
  };
  state.providers = new Map([[writableId, [managedCodex, siblingCodex]]]);
  const installState: ProviderInstallState = {
    driver: ProviderDriverKind.make("codex"),
    operationId: null,
    phase: "idle",
    downloadedBytes: 0,
    totalBytes: null,
    version: null,
    installedVersion: "1.0.0",
    source: "managed",
    canRemove: true,
    message: null,
  };
  for (const instanceId of [managedCodex.instanceId, siblingCodex.instanceId]) {
    state.installStates.set(
      `${writableId}:${instanceId}`,
      Atom.make<AsyncResult.AsyncResult<ProviderInstallState>>(
        AsyncResult.success<ProviderInstallState>(installState),
      ),
    );
  }

  let updates!: ReturnType<typeof useProviderUpdates>;
  function Probe() {
    const nextUpdates = useProviderUpdates();
    useEffect(() => {
      updates = nextUpdates;
    }, [nextUpdates]);
    return null;
  }
  await using _screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <Probe />
    </RegistryContext.Provider>,
  );

  expect(updates.machines).toHaveLength(1);
  await act(async () => {
    await updates.updateAll({ quiet: true });
  });
  expect(state.installRequests).toEqual([
    { environmentId: writableId, instanceId: managedCodex.instanceId },
  ]);
  expect(state.requests).toEqual([]);
});
