import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentCatalog } from "../../connection/catalog";
import { AsyncResult, Atom } from "effect/reactivity";
import { AVAILABLE_CONNECTION_STATE } from "@t3tools/client-runtime/connection";
import { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import type { SecretRequestItem } from "@t3tools/client-runtime/secret-request";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { SecretRequestCard } from "./SecretRequestCard";

import "~/index.css";

const haptics = vi.hoisted(() => ({ selection: vi.fn(() => true) }));
const sourceFixture = vi.hoisted(() => ({ enabled: false, canManage: true }));
const answerFixture = vi.hoisted(() => ({ send: vi.fn().mockResolvedValue({ _tag: "Success" }) }));

vi.mock("../../connection/catalog", async (original) => {
  const { environmentCatalog } = await original<typeof import("../../connection/catalog")>();
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const { AVAILABLE_CONNECTION_STATE } = await import("@t3tools/client-runtime/connection");
  const state = Atom.make(AsyncResult.success(AVAILABLE_CONNECTION_STATE));
  return { environmentCatalog: { ...environmentCatalog, stateAtom: () => state } };
});

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (_environmentId, scope) =>
    scope !== "providers:manage" || sourceFixture.canManage,
}));

vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: () => answerFixture.send,
}));

vi.mock(import("../../mobile/mobileShellBridge"), async (importOriginal) => ({
  ...(await importOriginal()),
  triggerMobileHapticSelection: haptics.selection,
}));

vi.mock(import("../../state/server"), async (importOriginal) => {
  const actual = await importOriginal();
  const { Atom } = await import("effect/reactivity");
  const config = Atom.make({
    featureFlags: { secretProviders: true },
    secretRequestReferences: true,
    settings: { secretProviders: {} },
  } as never);
  return {
    ...actual,
    serverEnvironment: { ...actual.serverEnvironment, configValueAtom: (() => config) as never },
  };
});

vi.mock(import("@t3tools/client-runtime/state/server"), async (importOriginal) => ({
  ...(await importOriginal()),
  hasFeatureFlag: (_config, flag) => flag === "secretProviders",
}));

vi.mock(import("@t3tools/client-runtime/secret-request"), async (importOriginal) => {
  const [actual, { SecretProviderId }] = await Promise.all([
    importOriginal(),
    import("@t3tools/contracts"),
  ]);
  return {
    ...actual,
    configuredSecretSources: () =>
      sourceFixture.enabled
        ? [
            {
              id: SecretProviderId.make("test-provider"),
              label: "1Password",
              isReference: (reference: string) => reference.startsWith("op://"),
              referencePlaceholder: "op://vault/item/field",
              invalidReferenceMessage: "Use a 1Password reference.",
            },
          ]
        : [],
  };
});

async function mobileViewportScope() {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(390, 844);
  return {
    [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height),
  };
}

function visualViewportHeightScope(height: number) {
  const property = "--visual-viewport-height";
  const previous = document.documentElement.style.getPropertyValue(property);
  document.documentElement.style.setProperty(property, `${height}px`);
  return {
    [Symbol.dispose]() {
      if (previous) document.documentElement.style.setProperty(property, previous);
      else document.documentElement.style.removeProperty(property);
    },
  };
}

it("uses a native password input so masking also applies to assistive technologies", async () => {
  const item = {
    id: TurnItemId.make("secret-card-test"),
    threadId: ThreadId.make("secret-thread-test"),
    type: "secret_request",
    secretStatus: "pending",
    label: "API token",
    reason: "Configure the service",
  } as SecretRequestItem;
  await using screen = await render(
    <SecretRequestCard
      environmentId={EnvironmentId.make("local")}
      item={item}
      visibility="local"
    />,
  );
  const input = screen.container.querySelector("input");
  expect(input?.type).toBe("password");
  expect(input?.autocomplete).toBe("off");
  expect(input?.className).not.toContain("text-security");
  expect(input?.hasAttribute("data-1p-ignore")).toBe(true);
});

it("masks private input, discards the draft on disconnect, and submits the exact value", async () => {
  await using _viewport = await mobileViewportScope();
  const environmentId = EnvironmentId.make("local");
  const item = {
    id: TurnItemId.make("private-card"),
    threadId: ThreadId.make("private-thread"),
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status: "waiting",
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: DateTime.makeUnsafe("2026-11-22T00:00:00Z"),
    type: "secret_request",
    secretStatus: "pending",
    label: "Extension credential",
    reason: "",
    delivery: "provider",
  } satisfies SecretRequestItem;
  const state = environmentCatalog.stateAtom(environmentId);
  if (!Atom.isWritable(state)) throw new Error("Expected test connection atom");
  using _reset = {
    [Symbol.dispose]: () => {
      appAtomRegistry.set(state, AsyncResult.success(AVAILABLE_CONNECTION_STATE));
      answerFixture.send.mockClear();
      sourceFixture.enabled = false;
    },
  };
  sourceFixture.enabled = true;
  const connected = { ...AVAILABLE_CONNECTION_STATE, phase: "connected" as const };
  appAtomRegistry.set(state, AsyncResult.success(connected));
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SecretRequestCard environmentId={environmentId} item={item} visibility="local" />
    </AppAtomRegistryProvider>,
  );
  const field = screen.getByLabelText("Extension credential");
  await expect.element(field).toHaveAttribute("type", "password");
  await expect.element(screen.getByRole("combobox")).not.toBeInTheDocument();
  await userEvent.fill(field, "discard-on-disconnect");
  await act(() => appAtomRegistry.set(state, AsyncResult.success(AVAILABLE_CONNECTION_STATE)));
  await expect.element(field).not.toBeInTheDocument();
  await act(() => appAtomRegistry.set(state, AsyncResult.success(connected)));
  await expect.element(field).toHaveValue("");
  const secret = "  rendered-fixture-秘密  ";
  await userEvent.fill(field, secret);
  await userEvent.click(screen.getByRole("button", { name: "Send privately" }));
  expect(answerFixture.send).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: {
      threadId: item.threadId,
      turnItemId: item.id,
      answer: { type: "submit", secret },
    },
  });
  await expect.element(field).toHaveValue("");
});

