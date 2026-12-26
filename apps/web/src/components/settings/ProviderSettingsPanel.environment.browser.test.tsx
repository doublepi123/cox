import { RegistryContext } from "@effect/atom-react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  DEFAULT_UNIFIED_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderAuthState,
  type ProviderInstallState,
  type ServerProvider,
  type UnifiedSettings,
} from "@t3tools/contracts";
import { AsyncResult, type Atom } from "effect/reactivity";
import * as Duration from "effect/Duration";
import { useSyncExternalStore, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { setLanguagePreference } from "../../i18n";

import "~/index.css";
import { act, render, stubGlobal } from "../../../test/render";

const state = vi.hoisted(() => ({
  providers: null as unknown as Atom.Writable<ReadonlyArray<ServerProvider>>,
  providerAuthQuery: null as unknown,
  providerAuth: null as ProviderAuthState | null,
  providerInstallQuery: null as unknown as Atom.Writable<
    AsyncResult.AsyncResult<ProviderInstallState | null, never>
  >,
  settings: null as unknown as UnifiedSettings,
  canManageProviders: true,
  canWriteSettings: true,
  searchTargetId: null as string | null,
  environments: null as unknown[] | null,
  environmentListeners: new Set<() => void>(),
  readEnvironmentIds: [] as string[],
  updateEnvironmentIds: [] as string[],
  mutationEnvironmentIds: [] as string[],
  refresh: vi.fn(),
  updateProvider: vi.fn(),
  startInstall: vi.fn(),
  uninstall: vi.fn(),
  acceptUrlAuth: vi.fn(),
  confirm: vi.fn(),
  updateSettings: vi.fn(),
  updateModelPreferences: vi.fn(),
  mutateProviderInstance: vi.fn(),
  openInstance: vi.fn(),
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom, AsyncResult } = await import("effect/reactivity");
  const providers = Atom.make<ReadonlyArray<ServerProvider>>([]).pipe(Atom.keepAlive);
  state.providers = providers;
  const config = Atom.make(null);
  const providerAuth = Atom.make(null);
  state.providerAuthQuery = providerAuth;
  const providerInstall = Atom.make<AsyncResult.AsyncResult<ProviderInstallState | null, never>>(
    AsyncResult.success(null),
  ).pipe(Atom.keepAlive);
  state.providerInstallQuery = providerInstall;
  const commandLabels = {
    refreshProviders: "refresh",
    updateProvider: "update",
    startProviderInstall: "install",
    uninstallAcpRegistryManagedBinary: "uninstall",
    acceptAcpRegistryUrlAuth: "accept-url-auth",
  } as const;
  const labelled = Object.fromEntries(
    Object.entries(commandLabels).map(([key, label]) => [
      key,
      { ...actual.serverEnvironment[key as keyof typeof commandLabels], label },
    ]),
  );
  return {
    ...actual,
    providersIgnoringCheckedAtAtom: (() => providers) as never,
    serverEnvironment: {
      ...actual.serverEnvironment,
      ...labelled,
      configValueAtom: (() => config) as never,
      providerAuthState: (() => providerAuth) as never,
      providerInstallState: (() => providerInstall) as never,
      providersValueAtom: (() => providers) as never,
    } as never,
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: { label?: string }) =>
    ({
      refresh: state.refresh,
      update: state.updateProvider,
      install: state.startInstall,
      uninstall: state.uninstall,
      "accept-url-auth": state.acceptUrlAuth,
    })[command.label ?? ""] ?? vi.fn()) as never,
}));
vi.mock(import("../../state/query"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useEnvironmentQuery: ((query: unknown) => {
      const install = actual.useEnvironmentQuery(
        query === state.providerInstallQuery ? state.providerInstallQuery : null,
      );
      return query === state.providerInstallQuery
        ? install
        : {
            data: query === state.providerAuthQuery ? state.providerAuth : null,
            error: null,
            isPending: false,
            refresh: vi.fn(),
          };
    }) as never,
  };
});
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: ((
    environmentId: string,
    selector?: (settings: UnifiedSettings) => unknown,
  ) => {
    state.readEnvironmentIds.push(environmentId);
    return selector ? selector(state.settings) : state.settings;
  }) as never,
  useUpdateEnvironmentSettings: ((environmentId: string) => {
    state.updateEnvironmentIds.push(environmentId);
    return state.updateSettings;
  }) as never,
  useUpdateEnvironmentModelPreferences: (() => state.updateModelPreferences) as never,
  usePersistEnvironmentProviderInstanceMutation: ((environmentId: string) => {
    state.mutationEnvironmentIds.push(environmentId);
    return state.mutateProviderInstance;
  }) as never,
}));
vi.mock(import("../../state/session"), async (original) => {
  const scope = (environmentId: string, requested: string) =>
    environmentId === "remote-device" &&
    (requested === "providers:manage"
      ? state.canManageProviders
      : requested === "settings:write"
        ? state.canWriteSettings
        : requested === "orchestration:read");
  return {
    ...(await original()),
    useEnvironmentScope: scope as never,
    readEnvironmentScope: scope as never,
    useEnvironmentSessionState: (() => ({
      data: {
        authenticated: true,
        scopes: state.canManageProviders ? ["providers:manage"] : [],
      },
      hasError: false,
      isPending: false,
    })) as never,
  };
});
vi.mock(import("../../state/environments"), async (original) => {
  const actual = await original();
  const subscribe = (listener: () => void) => {
    state.environmentListeners.add(listener);
    return () => state.environmentListeners.delete(listener);
  };
  return {
    ...actual,
    useEnvironments: function useEnvironments() {
      const live = actual.useEnvironments();
      const environments = useSyncExternalStore(subscribe, () => state.environments);
      return environments === null ? live : { isReady: true, environments };
    } as never,
    usePrimaryEnvironmentId: (() =>
      state.environments === null ? actual.usePrimaryEnvironmentId() : null) as never,
  };
});
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => []) as never,
}));
vi.mock(import("../../localApi"), async (original) => ({
  ...(await original()),
  readLocalApi: (() => ({ dialogs: { confirm: state.confirm } })) as never,
}));
vi.mock(import("./settingsLayout"), async (original) => ({
  ...(await original()),
  useSettingsSearchTargetId: () => state.searchTargetId,
  SettingsRow: (({
    id,
    title,
    description,
    status,
    control,
    children,
  }: {
    id?: string;
    title: ReactNode;
    description?: ReactNode;
    status?: ReactNode;
    control?: ReactNode;
    children?: ReactNode;
  }) => (
    <div id={id}>
      <h4>{title}</h4>
      {description}
      {status}
      {control}
      {children}
    </div>
  )) as never,
}));
vi.mock(import("./UsageProviderSettings"), async (original) => ({
  ...(await original()),
  UsageProviderSettings: (() => null) as never,
}));
vi.mock(import("../ProviderUpdatesAction"), async (original) => ({
  ...(await original()),
  ProviderUpdatesAction: (() => null) as never,
}));

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { Route as providersRoute } from "../../routes/_chat.settings.providers";
import { SettingsContentLayout } from "../../routes/_chat.settings";
import { SettingsScopeProvider } from "./SettingsScopeContext";
import { providerManualRefreshStampAtom } from "../../state/server";
import { providerClients } from "./providerDriverMeta";
import { ProviderSettingsForm } from "./ProviderSettingsForm";
import { EnvironmentProviderSettings, ProviderSettingsPanel } from "./ProviderSettingsPanel";

