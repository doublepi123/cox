import {
  EnvironmentId,
  ModelServiceId,
  type ModelServicePluginInfo,
  type ModelServicePluginOption,
} from "@t3tools/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { act, fakeTimers, render } from "../../../test/render";
import { setLanguagePreference } from "../../i18n";
import { LANGUAGE_STORAGE_KEY, parseLanguagePreference } from "../../i18n/language";
import { serverEnvironment } from "../../state/server";
import { ModelServicePluginFields, pluginConfigComplete } from "./ModelServicePluginFields";

const environmentId = EnvironmentId.make("local-plugin-fields");
const serviceId = ModelServiceId.make("plugin-fields");
type PluginProperties = NonNullable<ModelServicePluginInfo["configSchema"]>["properties"];
type OptionsResponse = { _tag: "Success"; value: { options: ModelServicePluginOption[] } };

function languageScope() {
  const preference = parseLanguagePreference(localStorage.getItem(LANGUAGE_STORAGE_KEY));
  setLanguagePreference("en");
  return { [Symbol.dispose]: () => setLanguagePreference(preference) };
}

function pluginScope() {
  const command = vi.fn();
  const spy = vi
    .spyOn(serverEnvironment.modelServicePlugin, "run")
    .mockImplementation(((_registry: unknown, value: unknown) => command(value)) as never);
  return {
    command,
    [Symbol.dispose]: () => spy.mockRestore(),
  };
}

function pluginWith(properties: PluginProperties): ModelServicePluginInfo {
  return {
    id: "acme",
    name: "Acme",
    permissions: { allowedHosts: [], allowedEnv: [] },
    capabilities: ["config.options"],
    configSchema: { type: "object", properties },
  };
}

