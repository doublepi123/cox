import {
  EnvironmentId,
  ModelServiceId,
  ProviderDriverKind,
  type AcpRegistrySearchAgent,
} from "@t3tools/contracts";
import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";

const actions = vi.hoisted(() => ({
  toast: vi.fn(),
  onOpenChange: vi.fn(),
  canManageProviders: true,
}));
type DialogSettings = {
  providerInstances: Record<string, unknown>;
  deletedDefaultProviderInstances?: string[];
  modelServices?: Record<string, unknown>;
};
const settingsHooks = vi.hoisted(() => ({
  read: vi.fn<() => DialogSettings>(() => ({ providerInstances: {} })),
  mutate: vi.fn(),
  useMutation: vi.fn(),
}));
const preparedAgent = vi.hoisted((): AcpRegistrySearchAgent => ({
  id: "kilo",
  name: "Kilo Code",
  version: "4.2.0",
  description: "Kilo ACP agent",
  authors: ["Kilo"],
  license: "Apache-2.0",
  website: null,
  repository: null,
  icon: "https://cdn.agentclientprotocol.com/registry/v1/latest/kilo.svg",
  distribution: "binary",
  integrity: "sha256",
}));

vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  squashAtomCommandFailure: () => new Error("The settings update failed."),
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: settingsHooks.read as never,
  usePersistEnvironmentProviderInstanceMutation: settingsHooks.useMutation as never,
}));
vi.mock(import("../../state/session"), async (original) => {
  const hasScope = (environmentId: EnvironmentId, scope: string) =>
    environmentId === "remote-device" && scope === "providers:manage" && actions.canManageProviders;
  return {
    ...(await original()),
    useEnvironmentScope: hasScope as never,
    readEnvironmentScope: hasScope as never,
  };
});
vi.mock(import("../ui/toast"), async (original) => {
  const actual = await original();
  return { ...actual, toastManager: { ...actual.toastManager, add: actions.toast } };
});
vi.mock(import("./AcpRegistrySearchStep"), async (original) => ({
  ...(await original()),
  AcpRegistrySearchStep: ((props: {
    onPrepared: (agent: AcpRegistrySearchAgent) => void;
    onManualConfiguration: () => void;
    onLocalConfiguration: () => void;
  }) => (
    <div>
      <button type="button" onClick={() => props.onPrepared(preparedAgent)}>
        Use Kilo Code
      </button>
      <button type="button" onClick={props.onManualConfiguration}>
        Enter registry agent
      </button>
      <button type="button" onClick={props.onLocalConfiguration}>
        Use local command
      </button>
    </div>
  )) as never,
}));
vi.mock(import("./ProviderWizardAuthenticationStep"), async (original) => ({
  ...(await original()),
  ProviderWizardAuthenticationStep: (props: {
    environmentId: string;
    instanceId: string;
    onFinish: () => void;
  }) => (
    <section aria-label="Sign-in step">
      {props.environmentId}/{props.instanceId}
      <button type="button" onClick={props.onFinish}>
        Finish sign-in
      </button>
    </section>
  ),
}));

import { AddProviderInstanceDialog } from "./AddProviderInstanceDialog";

const remoteEnvironmentId = EnvironmentId.make("remote-device");
const sharedServiceId = ModelServiceId.make("shared");
const sharedModelService = {
  name: "Agentbox",
  baseUrl: "https://models.test/v1",
  enabled: true,
  protocol: "openai-responses",
  models: [{ id: "Vendor/Exact", name: "Exact model", capabilities: null }],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const dialog = () => (
  <AddProviderInstanceDialog
    open
    environmentId={remoteEnvironmentId}
    environmentLabel="Remote device"
    onOpenChange={actions.onOpenChange}
  />
);
function button(label: string) {
  const found = [...document.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label,
  );
  expect(found, `button ${label}`).toBeDefined();
  return found!;
}
const click = (label: string) => act(async () => button(label).click());
const radio = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(
    (element) => element.innerText.trim() === label,
  );
const choose = (provider: string) =>
  act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="radio"]')]
      .find((tile) => tile.textContent?.startsWith(provider))!
      .click(),
  );
