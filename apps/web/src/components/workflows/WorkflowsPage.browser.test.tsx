import { createMemoryHistory } from "@tanstack/react-router";
import {
  AuthOrchestrationReadScope,
  SERVER_SETTINGS_DEFAULTS_DIGEST,
  WS_METHODS,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS, DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
} from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  answerRpc,
  installFakeEnvironment,
  releaseConfig,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";

// The socket is the only fake layer.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

const resetAppState = () => {
  appAtomRegistry.reset();
  __resetClientSettingsPersistenceForTests();
};

it("waits for the first connection instead of saying no environment is connected", async () => {
  resetAppState();
  await page.viewport(1400, 900);
  using _environment = installFakeEnvironment([], {
    holdConfig: true,
    settings: { workflowsEnabled: true },
  });
  using _runs = answerRpc(WS_METHODS.workflowsSubscribe, () =>
    Stream.make({ workflows: [], runs: [], questions: [] }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/workflows"] }));
  await router.load();
  // The app root brings its own router.
  await using screen = await render(<AppRoot router={router} />, { router: false });

  await expect.element(screen.getByText("Loading workflow runs…")).toBeVisible();
  await expect.element(screen.getByText("No environment connected")).not.toBeInTheDocument();
  await releaseConfig();
  await expect.element(screen.getByText("No workflow runs yet")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Open workflow library", exact: true }))
    .toBeVisible();
});

it("offers turning workflows on only to settings writers and keeps the settings link", async () => {
  resetAppState();
  await page.viewport(1400, 900);
  using _environment = installFakeEnvironment([], {
    settings: { workflowsEnabled: false },
    permissions: [AuthOrchestrationReadScope],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/workflows"] }));
  await router.load();
  await using screen = await render(<AppRoot router={router} />, { router: false });

  await expect.element(screen.getByText("Workflows are off")).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Settings → Scheduled tasks" }))
    .toBeVisible();
  await expect
    .element(screen.getByText("Changing this setting needs permission to change server settings."))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Turn on workflows" }))
    .not.toBeInTheDocument();
});

it("requires explicit confirmation before turning workflows on", async () => {
  resetAppState();
  await page.viewport(390, 760);
  using _environment = installFakeEnvironment([], {
    settings: { workflowsEnabled: false },
  });
  const updateSettings = vi.fn(
    (_input: { readonly patch: { readonly workflowsEnabled?: boolean } }) => ({
      ...DEFAULT_SERVER_SETTINGS,
      workflowsEnabled: true,
    }),
  );
  using _settings = answerRpc(WS_METHODS.serverUpdateSettings, updateSettings);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/workflows"] }));
  await router.load();
  await using screen = await render(<AppRoot router={router} />, { router: false });

  const title = screen.getByRole("heading", { name: "Workflows", level: 1 });
  await expect.element(title).toBeVisible();
  expect(title.element().scrollWidth).toBeLessThanOrEqual(title.element().clientWidth);

  const open = screen.getByRole("button", { name: "Turn on workflows" });
  await expect.element(open).toBeVisible();
  await userEvent.click(open);

  const dialog = page.getByRole("alertdialog");
  await expect.element(dialog).toBeVisible();
  await expect.element(dialog.getByRole("heading", { name: "Turn on workflows?" })).toBeVisible();
  await expect
    .element(dialog.getByText(/including global Node definitions, active for this server/))
    .toBeVisible();
  const confirmation = dialog.element();
  expect(confirmation.scrollWidth).toBeLessThanOrEqual(confirmation.clientWidth);

  await userEvent.click(dialog.getByRole("button", { name: "Cancel", exact: true }));
  await expect.element(dialog).not.toBeInTheDocument();
  expect(updateSettings).not.toHaveBeenCalled();

  await userEvent.click(open);
  await expect.element(page.getByRole("alertdialog")).toBeVisible();
  await userEvent.click(
    page.getByRole("alertdialog").getByRole("button", { name: "Turn on workflows", exact: true }),
  );
  await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
  expect(updateSettings).toHaveBeenCalledWith({
    patch: { workflowsEnabled: true },
    sparseResult: true,
    settingsDefaultsDigest: SERVER_SETTINGS_DEFAULTS_DIGEST,
  });
});

it("keeps the page title readable and controls labelled on a phone", async () => {
  resetAppState();
  await page.viewport(390, 760);
  using _environment = installFakeEnvironment([], {
    settings: { workflowsEnabled: true },
  });
  using _runs = answerRpc(WS_METHODS.workflowsSubscribe, () =>
    Stream.make({ workflows: [], runs: [], questions: [] }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/workflows"] }));
  await router.load();
  await using screen = await render(<AppRoot router={router} />, { router: false });

  await expect.element(screen.getByText("No workflow runs yet")).toBeVisible();
  const title = screen.getByRole("heading", { name: "Workflows", level: 1 });
  await expect.element(title).toBeVisible();
  expect(title.element().scrollWidth).toBeLessThanOrEqual(title.element().clientWidth);
  const header = title.element().closest("header");
  if (header === null) throw new Error("Workflows page header is missing.");
  for (const width of [375, 360, 390]) {
    await page.viewport(width, 760);
    expect(title.element().scrollWidth).toBeLessThanOrEqual(title.element().clientWidth);
    expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth);
  }
  expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth);
  const headerLocator = page.elementLocator(header);
  const needsYou = headerLocator.getByRole("button", { name: "Needs you" });
  const allRuns = headerLocator.getByRole("button", { name: "All runs" });
  await expect.element(needsYou).toBeVisible();
  await expect.element(allRuns).toBeVisible();
  await expect.element(headerLocator.getByText("Needs you", { exact: true })).toBeVisible();
  await expect.element(headerLocator.getByText("All runs", { exact: true })).toBeVisible();
  await expect.element(allRuns).toHaveAttribute("aria-pressed", "true");
  await expect.element(needsYou).toHaveAttribute("aria-pressed", "false");
  await expect
    .element(headerLocator.getByRole("button", { name: "Workflow library" }))
    .toBeVisible();
  await expect.element(headerLocator.getByRole("button", { name: "Definitions" })).toBeVisible();
  const controls = [...header.children]
    .filter((child) => child.getClientRects().length > 0)
    .map((child) => child.getBoundingClientRect());
  for (let index = 1; index < controls.length; index += 1) {
    expect(controls[index]!.left).toBeGreaterThanOrEqual(controls[index - 1]!.right - 0.5);
  }

  await userEvent.click(needsYou);
  await expect.element(needsYou).toHaveAttribute("aria-pressed", "true");
  await expect.element(allRuns).toHaveAttribute("aria-pressed", "false");
  await expect.element(screen.getByText("No workflow runs yet")).toBeVisible();
});