const environmentId = EnvironmentId.make("remote-device");
const codexId = ProviderInstanceId.make("codex");
const customId = ProviderInstanceId.make("codex_work");

function provider(): ServerProvider {
  return {
    instanceId: codexId,
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-07-24T12:00:00.000Z",
    models: [{ slug: "chosen", name: "Chosen", isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
    versionAdvisory: {
      status: "behind_latest",
      currentVersion: "1.0.0",
      latestVersion: "1.1.0",
      updateCommand: "pnpm add -g @openai/codex@latest",
      canUpdate: true,
      checkedAt: "2026-07-24T12:00:00.000Z",
      message: "Update available.",
    },
  };
}

const setProviders = (providers: ReadonlyArray<ServerProvider>) =>
  act(async () => appAtomRegistry.set(state.providers, providers));
const setProviderInstall = (value: ProviderInstallState | null) =>
  act(async () => appAtomRegistry.set(state.providerInstallQuery, AsyncResult.success(value)));

function panel(options?: {
  readonly readOnly?: boolean;
  readonly openInstanceId?: ProviderInstanceId;
}) {
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <div className="@container/providers">
        <EnvironmentProviderSettings
          environmentId={environmentId}
          environmentLabel="Remote device"
          {...(options?.readOnly === undefined ? {} : { readOnly: options.readOnly })}
          openInstanceId={options?.openInstanceId}
          onOpenInstance={state.openInstance}
        />
      </div>
    </RegistryContext.Provider>
  );
}

async function setup() {
  await page.viewport(1280, 900);
  state.settings = DEFAULT_UNIFIED_SETTINGS;
  state.canManageProviders = true;
  state.canWriteSettings = true;
  state.searchTargetId = null;
  state.environments = null;
  state.providerAuth = null;
  await setProviderInstall(null);
  state.readEnvironmentIds = [];
  state.updateEnvironmentIds = [];
  state.mutationEnvironmentIds = [];
  state.updateSettings.mockReset();
  state.updateModelPreferences.mockReset();
  state.mutateProviderInstance.mockReset().mockResolvedValue(AsyncResult.success({}));
  state.openInstance.mockReset();
  state.refresh.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.updateProvider.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.startInstall.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.uninstall.mockReset().mockResolvedValue(AsyncResult.success({}));
  state.acceptUrlAuth.mockReset().mockResolvedValue(AsyncResult.success({ accepted: true }));
  state.confirm.mockReset().mockResolvedValue(true);
  await setProviders([]);
}

async function phoneViewport() {
  await page.viewport(390, 844);
  return {
    async [Symbol.asyncDispose]() {
      await page.viewport(1280, 900);
    },
  };
}

describe("EnvironmentProviderSettings routing", () => {
  it("keeps the selected provider and expanded roles mounted across a remote reconnect", async () => {
    await setup();
    using _desktop = stubGlobal("coxDesktop", { windowKind: "settings" });
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [codexId]: { driver: ProviderDriverKind.make("codex") },
        [ProviderInstanceId.make("omp")]: { driver: ProviderDriverKind.make("omp") },
      },
      providerInstanceOrder: [codexId, ProviderInstanceId.make("omp")],
    };
    const setConnection = (phase: string, loaded = true) =>
      act(() => {
        state.environments = [
          {
            environmentId,
            label: "Remote device",
            displayUrl: "https://remote.example",
            entry: { target: { _tag: "PrimaryConnectionTarget", label: "Remote device" } },
            connection: { phase, error: null, traceId: null },
            serverConfig: loaded
              ? {
                  settings: state.settings,
                  environment: { platform: { os: "linux", machine: "server" }, capabilities: {} },
                }
              : null,
          },
        ];
        for (const listener of state.environmentListeners) listener();
      });
    await setConnection("connecting", false);
    const root = createRootRoute({
      component: () => (
        <SettingsScopeProvider search={{}} singleEnvironment onChange={vi.fn()}>
          <SettingsContentLayout />
        </SettingsScopeProvider>
      ),
    });
    const route = providersRoute.update({
      path: "/settings/providers",
      getParentRoute: () => root,
    } as never);
    const general = createRoute({
      getParentRoute: () => root,
      path: "/settings/general",
      component: () => <h2>General settings</h2>,
    });
    const router = createRouter({
      routeTree: root.addChildren([route, general]),
      history: createMemoryHistory({ initialEntries: ["/settings/providers"] }),
    });
    await router.load();
    await using _screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <RouterProvider router={router} />
      </RegistryContext.Provider>,
      { router: false },
    );
    await expect.element(page.getByText("Loading…", { exact: true })).toBeVisible();
    await setConnection("connected", false);
    await expect.element(page.getByText("Loading…", { exact: true })).toBeVisible();
    await setConnection("connected");
    await page.getByRole("button", { name: "Select Oh My Pi" }).click();
    const roles = page.getByRole("button", { name: "Toggle Role models" });
    await roles.click();
    const toggle = page.getByRole("switch", { name: "Enable Oh My Pi" }).first();
    await expect.element(toggle).toBeEnabled();
    for (const phase of ["connecting", "reconnecting"]) {
      await setConnection(phase);
      await expect.element(page.getByText("Reconnecting...", { exact: true })).toBeVisible();
      await expect.element(roles).toHaveAttribute("aria-expanded", "true");
      await expect.element(toggle).toBeDisabled();
    }
    await setConnection("connected");
    await expect.element(toggle).toBeEnabled();
    await expect.element(roles).toHaveAttribute("aria-expanded", "true");
    await act(() => router.navigate({ to: "/settings/general" }));
    await expect.element(page.getByText("General settings")).toBeVisible();
    await setConnection("connecting");
    await act(() => router.navigate({ to: "/settings/providers" }));
    await expect.element(toggle).toBeDisabled();
    await expect.element(page.getByText("Loading…", { exact: true })).not.toBeInTheDocument();
    await setConnection("offline");
    await expect.element(roles).not.toBeInTheDocument();
    await expect.element(page.getByText("Provider settings are unavailable")).toBeVisible();
    state.canManageProviders = false;
    await setConnection("connected");
    await expect.element(page.getByText("Limited permissions")).toBeVisible();
    await expect.element(toggle).toBeDisabled();
  });

  it("commits the provider health interval on Enter and preserves input focus", async () => {
    await setup();
    await using _screen = await render(panel());
    const advanced = page.getByRole("button", { name: "Advanced" });
    await expect.element(advanced).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(advanced);
    await expect.element(advanced).toHaveAttribute("aria-expanded", "true");
    const input = page.getByRole("textbox", { name: "Provider health check interval in seconds" });
    await expect.element(input).toBeVisible();
    await input.fill("120");
    const writesBeforeEnter = state.updateSettings.mock.calls.length;
    for (const composition of [
      { isComposing: true, keyCode: 13 },
      { isComposing: false, keyCode: 229 },
    ]) {
      await act(() =>
        input.element().dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            bubbles: true,
            cancelable: true,
            ...composition,
          }),
        ),
      );
    }
    expect(state.updateSettings).toHaveBeenCalledTimes(writesBeforeEnter);
    await userEvent.keyboard("{Enter}");
    await expect.element(input).toHaveFocus();
    expect(state.updateSettings).toHaveBeenLastCalledWith({
      backgroundActivity: expect.objectContaining({
        overrides: expect.objectContaining({
          providerHealthRefreshInterval: Duration.seconds(120),
        }),
      }),
    });
  });

  it.each([
    ["error", "连接失败"],
    ["reconnecting", "重新连接中…"],
    ["unsupported", "客户端不受支持"],
  ] as const)("titles an unavailable %s device in Chinese", async (phase, title) => {
    await setup();
    setLanguagePreference("zh");
    using _language = { [Symbol.dispose]: () => setLanguagePreference("system") };
    state.environments = [
      {
        environmentId,
        label: "Remote device",
        displayUrl: "https://remote.example",
        entry: { target: { _tag: "RemoteConnectionTarget", label: "Remote device" } },
        connection: { phase, error: null, traceId: null },
        serverConfig: null,
      },
    ];
    await using _screen = await render(<ProviderSettingsPanel />);
    await expect.element(page.getByText(title, { exact: true })).toBeVisible();
    await expect
      .element(page.getByText(`https://remote.example, ${title}`, { exact: true }))
      .toBeInTheDocument();
  });

  it("does not substitute another account when the requested instance was removed", async () => {
    await setup();
    await setProviders([provider()]);
    await using _screen = await render(panel({ openInstanceId: customId }));
    await expect
      .element(page.getByText("This provider is no longer available on this device."))
      .toBeVisible();
    expect(state.updateSettings).not.toHaveBeenCalled();
  });

  it("lists no built-in provider the user did not add", async () => {
    await setup();
    await using _screen = await render(panel());

    expect(document.querySelectorAll('button[aria-pressed][aria-label^="Select "]').length).toBe(0);
    await expect.element(page.getByText("No providers configured.")).toBeVisible();
  });

  it("stacks providers above the phone editor", async () => {
    await setup();
    const ids = Array.from({ length: 6 }, (_, i) => ProviderInstanceId.make(`account_${i}`));
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: Object.fromEntries(
        ids.map((id, i) => [
          id,
          { driver: ProviderDriverKind.make("codex"), displayName: `Work ${i}` },
        ]),
      ),
      providerInstanceOrder: ids,
    };
    await using _viewport = await phoneViewport();
    await using screen = await render(panel());
    const list = page.getByRole("navigation", { name: "Providers" }).element();
    const viewport = list.closest<HTMLElement>("[data-slot=scroll-area-viewport]")!;
    const editor = screen.container.querySelector("[data-provider-detail]")!;
    const account = (i: number) => page.getByRole("button", { name: `Select Work ${i}` });
    const first = account(0).element().getBoundingClientRect();
    const second = account(1).element().getBoundingClientRect();
    expect(second.top).toBeGreaterThanOrEqual(first.bottom);
    expect(second.bottom).toBeLessThanOrEqual(viewport.getBoundingClientRect().bottom);
    expect(viewport.scrollWidth).toBeLessThanOrEqual(viewport.clientWidth);
    expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight);
    expect(editor.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      viewport.getBoundingClientRect().bottom,
    );

    await account(5).click();
    expect(viewport.scrollTop).toBeGreaterThan(0);
    await expect.element(page.getByRole("switch", { name: "Enable Work 5" }).first()).toBeVisible();

    await page.viewport(1280, 900);
    expect(editor.getBoundingClientRect().left).toBeGreaterThanOrEqual(
      viewport.getBoundingClientRect().right,
    );
  });

  it.each(["Move OMO Native down", "Move Codex up"] as const)(
    "persists phone-accessible row reordering with %s",
    async (actionLabel) => {
      await setup();
      state.settings = {
        ...DEFAULT_UNIFIED_SETTINGS,
        providerInstances: {
          [ProviderInstanceId.make("omo")]: { driver: ProviderDriverKind.make("omo") },
          [codexId]: { driver: ProviderDriverKind.make("codex") },
          [ProviderInstanceId.make("claudeAgent")]: {
            driver: ProviderDriverKind.make("claudeAgent"),
          },
          [ProviderInstanceId.make("omp")]: { driver: ProviderDriverKind.make("omp") },
        },
      };
      await using _viewport = await phoneViewport();
      await using _screen = await render(panel());

      const selectedLabels = Array.from(
        document.querySelectorAll<HTMLButtonElement>('button[aria-pressed][aria-label^="Select "]'),
        (element) => element.getAttribute("aria-label"),
      );
      expect(selectedLabels.slice(0, 4)).toEqual([
        "Select OMO Native",
        "Select Codex",
        "Select Claude",
        "Select Oh My Pi",
      ]);

      const action = page.getByRole("button", { name: actionLabel });
      const box = action.element().getBoundingClientRect();
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
      await userEvent.click(action);

      expect(state.updateSettings).toHaveBeenCalledWith({
        providerInstanceOrder: ["codex", "omo", "claudeAgent", "omp"],
      });
    },
  );

  it("hides a tombstoned default from the provider list", async () => {
    await setup();
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [ProviderInstanceId.make("omo")]: { driver: ProviderDriverKind.make("omo") },
        [codexId]: { driver: ProviderDriverKind.make("codex") },
      },
      deletedDefaultProviderInstances: [codexId],
    };
    await using _screen = await render(panel());

    expect(page.getByRole("button", { name: "Select Codex" }).query()).toBeNull();
    await expect.element(page.getByRole("button", { name: "Select OMO Native" })).toBeVisible();
  });

  it.each([
    {
      instanceId: codexId,
      instanceName: "codex",
      driver: ProviderDriverKind.make("codex"),
    },
    {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      instanceName: "claudeAgent",
      driver: ProviderDriverKind.make("claudeAgent"),
    },
  ] as const)(
    "deletes a configured default through the shared confirmation flow",
    async ({ instanceId, instanceName, driver }) => {
      await setup();
      state.settings = {
        ...DEFAULT_UNIFIED_SETTINGS,
        providerInstances: { [instanceId]: { driver } },
      };
      await using _viewport = await phoneViewport();
      await using _screen = await render(panel({ openInstanceId: instanceId }));

      await userEvent.click(
        page.getByRole("button", {
          name: `More actions for ${instanceName === "codex" ? "Codex" : "Claude"}`,
        }),
      );
      await userEvent.click(page.getByRole("menuitem", { name: "Remove provider" }));
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);

      expect(state.confirm).toHaveBeenCalledWith(`Delete provider instance '${instanceName}'?`, {
        variant: "destructive",
      });
      expect(state.mutateProviderInstance).toHaveBeenCalledWith({
        operation: "remove",
        instanceId,
        driver,
      });
    },
  );

  it("deletes a custom instance only once the user confirms", async () => {
    await setup();
    state.confirm.mockResolvedValue(false);
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [customId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
    };
    await using _screen = await render(panel({ openInstanceId: customId }));
    const remove = async () => {
      await userEvent.click(page.getByRole("button", { name: "More actions for Codex" }));
      await userEvent.click(page.getByRole("menuitem", { name: "Remove provider" }));
    };
    await remove();

    expect(state.mutateProviderInstance).not.toHaveBeenCalled();
    expect(state.confirm).toHaveBeenCalledOnce();

    state.confirm.mockResolvedValue(true);
    await remove();
    await vi.waitFor(() =>
      expect(state.mutateProviderInstance).toHaveBeenCalledWith({
        operation: "remove",
        instanceId: customId,
      }),
    );
    await vi.waitFor(() => expect(state.openInstance).toHaveBeenCalledWith(null));
  });

  it("keeps an edit made while the previous one is still saving", async () => {
    await setup();
    const driver = ProviderDriverKind.make("codex");
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: { [customId]: { driver, displayName: "Work" } },
    };
    const finish: Array<() => void> = [];
    state.mutateProviderInstance.mockImplementation(
      ({ instance }) =>
        new Promise((resolve) => {
          finish.push(() =>
            resolve(AsyncResult.success({ providerInstances: { [customId]: instance } })),
          );
        }),
    );
    await using _screen = await render(panel({ openInstanceId: customId }));

    await userEvent.fill(page.getByRole("textbox", { name: "Display name" }), "Home");
    await userEvent.click(page.getByRole("switch", { name: /in Usage/ }));
    await vi.waitFor(() => expect(finish).toHaveLength(1));
    finish[0]!();
    await vi.waitFor(() => expect(finish).toHaveLength(2));
    finish[1]!();

    expect(state.mutateProviderInstance).toHaveBeenLastCalledWith(
      {
        operation: "upsert",
        instanceId: customId,
        instance: { driver, displayName: "Home", usageAccess: "allowed" },
      },
      {},
    );
  });

  it("resets a dirty default without tombstoning it", async () => {
    await setup();
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [codexId]: { driver: ProviderDriverKind.make("codex"), displayName: "Work" },
      },
    };
    await using _screen = await render(panel({ openInstanceId: codexId }));

    await userEvent.click(
      page.getByRole("button", { name: "Reset Codex provider settings to default" }),
    );

    expect(state.mutateProviderInstance).toHaveBeenCalledWith({
      operation: "reset",
      instanceId: codexId,
    });
    expect(state.confirm).not.toHaveBeenCalled();
  });

  it("updates one provider instance without sending a stale whole map", async () => {
    await setup();
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [customId]: {
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          displayName: "Work",
        },
      },
    };
    await using _screen = await render(panel({ openInstanceId: customId }));
    await userEvent.click(page.getByRole("switch", { name: "Enable Work" }).first());

    expect(state.mutateProviderInstance).toHaveBeenCalledWith(
      {
        operation: "upsert",
        instanceId: customId,
        instance: { driver: ProviderDriverKind.make("codex"), enabled: false, displayName: "Work" },
      },
      {},
    );
  });

  it("routes explicit ACP browser authentication consent to the selected environment", async () => {
    await setup();
    const instanceId = ProviderInstanceId.make("acpRegistry_antigravity");
    const action = {
      elicitationId: "google-login-1",
      url: "https://accounts.google.com/login",
      message: "Continue with Google",
    };
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [instanceId]: {
          driver: ProviderDriverKind.make("acpRegistry"),
          enabled: true,
          config: { agentId: "antigravity" },
        },
      },
    };
    await setProviders([
      {
        ...provider(),
        instanceId,
        driver: ProviderDriverKind.make("acpRegistry"),
        auth: { status: "unauthenticated", action },
      },
    ]);
    await using _screen = await render(panel({ openInstanceId: instanceId }));
    const link = page.getByRole("link", { name: "Continue authentication" });
    link.element().addEventListener("click", (event) => event.preventDefault());
    await userEvent.click(link);

    expect(state.acceptUrlAuth).toHaveBeenCalledWith({
      environmentId,
      input: { instanceId, elicitationId: action.elicitationId },
    });
  });

  it("lists an ACP instance once when its id is a built-in driver's default id", async () => {
    await setup();
    const instanceId = ProviderInstanceId.make("antigravity");
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [instanceId]: {
          driver: ProviderDriverKind.make("acpRegistry"),
          enabled: true,
          displayName: "Antigravity",
          config: { source: "local", commandPath: "/path/to/acp-agent", commandArgs: ["acp"] },
        },
      },
    };
    await setProviders([
      {
        ...provider(),
        instanceId,
        driver: ProviderDriverKind.make("acpRegistry"),
        displayName: "Antigravity",
      },
    ]);
    await using _screen = await render(panel());
    const rows = page.getByRole("navigation").getByRole("button", { name: /Antigravity/ });
    await expect.element(rows.first()).toBeVisible();

    expect(rows.elements()).toHaveLength(1);
  });

  it("lets a signed-out managed Codex account switch to the existing CLI", async () => {
    await setup();
    const codex = ProviderDriverKind.make("codex");
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [codexId]: {
          driver: codex,
          enabled: true,
          config: { enabled: true, setupMode: "managed" },
        },
      },
    };
    state.providerAuth = {
      instanceId: codexId,
      phase: "idle",
      flowId: null,
      authorizationUrl: null,
      expiresAt: null,
      message: null,
      methods: [{ id: "chatgpt-profile:work", name: "Work", description: null, type: "agent" }],
    };
    await setProviders([
      {
        ...provider(),
        auth: { status: "unauthenticated" },
        setup: { canAuthenticate: true, canInstall: true },
      },
    ]);
    await using _screen = await render(panel({ openInstanceId: codexId }));
    await expect.element(page.getByText("Codex runtime", { exact: true })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Use existing CLI" }).element());

    expect(state.mutateProviderInstance).toHaveBeenCalledWith(
      {
        operation: "upsert",
        instanceId: codexId,
        instance: {
          driver: codex,
          enabled: true,
          config: { enabled: true, setupMode: "existing" },
        },
      },
      {},
    );
  });

  it("offers delete for an ACP instance whose id is a built-in driver's default id", async () => {
    await setup();
    const instanceId = ProviderInstanceId.make("antigravity");
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [instanceId]: {
          driver: ProviderDriverKind.make("acpRegistry"),
          enabled: true,
          displayName: "Antigravity",
          config: { source: "local", commandPath: "/path/to/acp-agent", commandArgs: ["acp"] },
        },
      },
    };
    await using _screen = await render(panel({ openInstanceId: instanceId }));

    await userEvent.click(page.getByRole("button", { name: "More actions for Antigravity" }));
    await expect.element(page.getByRole("menuitem", { name: "Remove provider" })).toBeVisible();
  });

  it("shows an inline Update now button in the provider status section when a CLI update is available", async () => {
    await setup();
    const codex = ProviderDriverKind.make("codex");
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [codexId]: {
          driver: codex,
          enabled: true,
          config: { enabled: true, setupMode: "existing" },
        },
      },
    };
    await setProviders([provider()]);
    await using _screen = await render(panel({ openInstanceId: codexId }));

    const updateButton = page.getByRole("button", { name: "Update now" });
    await expect.element(updateButton).toBeVisible();
    await userEvent.click(updateButton);

    expect(state.updateProvider).toHaveBeenCalledTimes(1);
  });

  it.each([
    "omo",
    "codex",
    "cursorCli",
    "claudeAgent",
    "opencode",
    "pi",
    "omp",
    "dsh",
    "antigravity",
  ])("updates a Cox-managed %s from the list without opening its editor", async (kind) => {
    await setup();
    const driver = ProviderDriverKind.make(kind);
    const instanceId = ProviderInstanceId.make(kind);
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: { [instanceId]: { driver, enabled: true } },
    };
    const base = provider();
    const live: ServerProvider = {
      ...base,
      driver,
      instanceId,
      setup: { canInstall: true, canAuthenticate: true },
      versionAdvisory: { ...base.versionAdvisory!, canUpdate: false, updateCommand: null },
    };
    const installed: ProviderInstallState = {
      driver,
      operationId: null,
      phase: "idle",
      downloadedBytes: 0,
      totalBytes: null,
      version: null,
      installedVersion: "1.0.0",
      source: "managed",
      message: null,
      canRemove: true,
    };
    await setProviderInstall(installed);
    await setProviders([live]);
    await using _screen = await render(panel());
    const indicator = page.getByRole("button", { name: "Update available, view details" }).first();
    await userEvent.click(indicator);
    const popup = page.getByRole("dialog", { name: "Update available" });
    await expect.element(popup.getByText("v1.0.0", { exact: true })).toBeVisible();
    await expect.element(popup.getByText("v1.1.0", { exact: true })).toBeVisible();
    await userEvent.click(popup.getByRole("button", { name: "Update now" }));
    expect(state.startInstall).toHaveBeenCalledExactlyOnceWith({
      environmentId: "remote-device",
      input: { instanceId, updateManagedOnly: true },
    });
    expect(state.updateProvider).not.toHaveBeenCalled();
    if (kind === "omo") {
      await setProviders([
        {
          ...live,
          version: "1.1.0",
          versionAdvisory: { ...live.versionAdvisory!, status: "current", currentVersion: "1.1.0" },
        },
      ]);
      await expect.element(page.getByText("v1.1.0", { exact: true }).first()).toBeVisible();
      expect(indicator.query()).toBeNull();
    }
  });

  it.each([
    { phase: "downloading", message: "Downloading update.", pending: true },
    { phase: "failed", message: "Could not download update.", pending: false },
  ] as const)(
    "shows the managed $phase state and the correct update action in the list",
    async ({ phase, message, pending }) => {
      await setup();
      const live = provider();
      state.settings = {
        ...DEFAULT_UNIFIED_SETTINGS,
        providerInstances: { [codexId]: { driver: live.driver, enabled: true } },
      };
      await setProviders([{ ...live, setup: { canInstall: true, canAuthenticate: false } }]);
      await setProviderInstall({
        driver: live.driver,
        operationId: "install-1",
        phase,
        downloadedBytes: 0,
        totalBytes: null,
        version: "1.1.0",
        installedVersion: "1.0.0",
        source: "managed",
        message,
        canRemove: false,
      });
      await using _screen = await render(panel());
      const indicator = page
        .getByRole("button", {
          name: pending ? "Updating, view details" : "Update available, view details",
        })
        .first();
      await userEvent.click(indicator);
      const popup = page.getByRole("dialog", { name: "Update available" });
      await expect.element(popup.getByText(message, { exact: true })).toBeVisible();
      const button = popup.getByRole("button", {
        name: pending ? "Updating" : "Update now",
        exact: true,
      });
      if (pending) await expect.element(button).toBeDisabled();
      else await expect.element(button).toBeEnabled();
      expect(state.startInstall).not.toHaveBeenCalled();
    },
  );

  it.each([true, false])(
    "keeps manual instructions without a write action (can manage: %s)",
    async (canManage) => {
      await setup();
      state.canManageProviders = canManage;
      state.settings = {
        ...DEFAULT_UNIFIED_SETTINGS,
        providerInstances: {
          [codexId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
        },
      };
      const live = provider();
      await setProviders([
        {
          ...live,
          versionAdvisory: { ...live.versionAdvisory!, canUpdate: !canManage },
        },
      ]);
      await using _screen = await render(panel());
      await userEvent.click(
        page.getByRole("button", { name: "Update available, view details" }).first(),
      );
      const popup = page.getByRole("dialog", { name: "Update available" });
      await expect
        .element(popup.getByRole("button", { name: "Copy update command" }))
        .toBeVisible();
      expect(popup.getByRole("button", { name: "Update now" }).query()).toBeNull();
      expect(state.updateProvider).not.toHaveBeenCalled();
      expect(state.startInstall).not.toHaveBeenCalled();
    },
  );
});

