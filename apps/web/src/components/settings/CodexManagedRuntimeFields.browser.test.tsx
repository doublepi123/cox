import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstallState,
  type ServerProvider,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { act, render } from "../../../test/render";
import { setLanguagePreference } from "../../i18n";
import { LANGUAGE_STORAGE_KEY, parseLanguagePreference } from "../../i18n/language";
import { serverEnvironment } from "../../state/server";
import { CodexManagedRuntimeFields, CodexSetupSection } from "./CodexSetupSection";

const environmentId = EnvironmentId.make("local");
const instanceId = ProviderInstanceId.make("codex");

function languageScope() {
  const preference = parseLanguagePreference(localStorage.getItem(LANGUAGE_STORAGE_KEY));
  setLanguagePreference("en");
  return { [Symbol.dispose]: () => setLanguagePreference(preference) };
}

function installation(overrides: Partial<ProviderInstallState> = {}): ProviderInstallState {
  return {
    driver: ProviderDriverKind.make("codex"),
    operationId: null,
    phase: "idle",
    downloadedBytes: 0,
    totalBytes: null,
    version: "1.0.0",
    installedVersion: "1.0.0",
    executablePath: "/managed/codex",
    source: "managed",
    canRemove: true,
    message: null,
    ...overrides,
  };
}

function provider(overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId,
    driver: ProviderDriverKind.make("codex"),
    displayName: "Codex",
    installed: true,
    enabled: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-22T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    setup: { canInstall: true, canAuthenticate: false },
    ...overrides,
  };
}

function installStateScope(state: ProviderInstallState) {
  return vi
    .spyOn(serverEnvironment, "providerInstallState")
    .mockReturnValue(Atom.make(AsyncResult.success(state)) as never);
}

function managedFields() {
  return (
    <CodexManagedRuntimeFields
      environmentId={environmentId}
      instanceId={instanceId}
      provider={provider()}
    />
  );
}

function managedSetup() {
  return (
    <CodexSetupSection
      environmentId={environmentId}
      instanceId={instanceId}
      provider={provider()}
      mode="existing"
      enabled
      onModeChange={vi.fn()}
    />
  );
}

it.each([
  { source: "github", label: "GitHub" },
  { source: "npm", label: "npm Registry" },
] as const)("shows the read-only $label update source", async ({ source, label }) => {
  using _language = languageScope();
  using _installState = installStateScope(installation({ releaseSource: source }));
  await using screen = await render(managedFields());
  await expect.element(screen.getByText("Update source", { exact: true })).toBeVisible();
  await expect
    .element(screen.container.querySelector<HTMLElement>("[data-codex-release-source]")!)
    .toHaveTextContent(label);
  expect(screen.getByRole("status").query()).toBeNull();
});

it("keeps an installed CLI available when the release check fails and explains why", async () => {
  using _language = languageScope();
  const reason = "GitHub is rate-limiting Codex release checks. Retry after 2026-12-22T01:00:00Z.";
  using _installState = installStateScope(
    installation({ releaseSource: "npm", releaseCheckError: reason }),
  );
  await using screen = await render(managedFields());
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent(
      `The installed Codex CLI is still available. Update check failed: ${reason}`,
    );
  await expect
    .element(screen.container.querySelector<HTMLElement>("[data-codex-release-source]")!)
    .toHaveTextContent("npm Registry");
  expect(screen.getByRole("alert").query()).toBeNull();
  await act(() => setLanguagePreference("zh"));
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent(`当前已安装的 Codex CLI 仍可使用。更新检查失败：${reason}`);
});

it("retries a failed release check by refreshing providers without starting an install", async () => {
  using _language = languageScope();
  const reason = "GitHub returned HTTP 429 while checking Codex releases.";
  using _installState = installStateScope(
    installation({ releaseSource: "github", releaseCheckError: reason }),
  );
  const startInstall = vi.fn().mockResolvedValue({ _tag: "Success", value: installation() });
  const refresh = vi.fn().mockResolvedValue({ _tag: "Success", value: undefined });
  using _startInstall = vi
    .spyOn(serverEnvironment.startProviderInstall, "run")
    .mockImplementation((_registry, input) => startInstall(input));
  using _refresh = vi
    .spyOn(serverEnvironment.refreshProviders, "run")
    .mockImplementation((_registry, input) => refresh(input));
  await using screen = await render(managedSetup());
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent(
      `The installed Codex CLI is still available. Update check failed: ${reason}`,
    );
  await screen.getByRole("button", { name: "Retry update check", exact: true }).click();
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  const target = { environmentId, input: { instanceId } };
  expect(startInstall).not.toHaveBeenCalled();
  expect(refresh).toHaveBeenCalledExactlyOnceWith(target);
  expect(screen.getByRole("button", { name: "Install Codex", exact: true }).query()).toBeNull();
});

it("shows a refresh failure and restores the retry action without installing", async () => {
  using _language = languageScope();
  using _installState = installStateScope(
    installation({
      releaseSource: "npm",
      releaseCheckError: "GitHub is temporarily unavailable.",
    }),
  );
  const startInstall = vi.fn().mockResolvedValue({ _tag: "Success", value: installation() });
  const refresh = vi.fn().mockRejectedValue(new Error("Registry offline"));
  using _startInstall = vi
    .spyOn(serverEnvironment.startProviderInstall, "run")
    .mockImplementation((_registry, input) => startInstall(input));
  using _refresh = vi
    .spyOn(serverEnvironment.refreshProviders, "run")
    .mockImplementation((_registry, input) => refresh(input));
  await using screen = await render(managedSetup());
  const retry = screen.getByRole("button", { name: "Retry update check", exact: true });
  await retry.click();
  await expect
    .element(
      screen.getByText("Could not check for Codex updates: Registry offline", { exact: true }),
    )
    .toBeVisible();
  await expect.element(retry).toBeEnabled();
  expect(startInstall).not.toHaveBeenCalled();
  expect(refresh).toHaveBeenCalledOnce();
});

it.each([
  {
    message: "GitHub is unavailable. Checking the npm Registry for Codex.",
    translated: "GitHub 暂时不可用。正在通过 npm Registry 检查 Codex。",
  },
  {
    message: "Downloading Codex from the npm Registry.",
    translated: "正在从 npm Registry 下载 Codex。",
  },
])("translates the npm fallback progress message: $message", async ({ message, translated }) => {
  using _language = languageScope();
  using _installState = installStateScope(
    installation({
      phase: "downloading",
      operationId: "install-1",
      installedVersion: null,
      releaseSource: "npm",
      message,
    }),
  );
  await using screen = await render(managedSetup());
  await expect.element(screen.getByText(message, { exact: true })).toBeVisible();
  await act(() => setLanguagePreference("zh"));
  await expect.element(screen.getByText(translated, { exact: true })).toBeVisible();
});