function success(options: ModelServicePluginOption[]): OptionsResponse {
  return { _tag: "Success", value: { options } };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function FieldsHarness({
  plugin,
  initialConfig,
  onConfigChange,
}: {
  readonly plugin: ModelServicePluginInfo;
  readonly initialConfig: Record<string, unknown>;
  readonly onConfigChange: (config: Readonly<Record<string, unknown>>) => void;
}) {
  const [config, setConfig] = useState(initialConfig);
  return (
    <ModelServicePluginFields
      plugin={plugin}
      serviceId={serviceId}
      optionsKey="draft"
      environmentId={environmentId}
      config={config}
      secrets={{ apiKey: "not-a-dependency" }}
      onConfigChange={(next) => {
        setConfig(next);
        onConfigChange(next);
      }}
      onSecretsChange={() => undefined}
    />
  );
}

it("renders static enum option metadata without requesting dynamic options", async () => {
  using _language = languageScope();
  using pluginCommand = pluginScope();
  const plugin = pluginWith({
    mode: {
      type: "string",
      title: "Mode",
      enumOptions: [
        { value: "balanced", label: "Balanced", description: "Balance cost and speed" },
        { value: "accurate", label: "Accurate", description: "Prefer accurate routes" },
        {
          value: "disabled",
          label: "Disabled mode",
          description: "Not selectable",
          disabled: true,
        },
      ],
    },
    routes: {
      type: "array",
      widget: "multi-select",
      title: "Routes",
      enumOptions: [
        { value: "fast", label: "Fast lane", description: "Prioritize speed" },
        { value: "slow", label: "Slow lane", disabled: true },
      ],
    },
  });
  const changes = vi.fn();
  await using screen = await render(
    <FieldsHarness
      plugin={plugin}
      initialConfig={{ mode: "balanced", routes: [] }}
      onConfigChange={changes}
    />,
  );
  await expect
    .element(screen.getByRole("option", { name: "Balanced", exact: true }))
    .toHaveAttribute("title", "Balance cost and speed");
  await expect.element(screen.getByText("Balance cost and speed", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("option", { name: "Disabled mode", exact: true }))
    .toBeDisabled();
  await expect.element(screen.getByText("Prioritize speed", { exact: true })).toBeVisible();
  await expect.element(screen.getByRole("checkbox", { name: "Slow lane" })).toBeDisabled();
  await screen.getByRole("combobox", { name: "Mode", exact: true }).selectOptions("accurate");
  await expect.element(screen.getByText("Prefer accurate routes", { exact: true })).toBeVisible();
  expect(changes).toHaveBeenCalledExactlyOnceWith({ mode: "accurate", routes: [] });
  expect(pluginCommand.command).not.toHaveBeenCalled();
});

it("validates static enum option selections without constraining dynamic server options", () => {
  const plugin = pluginWith({
    mode: {
      type: "string",
      enumOptions: [
        { value: "balanced", label: "Balanced" },
        { value: "disabled", label: "Disabled", disabled: true },
      ],
    },
    routes: {
      type: "array",
      enumOptions: [{ value: "fast", label: "Fast" }],
    },
    dynamic: {
      type: "string",
      optionsSource: "dynamic",
      enumOptions: [{ value: "fallback", label: "Fallback" }],
    },
  });
  expect(pluginConfigComplete(plugin, { mode: "balanced", routes: ["fast"] }, {})).toBe(true);
  expect(pluginConfigComplete(plugin, { mode: "unknown" }, {})).toBe(false);
  expect(pluginConfigComplete(plugin, { mode: "disabled" }, {})).toBe(false);
  expect(pluginConfigComplete(plugin, { routes: ["unknown"] }, {})).toBe(false);
  expect(pluginConfigComplete(plugin, { dynamic: "server-owned" }, {})).toBe(true);
});

it("debounces draft dependencies, skips undeclared missing and secret values, and retains selections", async () => {
  using _language = languageScope();
  using pluginCommand = pluginScope();
  using _timers = fakeTimers();
  const plugin = pluginWith({
    region: { type: "string", title: "Region", enum: ["us", "eu", "apac"] },
    limit: { type: "integer", visibleWhen: { advanced: true } },
    enabled: { type: "boolean", visibleWhen: { advanced: true } },
    tags: { type: "array", visibleWhen: { advanced: true } },
    missing: { type: "string", visibleWhen: { advanced: true } },
    apiKey: { type: "string", secret: true, visibleWhen: { advanced: true } },
    routes: {
      type: "array",
      widget: "multi-select",
      optionsSource: "dynamic",
      title: "Routes",
      dependsOn: ["region", "limit", "enabled", "tags", "missing", "apiKey", "undeclared"],
    },
  });
  pluginCommand.command.mockImplementation(
    async ({ input }: { input: { dependencies: { region: string } } }) => {
      const region = input.dependencies.region;
      return success([
        ...(region === "apac" ? [] : [{ value: "shared", label: "Shared route" }]),
        { value: region, label: `${region.toUpperCase()} route` },
      ]);
    },
  );
  const changes = vi.fn();
  await using screen = await render(
    <FieldsHarness
      plugin={plugin}
      initialConfig={{
        region: "us",
        limit: 2,
        enabled: true,
        tags: ["a"],
        apiKey: "not-a-dependency",
        routes: ["shared"],
      }}
      onConfigChange={changes}
    />,
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(pluginCommand.command).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: {
      action: "config.options",
      serviceId,
      field: "routes",
      dependencies: { region: "us", limit: 2, enabled: true, tags: ["a"] },
    },
  });
  await expect.element(screen.getByRole("checkbox", { name: "Shared route" })).toBeChecked();
  await screen.getByRole("combobox", { name: "Region", exact: true }).selectOptions("eu");
  await act(() => vi.advanceTimersByTimeAsync(249));
  expect(pluginCommand.command).toHaveBeenCalledOnce();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(pluginCommand.command).toHaveBeenCalledTimes(2);
  expect(pluginCommand.command.mock.calls[1]![0].input.dependencies).toEqual({
    region: "eu",
    limit: 2,
    enabled: true,
    tags: ["a"],
  });
  await expect.element(screen.getByRole("checkbox", { name: "Shared route" })).toBeChecked();
  await screen.getByRole("combobox", { name: "Region", exact: true }).selectOptions("apac");
  await act(() => vi.advanceTimersByTimeAsync(250));
  const stale = screen.getByRole("checkbox", { name: "shared", exact: true });
  await expect.element(stale).toBeChecked();
  await expect.element(stale).toHaveAttribute("aria-invalid", "true");
  await expect.element(screen.getByText("Not available", { exact: true })).toBeVisible();
  expect(changes).toHaveBeenCalledTimes(2);
  expect(changes.mock.calls[1]![0]).toEqual({
    region: "apac",
    limit: 2,
    enabled: true,
    tags: ["a"],
    apiKey: "not-a-dependency",
    routes: ["shared"],
  });
});

it("ignores stale responses and keeps the draft editable when a refresh fails", async () => {
  using _language = languageScope();
  using pluginCommand = pluginScope();
  using _timers = fakeTimers();
  const plugin = pluginWith({
    region: { type: "string", title: "Region", enum: ["us", "eu", "apac"] },
    model: {
      type: "string",
      optionsSource: "dynamic",
      title: "Model",
      dependsOn: ["region"],
    },
  });
  const first = deferred<OptionsResponse>();
  const second = deferred<OptionsResponse>();
  const third = deferred<OptionsResponse>();
  const requests = { us: first, eu: second, apac: third };
  pluginCommand.command.mockImplementation(
    ({ input }: { input: { dependencies: { region: keyof typeof requests } } }) =>
      requests[input.dependencies.region].promise,
  );
  const changes = vi.fn();
  await using screen = await render(
    <FieldsHarness
      plugin={plugin}
      initialConfig={{ region: "us", model: "keep" }}
      onConfigChange={changes}
    />,
  );
  await screen.getByRole("combobox", { name: "Region", exact: true }).selectOptions("eu");
  await act(() => vi.advanceTimersByTimeAsync(250));
  expect(pluginCommand.command).toHaveBeenCalledTimes(2);
  expect(pluginCommand.command.mock.calls[1]![0]).toEqual({
    environmentId,
    input: {
      action: "config.options",
      serviceId,
      field: "model",
      dependencies: { region: "eu" },
    },
  });
  await act(() => {
    second.resolve(
      success([
        { value: "keep", label: "Keep model" },
        { value: "fresh", label: "Fresh model" },
      ]),
    );
    return second.promise;
  });
  const model = screen.getByRole("combobox", { name: "Model", exact: true });
  await expect.element(model).toHaveValue("keep");
  await expect.element(screen.getByRole("option", { name: "Fresh model" })).toBeInTheDocument();
  await act(() => {
    first.resolve(success([{ value: "old", label: "Old model" }]));
    return first.promise;
  });
  expect(screen.getByRole("option", { name: "Old model" }).query()).toBeNull();
  await expect.element(screen.getByRole("option", { name: "Fresh model" })).toBeInTheDocument();
  await screen.getByRole("combobox", { name: "Region", exact: true }).selectOptions("apac");
  await act(() => vi.advanceTimersByTimeAsync(250));
  await act(async () => {
    third.reject(new Error("offline"));
    await expect(third.promise).rejects.toThrow("offline");
  });
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Could not load options.");
  await expect.element(model).toBeEnabled();
  await expect.element(model).toHaveValue("keep");
  await expect.element(screen.getByRole("option", { name: "Fresh model" })).toBeInTheDocument();
  await model.selectOptions("fresh");
  await expect.element(model).toHaveValue("fresh");
  expect(changes.mock.calls.at(-1)![0]).toEqual({ region: "apac", model: "fresh" });
});