describe("ProviderSettingsForm", () => {
  it("clears a rejected text draft when the persisted value changes", async () => {
    const claude = providerClients.get(ProviderDriverKind.make("claudeAgent"))!;
    const onChange = vi.fn();
    const form = (value: unknown) => (
      <ProviderSettingsForm
        definition={claude}
        value={value}
        idPrefix="provider-instance-claudeAgent"
        variant="settings"
        onChange={onChange}
      />
    );

    await using screen = await render(form({ autoCompactWindow: "300000" }));
    const input = screen.getByRole("textbox", { name: "Auto-compact after" });
    const error = screen.getByText("Enter a valid value. It was not saved.");

    await userEvent.fill(input, "50000");
    await userEvent.tab();
    expect(onChange).not.toHaveBeenCalled();
    await expect.element(input).toHaveValue("50000");
    await expect.element(input).toHaveAttribute("aria-invalid", "true");
    await expect.element(error).toBeVisible();

    // External reset/update clears the stale rejected draft and error.
    await screen.rerender(form(undefined));
    await expect.element(input).toHaveValue("");
    await expect.element(input).not.toHaveAttribute("aria-invalid");
    await expect.element(error).not.toBeInTheDocument();

    // Returning to the earlier persisted value does not resurrect the old error.
    await screen.rerender(form({ autoCompactWindow: "300000" }));
    await expect.element(input).toHaveValue("300000");
    await expect.element(input).not.toHaveAttribute("aria-invalid");
    await expect.element(error).not.toBeInTheDocument();
  });
  it("records the latest server checkedAt on refresh completion after a concurrent provider push", async () => {
    await setup();
    const initial = provider();
    await setProviders([initial]);
    let resolveRefresh!: (value: AsyncResult.AsyncResult<undefined>) => void;
    state.refresh.mockImplementationOnce(
      () =>
        new Promise<AsyncResult.AsyncResult<undefined>>((resolve) => {
          resolveRefresh = resolve;
        }),
    );

    await using _screen = await render(panel());
    await userEvent.click(page.getByRole("button", { name: /Refresh provider status/ }));
    expect(state.refresh).toHaveBeenCalledTimes(1);

    // A concurrent provider push advances checkedAt before the refresh RPC resolves.
    const concurrentCheckedAt = "2026-07-24T12:01:00.000Z";
    await setProviders([{ ...initial, checkedAt: concurrentCheckedAt }]);

    await act(async () => {
      resolveRefresh(AsyncResult.success(undefined));
    });

    await expect
      .poll(
        () => appAtomRegistry.get(providerManualRefreshStampAtom(environmentId))?.serverCheckedAt,
      )
      .toBe(concurrentCheckedAt);
  });
});