async function chooseDriver(label: string) {
  const option = [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find((element) =>
    element.textContent?.startsWith(label),
  );
  expect(option, `radio ${label}`).toBeDefined();
  await act(async () => option?.click());
}
const input = (selector: string) => {
  const found = document.querySelector<HTMLInputElement>(selector);
  expect(found, selector).not.toBeNull();
  return found!;
};
async function type(selector: string, value: string) {
  await userEvent.fill(input(selector), value);
  await act(async () => input(selector).blur());
}
async function chooseSharedModelService() {
  const connection = document.querySelector<HTMLSelectElement>('select[id$="-connection"]');
  expect(connection).not.toBeNull();
  await act(async () => {
    connection!.value = sharedServiceId;
    connection!.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
const signInStep = () => document.querySelector('[aria-label="Sign-in step"]');

async function prepareCodexInstance() {
  await using stack = new AsyncDisposableStack();
  const screen = stack.use(await render(dialog()));
  await chooseDriver("Codex");
  await click("Next");
  stack.move();
  return screen;
}

function setup() {
  actions.canManageProviders = true;
  actions.toast.mockReset();
  actions.onOpenChange.mockReset();
  settingsHooks.read.mockReset().mockReturnValue({ providerInstances: {} });
  settingsHooks.mutate.mockReset().mockResolvedValue({ _tag: "Success", value: {} });
  settingsHooks.useMutation.mockReset().mockReturnValue(settingsHooks.mutate);
}

describe("AddProviderInstanceDialog environment routing", () => {
  it("lists Oh My Pi first but keeps OMO Native selected for configuration", async () => {
    setup();
    await using _screen = await render(dialog());

    const [ompOption, omoOption] = document.querySelectorAll<HTMLElement>('[role="radio"]');
    expect(ompOption?.innerText.trim()).toBe("Oh My Pi");
    expect(omoOption?.innerText.trim()).toBe("OMO Native");
    expect(omoOption?.getAttribute("aria-checked")).toBe("true");
    expect(document.body.textContent).not.toContain("Continue with ChatGPT");
    await click("Next");
    expect(input("#add-provider-label").value).toBe("OMO Native");
    await click("Add provider");

    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "omo",
      instance: { driver: "omo", enabled: true, displayName: "OMO Native" },
    });
  });

  it("adds Cursor SDK alongside Grok Build with its own driver identity", async () => {
    setup();
    await using _screen = await render(dialog());
    expect(radio("Grok Build")).toBeDefined();
    await chooseDriver("Cursor");
    await click("Next");
    await click("Add provider");
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "cursor",
      instance: { driver: "cursor", enabled: true, displayName: "Cursor" },
    });
  });

  it("restores the codex id after its default instance was deleted", async () => {
    setup();
    settingsHooks.read.mockReturnValue({
      providerInstances: {},
      deletedDefaultProviderInstances: ["codex"],
    });
    await using _screen = await render(dialog());
    await chooseDriver("Codex");
    await click("Next");
    await click("Add provider");

    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "codex",
      instance: {
        driver: "codex",
        enabled: true,
        displayName: "Codex",
        config: { setupMode: "existing" },
      },
    });
  });

  it("chooses an unused identity for another account without replacing configured instances", async () => {
    setup();
    settingsHooks.read.mockReturnValue({
      providerInstances: {
        codex: { driver: "codex", enabled: true },
        codex_2: { driver: "codex", enabled: false },
      },
    });
    await using _screen = await render(dialog());
    await chooseDriver("Codex");
    await click("Next");
    await click("Add provider");
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "codex_3",
      instance: {
        driver: "codex",
        enabled: true,
        displayName: "Codex 3",
        config: { setupMode: "existing" },
      },
    });
  });

  it("includes the explicitly added default accent color when creating a provider", async () => {
    setup();
    await using _screen = await render(dialog());
    await click("Use Kilo Code");
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('button[aria-label="Add accent color for Kilo Code"]')!
        .click(),
    );
    await click("Add color");
    await click("Add provider");

    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "acpRegistry_kilo_code",
      instance: expect.objectContaining({ accentColor: "#2563eb" }),
    });
  });

  it("lists every provider and the ACP Registry directly", async () => {
    setup();
    await using _screen = await render(dialog());
    expect(radio("Codex")).toBeDefined();
    expect(radio("fx")).toBeDefined();
    button("Use Kilo Code");

    await act(async () => radio("fx")!.click());
    await click("Next");
    expect(document.body.textContent).toContain(
      "Share a centrally managed API connection and model catalog with this agent.",
    );
    expect(document.querySelector('select[id$="-connection"]')).toBeNull();
    await click("Add provider");
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "fx",
      instance: { driver: "fx", enabled: true, displayName: "fx" },
    });
  });

  it.each([
    ["codex", "Codex", "codex_2", "Codex 2", { setupMode: "existing" }],
    ["claudeAgent", "Claude", "claudeAgent_2", "Claude 2", undefined],
    ["pi", "Pi", "pi", "Pi", undefined],
    ["opencode", "OpenCode", "opencode", "OpenCode", undefined],
  ] as const)(
    "binds a new %s instance directly to a model service",
    async (driver, label, id, displayName, config) => {
      setup();
      settingsHooks.read.mockReturnValue({
        providerInstances: {},
        modelServices: { [sharedServiceId]: sharedModelService },
      });
      await using _screen = await render(dialog());
      if (driver === "codex") {
        await chooseDriver("Codex");
        await click("Next");
        await click("Advanced");
        await type("#add-provider-codex-baseUrl", "https://stale.test/v1");
        await type("#add-provider-codex-apiKey", "stale-secret");
      } else {
        await act(async () => radio(label)!.click());
        await click("Next");
      }
      await chooseSharedModelService();
      if (driver === "codex") {
        expect(document.querySelector("#add-provider-codex-baseUrl")).toBeNull();
        expect(document.querySelector("#add-provider-codex-apiKey")).toBeNull();
        expect(document.querySelector("#add-provider-codex-binaryPath")).not.toBeNull();
      }
      await click("Add provider");
      expect(settingsHooks.mutate).toHaveBeenCalledWith({
        operation: "create",
        instanceId: id,
        instance: {
          driver: ProviderDriverKind.make(driver),
          enabled: true,
          displayName,
          ...(config ? { config } : {}),
          modelService: {
            routingMode: "model",
            modelIds: [],
            sources: [{ serviceId: sharedServiceId, modelIds: [] }],
          },
        },
      });
      expect(JSON.stringify(settingsHooks.mutate.mock.calls[0])).not.toContain("stale-secret");
      expect(JSON.stringify(settingsHooks.mutate.mock.calls[0])).not.toContain("stale.test");
    },
  );

  it("blocks creation when the selected service has no compatible models", async () => {
    setup();
    settingsHooks.read.mockReturnValue({
      providerInstances: {},
      modelServices: { [sharedServiceId]: sharedModelService },
    });
    await using screen = await render(dialog());
    await chooseDriver("Codex");
    await click("Next");
    await chooseSharedModelService();
    expect(button("Add provider").disabled).toBe(false);
    settingsHooks.read.mockReturnValue({
      providerInstances: {},
      modelServices: { [sharedServiceId]: { ...sharedModelService, models: [] } },
    });
    await screen.rerender(dialog());
    expect(button("Add provider").disabled).toBe(true);
    expect(settingsHooks.mutate).not.toHaveBeenCalled();
  });

  // regression: #2813 the wizard advanced past an invalid instance id
  it("opens Advanced on an invalid ID, then keeps a failed save open with its reason", async () => {
    setup();
    settingsHooks.mutate.mockResolvedValueOnce({ _tag: "Failure" });
    await using _screen = await render(dialog());
    await choose("Claude");
    await click("Next");
    await click("Advanced");
    await type("#add-provider-instance-id", "1 bad id");
    await click("Advanced");
    await click("Add provider");
    expect(settingsHooks.mutate).not.toHaveBeenCalled();
    expect(button("Advanced").getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(input("#add-provider-instance-id"));

    await type("#add-provider-instance-id", "claude_work");
    await userEvent.fill(input("#add-provider-claudeAgent-binaryPath"), "/opt/claude");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("The settings update failed."),
    );
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "claude_work",
      instance: {
        driver: "claudeAgent",
        enabled: true,
        displayName: "Claude 2",
        config: { binaryPath: "/opt/claude" },
      },
    });
    expect(actions.onOpenChange).not.toHaveBeenCalled();
    expect(actions.toast).not.toHaveBeenCalled();

    await click("Back");
    await click("Next");
    expect(input("#add-provider-instance-id").value).toBe("claude_work");
  });

  it("awaits an atomic create before closing and retains prepared ACP metadata", async () => {
    setup();
    const mutation = deferred<{ readonly _tag: "Success"; readonly value: unknown }>();
    settingsHooks.mutate.mockReturnValueOnce(mutation.promise);
    await using _screen = await render(dialog());
    await click("Use Kilo Code");

    expect(document.body.textContent).toContain("Version 4.2.0");
    await click("Add provider");
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "acpRegistry_kilo_code",
      instance: {
        driver: ProviderDriverKind.make("acpRegistry"),
        enabled: true,
        displayName: "Kilo Code",
        config: {
          agentId: "kilo",
          distribution: "auto",
          registryIconUrl: "https://cdn.agentclientprotocol.com/registry/v1/latest/kilo.svg",
        },
      },
    });
    expect(signInStep()).toBeNull();

    await act(async () => mutation.resolve({ _tag: "Success", value: {} }));
    expect(actions.onOpenChange).not.toHaveBeenCalled();
    expect(signInStep()?.textContent).toContain("remote-device/acpRegistry_kilo_code");
    expect(settingsHooks.mutate).toHaveBeenCalledTimes(1);
    await click("Finish sign-in");
    expect(actions.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("creates a local command in the selected environment without a sign-in step", async () => {
    setup();
    await using _screen = await render(dialog());
    await click("Use local command");
    await type("#add-provider-label", "Deepseek Harness");
    await click("Add provider");
    expect(document.body.textContent).toContain("Enter the command that starts the agent.");
    expect(settingsHooks.mutate).not.toHaveBeenCalled();

    await type("#add-provider-command-commandPath", "dsh");
    const commandArgs = ["--profile", "acp", " literal $(value) ; ", ""];
    for (const [index, argument] of commandArgs.entries()) {
      await click("Add argument");
      if (argument) await type(`input[aria-label="Argument ${index + 1}"]`, argument);
    }
    await click("Advanced");
    await click("Add variable");
    await type('input[aria-label="Environment variable name 1"]', "DSH_PROFILE");
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Mark environment variable DSH_PROFILE as sensitive"]',
        )!
        .click(),
    );
    await type('input[aria-label="Environment variable value 1"]', "work");
    await click("Add provider");

    expect(settingsHooks.useMutation).toHaveBeenCalledWith(remoteEnvironmentId);
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "acpRegistry_deepseek_harness",
      instance: {
        driver: "acpRegistry",
        enabled: true,
        displayName: "Deepseek Harness",
        config: { source: "local", commandPath: "dsh", commandArgs },
        environment: [
          expect.objectContaining({ name: "DSH_PROFILE", value: "work", sensitive: false }),
        ],
      },
    });
    expect(actions.onOpenChange).toHaveBeenCalledWith(false);
    expect(actions.toast).toHaveBeenCalledWith({
      type: "success",
      title: "Deepseek Harness added",
    });
    expect(signInStep()).toBeNull();
  });

  it("announces why Add provider would not continue", async () => {
    setup();
    await using _screen = await render(dialog());
    const alerts = () =>
      [...document.querySelectorAll('[role="alert"]')].map((element) => element.textContent);
    await click("Use local command");
    await click("Add provider");
    expect(alerts()).toContain("Enter the command that starts the agent.");
    expect(settingsHooks.mutate).not.toHaveBeenCalled();
  });

  it("rejects a queued save after the provider grant is revoked", async () => {
    setup();
    await using screen = await prepareCodexInstance();
    const save = button("Add provider");
    actions.canManageProviders = false;
    // Click before React renders the revoked grant.
    await act(async () => save.click());

    expect(settingsHooks.mutate).not.toHaveBeenCalled();
    expect(actions.toast).not.toHaveBeenCalled();
    expect(actions.onOpenChange).not.toHaveBeenCalled();
    await screen.rerender(dialog());
    expect(button("Add provider").disabled).toBe(true);
  });
});