it("keeps secret inputs and actions touchable inside the shrunken visual viewport", async () => {
  await using _viewport = await mobileViewportScope();
  const item = {
    id: TurnItemId.make("secret-card-mobile"),
    threadId: ThreadId.make("secret-thread-mobile"),
    type: "secret_request",
    secretStatus: "pending",
    label: "API token",
    reason: "Configure the service with a credential supplied by your administrator. ".repeat(8),
  } as SecretRequestItem;
  await using screen = await render(
    <SecretRequestCard
      environmentId={EnvironmentId.make("local")}
      item={item}
      visibility="local"
    />,
  );
  using _visualHeight = visualViewportHeightScope(480);
  const form = screen.container.querySelector("form");
  if (!form) throw new Error("Missing secret request form");
  await expect.poll(() => getComputedStyle(form).maxHeight).toBe("336px");
  expect(getComputedStyle(form).overflowY).toBe("auto");
  expect(form.scrollHeight).toBeGreaterThan(form.clientHeight);
  for (const name of ["Save securely", "Decline"]) {
    const action = screen.getByRole("button", { name });
    expect(action.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
  }
  const input = screen.getByLabelText("API token");
  expect(input.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
});

it("keeps typed entry available and hides reference sources without provider management", async () => {
  sourceFixture.enabled = true;
  sourceFixture.canManage = false;
  using _sources = {
    [Symbol.dispose]() {
      sourceFixture.enabled = false;
      sourceFixture.canManage = true;
    },
  };
  const item = {
    id: TurnItemId.make("secret-card-scoped"),
    threadId: ThreadId.make("secret-thread-scoped"),
    type: "secret_request",
    secretStatus: "pending",
    label: "API token",
    reason: "Configure the service",
  } as SecretRequestItem;
  await using screen = await render(
    <SecretRequestCard
      environmentId={EnvironmentId.make("local")}
      item={item}
      visibility="local"
    />,
  );
  await expect
    .element(screen.getByRole("combobox", { name: "API token source" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByLabelText("API token")).toBeVisible();
});

it("emits mobile haptic selection for source, submit, and decline actions", async () => {
  haptics.selection.mockClear();
  sourceFixture.enabled = true;
  using _sources = {
    [Symbol.dispose]() {
      sourceFixture.enabled = false;
    },
  };
  const item = {
    id: TurnItemId.make("secret-card-haptics"),
    threadId: ThreadId.make("secret-thread-haptics"),
    type: "secret_request",
    secretStatus: "pending",
    label: "API token",
    reason: "Configure the service",
  } as SecretRequestItem;
  await using screen = await render(
    <SecretRequestCard
      environmentId={EnvironmentId.make("local")}
      item={item}
      visibility="local"
    />,
  );

  await userEvent.click(screen.getByRole("combobox", { name: "API token source" }));
  await userEvent.click(page.getByRole("option", { name: "1Password" }));
  expect(haptics.selection).toHaveBeenCalledTimes(1);

  await userEvent.fill(screen.getByLabelText("API token"), "op://vault/item/field");
  await userEvent.click(screen.getByRole("button", { name: "Save securely" }));
  expect(haptics.selection).toHaveBeenCalledTimes(2);

  await userEvent.click(screen.getByRole("button", { name: "Decline" }));
  expect(haptics.selection).toHaveBeenCalledTimes(3);
});

it("shows a named public field and lets users reveal and re-mask each secret", async () => {
  const item: SecretRequestItem = {
    id: TurnItemId.make("secret-multi-field"),
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status: "running",
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: DateTime.makeUnsafe("2026-11-22T00:00:00Z"),
    threadId: ThreadId.make("secret-multi-field-thread"),
    type: "secret_request",
    secretStatus: "pending",
    label: "Staging login",
    reason: "Configure the service",
    delivery: "file",
    fields: [
      { name: "email", label: "Email", secret: false },
      { name: "password", label: "Password" },
    ],
  };
  await using screen = await render(
    <SecretRequestCard
      environmentId={EnvironmentId.make("local")}
      item={item}
      visibility="local"
    />,
  );
  const email = screen.getByLabelText("Email", { exact: true });
  const password = screen.getByLabelText("Password", { exact: true });
  const toggle = screen.getByRole("button", { name: "Show Password" });
  const save = screen.getByRole("button", { name: "Save securely" });
  await expect.element(email).toHaveAttribute("type", "text");
  await expect.element(password).toHaveAttribute("type", "password");
  await expect.element(save).toBeDisabled();
  await userEvent.fill(email, "qa@example.test");
  await expect.element(save).toBeDisabled();
  await userEvent.fill(password, "fixture-password");
  await expect.element(save).toBeEnabled();
  await userEvent.click(toggle);
  await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
  await expect.element(password).toHaveAttribute("type", "text");
  await userEvent.click(toggle);
  await expect.element(password).toHaveAttribute("type", "password");
});
